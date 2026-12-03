/* Second map: decode any file in the snapshot zip and draw it over the box */
"use strict";
(function () {
const D = window.Decoders, el = id => document.getElementById(id);
const H5_URL = "https://cdn.jsdelivr.net/npm/h5wasm@0.8.8/dist/esm/hdf5_hl.js";
const R2D = 180 / Math.PI, D2R = Math.PI / 180;
let zip, manifest, items = [], map2, token = 0;

/* ---------- colour scales ---------- */
const ramp = stops => v => {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) if (v <= stops[i][0]) {
    const [a, ca] = stops[i - 1], [b, cb] = stops[i], t = (v - a) / (b - a);
    return ca.map((c, k) => c + (cb[k] - c) * t);
  }
  return stops[stops.length - 1][1];
};
/* NWS radar colours, values as in openradar/cmweather (MIT): NWSRef, NWSVel, NWS_SPW, NWS_CC */
const NWS_REF = [[0,236,236],[1,160,246],[0,0,246],[0,255,0],[0,200,0],[0,144,0],[255,255,0],[231,192,0],[255,144,0],[255,0,0],[214,0,0],[192,0,0],[255,0,255],[153,85,201],[255,255,255]];
const REF = v => NWS_REF[Math.max(0, Math.min(14, Math.floor(v / 5) - 1))]; /* 5 dBZ steps from 5 to 75+ */
const NWS_VEL = [[0,255,0],[0,232,0],[0,200,0],[0,176,0],[0,144,0],[0,112,0],[119,151,119],[151,119,119],[128,0,0],[160,0,0],[184,0,0],[216,0,0],[238,0,0],[255,0,0]];
const VEL_KT = [-64,-50,-36,-26,-20,-10,-1,0,10,20,26,36,50,64];
const RANGE_FOLDED = [144,0,159];
const velKt = kt => { let i = 0; while (i < 13 && kt >= VEL_KT[i+1]) i++; return NWS_VEL[i]; };
const VEL = ms => velKt(ms * 1.94384);
const NWS_SW = [[144,0,159],[118,118,118],[156,156,156],[0,187,0],[255,0,0],[208,112,0],[255,255,0]];
const SW = ms => NWS_SW[Math.max(0, Math.min(6, Math.floor(ms / 10 * 7)))];
const CC = ramp([[.2,[140,140,140]],[.57,[140,140,190]],[.81,[10,10,255]],[1.05,[140,0,0]]]);
const GEN = ramp([[0,[40,20,90]],[.25,[40,90,160]],[.5,[30,170,120]],[.75,[180,210,50]],[1,[255,240,80]]]);
const GRAY = ramp([[0,[0,0,0]],[1,[255,255,255]]]);
/* GRLevelX-style .pal files (loaded by the user, kept in this browser only) */
function parsePal(text) {
  const stops = []; let scale = null, units = "";
  for (const line of text.split(/\r?\n/)) {
    const m = line.replace(/;.*/, "").match(/^\s*(\w+)\s*:\s*(.*)$/); if (!m) continue;
    const key = m[1].toLowerCase(), n = m[2].trim().split(/[\s,]+/).map(Number);
    if (key === "units") units = m[2].trim().toUpperCase();
    else if (key === "scale") scale = n[0];
    else if (/^(solid)?color4?$/.test(key)) {
      const w = key.endsWith("4") ? 4 : 3, rgba = i => n.length >= i + w ? [n[i], n[i+1], n[i+2], w === 4 ? n[i+3] : 255] : null;
      if (rgba(1)) stops.push({v:n[0], a:rgba(1), b:key.startsWith("solid") ? rgba(1) : rgba(1 + w)});
    }
  }
  if (!stops.length) throw new Error("no Color lines found in this file");
  stops.sort((x, y) => x.v - y.v);
  return {stops, scale, units};
}
/* data is dBZ or m/s; velocity tables are often written in knots or mph */
function palColor(pal, kind) {
  const k = kind !== "vel" ? 1 : pal.scale || (/^(KT|KTS|KNOTS)$/.test(pal.units) ? 1.94384 : pal.units === "MPH" ? 2.23694 : 1);
  const s = pal.stops;
  return value => {
    const v = value * k;
    if (v < s[0].v) return kind === "ref" ? null : s[0].a;
    let i = 0; while (i < s.length - 1 && v >= s[i+1].v) i++;
    const cur = s[i], next = s[i+1];
    if (!next) return cur.a;
    const end = cur.b || next.a, t = (v - cur.v) / ((next.v - cur.v) || 1);
    return cur.a.map((c, j) => c + (end[j] - c) * t);
  };
}
const pals = {};
for (const kind of ["ref", "vel"]) try { const t = localStorage.getItem("pal-" + kind); if (t) pals[kind] = parsePal(t); } catch (e) {}

function colorFor(kind, lo, hi) {
  if (kind === "velkt") { const user = pals.vel && palColor(pals.vel, "vel"); return v => v === 999 ? RANGE_FOLDED : user ? user(v / 1.94384) : velKt(v); }
  if (pals[kind]) return palColor(pals[kind], kind);
  if (kind === "ref") return v => v >= 5 ? REF(v) : null;
  if (kind === "vel") return v => VEL(v);
  if (kind === "sw") return v => SW(v);
  if (kind === "cc") return v => CC(v);
  const base = kind === "vis" || kind === "ir" ? GRAY : GEN;
  return v => { let t = (v - lo) / ((hi - lo) || 1); if (kind === "vis") t = Math.sqrt(Math.max(0, t)); if (kind === "ir") t = 1 - t; return base(t); };
}

/* ---------- drawing ---------- */
function clearLayers() {
  if (!map2 || !map2.isStyleLoaded()) return;
  for (const id of ["data", "data-fill", "data-line", "data-pt"]) if (map2.getLayer(id)) map2.removeLayer(id);
  if (map2.getSource("data")) map2.removeSource("data");
}
function showImage(url) {
  const b = manifest.bounds;
  clearLayers();
  map2.addSource("data", {type:"image", url, coordinates:[[b.west,b.north],[b.east,b.north],[b.east,b.south],[b.west,b.south]]});
  map2.addLayer({id:"data", type:"raster", source:"data", paint:{"raster-fade-duration":0, "raster-resampling":"nearest"}});
}
/* sample(lon, lat) returns a number or NaN; the box is redrawn in Web Mercator */
function drawField(sample, kind, units) {
  const N = 768, b = manifest.bounds, merc = lat => Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2));
  const top = merc(b.north), bot = merc(b.south), vals = new Float32Array(N * N);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < N; i++) {
    const lat = (2 * Math.atan(Math.exp(top + (bot - top) * (i + .5) / N)) - Math.PI / 2) * R2D;
    for (let j = 0; j < N; j++) {
      const v = sample(b.west + (b.east - b.west) * (j + .5) / N, lat);
      vals[i * N + j] = v;
      if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
  }
  if (lo > hi) { clearLayers(); note("No data inside the box for this product."); return; }
  const color = colorFor(kind, lo, hi), c = document.createElement("canvas"); c.width = c.height = N;
  const ctx = c.getContext("2d"), img = ctx.createImageData(N, N);
  for (let i = 0; i < N * N; i++) {
    if (vals[i] !== vals[i]) continue;
    const rgb = color(vals[i]); if (!rgb) continue;
    img.data.set([rgb[0], rgb[1], rgb[2], rgb[3] ?? 235], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  showImage(c.toDataURL());
  note("In box: " + +lo.toFixed(2) + " to " + +hi.toFixed(2) + (units ? " " + units : ""));
}
function drawGeoJSON(g) {
  clearLayers();
  map2.addSource("data", {type:"geojson", data:g});
  const color = ["coalesce", ["get", "fill"], "#ffb020"];
  map2.addLayer({id:"data-fill", type:"fill", source:"data", filter:["==", ["geometry-type"], "Polygon"], paint:{"fill-color":color, "fill-opacity":.35}});
  map2.addLayer({id:"data-line", type:"line", source:"data", paint:{"line-color":["coalesce", ["get", "stroke"], "#ffb020"], "line-width":2}});
  map2.addLayer({id:"data-pt", type:"circle", source:"data", filter:["==", ["geometry-type"], "Point"], paint:{"circle-color":"#fff200", "circle-radius":3}});
  const names = [...new Set(g.features.map(f => f.properties.event || f.properties.LABEL2 || f.properties.LABEL).filter(Boolean))];
  note(g.features.length + " shapes in the box" + (names.length ? ": " + names.join(", ") : ""));
}
const note = t => { el("vnote").textContent = t; };
const showText = t => { clearLayers(); el("vtext").textContent = t.slice(0, 200000); el("vtext").style.display = "block"; };

/* ---------- radar geometry ---------- */
function polar(lat0, lon0, lon, lat) {
  const x = (lon - lon0) * D2R * Math.cos((lat + lat0) / 2 * D2R) * 6371, y = (lat - lat0) * D2R * 6371;
  return {x, y, r:Math.hypot(x, y), az:(Math.atan2(x, y) * R2D + 360) % 360};
}
function azLookup(radials, widthOf) {
  const t = new Array(3600);
  for (const r of radials) { const w = widthOf(r); for (let a = Math.floor(r.az * 10); a <= Math.ceil((r.az + w) * 10); a++) t[(a + 3600) % 3600] = r; }
  return t;
}

/* ---------- loaders per file type ---------- */
const bytes = path => zip.file(path).async("uint8array");

async function renderL3(item) {
  const p = D.level3(await bytes(item.path));
  const isRef = [153, 37, 38, 94, 19, 20].includes(p.code), isVel = [154, 99, 56, 27].includes(p.code);
  const digital = p.levels === 256 && (p.code === 153 || p.code === 154);
  const value = digital ? c => c < 2 ? NaN : p.thr[0] / 10 + (c - 2) * p.thr[1] / 10 : c => c ? c : NaN;
  const kind = digital ? (isRef ? "ref" : "vel") : "gen";
  const units = digital ? (isRef ? "dBZ" : "m/s") : "(raw data level, not physical units)";
  if (p.levels === 16 && (isRef || isVel)) {
    /* high bit = special code (3 = range folded), 0x0100 = negative; low byte = value */
    const table = p.thr.map(t => { const u = t & 0xFFFF; if (u & 0x8000) return (u & 255) === 3 ? 999 : NaN; return (u & 0x0100 ? -1 : 1) * (u & 255); });
    return drawL3(p, c => table[c], isRef ? "ref" : "velkt", isRef ? "dBZ" : "kt (999 = range folded)");
  }
  drawL3(p, value, kind, units);
}
function drawL3(p, value, kind, units) {
  if (p.raster) {
    const n = p.raster.length, cell = 460 / n;
    return drawField((lon, lat) => {
      const q = polar(p.lat, p.lon, lon, lat), i = Math.floor((230 - q.y) / cell), j = Math.floor((q.x + 230) / cell);
      const v = p.raster[i] && p.raster[i][j];
      return v === undefined || (!v && kind === "gen") ? NaN : value(v);
    }, kind, units);
  }
  const gate = {153:.25, 154:.25}[p.code] || 1, table = azLookup(p.radials, r => r.width);
  drawField((lon, lat) => {
    const q = polar(p.lat, p.lon, lon, lat), r = table[Math.floor(q.az * 10)], k = Math.floor(q.r / gate);
    return r && k < r.vals.length ? value(r.vals[k]) : NaN;
  }, kind, units);
}

async function renderL2(item) {
  const radials = D.level2(await bytes(item.path), item.moment);
  const table = azLookup(radials, () => 1);
  drawField((lon, lat) => {
    const q = polar(item.station.lat, item.station.lon, lon, lat), r = table[Math.floor(q.az * 10)];
    if (!r) return NaN;
    const k = Math.round((q.r - r.first) / r.gate);
    return k >= 0 && k < r.vals.length ? r.vals[k] : NaN;
  }, {REF:"ref", VEL:"vel", SW:"sw", RHO:"cc"}[item.moment.trim()] || "gen", {REF:"dBZ", VEL:"m/s", SW:"m/s", ZDR:"dB"}[item.moment.trim()] || "");
}

async function renderGrib(item) {
  let u8 = await bytes(item.path);
  if (item.path.endsWith(".gz")) u8 = await D.inflate(u8, "gzip");
  const f = D.gribFields(u8)[item.index];
  if (!f) throw new Error("field not found in file");
  const grid = D.gribGrid(f.grid), vals = await D.gribValues(f);
  const isRef = /^REF|MRMS/.test(item.field), floor = item.field === "MRMS" ? -90 : -Infinity;
  drawField((lon, lat) => {
    const k = grid.index(lon, lat), v = k < 0 ? NaN : vals[k];
    return v > floor ? v : NaN;
  }, isRef ? "ref" : /^[UV](GRD|CSH)/.test(item.field) ? "vel" : "gen", isRef ? "dBZ" : "(native GRIB units)");
}

let h5;
async function openNc(path) {
  if (!h5) h5 = await import(H5_URL);
  const h = h5.default || h5, mod = await h.ready;
  mod.FS.writeFile("cur.nc", await bytes(path));
  return new h.File("cur.nc", "r");
}
const attr = (d, name) => { const a = d.attrs[name]; if (!a) return undefined; const v = a.value; return v && v.length !== undefined && typeof v !== "string" ? v[0] : v; };
function decoded(d) {
  const raw = d.value, scale = Number(attr(d, "scale_factor") ?? 1), off = Number(attr(d, "add_offset") ?? 0), fill = attr(d, "_FillValue");
  const uns = String(attr(d, "_Unsigned")) === "true", mod = 2 ** (8 * (raw.BYTES_PER_ELEMENT || 1));
  const fix = v => uns && v < 0 ? v + mod : v, nofill = fill === undefined ? null : fix(Number(fill));
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) { const v = fix(Number(raw[i])); out[i] = v === nofill ? NaN : v * scale + off; }
  return out;
}
function gridVars(f) {
  const ny = f.get("y").shape[0], nx = f.get("x").shape[0];
  return f.keys().filter(k => { const s = f.get(k).shape; return s && s.length === 2 && s[0] === ny && s[1] === nx && !k.startsWith("DQF"); });
}
async function renderNc(item) {
  const f = await openNc(item.path);
  try {
    const vars = gridVars(f), sel = el("vvar");
    if (!vars.length) throw new Error("this file has no gridded image variable");
    if (sel.dataset.path !== item.path) { sel.innerHTML = vars.map(v => "<option>" + v + "</option>").join(""); sel.dataset.path = item.path; }
    sel.style.display = vars.length > 1 ? "block" : "none";
    const name = sel.value || vars[0], x = decoded(f.get("x")), y = decoded(f.get("y")), data = decoded(f.get(name));
    const proj = f.get("goes_imager_projection");
    const req = Number(attr(proj, "semi_major_axis")), rpol = Number(attr(proj, "semi_minor_axis"));
    const H = Number(attr(proj, "perspective_point_height")) + req, lon0 = Number(attr(proj, "longitude_of_projection_origin")) * D2R;
    const e2 = 1 - (rpol / req) ** 2, dx = (x[x.length - 1] - x[0]) / (x.length - 1), dy = (y[y.length - 1] - y[0]) / (y.length - 1);
    const band = (item.path.match(/-M\dC(\d\d)_/) || name.match(/_C(\d\d)$/) || [])[1];
    const kind = !band ? "gen" : +band <= 6 ? "vis" : "ir";
    drawField((lon, lat) => {
      const phi = Math.atan((rpol / req) ** 2 * Math.tan(lat * D2R)), rc = rpol / Math.sqrt(1 - e2 * Math.cos(phi) ** 2), l = lon * D2R - lon0;
      const sx = H - rc * Math.cos(phi) * Math.cos(l), sy = -rc * Math.cos(phi) * Math.sin(l), sz = rc * Math.sin(phi);
      if (H * (H - sx) < sy * sy + (req / rpol) ** 2 * sz * sz) return NaN;
      const i = Math.round((Math.asin(-sy / Math.hypot(sx, sy, sz)) - x[0]) / dx), j = Math.round((Math.atan(sz / sx) - y[0]) / dy);
      return i >= 0 && i < x.length && j >= 0 && j < y.length ? data[j * x.length + i] : NaN;
    }, kind, String(attr(f.get(name), "units") || ""));
  } finally { f.close(); }
}
async function renderGlm(item) {
  const features = [];
  for (const path of item.paths) {
    const f = await openNc(path);
    try {
      const lat = decoded(f.get("flash_lat")), lon = decoded(f.get("flash_lon")), b = manifest.bounds;
      lat.forEach((la, i) => { if (la >= b.south && la <= b.north && lon[i] >= b.west && lon[i] <= b.east) features.push({type:"Feature", properties:{}, geometry:{type:"Point", coordinates:[lon[i], la]}}); });
    } finally { f.close(); }
  }
  drawGeoJSON({type:"FeatureCollection", features});
}
async function renderTerrain() {
  const meta = JSON.parse(await zip.file("terrain/elevation_meta.json").async("string"));
  const u8 = await bytes("terrain/elevation_float32.bin"), a = new Float32Array(u8.slice().buffer), b = meta.bounds;
  const merc = lat => Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2));
  drawField((lon, lat) => {
    const j = Math.floor((lon - b.west) / (b.east - b.west) * meta.width), i = Math.floor((merc(b.north) - merc(lat)) / (merc(b.north) - merc(b.south)) * meta.height);
    return i >= 0 && i < meta.height && j >= 0 && j < meta.width ? a[i * meta.width + j] : NaN;
  }, "gen", "m");
}

