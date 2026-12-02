/* Pure decoders: bzip2, GRIB2, NEXRAD Level 2 and Level 3. No DOM access except DecompressionStream. */
"use strict";
(function (root) {

/* ---------- bzip2 ---------- */
function bunzip2(src) {
  let pos = 0, bitBuf = 0, bitCnt = 0;
  const bits = n => {
    let v = 0;
    while (n > 0) {
      if (!bitCnt) { if (pos >= src.length) throw new Error("bzip2: truncated"); bitBuf = src[pos++]; bitCnt = 8; }
      const k = Math.min(n, bitCnt);
      v = v * (1 << k) + ((bitBuf >> (bitCnt - k)) & ((1 << k) - 1));
      bitCnt -= k; n -= k;
    }
    return v;
  };
  let out = new Uint8Array(1 << 20), len = 0;
  const push = (b, n) => {
    if (len + n > out.length) { const bigger = new Uint8Array(Math.max(out.length * 2, len + n)); bigger.set(out); out = bigger; }
    out.fill(b, len, len + n); len += n;
  };
  if (bits(8) !== 66 || bits(8) !== 90 || bits(8) !== 104) throw new Error("not bzip2");
  const blockMax = (bits(8) - 48) * 100000, tt = new Uint32Array(blockMax);
  for (;;) {
    const m1 = bits(24), m2 = bits(24);
    if (m1 === 0x177245 && m2 === 0x385090) break;
    if (m1 !== 0x314159 || m2 !== 0x265359) throw new Error("bzip2: bad block");
    bits(32); if (bits(1)) throw new Error("bzip2: randomised block");
    const orig = bits(24), used = [], map16 = bits(16);
    for (let i = 0; i < 16; i++) if (map16 & (0x8000 >> i)) { const m = bits(16); for (let j = 0; j < 16; j++) if (m & (0x8000 >> j)) used.push(i * 16 + j); }
    const nSym = used.length + 2, nGroups = bits(3), nSel = bits(15), mtf = [0, 1, 2, 3, 4, 5], sel = [];
    for (let i = 0; i < nSel; i++) { let j = 0; while (bits(1)) j++; const v = mtf.splice(j, 1)[0]; mtf.unshift(v); sel.push(v); }
    const tables = [];
    for (let g = 0; g < nGroups; g++) {
      let cur = bits(5); const L = [];
      for (let s = 0; s < nSym; s++) { while (bits(1)) cur += bits(1) ? -1 : 1; L.push(cur); }
      const count = new Array(21).fill(0), syms = [];
      for (let l = 1; l <= 20; l++) for (let s = 0; s < nSym; s++) if (L[s] === l) { syms.push(s); count[l]++; }
      tables.push({count, syms});
    }
    const seq = used.slice(), freq = new Uint32Array(256);
    let n = 0, si = 0, left = 0, table, run = 0, weight = 1;
    for (;;) {
      if (!left) { table = tables[sel[si++]]; left = 50; }
      left--;
      let code = 0, first = 0, index = 0, sym = -1;
      for (let l = 1; l <= 20; l++) {
        code |= bits(1);
        const c = table.count[l];
        if (code - first < c) { sym = table.syms[index + code - first]; break; }
        index += c; first = (first + c) << 1; code <<= 1;
      }
      if (sym < 0) throw new Error("bzip2: bad code");
      if (sym < 2) { run += weight << sym; weight <<= 1; continue; }
      if (run) { const b = seq[0]; freq[b] += run; if (n + run > blockMax) throw new Error("bzip2: overflow"); while (run) { tt[n++] = b; run--; } weight = 1; }
      if (sym === nSym - 1) break;
      const b = seq.splice(sym - 1, 1)[0]; seq.unshift(b); freq[b]++; tt[n++] = b;
    }
    const start = new Uint32Array(256);
    for (let i = 1; i < 256; i++) start[i] = start[i - 1] + freq[i - 1];
    for (let i = 0; i < n; i++) { const b = tt[i] & 255; tt[start[b]++] |= i << 8; }
    let p = tt[orig] >>> 8, last = -1, same = 0;
    for (let i = 0; i < n; i++) {
      const e = tt[p], b = e & 255; p = e >>> 8;
      if (same === 4) { push(last, b); same = 0; continue; }
      same = b === last ? same + 1 : 1; last = b; push(b, 1);
    }
  }
  return out.subarray(0, len);
}

async function inflate(bytes, format) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/* ---------- GRIB2 ---------- */
const view = u8 => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const signMag = (v, bits) => { const top = 2 ** (bits - 1); return v >= top ? -(v - top) : v; };

function gribFields(u8) {
  const dv = view(u8), fields = [];
  let p = 0;
  while (p + 16 <= u8.length) {
    if (dv.getUint32(p) !== 0x47524942) { p++; continue; }
    const end = p + dv.getUint32(p + 12);
    let q = p + 16, grid, drs, bitmap = null;
    while (q < end - 4) {
      const n = dv.getUint32(q), sec = u8[q + 4], s = u8.subarray(q, q + n);
      if (sec === 3) grid = s;
      else if (sec === 5) drs = s;
      else if (sec === 6) { if (s[5] === 0) bitmap = s.subarray(6); else if (s[5] === 255) bitmap = null; }
      else if (sec === 7) fields.push({grid, drs, bitmap, data: s.subarray(5)});
      q += n;
    }
    p = end;
  }
  return fields;
}

function gribGrid(s) {
  const d = view(s), t = d.getUint16(12), u32 = o => d.getUint32(o), s32 = o => signMag(d.getUint32(o), 32);
  const nx = u32(30), ny = u32(34);
  if (t === 0) {
    const la1 = s32(46) / 1e6, lo1 = u32(50) / 1e6, di = u32(63) / 1e6, dj = u32(67) / 1e6, north = !!(s[71] & 0x40);
    return {nx, ny, index(lon, lat) {
      const i = Math.round((((lon - lo1) % 360 + 360) % 360) / di), j = Math.round((north ? lat - la1 : la1 - lat) / dj);
      return i >= 0 && i < nx && j >= 0 && j < ny ? j * nx + i : -1;
    }};
  }
  if (t === 30) {
    const R = 6371229, r = Math.PI / 180;
    const la1 = s32(38) / 1e6, lo1 = u32(42) / 1e6, lov = u32(51) / 1e6, dx = u32(55) / 1000, dy = u32(59) / 1000;
    const p1 = s32(65) / 1e6 * r, p2 = s32(69) / 1e6 * r, scan = s[64];
    const tn = p => Math.tan(Math.PI / 4 + p / 2);
    const n = Math.abs(p1 - p2) < 1e-9 ? Math.sin(p1) : Math.log(Math.cos(p1) / Math.cos(p2)) / Math.log(tn(p2) / tn(p1));
    const F = Math.cos(p1) * tn(p1) ** n / n;
    const proj = (lon, lat) => {
      const rho = R * F / tn(lat * r) ** n, th = n * ((((lon - lov) % 360 + 540) % 360) - 180) * r;
      return [rho * Math.sin(th), -rho * Math.cos(th)];
    };
    const [x1, y1] = proj(lo1, la1);
    return {nx, ny, index(lon, lat) {
      const [x, y] = proj(lon, lat);
      const i = Math.round((x - x1) / dx), j = Math.round(((scan & 0x40) ? y - y1 : y1 - y) / dy);
      return i >= 0 && i < nx && j >= 0 && j < ny ? j * nx + i : -1;
    }};
  }
  throw new Error("grid template 3." + t + " is not supported");
}

function bitReader(u8) {
  let pos = 0;
  const read = n => {
    let v = 0;
    while (n > 0) {
      const off = pos & 7, k = Math.min(n, 8 - off);
      v = v * (1 << k) + ((u8[pos >> 3] >> (8 - off - k)) & ((1 << k) - 1));
      pos += k; n -= k;
    }
    return v;
  };
  read.align = () => { pos = (pos + 7) & ~7; };
  return read;
}

function unpackComplex(d, t, data, count) {
  const nbits = d.getUint8(19), miss = d.getUint8(22), ng = d.getUint32(31), wRef = d.getUint8(35), wBits = d.getUint8(36);
  const lRef = d.getUint32(37), lInc = d.getUint8(41), lLast = d.getUint32(42), lBits = d.getUint8(46);
  const read = bitReader(data);
  let order = 0, init = [], minsd = 0;
  if (t === 3) {
    order = d.getUint8(47);
    const nb = d.getUint8(48) * 8;
    for (let i = 0; i < order; i++) init.push(read(nb));
    minsd = signMag(read(nb), nb);
  }
  const refs = [], widths = [], lens = [];
  for (let g = 0; g < ng; g++) refs.push(read(nbits));
  read.align();
  for (let g = 0; g < ng; g++) widths.push(read(wBits) + wRef);
  read.align();
  for (let g = 0; g < ng; g++) lens.push(read(lBits) * lInc + lRef);
  lens[ng - 1] = lLast;
  read.align();
  const x = new Float64Array(count).fill(NaN);
  let n = 0;
  for (let g = 0; g < ng; g++) {
    const w = widths[g], max = 2 ** (w || nbits) - 1;
    for (let i = 0; i < lens[g]; i++, n++) {
      const raw = w ? read(w) : 0, test = w ? raw : refs[g];
      if (miss && (w || nbits) && (test === max || (miss === 2 && test === max - 1))) continue;
      x[n] = refs[g] + raw;
    }
  }
  if (order) {
    let seen = 0, a = 0, b = 0;
    for (let i = 0; i < count; i++) {
      if (Number.isNaN(x[i])) continue;
      if (seen < order) x[i] = init[seen];
      else x[i] += minsd + (order === 1 ? a : 2 * a - b);
      b = a; a = x[i]; seen++;
    }
  }
  return x;
}

async function unpackPNG(png, count) {
  const dv = view(png), idat = [];
  let p = 8, w, h, depth;
  while (p < png.length) {
    const n = dv.getUint32(p), type = String.fromCharCode(...png.subarray(p + 4, p + 8));
    if (type === "IHDR") { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); depth = png[p + 16]; if (png[p + 17] !== 0 || depth < 8) throw new Error("unsupported PNG packing"); }
    if (type === "IDAT") idat.push(png.subarray(p + 8, p + 8 + n));
    p += 12 + n;
  }
  const raw = await inflate(new Blob(idat), "deflate"), bpp = depth / 8, row = w * bpp;
  const px = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)];
    for (let i = 0; i < row; i++) {
      const k = y * row + i, a = i >= bpp ? px[k - bpp] : 0, b = y ? px[k - row] : 0, c = y && i >= bpp ? px[k - row - bpp] : 0;
      let pred = 0;
      if (f === 1) pred = a; else if (f === 2) pred = b; else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[k] = (raw[y * (row + 1) + 1 + i] + pred) & 255;
    }
  }
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) { let v = 0; for (let k = 0; k < bpp; k++) v = v * 256 + px[i * bpp + k]; out[i] = v; }
  return out;
}

