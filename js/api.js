/* The GITHUB door. No server here: the browser reads public, keyless sources itself.
 * Same names as the local api.js, so nothing that draws is different.
 *
 * Every call is a plain https GET with no key, no cookie, no referrer and nothing about the
 * visitor in it (no location, no id). The only hosts are the five in HOSTS, and the page's CSP
 * lists the same five, so the browser refuses anything else even if this file had a bug. */
window.RG_API = (function () {
  const HOSTS = ['noaa-mrms-pds.s3.amazonaws.com', 'nowcoast.noaa.gov', 'opengeo.ncep.noaa.gov', 'api.rainviewer.com', 'tilecache.rainviewer.com'];
  const MIN = 60e3, HOURS = 12;
  const US = [-130, 55, -60, 20], GOES = [-135, 50.5, -55, 11], WORLD = [-180, 90, 180, -90];   // west, north, east, south
  async function get(url, who) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !HOSTS.includes(u.hostname)) throw new Error(`${who} pointed somewhere that isn't on the list.`);
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 45000);
    try {
      const r = await fetch(u, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
      if (!r.ok) throw Object.assign(new Error(`${who} answered with error ${r.status}.`), { said: true });
      return await r.blob();                                // the timer covers the download, too
    } catch (e) {
      if (e.said) throw e;
      throw new Error(stop.signal.aborted ? `${who} was still sending after 45 seconds.` : `${who} couldn't be reached from this device.`);
    } finally { clearTimeout(timer); }
  }
  /* ---- lists of times, remembered for two minutes ---- */
  const kept = new Map();
  function every(name, fn) {
    const c = kept.get(name);
    if (c && Date.now() - c.at < 2 * MIN) return c.p;
    const p = fn();
    kept.set(name, { at: Date.now(), p });
    p.catch(() => kept.delete(name));
    return p;
  }
  // One per 4 minutes for the last two hours, one per 10 before that, and always the newest.
  function thin(times) {
    const now = Date.now(), seen = new Set(), out = [];
    for (const t of times) {
      const step = now - t < 120 * MIN ? 4 * MIN : 10 * MIN, b = step + ':' + Math.floor(t / step);
      if (!seen.has(b)) { seen.add(b); out.push(t); }
    }
    const last = times[times.length - 1];
    if (last !== undefined && out[out.length - 1] !== last) out.push(last);
    return out;
  }
  const S3 = 'https://noaa-mrms-pds.s3.amazonaws.com/', MRMS = 'MergedReflectivityQCComposite_00.50';
  const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
  const hms = (t) => new Date(t).toISOString().slice(11, 19).replace(/:/g, '');
  const mrmsKey = (t) => `CONUS/${MRMS}/${ymd(t)}/MRMS_${MRMS}_${ymd(t)}-${hms(t)}.grib2.gz`;
  async function mrmsTimes() {
    const now = Date.now(), from = now - HOURS * 60 * MIN, out = [];
    for (const day of new Set([ymd(from), ymd(now)])) {
      const start = day === ymd(from) ? `&start-after=${encodeURIComponent(mrmsKey(from))}` : '';
      const xml = await (await get(`${S3}?list-type=2&max-keys=1000&prefix=${encodeURIComponent(`CONUS/${MRMS}/${day}/`)}${start}`, 'NOAA MRMS')).text();
      for (const m of xml.matchAll(/_(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.grib2\.gz<\/Key>/g)) out.push(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    }
    return out.sort((a, b) => a - b);
  }
  const SAT = 'https://nowcoast.noaa.gov/geoserver/satellite/wms';
  const CREF = 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_cref_qcd/ows';
  async function wmsTimes(base, layer, who) {
    const xml = await every(base, async () => (await get(`${base}?service=WMS&version=1.3.0&request=GetCapabilities`, who)).text());
    const at = xml.indexOf(`<Name>${layer}</Name>`), dim = at < 0 ? null : /<Dimension[^>]*name="time"[^>]*>([^<]*)/.exec(xml.slice(at, at + 20000));
    if (!dim) throw new Error(`${who} isn't listed right now.`);
    return dim[1].split(',').map((s) => Date.parse(s.trim())).filter((t) => Number.isFinite(t) && Date.now() - t < HOURS * 60 * MIN).sort((a, b) => a - b);
  }
  const wmsPicture = (base, layer, box, w, h, t, who) => get(`${base}?service=WMS&version=1.3.0&request=GetMap&layers=${layer}&styles=&format=image/png&transparent=true&crs=EPSG:4326&bbox=${box[3]},${box[0]},${box[1]},${box[2]}&width=${w}&height=${h}&time=${new Date(t).toISOString()}`, who)
    .then((b) => { if (b.type !== 'image/png') throw new Error(`${who} answered, and what it sent wasn't a picture.`); return b; });
  const rainviewer = () => every('rainviewer', async () => {
    const d = JSON.parse(await (await get('https://api.rainviewer.com/public/weather-maps.json', 'RainViewer')).text());
    return new Map(((d.radar && d.radar.past) || []).filter((f) => /^\/v2\/radar\/\w+$/.test(f.path)).map((f) => [f.time * 1000, f.path]));
  });
  /* ---- the heavy part, in a worker ---- */
  let th = null, id = 0;
  const jobs = new Map();
  function work(job, args) {
    if (!th) {
      th = new Worker(new URL('picture-worker.js', SELF));
      th.onmessage = (e) => { const j = jobs.get(e.data.id); jobs.delete(e.data.id); if (j) { if (e.data.error) j[1](new Error(e.data.error)); else j[0](e.data.blob); } };
      th.onerror = () => { for (const j of jobs.values()) j[1](new Error('The picture worker stopped.')); jobs.clear(); th = null; };
    }
    return new Promise((ok, no) => { jobs.set(++id, [ok, no]); th.postMessage({ id, job, args }); });
  }
  const SELF = document.currentScript.src;
  const readable = (who) => (e) => { throw new Error(`${who} sent a file that couldn't be read (${e.message}).`); };
  /* ---- the layers ---- */
  const goes = (wms, source, mode) => ({
    source, box: GOES, times: () => wmsTimes(SAT, wms, source),
    make: (t, size) => wmsPicture(SAT, wms, GOES, size === 'phone' ? 1600 : 3200, size === 'phone' ? 790 : 1580, t, source)
      .then((b) => (mode === 'clouds' ? work('clouds', { blob: b }).catch(readable(source)) : b)),
  });
  const globe = (wms, source, mode) => ({
    source, box: WORLD, times: () => wmsTimes(SAT, wms, source),
    make: (t, size) => wmsPicture(SAT, wms, WORLD, size === 'phone' ? 1024 : 2048, size === 'phone' ? 512 : 1024, t, source)
      .then((b) => (mode === 'clouds' ? work('clouds', { blob: b }).catch(readable(source)) : b)),
  });
  const LAYERS = {
    radar: {
      // Desktop reads NOAA's own files (sharp, 12 hours, knows where radar can't see). A phone
      // gets NOAA's ready-made picture of the same radar instead: 2 hours, a tenth of the weight.
      region: (size) => (size === 'phone' ? {
        source: "NOAA's radar picture", box: US, marks: false, times: () => wmsTimes(CREF, 'conus_cref_qcd', "NOAA's radar picture"),
        make: (t) => wmsPicture(CREF, 'conus_cref_qcd', US, 1200, 600, t, "NOAA's radar picture"),
      } : {
        source: 'NOAA MRMS', box: US, marks: true, times: () => every('mrms', mrmsTimes),
        make: (t) => get(S3 + mrmsKey(t), 'NOAA MRMS').then((b) => work('mrms', { blob: b }).catch(readable('NOAA MRMS'))),
      }),
      world: () => ({
        source: 'RainViewer', box: WORLD, times: async () => [...(await rainviewer()).keys()].sort((a, b) => a - b), all: true,
        async make(t, size) {
          const path = (await rainviewer()).get(t), list = [];
          if (!path) return null;
          let lost = 0, why = null;
          await Promise.all(Array.from({ length: 16 }, async (_, i) => {
            const x = i % 4, y = i >> 2;
            try { list.push({ x, y, blob: await get(`https://tilecache.rainviewer.com${path}/512/2/${x}/${y}/2/1_1.png`, 'RainViewer') }); } catch (e) { lost++; why = e; }
          }));
          if (lost === 16) throw why;
          return { blob: await work('tiles', { list, W: size === 'phone' ? 1024 : 2048 }).catch(readable('RainViewer')), lost: lost ? `${lost}/16` : '' };
        },
      }),
    },
    vapor: { region: () => goes('goes_water_vapor_imagery', 'GOES water vapor'), world: () => globe('global_water_vapor_imagery_mosaic', "NOAA's global water vapor") },
    clouds: { region: () => goes('goes_longwave_imagery', 'GOES infrared', 'clouds'), world: () => globe('global_longwave_imagery_mosaic', "NOAA's global infrared", 'clouds') },
  };
  /* ---- wind: small files this site's own builder makes from GFS four times a day ---- */
  const HERE = new URL('../wind/', SELF).href;
  // One of this site's own files, with three tries. A level is 17 to 40 small files asked for at once,
  // and before this one dropped request (a VPN reconnecting, a phone dozing off mid-load) blanked the
  // whole level. Tries again 1.5 and then 4 seconds later, on no answer, on a stall past 30 seconds,
  // or on a 5xx; a 404 or a 403 is a real answer and comes back the first time.
  async function own(file, as = 'blob', opts = {}) {
    let why = null;
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((ok) => setTimeout(ok, i === 1 ? 1500 : 4000));
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 30000);
      try {
        const r = await fetch(HERE + file, { ...opts, credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
        if (r.status >= 500 && i < 2) { why = `This site answered with error ${r.status}.`; continue; }
        return { status: r.status, ok: r.ok, body: r.ok ? await r[as]() : null };   // the body inside the try, so a cut-off download counts as a miss too
      } catch (_) {
        why = stop.signal.aborted ? 'This site was still sending after 30 seconds.' : "This site couldn't be reached from this device.";
      } finally { clearTimeout(timer); }
    }
    throw new Error(`${why} Three tries.`);
  }
  const windIndex = () => every('wind', async () => {
    const r = await own('index.json', 'text', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status === 404 ? "This site doesn't have any wind on it yet." : `This site answered with error ${r.status}.`);
    try { return JSON.parse(r.body); } catch (_) { throw new Error("This site's wind list couldn't be read."); }
  });
  const fhoursFor = (hours) => { const step = hours <= 12 ? 1 : hours <= 48 ? 3 : 6, a = []; for (let h = 0; h <= hours; h += step) a.push(h); return a; };
  const files = new Map();                                  // name -> the small file as it came, so ranges share hours without filling a phone's memory
  async function frameFile(f) {
    if (!files.has(f)) {
      const p = (async () => {
        const r = await own(f);
        if (r.status === 404) { kept.delete('wind'); throw new Error('A newer run just replaced this one. Try again gets it.'); }
        if (!r.ok) throw new Error(`This site answered with error ${r.status}.`);
        return r.body;
      })();
      p.catch(() => files.delete(f));
      files.set(f, p);
    }
    const b = await files.get(f);
    try { return await rgUnpackWind(b); } catch (e) { files.delete(f); throw new Error(`A wind file couldn't be read (${e.message}).`); }
  }
  async function wind(level, hours) {
    const ix = await windIndex(), fhours = fhoursFor(hours).filter((h) => ix.hours.includes(h));
    if (!/^\d{10}$/.test(ix.run)) throw new Error("This site's wind list couldn't be read.");
    for (const k of files.keys()) if (!k.startsWith('euro') && !k.startsWith(ix.run)) files.delete(k);
    const got = await Promise.all(fhours.map((h) => frameFile(`${ix.run}/${level}_f${String(h).padStart(3, '0')}.bin`)));
    const out = { header: ix.header, level, source: 'gfs', cycle: ix.run + 'z', cycleISO: ix.cycleISO, fhours, frames: got };
    const age = (Date.now() - Date.parse(ix.made)) / 3600e3;
    if (age > 14) out.notFetching = { source: 'GFS', level, reason: `This site last made new wind ${Math.round(age)} hours ago.`, at: ix.made };
    return out;
  }
  // The euro: its own files beside GFS's, made by the same builder.
  async function euro(level, t0, t1, step) {
    const ix = await windIndex(), e = ix.euro;
    if (!e) throw new Error("This site hasn't made its first euro files yet.");
    if (e.why) throw new Error(e.why);
    if (!/^\d{10}$/.test(e.run)) throw new Error("This site's euro list couldn't be read.");
    for (const k of files.keys()) if (k.startsWith('euro') && !k.startsWith(`euro/${e.run}`)) files.delete(k);
    const fhours = rgEuroHours(e.cycleISO, e.hours, t0, t1, step);
    const got = await Promise.all(fhours.map((h) => frameFile(`euro/${e.run}/${level}_f${String(h).padStart(3, '0')}.bin`)));
    return { header: ix.header, level, source: 'euro', cycleISO: e.cycleISO, fhours, frames: got };
  }
  async function column(run, fhour, kind = 'column') {
    const r = await own(`${run}/${kind}_f${String(fhour).padStart(3, '0')}.bin`);
    if (r.status === 404) { kept.delete('wind'); throw new Error('A newer run just replaced this one. Tapping a level gets it.'); }
    if (!r.ok) throw new Error(`This site answered with error ${r.status}.`);
    return rgUnpackWind(r.body);
  }
  // Which runs are on the page, for the guide.
  async function runs() {
    const ix = await windIndex(), of = (x) => (x && !x.why ? x.cycleISO : null);
    return { gfs: ix.cycleISO, made: ix.made, euro: of(ix.euro), hrrr: of(ix.hrrr) };
  }
  return {
    door: 'github',
    copy: 'GitHub 12/16, 4:19 PM',
    hosts: HOSTS,
    geo: (file, what) => rgJSON(new URL(`../geo/${file}`, SELF).pathname, what),
    img: (file, what) => rgImage(new URL(`../img/${file}`, SELF).pathname, what),
    wind,
    euro,
    runs,
    column,
    station: null,
    async pictureList(layer, size) {
      const out = { layer, notFetching: [] };
      await Promise.all(['region', 'world'].map(async (slot) => {
        const s = LAYERS[layer][slot](size);
        try {
          const all = await s.times(), times = s.all ? all : thin(all);
          if (!times.length) throw new Error(`${s.source} answered with nothing from the last ${HOURS} hours.`);
          out[slot] = { source: s.source, box: s.box, marks: s.marks, times };
        } catch (e) { out.notFetching.push({ slot, source: s.source, reason: e.message }); }
      }));
      if (layer === 'radar') {                              // the future: pictures this site's builder made from HRRR
        try {
          const a = (await windIndex()).hrrr;
          if (a) {
            if (a.why) throw new Error(a.why);
            if (!/^\d{10}$/.test(a.run)) throw new Error("This site's forecast list couldn't be read.");
            const t0 = Date.parse(a.cycleISO), times = a.mins.map((m) => t0 + m * MIN).filter((t) => t > Date.now() - 30 * MIN);
            if (!times.length) throw new Error("This site's newest HRRR run ran out.");
            out.ahead = { source: 'NOAA HRRR', box: a.box, times, run: a.cycleISO };
          }
        } catch (e) { out.notFetching.push({ slot: 'ahead', source: 'NOAA HRRR', reason: e.message }); }
      }
      return out;
    },
    async picture(layer, slot, t, size) {
      if (slot === 'ahead') {
        const a = (await windIndex()).hrrr;
        if (!a || !a.run) return null;
        const r = await own(`hrrr/${a.run}/${Math.round((t - Date.parse(a.cycleISO)) / MIN)}_${size}.png`);
        if (r.status === 404) { kept.delete('wind'); return null; }
        if (!r.ok) throw new Error(`This site answered with error ${r.status}.`);
        return { blob: r.body, lost: '' };
      }
      const r = await LAYERS[layer][slot](size).make(t, size);
      return r instanceof Blob ? { blob: r, lost: '' } : r;
    },
  };
})();