/* ---------- dropdown ---------- */
async function buildItems() {
  items = [];
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir);
  const add = (group, label, render, extra) => items.push({group, label, render, ...extra});
  const stationsFile = zip.file("radar/stations.json");
  const stations = stationsFile ? JSON.parse(await stationsFile.async("string")) : [];
  const l3 = {N0B:"REF", N0G:"VEL", N0S:"STORM REL VEL", NCR:"COMPOSITE REF", NET:"ECHO TOPS", DVL:"VIL", NST:"STORM TRACKS", NHI:"HAIL INDEX", NTV:"TVS"};
  const glm = [];
  for (const path of names) {
    let m;
    if ((m = path.match(/^radar\/level3\/([^/]+)\/([^/]+)$/))) {
      const codeMatch = m[2].match(/(?:^|_)(N0B|N0G|N0S|N0C|N0H|N0X|NCR|NET|DVL|NST|NHI|NTV)(?:_|\.)/i);
      const code = codeMatch ? codeMatch[1].toUpperCase() : (m[2].match(/_([A-Z0-9]{3})_/) || [])[1] || "L3";
      add("Radar (Level 3)", m[1] + " - " + (l3[code] || code) + (/NST|NHI|NTV/.test(code) ? " (not drawable)" : ""), renderL3, {path});
    } else if ((m = path.match(/^radar\/level2\/([^/]+)\//))) {
      const station = stations.find(s => s.id === m[1]);
      if (station) for (const [mo, label] of [["REF","REF"],["VEL","VEL"],["SW ","SPECTRUM WIDTH"],["ZDR","ZDR"],["RHO","CC"],["PHI","PHI"]]) add("Radar (Level 2)", m[1] + " - " + label + " (L2)", renderL2, {path, station, moment:mo});
    } else if (/^mrms\/.*grib2\.gz$/.test(path)) add("MRMS", "MRMS - COMPOSITE REF", renderGrib, {path, index:0, field:"MRMS"});
    else if ((m = path.match(/^models\/(\w+)\/.*_(\w+)\.grib2$/))) {
      const fieldsFile = zip.file(path + ".fields.txt");
      if (!fieldsFile) {
        add(m[1].toUpperCase() + " model", m[1].toUpperCase() + " - " + m[2] + " (field index missing)", async () => showText("The GRIB2 file exists, but its companion field index is missing: " + path + ".fields.txt"));
        continue;
      }
      const fieldsText = (await fieldsFile.async("string")).trim();
      if (!fieldsText) {
        add(m[1].toUpperCase() + " model", m[1].toUpperCase() + " - " + m[2] + " (empty field index)", async () => showText("The companion field index is empty for: " + path));
        continue;
      }
      const list = fieldsText.split("\n");
      list.forEach((d, index) => add(m[1].toUpperCase() + " model", m[1].toUpperCase() + " - " + d.split(":").slice(0, 2).join(" ") + " (" + m[2] + ")", renderGrib, {path, index, field:d}));
    } else if ((m = path.match(/^satellite\/(GOES-\w+)_(\w+)\.png$/))) {
      add("Satellite images", m[1].replace("-", " ").toUpperCase() + " - " + m[2].toUpperCase(), async () => showImage(URL.createObjectURL(await zip.file(path).async("blob"))), {path});
    } else if ((m = path.match(/^satellite\/netcdf\/([^/]+)\/(.*)$/))) {
      if (m[1].startsWith("GLM")) { glm.push(path); continue; }
      const sat = /_G19_/.test(m[2]) ? "GOES EAST" : "GOES WEST", ch = (m[2].match(/-M\dC(\d\d)_/) || [])[1];
      add("Satellite NetCDF", sat + " - " + m[1].replace(/^ABI-/, "") + (ch ? " C" + ch : ""), renderNc, {path});
    } else if (path === "radar/composite_reflectivity_cropped.png") add("Radar mosaic", "NATIONAL MOSAIC - COMPOSITE REF", async () => showImage(URL.createObjectURL(await zip.file(path).async("blob"))), {path});
    else if (path === "terrain/elevation_float32.bin") add("Terrain", "TERRAIN - ELEVATION", renderTerrain, {path});
    else if (path.endsWith(".geojson")) add(path.startsWith("spc") ? "SPC outlooks" : "Warnings", path.split("/").pop().replace(".geojson", "").toUpperCase(), async () => drawGeoJSON(JSON.parse(await zip.file(path).async("string"))), {path});
    else if (/^(spc|warnings|atmosphere|surface_analysis)\/.*\.(txt|json)$/.test(path)) add("Text and data", path, async () => showText(await zip.file(path).async("string")), {path});
    else {
      const lower = path.toLowerCase();
      if (/\.(png|jpg|jpeg|webp|gif)$/.test(lower)) add("Other images", path, async () => showImage(URL.createObjectURL(await zip.file(path).async("blob"))), {path});
      else if (/\.(txt|json|xml|csv|md|log)$/.test(lower)) add("Other archive data", path, async () => showText(await zip.file(path).async("string")), {path});
      else add("Other archive files", path, async () => showText("File is present in the ZIP but has no dedicated map decoder yet.\n\nPath: " + path), {path});
    }
  }
  if (glm.length) add("Satellite NetCDF", "GOES - LIGHTNING FLASHES (GLM)", renderGlm, {paths:glm});
  items.sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  const sel = el("vsel"); sel.innerHTML = "";
  note("ZIP indexed: " + names.length + " files found; " + items.length + " selectable entries built.");
  let group, og;
  items.forEach((it, i) => {
    if (it.group !== group) { group = it.group; og = document.createElement("optgroup"); og.label = group; sel.appendChild(og); }
    og.appendChild(new Option(it.label, i));
  });
}

async function render() {
  const item = items[el("vsel").value], mine = ++token;
  if (!item) return;
  el("vtext").style.display = "none";
  if (item.render !== renderNc) el("vvar").style.display = "none";
  clearLayers(); note("Decoding " + item.label + "...");
  await new Promise(r => setTimeout(r, 30));
  if (mine !== token) return;
  try { note(""); await item.render(item); }
  catch (e) { clearLayers(); note("Could not show this product: " + e.message); }
}

function setOpen(open) {
  document.body.classList.toggle("split", open);
  map.resize(); updateDims();
  if (map2) map2.resize();
}

let mapReadyPromise = null;
async function ensureMapReady() {
  if (!map2) {
    map2 = new maplibregl.Map({container:"map2", style:"https://api.maptiler.com/maps/dataviz-dark/style.json?key=" + MT_KEY, center:[-97.5,38.5], zoom:4, dragRotate:false});
    mapReadyPromise = new Promise((resolve, reject) => {
      const onLoad = () => { map2.off("error", onError); resolve(); };
      const onError = e => {
        if (!map2.isStyleLoaded() && e && e.error) {
          map2.off("load", onLoad);
          reject(e.error);
        }
      };
      map2.once("load", onLoad);
      map2.on("error", onError);
    }).catch(error => {
      try { map2.remove(); } catch (e) {}
      map2 = null; mapReadyPromise = null;
      throw new Error("Map style failed to load: " + error.message);
    });
  }
  if (mapReadyPromise) await mapReadyPromise;
  if (!map2.isStyleLoaded()) {
    await new Promise(resolve => {
      const check = () => {
        if (map2 && map2.isStyleLoaded()) {
          map2.off("style.load", check);
          map2.off("load", check);
          resolve();
        }
      };
      map2.on("style.load", check);
      map2.on("load", check);
      check();
    });
  }
}
async function load(source) {
  zip = source;
  const manifestFile = zip.file("manifest.json");
  if (!manifestFile) throw new Error("This ZIP has no manifest.json; it is not an Atmosphere Snapshot archive.");
  manifest = JSON.parse(await manifestFile.async("string"));
  // Older historical archives store center + radius_km instead of bounds.
  if (!manifest.bounds && manifest.map_bounds) manifest.bounds = manifest.map_bounds;
  if (!manifest.bounds && manifest.center && Number.isFinite(Number(manifest.center.lat)) &&
      Number.isFinite(Number(manifest.center.lon)) && Number.isFinite(Number(manifest.radius_km))) {
    const lat = Number(manifest.center.lat), lon = Number(manifest.center.lon);
    const angular = Number(manifest.radius_km) / 6371.0088;
    const latDelta = angular * R2D;
    const lonRatio = Math.sin(angular) / Math.cos(lat * D2R);
    const lonDelta = Math.asin(Math.max(-1, Math.min(1, lonRatio))) * R2D;
    manifest.bounds = {
      north: Math.min(85.051129, lat + latDelta),
      south: Math.max(-85.051129, lat - latDelta),
      east: lon + lonDelta,
      west: lon - lonDelta
    };
  }
  const b = manifest.bounds;
  if (!b || ![b.north, b.south, b.east, b.west].every(v => Number.isFinite(Number(v))) ||
      Number(b.north) <= Number(b.south) || Number(b.east) <= Number(b.west)) {
    throw new Error("manifest.json is missing valid map bounds (or center/radius_km).");
  }
  manifest.bounds = {north:Number(b.north), south:Number(b.south), east:Number(b.east), west:Number(b.west)};
  setOpen(true);
  await ensureMapReady();
  map2.resize();
  const bounds = manifest.bounds;
  map2.fitBounds([[bounds.west, bounds.south], [bounds.east, bounds.north]], {padding:20, duration:0});
  await buildItems();
  if (!items.length) {
    note("ZIP opened, but no supported display products were found. Check manifest.json and the archive file list.");
    return;
  }
  await render();
}

for (const kind of ["ref", "vel"]) el("pal-" + kind).onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const text = await f.text(); pals[kind] = parsePal(text);
    try { localStorage.setItem("pal-" + kind, text); } catch (err) {}
    await render();
  } catch (err) { note("Color table: " + err.message); }
  e.target.value = "";
};
el("palreset").onclick = () => {
  for (const kind of ["ref", "vel"]) { delete pals[kind]; try { localStorage.removeItem("pal-" + kind); } catch (err) {} }
  render();
};
el("vsel").onchange = render;
el("vvar").onchange = render;
el("vclose").onclick = () => setOpen(false);
el("openzip").onchange = async e => {
  const f = e.target.files[0];
  if (f) try { note("Opening ZIP and waiting for map style..."); await load(await JSZip.loadAsync(f)); }
  catch (err) { note("ZIP viewer error: " + err.message); log("Could not open zip: " + err.message); }
  finally { e.target.value = ""; }
};
window.Viewer = {load};
})();
