const fs = require('fs');
const path = require('path');
const { httpsGet, plainReason: reasonFor, fail } = require('./fetch');
const grib = require('./grib2');
const { pack } = require('./windpack');
// client level name -> grib-filter lev_ parameter
const LEVEL_PARAM = {
  surface: '10_m_above_ground',
  '925hPa': '925_mb',
  '850hPa': '850_mb',
  '700hPa': '700_mb',
  '500hPa': '500_mb',
  '300hPa': '300_mb',
  '250hPa': '250_mb',
};
const LEVELS = Object.keys(LEVEL_PARAM);
const DEG = Number(process.env.RGMETEO_RES || 1);          // output grid resolution, degrees
const DEFAULT_HOURS = Number(process.env.RGMETEO_HOURS || 24);
const MAX_HOURS = 48;                                       // expand cap (all these fhours are reliably posted)
// A test override: explicit forecast-hour list.
const FHOURS_ENV = process.env.RGMETEO_FHOURS
  ? process.env.RGMETEO_FHOURS.split(',').map(s => parseInt(s, 10)).filter(n => !isNaN(n))
  : null;
function clampHours(hours) {
  const h = Number(hours);
  return Math.max(6, Math.min(MAX_HOURS, Math.round(Number.isFinite(h) ? h : DEFAULT_HOURS)));
}
// forecast-hour set for a requested span: hourly near-term, coarsening as the window grows
// (like weather apps — dense hourly ticks now, expandable further out).
function fhoursFor(hours) {
  hours = clampHours(hours);
  const step = hours <= 12 ? 1 : hours <= 24 ? 3 : 6;
  const out = [];
  for (let h = 0; h <= hours; h += step) out.push(h);
  return out;
}
const DATA_DIR = path.join(__dirname, '..', 'data');
const NOMADS_HOST = 'nomads.ncep.noaa.gov';
const nomads = (res) => `https://${NOMADS_HOST}/cgi-bin/filter_gfs_${res}.pl`;
// NOAA posts a one-degree copy every 3 hours, a sixteenth of the weight. The hours between only come at a quarter degree.
const resFor = (fhour) => (fhour % 3 === 0 && DEG >= 1 ? '1p00' : '0p25');
// What went wrong, as a sentence for the page (the GFS-only cases; the rest is lib/fetch.js).
function plainReason(e) {
  if (e && e.code === 'RG_NOTGRIB') return "NOAA answered, and what it sent wasn't a weather file.";
  if (e && e.code === 'RG_NOCYCLE') return `NOAA has no finished GFS run from the last two days (last answer: ${e.http}).`;
  return reasonFor(e, 'NOAA');
}
const isGrib = (r) => r.code === 200 && r.buf.slice(0, 4).toString() === 'GRIB';
const pad = (n, w = 2) => String(n).padStart(w, '0');
const fh3 = (n) => pad(n, 3);
function filterUrl({ cycleDate, cycleHour, fhour, vars, levs }) {
  const res = resFor(fhour), file = `gfs.t${pad(cycleHour)}z.pgrb2.${res}.f${fh3(fhour)}`;
  const dir = `%2Fgfs.${cycleDate}%2F${pad(cycleHour)}%2Fatmos`;
  const v = vars.map((x) => `var_${x}=on`).join('&');
  const lv = levs.map((l) => `lev_${l}=on`).join('&');
  return `${nomads(res)}?file=${file}&${v}&${lv}&leftlon=0&rightlon=360&toplat=90&bottomlat=-90&subregion=&dir=${dir}`;
}
// Find the most recent GFS cycle whose furthest needed forecast hour is already posted.
// 403/404 mean "that run isn't up yet", so keep looking older. A dead connection stops the
// search at once, because seven more tries would only make the page wait.
async function latestCycle() {
  const need = MAX_HOURS;   // require the whole expandable window to exist, so expand never 404s
  const now = new Date();
  let last = null;
  for (let back = 0; back < 8; back++) {                    // scan ~2 days of 6-hourly cycles
    const t = new Date(now.getTime() - back * 6 * 3600 * 1000);
    const cycleHour = Math.floor(t.getUTCHours() / 6) * 6;
    const cycleDate = `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`;
    const url = filterUrl({ cycleDate, cycleHour, fhour: need, vars: ['UGRD'], levs: ['10_m_above_ground'] });
    const r = await httpsGet(url);
    if (isGrib(r)) return { cycleDate, cycleHour };
    last = r.code;
    if (r.code !== 403 && r.code !== 404) throw Object.assign(fail(r.code === 200 ? 'RG_NOTGRIB' : 'RG_HTTP', 'cycle check'), { http: r.code });
  }
  throw Object.assign(fail('RG_NOCYCLE', 'no cycle'), { http: last });
}
// Downsample + reorient one decoded GRIB message to the client grid (la1=90, N→S, 0→360).
function regrid(msg, offset = 0, scale = 1) {   // e.g. temp K->°C: offset -273.15; pressure Pa->hPa: scale 0.01
  const g = msg.header, src = msg.values;
  const outNx = Math.round(360 / DEG), outNy = Math.round(180 / DEG) + 1;
  const out = new Array(outNx * outNy);
  for (let r = 0; r < outNy; r++) {
    const lat = 90 - r * DEG;
    let js = Math.round((lat - g.la1) / g.dy);              // GFS rows run south->north
    if (js < 0) js = 0; else if (js >= g.ny) js = g.ny - 1;
    for (let i = 0; i < outNx; i++) {
      const lon = i * DEG;
      let is = Math.round((lon - g.lo1) / g.dx);            // GFS cols run west->east, 0..360
      is = ((is % g.nx) + g.nx) % g.nx;
      out[r * outNx + i] = Math.round((src[js * g.nx + is] * scale + offset) * 10) / 10;  // round to 0.1; shrinks JSON
    }
  }
  return { data: out, nx: outNx, ny: outNy };
}
function outHeader() {
  return { nx: Math.round(360 / DEG), ny: Math.round(180 / DEG) + 1, lo1: 0, la1: 90, dx: DEG, dy: DEG };
}
// One forecast-hour frame: wind (UGRD/VGRD) + temperature (TMP) + humidity (RH) at the
// level, plus mean-sea-level pressure (PRMSL). Surface uses 10 m wind / 2 m temp+RH; a
// pressure level uses wind/temp/RH at that isobaric level. One HTTP request, messages
// picked by GRIB parameter. TMP K->°C, PRMSL Pa->hPa.
async function fetchFrame(cycle, level, fhour) {
  const isSurface = level === 'surface';
  // Surface frame also carries CAPE (surface-based, J/kg) for the instability overlay; each
  // upper level carries its geopotential HEIGHT (gpm) for height contours (ridges/troughs).
  const levs = isSurface
    ? ['10_m_above_ground', '2_m_above_ground', 'mean_sea_level', 'surface']
    : [LEVEL_PARAM[level], 'mean_sea_level'];
  const vars = isSurface
    ? ['UGRD', 'VGRD', 'TMP', 'RH', 'PRMSL', 'CAPE', ...(fhour === 0 ? ['HGT'] : [])]   // HGT at the surface = how high the ground is
    : ['UGRD', 'VGRD', 'TMP', 'RH', 'PRMSL', 'HGT'];
  const url = filterUrl({ cycleDate: cycle.cycleDate, cycleHour: cycle.cycleHour, fhour, vars, levs });
  const r = await httpsGet(url);
  if (r.code !== 200) throw Object.assign(fail('RG_HTTP', `hour ${fhour}`), { http: r.code });
  if (!isGrib(r)) throw fail('RG_NOTGRIB', `hour ${fhour}`);
  const msgs = grib.decodeAll(r.buf);
  const pick = (cat, num) => msgs.find((m) => m.header.paramCategory === cat && m.header.paramNumber === num);
  const um = pick(2, 2), vm = pick(2, 3), tm = pick(0, 0), rm = pick(1, 1), pm = pick(3, 1);
  if (!um || !vm) throw fail('RG_PLAIN', `NOAA's file for hour ${fhour} came without wind in it.`);
  const frame = { u: regrid(um).data, v: regrid(vm).data };
  if (tm) frame.t = regrid(tm, -273.15).data;        // °C
  if (rm) frame.rh = regrid(rm).data;                // %
  if (pm) frame.mslp = regrid(pm, 0, 0.01).data;     // hPa
  if (isSurface && fhour === 0) {
    const em = msgs.find((m) => m.header.paramCategory === 3 && m.header.paramNumber === 5 && m.header.surfType1 === 1);
    if (em) frame.elev = regrid(em).data;                                                   // the ground, m above sea level
  }
  if (isSurface) { const cm = pick(7, 6); if (cm) frame.cape = regrid(cm).data; }        // CAPE J/kg (cat 7, num 6)
  else { const hm = pick(3, 5); if (hm) frame.hgt = regrid(hm).data; }                    // geopotential height gpm (cat 3, num 5)
  return frame;
}
// The whole column of air at one forecast hour: wind, temperature and height at every level below,
// plus the 10 m wind and 2 m temperature, in one request. Keys are 'u:850', 't:850', 'h:850' (m), 'u:sfc'...
const COLUMN = [925, 850, 700, 500, 400, 300, 250, 200];
const COLUMN_HOURS = []; for (let h = 0; h <= MAX_HOURS; h += 3) COLUMN_HOURS.push(h);
async function fetchColumn(cycle, fhour) {
  const r = await httpsGet(filterUrl({ cycleDate: cycle.cycleDate, cycleHour: cycle.cycleHour, fhour, vars: ['UGRD', 'VGRD', 'TMP', 'HGT'], levs: ['10_m_above_ground', '2_m_above_ground', ...(fhour === 0 ? ['surface'] : []), ...COLUMN.map((p) => p + '_mb')] }));
  if (r.code !== 200) throw Object.assign(fail('RG_HTTP', `column hour ${fhour}`), { http: r.code });
  if (!isGrib(r)) throw fail('RG_NOTGRIB', `column hour ${fhour}`);
  const msgs = grib.decodeAll(r.buf), out = {};
  const pick = (cat, num, type, val) => msgs.find((m) => m.header.paramCategory === cat && m.header.paramNumber === num && m.header.surfType1 === type && (val === undefined || m.header.surfVal1 === val));
  const put = (key, m, off) => { if (!m) throw fail('RG_PLAIN', `NOAA's column for hour ${fhour} came without ${key}.`); out[key] = regrid(m, off).data; };
  put('u:sfc', pick(2, 2, 103, 10)); put('v:sfc', pick(2, 3, 103, 10)); put('t:sfc', pick(0, 0, 103, 2), -273.15);
  for (const p of COLUMN) { put('u:' + p, pick(2, 2, 100, p * 100)); put('v:' + p, pick(2, 3, 100, p * 100)); put('t:' + p, pick(0, 0, 100, p * 100), -273.15); put('h:' + p, pick(3, 5, 100, p * 100)); }
  if (fhour === 0) { const e = pick(3, 5, 1); if (e) out['e:sfc'] = regrid(e).data; }
  return out;
}
async function fetchColumnTwice(cycle, fhour) {
  try { return await fetchColumn(cycle, fhour); }
  catch (_) { return fetchColumn(cycle, fhour); }
}
// The sounding at one forecast hour, for the Skew-T: temperature and humidity at 19 levels, and the
// ground's own pressure, temperature and dew point. Keys 't:850', 'r:850', 'p:sfc' (mb), 't:sfc', 'd:sfc'.
const SOUND = [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150];
async function fetchSounding(cycle, fhour) {
  const r = await httpsGet(filterUrl({ cycleDate: cycle.cycleDate, cycleHour: cycle.cycleHour, fhour, vars: ['TMP', 'RH', 'DPT', 'PRES'], levs: ['2_m_above_ground', 'surface', ...SOUND.map((p) => p + '_mb')] }));
  if (r.code !== 200) throw Object.assign(fail('RG_HTTP', `sounding hour ${fhour}`), { http: r.code });
  if (!isGrib(r)) throw fail('RG_NOTGRIB', `sounding hour ${fhour}`);
  const msgs = grib.decodeAll(r.buf), out = {};
  const put = (key, cat, num, type, val, off, scale) => {
    const m = msgs.find((x) => x.header.paramCategory === cat && x.header.paramNumber === num && x.header.surfType1 === type && (val === undefined || x.header.surfVal1 === val));
    if (!m) throw fail('RG_PLAIN', `NOAA's sounding for hour ${fhour} came without ${key}.`);
    out[key] = regrid(m, off, scale).data;
  };
  put('p:sfc', 3, 0, 1, undefined, 0, 0.01); put('t:sfc', 0, 0, 103, 2, -273.15); put('d:sfc', 0, 6, 103, 2, -273.15);
  for (const p of SOUND) { put('t:' + p, 0, 0, 100, p * 100, -273.15); put('r:' + p, 1, 1, 100, p * 100); }
  return out;
}
async function fetchSoundingTwice(cycle, fhour) {
  try { return await fetchSounding(cycle, fhour); }
  catch (_) { return fetchSounding(cycle, fhour); }
}
// For the local server: one hour's column of the run the page is on, packed small. Kept in memory for that run only.
const columns = new Map();
async function getColumn(run, fhour, kind = 'column') {
  if (!COLUMN_HOURS.includes(fhour)) return null;
  try {
    const c = await currentCycle(), now = c.cycleDate + pad(c.cycleHour);
    if (run !== now) return null;
    const key = `${now}:${kind}:${fhour}`;
    if (!columns.has(key)) {
      for (const k of columns.keys()) if (!k.startsWith(now)) columns.delete(k);
      const p = (kind === 'sounding' ? fetchSoundingTwice : fetchColumnTwice)(c, fhour).then((fr) => pack(fr, outHeader()));
      p.catch(() => columns.delete(key));
      columns.set(key, p);
    }
    return await columns.get(key);
  } catch (e) {
    const miss = { source: 'GFS', host: NOMADS_HOST, level: 'column', reason: plainReason(e), at: new Date().toISOString() };
    console.error(`rgmeteo: GFS column isn't fetching. ${miss.reason}`);
    throw Object.assign(new Error(miss.reason), { miss });
  }
}
// One dropped connection out of nine shouldn't lose the whole level: a second try, right away.
async function fetchFrameTwice(cycle, level, fhour) {
  try { return await fetchFrame(cycle, level, fhour); }
  catch (_) { return fetchFrame(cycle, level, fhour); }
}
// Fetch all frames for a level+cycle over the given forecast hours (in parallel — polite
// but fast; NOMADS handles a handful of concurrent subset requests fine).
async function fetchLevel(cycle, level, fhours) {
  const frames = await Promise.all(fhours.map((fh) => fetchFrameTwice(cycle, level, fh)));
  return {
    header: outHeader(),
    level,
    source: 'gfs',
    cycle: `${cycle.cycleDate}${pad(cycle.cycleHour)}z`,
    cycleISO: `${cycle.cycleDate.slice(0, 4)}-${cycle.cycleDate.slice(4, 6)}-${cycle.cycleDate.slice(6, 8)}T${pad(cycle.cycleHour)}:00:00Z`,
    fhours,
    frames,
  };
}
// ---- disk cache (per cycle+level+res+range), so restarts are instant and NOMADS stays happy ----
function cachePath(cycle, level, tag) {
  return path.join(DATA_DIR, `gfs_${cycle.cycleDate}${pad(cycle.cycleHour)}z_${level}_${DEG}deg_${tag}.json`);
}
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}
function writeCache(cycle, level, tag, field) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(cachePath(cycle, level, tag), JSON.stringify(field)); }
  catch (e) { console.error(`rgmeteo: couldn't save ${level} ${tag} to disk: ${e.message}`); }
}
// The newest saved run for a level whose forecast hours still reach right now. An older file
// is all past tense, so it doesn't count. Same run: prefer the range asked for, then the longest.
function savedRun(level, tag) {
  let names;
  try { names = fs.readdirSync(DATA_DIR); } catch (_) { return null; }
  const found = [];
  for (const name of names) {
    const m = /^gfs_(\d{4})(\d{2})(\d{2})(\d{2})z_(.+)_([\d.]+)deg_h(\d+)\.json$/.exec(name);
    if (!m || m[5] !== level || Number(m[6]) !== DEG) continue;
    const t0 = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]), hours = +m[7];
    if (Date.now() > t0 + hours * 3600e3) continue;
    found.push({ name, t0, hours, match: `h${hours}` === tag });
  }
  found.sort((a, b) => b.t0 - a.t0 || (b.match - a.match) || b.hours - a.hours);
  for (const f of found) {
    const field = readJson(path.join(DATA_DIR, f.name));
    if (field && field.source === 'gfs' && field.frames && field.frames.length) return field;
  }
  return null;
}
let cycleCache = null, cycleCachedAt = 0, cycleAsk = null;
async function currentCycle() {
  if (cycleCache && Date.now() - cycleCachedAt < 30 * 60 * 1000) return cycleCache;
  if (!cycleAsk) {                                          // everyone asking at once shares one check
    cycleAsk = latestCycle()
      .then((c) => {
        if (!cycleCache || cycleCache.cycleDate !== c.cycleDate || cycleCache.cycleHour !== c.cycleHour) memo.clear();
        cycleCache = c; cycleCachedAt = Date.now();
        return c;
      })
      .finally(() => { cycleAsk = null; });
  }
  return cycleAsk;
}
const memo = new Map();                                     // cycle:level:range -> field
const asking = new Map();                                   // same key -> the fetch already under way
const state = { lastOk: null, lastMiss: null };             // for /api/health
async function getField(level, hours = DEFAULT_HOURS) {
  if (!LEVELS.includes(level)) level = 'surface';
  const h = clampHours(hours);
  const fhours = FHOURS_ENV || fhoursFor(h);
  const tag = FHOURS_ENV ? 'env' : 'h' + h;
  try {
    const cycle = await currentCycle();
    const key = `${cycle.cycleDate}${cycle.cycleHour}:${level}:${tag}`;
    if (memo.has(key)) return memo.get(key);
    if (!asking.has(key)) {
      asking.set(key, (async () => {
        let field = readJson(cachePath(cycle, level, tag));
        if (!field) { field = await fetchLevel(cycle, level, fhours); writeCache(cycle, level, tag, field); }
        memo.set(key, field);
        state.lastOk = new Date().toISOString();
        return field;
      })().finally(() => asking.delete(key)));
    }
    return await asking.get(key);
  } catch (e) {
    const miss = { source: 'GFS', host: NOMADS_HOST, level, reason: plainReason(e), at: new Date().toISOString() };
    state.lastMiss = miss;
    const saved = savedRun(level, tag);
    console.error(`rgmeteo: GFS ${level} isn't fetching. ${miss.reason} ${saved ? 'Using the saved ' + saved.cycle + ' run.' : 'No saved run reaches now.'}`);
    if (saved) return Object.assign({}, saved, { notFetching: miss });
    throw Object.assign(new Error(`GFS ${level} isn't fetching. ${miss.reason}`), { miss });
  }
}
module.exports = { getField, LEVELS, state, getColumn, latestCycle, fetchFrameTwice, fetchColumnTwice, fetchSoundingTwice, fhoursFor, outHeader, COLUMN_HOURS };   // the last seven are for the GitHub wind builder
