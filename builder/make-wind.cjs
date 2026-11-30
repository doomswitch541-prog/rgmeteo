/* Runs on GitHub four times a day (and by hand anywhere): fetches the newest GFS run from NOAA and
 * the newest euro run from ECMWF, and writes small files for the page.   node make-wind.cjs <folder>
 * Any GFS level or hour that doesn't come in stops it, so a half-made run never goes up. The euro is
 * all or nothing too, but it doesn't stop GFS: the page gets the reason instead of the files. */
const fs = require('fs'), path = require('path');
const gfs = require('./gfs'), euro = require('./euro'), { pack } = require('./windpack'), { plainReason } = require('./fetch');
const OUT = path.resolve(process.argv[2] || 'wind');
const HOURS = [...new Set(gfs.RANGES.flatMap((h) => gfs.fhoursFor(h)))].sort((a, b) => a - b);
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
        const buf = pack(await euro.fetchFrame(c, j.level, j.h), gfs.outHeader());
        fs.writeFileSync(path.join(dir, run, `${j.level}_f${String(j.h).padStart(3, '0')}.bin`), buf);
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
(async () => {
  const c = await gfs.latestCycle(), run = c.cycleDate + String(c.cycleHour).padStart(2, '0');
  const dir = path.join(OUT, run);
  fs.mkdirSync(dir, { recursive: true });
  const jobs = gfs.LEVELS.flatMap((level) => HOURS.map((h) => ({ level, h }))).concat(gfs.COLUMN_HOURS.flatMap((h) => [{ level: 'column', h }, { level: 'sounding', h }]));
  let bytes = 0;
  const one = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const frame = j.level === 'column' ? await gfs.fetchColumnTwice(c, j.h) : j.level === 'sounding' ? await gfs.fetchSoundingTwice(c, j.h) : await gfs.fetchFrameTwice(c, j.level, j.h);
      const buf = pack(frame, gfs.outHeader());
      fs.writeFileSync(path.join(dir, `${j.level}_f${String(j.h).padStart(3, '0')}.bin`), buf);
      bytes += buf.length;
      await new Promise((r) => setTimeout(r, 1200));        // NOAA asks for under 120 requests a minute
    }
  };
  const total = jobs.length;
  const d = c.cycleDate, cycleISO = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${String(c.cycleHour).padStart(2, '0')}:00:00Z`;
  const [eu] = await Promise.all([makeEuro(cycleISO), one(), one(), one()]);
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
    model: 'gfs', run, cycleISO, euro: eu,
    made: new Date().toISOString(), header: gfs.outHeader(), levels: gfs.LEVELS, hours: HOURS, columns: gfs.COLUMN_HOURS,
  }));
  console.log(`${run}z: ${total} files, ${(bytes / 1e6).toFixed(1)} MB`);
})().catch((e) => { console.error(`Wind didn't come in. ${plainReason(e, 'NOAA')}`); process.exit(1); });
