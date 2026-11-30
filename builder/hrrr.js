/* rgmeteo — the future radar: NOAA's HRRR, a 3 km model of the US run every hour, and the radar picture it
 * says there'll be every 15 minutes out to 18 hours. From NOAA's open bucket on Amazon, no key.
 *
 * Only the one field is asked for (under a megabyte out of 190), put on the same box of the map as the
 * real radar, in the same colors. It's a forecast and everything that shows it says so. */
const { httpsGet, plainReason: reasonFor, fail } = require('./fetch');
const grib = require('./grib2');
const png = require('./png');
const { PALETTE, indexOf } = require('./radar-colors');
const HOST = 'noaa-hrrr-bdp-pds.s3.amazonaws.com';
const BOX = [-130, 55, -60, 20];                            // west, north, east, south: the real radar's own edges
const STEP = 15, END = 18 * 60, W = 2000, H = 1000;
const MINS = []; for (let m = STEP; m <= END; m += STEP) MINS.push(m);
const pad = (n) => String(n).padStart(2, '0');
const runName = (c) => c.date + pad(c.hour);
const cycleISO = (c) => `${c.date.slice(0, 4)}-${c.date.slice(4, 6)}-${c.date.slice(6, 8)}T${pad(c.hour)}:00:00Z`;
const fileOf = (c, hour) => `https://${HOST}/hrrr.${c.date}/conus/hrrr.t${pad(c.hour)}z.wrfsubhf${pad(hour)}.grib2`;
function plainReason(e) {
  if (e && e.code === 'RG_NOCYCLE') return 'NOAA has no finished HRRR run from the last 8 hours.';
  return reasonFor(e, 'HRRR');
}
// The newest run with its last hour up. 404 means not yet, so it looks one run older.
async function latestRun() {
  for (let back = 1; back <= 8; back++) {
    const t = new Date(Date.now() - back * 3600e3);
    const c = { date: `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`, hour: t.getUTCHours() };
    const r = await httpsGet(fileOf(c, END / 60) + '.idx');
    if (r.code === 200) return c;
    if (r.code !== 404 && r.code !== 403) throw fail('RG_HTTP', 'run check', { http: r.code });
  }
  throw fail('RG_NOCYCLE', 'no run');
}
const lists = new Map();                                    // run:hour -> what's where in that hour's file
function listOf(c, hour) {
  const key = `${runName(c)}:${hour}`;
  if (!lists.has(key)) {
    for (const k of lists.keys()) if (!k.startsWith(runName(c))) lists.delete(k);
    const p = (async () => {
      const r = await httpsGet(fileOf(c, hour) + '.idx');
      if (r.code !== 200) throw fail('RG_HTTP', `hour ${hour}`, { http: r.code });
      return r.buf.toString('latin1').trim().split('\n').map((l) => l.split(':'));
    })();
    p.catch(() => lists.delete(key));
    lists.set(key, p);
  }
  return lists.get(key);
}
// The GRIB bytes of one 15-minute radar picture.
async function fetchBytes(c, min) {
  const hour = Math.ceil(min / 60), l = await listOf(c, hour), i = l.findIndex((x) => x[3] === 'REFC' && x[5] === `${min} min fcst`);
  if (i < 0 || !l[i + 1]) throw fail('RG_PLAIN', `HRRR's file for ${min} minutes out came without radar in it.`);
  const from = Number(l[i][1]), to = Number(l[i + 1][1]) - 1;
  const r = await httpsGet(fileOf(c, hour), { headers: { Range: `bytes=${from}-${to}` } });
  if (r.code !== 206) throw fail('RG_HTTP', `${min} min`, { http: r.code });
  if (r.buf.length !== to - from + 1) throw fail('ECONNRESET', 'cut off');
  return r.buf;
}
async function fetchTwice(c, min) {
  try { return await fetchBytes(c, min); } catch (_) { return fetchBytes(c, min); }
}
// Where every point of the picture falls on HRRR's own grid, which is drawn on a cone.
let spots = null;
function spotsFor(h) {
  const key = [h.nx, h.ny, h.la1, h.lo1, h.lov, h.dx, h.dy, h.latin1, h.latin2].join();
  if (spots && spots.key === key) return spots;
  const D = Math.PI / 180, RE = 6371229, p1 = h.latin1 * D, p2 = h.latin2 * D;
  const n = h.latin1 === h.latin2 ? Math.sin(p1) : Math.log(Math.cos(p1) / Math.cos(p2)) / Math.log(Math.tan(Math.PI / 4 + p2 / 2) / Math.tan(Math.PI / 4 + p1 / 2));
  const F = RE * Math.cos(p1) * Math.pow(Math.tan(Math.PI / 4 + p1 / 2), n) / n;
  const rho = (la) => F / Math.pow(Math.tan(Math.PI / 4 + la * D / 2), n), turn = (lo) => n * ((((lo - h.lov) % 360) + 540) % 360 - 180) * D;
  const r0 = rho(h.la1), t0 = turn(h.lo1), X0 = r0 * Math.sin(t0), Y0 = -r0 * Math.cos(t0);
  const fx = new Float32Array(W * H), fy = new Float32Array(W * H);
  for (let y = 0, k = 0; y < H; y++) {
    const r = rho(BOX[1] - (y + 0.5) / H * (BOX[1] - BOX[3]));
    for (let x = 0; x < W; x++, k++) {
      const t = turn(BOX[0] + (x + 0.5) / W * (BOX[2] - BOX[0])), gx = (r * Math.sin(t) - X0) / h.dx, gy = (-r * Math.cos(t) - Y0) / h.dy;
      const inside = gx >= 0 && gy >= 0 && gx <= h.nx - 1 && gy <= h.ny - 1;
      fx[k] = inside ? Math.min(gx, h.nx - 1.001) : -1; fy[k] = inside ? Math.min(gy, h.ny - 1.001) : -1;
    }
  }
  spots = { key, fx, fy };
  return spots;
}
// GRIB bytes -> { full, phone }: two finished pictures. `phoneColors` for where a phone's real radar wears other colors.
function draw(buf, phoneColors = PALETTE) {
  const m = grib.decodeMessage(buf, 0), h = m.header, v = m.values;
  if (h.grid !== 30 || h.paramCategory !== 16 || h.paramNumber !== 196 || !(h.scanMode & 64)) throw new Error('something else where radar should be');
  const { fx, fy } = spotsFor(h), full = Buffer.alloc(W * H), nx = h.nx;
  for (let k = 0; k < full.length; k++) {
    const X = fx[k]; if (X < 0) continue;                   // outside the model
    const Y = fy[k], x = X | 0, y = Y | 0, a = X - x, b = Y - y, o = y * nx + x;
    full[k] = indexOf((v[o] * (1 - a) + v[o + 1] * a) * (1 - b) + (v[o + nx] * (1 - a) + v[o + nx + 1] * a) * b);
  }
  const w2 = W >> 1, h2 = H >> 1, phone = Buffer.alloc(w2 * h2);
  for (let y = 0, k = 0; y < h2; y++) for (let x = 0; x < w2; x++, k++) { const o = y * 2 * W + x * 2; phone[k] = Math.max(full[o], full[o + 1], full[o + W], full[o + W + 1]); }
  return { full: png.writeIndexed(W, H, full, PALETTE), phone: png.writeIndexed(w2, h2, phone, phoneColors) };
}
module.exports = { latestRun, fetchTwice, draw, runName, cycleISO, plainReason, MINS, BOX };
