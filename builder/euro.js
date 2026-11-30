/* rgmeteo — the euro (ECMWF's IFS), from ECMWF's own open data server: no key, no account, CC BY 4.0.
 *
 * One file there is a whole forecast hour (about 100 MB), and its index says where each field sits,
 * so only the pieces that get drawn are asked for. Each comes at a quarter degree and is thinned to
 * the same grid GFS is drawn on. Nothing here is ever mixed with GFS.
 *
 * Real data or an error in plain words, same as lib/gfs.js. */
const { httpsGet, plainReason: reasonFor, fail } = require('./fetch');
const grib = require('./grib2');
const { pack } = require('./windpack');
const { LEVELS, outHeader } = require('./gfs');
const HOST = 'data.ecmwf.int', STEP = 3, NEED = 144;        // hours come every 3; a run counts once hour 144 is up
const HOURS = []; for (let h = 0; h <= NEED; h += STEP) HOURS.push(h);
const pad = (n, w = 2) => String(n).padStart(w, '0');
const runName = (c) => c.date + pad(c.hour);
const cycleISO = (c) => `${c.date.slice(0, 4)}-${c.date.slice(4, 6)}-${c.date.slice(6, 8)}T${pad(c.hour)}:00:00Z`;
const fileBase = (c, h) => `https://${HOST}/forecasts/${c.date}/${pad(c.hour)}z/ifs/0p25/oper/${runName(c)}0000-${h}h-oper-fc`;
function plainReason(e) {
  if (e && e.code === 'RG_NOCYCLE') return 'ECMWF has no finished euro run from the last two days.';
  return reasonFor(e, 'ECMWF');
}
// What each level is made of: our name, ECMWF's name, GRIB category and number, then scale and offset.
const SURFACE = [['u', '10u', 2, 2], ['v', '10v', 2, 3], ['t', '2t', 0, 0, 1, -273.15], ['mslp', 'msl', 3, null, 0.01]];
const UPPER = [['u', 'u', 2, 2], ['v', 'v', 2, 3], ['t', 't', 0, 0, 1, -273.15], ['hgt', 'gh', 3, 5]];
// The newest run that has hour 144 up. 404 means not yet, so it looks one run older.
async function latestRun() {
  for (let back = 0; back < 8; back++) {
    const t = new Date(Date.now() - back * 6 * 3600e3);
    const c = { date: `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`, hour: Math.floor(t.getUTCHours() / 6) * 6 };
    const r = await httpsGet(fileBase(c, NEED) + '.index');
    if (r.code === 200) return c;
    if (r.code !== 404 && r.code !== 403) throw fail('RG_HTTP', 'run check', { http: r.code });
  }
  throw fail('RG_NOCYCLE', 'no run');
}
const indexes = new Map();                                  // run:hour -> the list of what's where in that hour's file
function indexOf(c, h) {
  const key = `${runName(c)}:${h}`;
  if (!indexes.has(key)) {
    for (const k of indexes.keys()) if (!k.startsWith(runName(c))) indexes.delete(k);
    const p = (async () => {
      const r = await httpsGet(fileBase(c, h) + '.index');
      if (r.code !== 200) throw fail('RG_HTTP', `hour ${h}`, { http: r.code });
      try { return r.buf.toString('utf8').trim().split('\n').map((l) => JSON.parse(l)); }
      catch (_) { throw fail('RG_UNREADABLE', `the list for hour ${h}`); }
    })();
    p.catch(() => indexes.delete(key));
    indexes.set(key, p);
  }
  return indexes.get(key);
}
// One field of one hour, thinned to the drawing grid.
async function fetchField(c, h, level, [key, name, cat, num, scale = 1, off = 0]) {
  const surface = level === 'surface', mb = surface ? null : level.replace('hPa', '');
  const e = (await indexOf(c, h)).find((x) => x.param === name && (surface ? x.levtype === 'sfc' : x.levtype === 'pl' && String(x.levelist) === mb));
  if (!e) throw fail('RG_PLAIN', `ECMWF's hour ${h} came without ${name} at ${level}.`);
  const r = await httpsGet(fileBase(c, h) + '.grib2', { headers: { Range: `bytes=${e._offset}-${e._offset + e._length - 1}` } });
  if (r.code !== 206) throw fail('RG_HTTP', `hour ${h}`, { http: r.code });
  if (r.buf.length !== e._length) throw fail('ECONNRESET', 'cut off');
  let m;
  try { m = grib.decodeMessage(r.buf, 0); } catch (x) { throw fail('RG_UNREADABLE', x.message); }
  const g = m.header;
  if (g.paramCategory !== cat || (num !== null && g.paramNumber !== num) || (!surface && g.surfVal1 !== Number(mb) * 100)) throw fail('RG_PLAIN', `ECMWF's hour ${h} had something else where ${name} at ${level} should be.`);
  const o = outHeader(), out = new Float32Array(o.nx * o.ny), up = g.scanMode & 64 ? 1 : -1;   // 64 = rows run south to north
  if (g.nx * g.ny !== m.values.length || Math.round(g.nx * g.dx) !== 360) throw fail('RG_UNREADABLE', 'a grid that isn\'t the whole world');
  for (let y = 0; y < o.ny; y++) {
    const j = Math.max(0, Math.min(g.ny - 1, Math.round((o.la1 - y * o.dy - g.la1) / g.dy * up)));
    for (let x = 0; x < o.nx; x++) {
      const i = ((Math.round((x * o.dx - g.lo1) / g.dx) % g.nx) + g.nx) % g.nx;
      out[y * o.nx + x] = m.values[j * g.nx + i] * scale + off;
    }
  }
  return [key, out];
}
async function fetchFrame(c, level, h) {
  const twice = async (f) => { try { return await fetchField(c, h, level, f); } catch (_) { return fetchField(c, h, level, f); } };
  return Object.fromEntries(await Promise.all((level === 'surface' ? SURFACE : UPPER).map(twice)));
}
/* ---- for the local server: the newest run, and one packed hour of one level, kept in memory ---- */
let run = null, runAt = 0, runAsk = null;
async function currentRun() {
  if (run && Date.now() - runAt < 30 * 60e3) return run;
  if (!runAsk) runAsk = latestRun().then((c) => { run = c; runAt = Date.now(); return c; }).finally(() => { runAsk = null; });
  return runAsk;
}
function missed(e, level) {
  const miss = { source: 'the euro', host: HOST, level, reason: plainReason(e), at: new Date().toISOString() };
  console.error(`rgmeteo: the euro isn't fetching. ${miss.reason}`);
  return Object.assign(new Error(miss.reason), { miss });
}
async function list() {
  try { const c = await currentRun(); return { run: runName(c), cycleISO: cycleISO(c), header: outHeader(), levels: LEVELS, hours: HOURS }; }
  catch (e) { throw missed(e, 'list'); }
}
const packs = new Map();
async function getFrame(name, level, h) {
  if (!LEVELS.includes(level) || !HOURS.includes(h)) return null;
  try {
    const c = await currentRun();
    if (name !== runName(c)) return null;
    const key = `${name}:${level}:${h}`;
    if (!packs.has(key)) {
      for (const k of packs.keys()) if (!k.startsWith(name)) packs.delete(k);
      const p = fetchFrame(c, level, h).then((fr) => pack(fr, outHeader()));
      p.catch(() => packs.delete(key));
      packs.set(key, p);
    }
    return await packs.get(key);
  } catch (e) { throw missed(e, level); }
}
module.exports = { list, getFrame, latestRun, fetchFrame, runName, cycleISO, plainReason, HOURS, STEP };