async function gribValues(f) {
  const d = view(f.drs), count = d.getUint32(5), t = d.getUint16(9);
  const R = d.getFloat32(11), E = signMag(d.getUint16(15), 16), D = signMag(d.getUint16(17), 16), nbits = d.getUint8(19);
  let x;
  if (t === 0) { const read = bitReader(f.data); x = new Float64Array(count); if (nbits) for (let i = 0; i < count; i++) x[i] = read(nbits); }
  else if (t === 2 || t === 3) x = unpackComplex(d, t, f.data, count);
  else if (t === 41) x = nbits ? await unpackPNG(f.data, count) : new Float64Array(count);
  else throw new Error("packing template 5." + t + (t === 40 ? " (JPEG 2000)" : "") + " is not supported");
  const ref = R / 10 ** D, step = 2 ** E / 10 ** D;
  const total = view(f.grid).getUint32(6), out = new Float32Array(total).fill(NaN);
  let k = 0;
  for (let i = 0; i < total; i++) {
    if (f.bitmap && !(f.bitmap[i >> 3] & (0x80 >> (i & 7)))) continue;
    out[i] = ref + x[k++] * step;
  }
  return out;
}

/* ---------- NEXRAD Level 3 ---------- */
function level3(u8) {
  const dv = view(u8);
  let m = -1;
  /* message header is followed by the -1 divider at offset 18; skip the text header */
  for (let i = 0; i < 100; i++) if (dv.getInt16(i + 18) === -1 && dv.getInt16(i) === dv.getInt16(i + 30) && dv.getInt16(i) > 0) { m = i; break; }
  if (m < 0) throw new Error("not a Level 3 product file");
  const code = dv.getInt16(m), lat = dv.getInt32(m + 20) / 1000, lon = dv.getInt32(m + 24) / 1000;
  const thr = []; for (let i = 0; i < 16; i++) thr.push(dv.getInt16(m + 60 + 2 * i));
  const symOff = dv.getUint32(m + 108) * 2;
  if (!symOff) throw new Error("this product has no drawable data");
  let body = u8.subarray(m + 120);
  if (body[0] === 66 && body[1] === 90 && body[2] === 104) body = bunzip2(body);
  const d = view(body);
  let p = symOff - 120 + 16;
  const packet = d.getUint16(p);
  const out = {code, lat, lon, thr};
  if (packet === 16 || packet === 0xAF1F) {
    const nbins = d.getUint16(p + 4), nrad = d.getUint16(p + 12);
    out.radials = []; p += 14;
    for (let r = 0; r < nrad; r++) {
      const n = d.getUint16(p), start = d.getInt16(p + 2) / 10, delta = d.getInt16(p + 4) / 10, vals = new Uint8Array(nbins);
      p += 6;
      if (packet === 16) { vals.set(body.subarray(p, p + Math.min(n, nbins))); p += n; }
      else {
        let k = 0;
        for (let i = 0; i < n * 2; i++) { const b = body[p++]; vals.fill(b & 15, k, Math.min(nbins, k + (b >> 4))); k += b >> 4; }
      }
      out.radials.push({az: start, width: delta, vals});
    }
    out.levels = packet === 16 ? 256 : 16;
  } else if (packet === 0xBA0F || packet === 0xBA07) {
    const nrows = d.getUint16(p + 18); p += 22;
    out.raster = [];
    for (let r = 0; r < nrows; r++) {
      const n = d.getUint16(p), row = []; p += 2;
      for (let i = 0; i < n; i++) { const b = body[p++]; for (let k = 0; k < (b >> 4); k++) row.push(b & 15); }
      out.raster.push(row);
    }
    out.levels = 16;
  } else throw new Error("this product is symbols or text (packet " + packet + "), not an image");
  return out;
}

