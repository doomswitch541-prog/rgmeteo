/* Runs on GitHub four times a day (and by hand anywhere): fetches the newest GFS run from NOAA
 * and writes small files for the page.   node make-wind.cjs <folder>
 * Any level or hour that doesn't come in stops it, so a half-made run never goes up. */
const fs = require('fs'), path = require('path');
const gfs = require('./gfs'), { pack } = require('./windpack'), { plainReason } = require('./fetch');
const OUT = path.resolve(process.argv[2] || 'wind');
const HOURS = [...new Set([12, 24, 48].flatMap((h) => gfs.fhoursFor(h)))].sort((a, b) => a - b);
(async () => {
  const c = await gfs.latestCycle(), run = c.cycleDate + String(c.cycleHour).padStart(2, '0');
  const dir = path.join(OUT, run);
  fs.mkdirSync(dir, { recursive: true });
  const jobs = gfs.LEVELS.flatMap((level) => HOURS.map((h) => ({ level, h }))).concat(gfs.COLUMN_HOURS.map((h) => ({ level: 'column', h })));
  let bytes = 0;
  const one = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const frame = j.level === 'column' ? await gfs.fetchColumnTwice(c, j.h) : await gfs.fetchFrameTwice(c, j.level, j.h);
      const buf = pack(frame, gfs.outHeader());
      fs.writeFileSync(path.join(dir, `${j.level}_f${String(j.h).padStart(3, '0')}.bin`), buf);
      bytes += buf.length;
      await new Promise((r) => setTimeout(r, 1200));        // NOAA asks for under 120 requests a minute
    }
  };
  const total = jobs.length;
  await Promise.all([one(), one(), one()]);
  const d = c.cycleDate;
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
    model: 'gfs', run, cycleISO: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${String(c.cycleHour).padStart(2, '0')}:00:00Z`,
    made: new Date().toISOString(), header: gfs.outHeader(), levels: gfs.LEVELS, hours: HOURS, columns: gfs.COLUMN_HOURS,
  }));
  console.log(`${run}z: ${total} files, ${(bytes / 1e6).toFixed(1)} MB`);
})().catch((e) => { console.error(`Wind didn't come in. ${plainReason(e, 'NOAA')}`); process.exit(1); });
