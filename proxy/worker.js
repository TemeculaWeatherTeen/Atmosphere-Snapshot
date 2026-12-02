// CORS proxy for Atmosphere Snapshot (Cloudflare Worker).
// Usage: https://<worker>.workers.dev/?url=<encoded https URL>
const SITE = "https://temeculaweatherteen.github.io";
const HOSTS = new Set([
  "noaa-mrms-pds.s3.amazonaws.com",
  "noaa-goes18.s3.amazonaws.com",
  "noaa-goes19.s3.amazonaws.com",
  "noaa-hrrr-bdp-pds.s3.amazonaws.com",
  "noaa-rrfs-ops-pds.s3.amazonaws.com",
  "unidata-nexrad-level2.s3.amazonaws.com",
  "unidata-nexrad-level3.s3.amazonaws.com",
  "api.weather.gov",
  "www.spc.noaa.gov",
  "mesonet.agron.iastate.edu",
  "gibs.earthdata.nasa.gov",
  "api.open-meteo.com",
]);
const cors = { "Access-Control-Allow-Origin": SITE, "Vary": "Origin" };
const deny = (status, msg) => new Response(msg, { status, headers: cors });

export default {
  async fetch(request) {
    if (request.headers.get("Origin") !== SITE) return deny(403, "origin not allowed");
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "Range" } });
    if (request.method !== "GET") return deny(405, "GET only");
    let target;
    try { target = new URL(new URL(request.url).searchParams.get("url")); }
    catch { return deny(400, "missing or bad url"); }
    if (target.protocol !== "https:" || !HOSTS.has(target.hostname)) return deny(403, "host not allowed");
    const range = request.headers.get("Range");
    const upstream = await fetch(target, {
      headers: {
        ...(range && { "Range": range }),
        "User-Agent": "AtmosphereSnapshot (" + SITE + ")",
        "Accept": request.headers.get("Accept") || "*/*",
      },
    });
    const headers = new Headers(cors);
    const type = upstream.headers.get("Content-Type");
    if (type) headers.set("Content-Type", type);
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