/* ---------- NEXRAD Level 2: lowest elevation that carries the requested moment ---------- */
function level2(u8, moment) {
  const dv = view(u8), radials = [];
  let p = 24, elev = null, done = false;
  while (p + 4 < u8.length && !done) {
    const size = Math.abs(dv.getInt32(p)); p += 4;
    if (!size) break;
    const rec = bunzip2(u8.subarray(p, p + size)), d = view(rec); p += size;
    let q = 0;
    while (q + 28 <= rec.length) {
      const halfwords = d.getUint16(q + 12), type = rec[q + 15];
      if (type !== 31) { q += 2432; continue; }
      const h = q + 28, az = d.getFloat32(h + 12), el = rec[h + 22], nblk = d.getUint16(h + 30);
      if (elev !== null && el !== elev) { done = true; break; }
      for (let i = 0; i < nblk; i++) {
        const b = h + d.getUint32(h + 32 + 4 * i);
        if (String.fromCharCode(rec[b], rec[b + 1], rec[b + 2], rec[b + 3]).trim() !== "D" + moment) continue;
        elev = el;
        const n = d.getUint16(b + 8), first = d.getUint16(b + 10) / 1000, gate = d.getUint16(b + 12) / 1000;
        const word = rec[b + 19], scale = d.getFloat32(b + 20), offset = d.getFloat32(b + 24), vals = new Float32Array(n);
        for (let k = 0; k < n; k++) { const raw = word === 16 ? d.getUint16(b + 28 + 2 * k) : rec[b + 28 + k]; vals[k] = raw < 2 ? NaN : (raw - offset) / scale; }
        radials.push({az, vals, first, gate});
      }
      q += 12 + halfwords * 2;
    }
  }
  if (!radials.length) throw new Error("moment " + moment.trim() + " not found");
  return radials;
}

root.Decoders = {bunzip2, inflate, gribFields, gribGrid, gribValues, level2, level3};
})(typeof window !== "undefined" ? window : globalThis);
