/* Runs on GitHub every hour (and by hand anywhere): fetches the newest GFS run from NOAA and
 * the newest euro run from ECMWF, and the future radar from NOAA's HRRR, and writes small files for the
 * page.   node make-wind.cjs <folder> [kept folder]
 * Any GFS level or hour that doesn't come in stops it, so a half-made run never goes up. The euro is
 * all or nothing too, but it doesn't stop GFS: the page gets the reason instead of the files. */
const fs = require('fs'), path = require('path');
const gfs = require('./gfs'), euro = require('./euro'), hrrr = require('./hrrr'), { NOAA_PALETTE } = require('./radar-colors'), { pack } = require('./windpack'), { plainReason } = require('./fetch');
const OUT = path.resolve(process.argv[2] || 'wind');
const HOURS = [...new Set(gfs.RANGES.flatMap((h) => gfs.fhoursFor(h)))].sort((a, b) => a - b);
// The last good build's GFS and euro files, kept by GitHub between builds. GFS makes a new run every 6 hours
// and the euro every 12, so most hourly builds have the same runs: a file that's kept for the same run is
// copied instead of asked for again, and NOAA and ECMWF only hear from this when a run is new.
const KEPT = process.argv[3] ? path.resolve(process.argv[3]) : null;
let reused = 0, fetched = 0;
function keptFile(rel) { if (!KEPT) return null; try { return fs.readFileSync(path.join(KEPT, rel)); } catch (_) { return null; } }
// What the next build can reuse: this build's GFS and euro, nothing else. The workflow saves it only when
// something in it came new, under the two runs' names.
function keep(run, eu) {
  fs.rmSync(KEPT, { recursive: true, force: true });
  fs.cpSync(path.join(OUT, run), path.join(KEPT, run), { recursive: true });
  if (eu.run) fs.cpSync(path.join(OUT, 'euro', eu.run), path.join(KEPT, 'euro', eu.run), { recursive: true });
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `save=${fetched ? 'yes' : 'no'}\nkey=${run}-${eu.run || 'none'}\n`);
  console.log(`GFS and euro: ${reused} files reused from the last build, ${fetched} new.`);
}
// The euro's hours that fall inside GFS's 5 days, by the real time they're for: every 3 out to 48, every 6 past that.
async function makeEuro(gfsISO) {
  const dir = path.join(OUT, 'euro');
  try {
    const c = await euro.latestRun(), run = euro.runName(c), lag = (Date.parse(gfsISO) - Date.parse(euro.cycleISO(c))) / 3600e3;
    const hours = euro.HOURS.filter((h) => h >= lag && (h <= lag + 48 || (h <= lag + 120 && (h - lag) % 6 === 0)));
    if (!hours.length) throw Object.assign(new Error(`The newest euro run ECMWF has is ${run}z, too old for these hours.`), { code: 'RG_PLAIN' });
    fs.mkdirSync(path.join(dir, run), { recursive: true });
    const jobs = gfs.LEVELS.flatMap((level) => hours.map((h) => ({ level, h }))), total = jobs.length;
    let bytes = 0;
    const one = async () => {
      for (let j = jobs.shift(); j; j = jobs.shift()) {
        const name = `${j.level}_f${String(j.h).padStart(3, '0')}.bin`, old = keptFile(path.join('euro', run, name));
        const buf = old || pack(await euro.fetchFrame(c, j.level, j.h), gfs.outHeader());
        if (old) reused++; else fetched++;
        fs.writeFileSync(path.join(dir, run, name), buf);
        bytes += buf.length;
      }
    };
    await Promise.all([one(), one()]);
    console.log(`euro ${run}z: ${total} files, ${(bytes / 1e6).toFixed(1)} MB`);
    return { run, cycleISO: euro.cycleISO(c), hours };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    const why = euro.plainReason(e).replace('This PC', 'The builder');
    console.log(`The euro didn't come in. ${why}`);
    return { why };
  }
}
// The future radar: HRRR's newest run, two sizes of each picture that's still ahead. All or nothing, like the euro.
async function makeAhead() {
  const dir = path.join(OUT, 'hrrr');
  try {
    const c = await hrrr.latestRun(), run = hrrr.runName(c), t0 = Date.parse(hrrr.cycleISO(c)), mins = hrrr.MINS.filter((m) => t0 + m * 60e3 > Date.now() - 30 * 60e3);
    fs.mkdirSync(path.join(dir, run), { recursive: true });
    const jobs = mins.slice();
    let bytes = 0;
    const one = async () => {
      for (let m = jobs.shift(); m; m = jobs.shift()) {
        const p = hrrr.draw(await hrrr.fetchTwice(c, m), NOAA_PALETTE);   // a phone's real radar here is NOAA's ready-made picture
        for (const size of ['full', 'phone']) { fs.writeFileSync(path.join(dir, run, `${m}_${size}.png`), p[size]); bytes += p[size].length; }
      }
    };
    await Promise.all([one(), one(), one()]);
    console.log(`hrrr ${run}z: ${mins.length * 2} files, ${(bytes / 1e6).toFixed(1)} MB`);
    return { run, cycleISO: hrrr.cycleISO(c), mins, box: hrrr.BOX };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    const why = hrrr.plainReason(e).replace('This PC', 'The builder');
    console.log(`The future radar didn't come in. ${why}`);
    return { why };
  }
}
(async () => {
  const c = await gfs.latestCycle(), run = c.cycleDate + String(c.cycleHour).padStart(2, '0');
  const dir = path.join(OUT, run);
  fs.mkdirSync(dir, { recursive: true });
  const jobs = gfs.LEVELS.flatMap((level) => HOURS.map((h) => ({ level, h }))).concat(gfs.COLUMN_HOURS.flatMap((h) => [{ level: 'column', h }, { level: 'sounding', h }]));
  let bytes = 0;
  const one = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const name = `${j.level}_f${String(j.h).padStart(3, '0')}.bin`, old = keptFile(path.join(run, name));
      if (old) { fs.writeFileSync(path.join(dir, name), old); bytes += old.length; reused++; continue; }
      fetched++;
      const frame = j.level === 'column' ? await gfs.fetchColumnTwice(c, j.h) : j.level === 'sounding' ? await gfs.fetchSoundingTwice(c, j.h) : await gfs.fetchFrameTwice(c, j.level, j.h);
      const buf = pack(frame, gfs.outHeader());
      fs.writeFileSync(path.join(dir, `${j.level}_f${String(j.h).padStart(3, '0')}.bin`), buf);
      bytes += buf.length;
      await new Promise((r) => setTimeout(r, 1200));        // NOAA asks for under 120 requests a minute
    }
  };
  const total = jobs.length;
  const d = c.cycleDate, cycleISO = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${String(c.cycleHour).padStart(2, '0')}:00:00Z`;
  const [eu, ahead] = await Promise.all([makeEuro(cycleISO), makeAhead(), one(), one(), one()]);
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
    model: 'gfs', run, cycleISO, euro: eu, hrrr: ahead,
    made: new Date().toISOString(), header: gfs.outHeader(), levels: gfs.LEVELS, hours: HOURS, columns: gfs.COLUMN_HOURS,
  }));
  console.log(`${run}z: ${total} files, ${(bytes / 1e6).toFixed(1)} MB`);
  if (KEPT) keep(run, eu);
})().catch((e) => { console.error(`Wind didn't come in. ${plainReason(e, 'NOAA')}`); process.exit(1); });
