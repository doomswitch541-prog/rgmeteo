/* rgmeteo — radar, water vapor and clouds on the page side: what to load, when, and what's ready
 * at the playhead. api.js does the fetching; app.js and glglobe.js draw.
 *
 * Every layer has up to two slots: `world` (coarse, everywhere) and `region` (sharp, on top). Radar has a
 * third, `ahead`: the same box, forecast, which takes the regional one's place past the newest scan.
 * Pictures arrive finished and small, are kept compressed, and only the few around the playhead
 * are unpacked. The ones near the playhead load first, then the last few hours behind it.
 *
 *   const p = new PictureLayer('radar', 'full' | 'phone', keep)
 *   p.refresh()      ask for the list of times (again)
 *   p.tick(tMs)      load what's needed around tMs (null = playhead is outside the window)
 *   p.at(tMs)        { world?, region?, ahead? (true when the region is the forecast) } each { a, b, mix, box, marks }; a/b = { tag, cv, lost, pixels() }
 *   p.window()       { t0, t1, scan } of what exists; scan = the newest real one
 *   p.err, p.notFetching, p.missed(), p.retry()      what to announce
 */
const PIC_MIN = 60e3;
const PIC_BEHIND = 3 * 60 * PIC_MIN;                        // how far back to load ahead of being asked
class PictureLayer {
  constructor(name, size, keep) {
    this.name = name; this.size = size; this.keep = keep;   // keep = unpacked pictures held per slot
    this.slots = {};                                        // slot -> { source, box, times, blobs, bad, busy, open }
    this.err = ''; this.notFetching = [];
    this.listedAt = 0; this.listing = false; this.going = 0; this.tickAt = 0;
  }
  async refresh() {
    if (this.listing) return;
    this.listing = true;
    try {
      const d = await RG_API.pictureList(this.name, this.size);
      for (const name of ['world', 'region', 'ahead']) {
        if (!d[name]) { if (name === 'ahead') delete this.slots.ahead; continue; }
        const s = this.slots[name] || (this.slots[name] = { blobs: new Map(), bad: new Map(), busy: new Set(), open: new Map() });
        if (s.run !== undefined && s.run !== d[name].run) { s.blobs.clear(); s.bad.clear(); s.open.clear(); }   // a newer run has its own say about every time
        Object.assign(s, { run: d[name].run, source: d[name].source, box: d[name].box, times: d[name].times, marks: d[name].marks !== false });
        const live = new Set(s.times);                      // what rolled off the list is let go
        for (const t of s.blobs.keys()) if (!live.has(t)) s.blobs.delete(t);
        for (const t of s.bad.keys()) if (!live.has(t)) s.bad.delete(t);
      }
      this.notFetching = d.notFetching || [];
      this.err = Object.keys(this.slots).length ? '' : (this.notFetching[0] || {}).reason || 'Nothing came back.';
    } catch (e) { this.err = e.message; }
    this.listedAt = Date.now(); this.listing = false;
  }
  // Ask again for what didn't come, and for anything that came with holes in it.
  retry() {
    for (const s of Object.values(this.slots)) {
      s.bad.clear();
      for (const [t, b] of s.blobs) if (b.lost) { s.blobs.delete(t); s.open.delete(t); }
    }
    this.refresh();
  }
  window() {
    const s = this.slots.region || this.slots.world, a = this.slots.ahead;
    if (!s || !s.times.length) return null;
    const scan = s.times[s.times.length - 1], last = a && a.times.length ? a.times[a.times.length - 1] : scan;
    return { t0: s.times[0], t1: Math.max(scan, last), scan };
  }
  // Is this time one the forecast draws? From halfway between the newest scan and the first forecast picture after it.
  isAhead(tMs) {
    const a = this.slots.ahead, w = a && this.window();
    if (!w) return false;
    const next = a.times.find((t) => t > w.scan);
    return next !== undefined && tMs > (w.scan + next) / 2;
  }
  missed() {
    for (const s of Object.values(this.slots)) if (s.bad.size) return { n: s.bad.size, source: s.source, reason: s.bad.values().next().value };
    return null;
  }
  tick(tMs) {
    const now = performance.now();
    if (now - this.tickAt < 200) return;
    this.tickAt = now;
    if (!this.err && this.listedAt && Date.now() - this.listedAt > 5 * PIC_MIN) this.refresh();   // newer scans, while it's on screen
    if (tMs === null) return;
    const want = [];
    for (const [name, s] of Object.entries(this.slots)) {
      if (!s.times) continue;
      const open = (t) => !s.blobs.has(t) && !s.bad.has(t) && !s.busy.has(t);
      if (name === 'ahead') {                               // the forecast: only what's coming up, an hour and a half of it
        s.times.filter((t) => t > tMs - 20 * PIC_MIN && t < tMs + 90 * PIC_MIN && open(t)).forEach((t) => want.push({ name, s, t, rank: 2 + Math.abs(t - tMs) / PIC_MIN / 10 }));
        s.times.slice(0, 5).filter(open).forEach((t, i) => want.push({ name, s, t, rank: 4 + i }));   // and the first few, so they're waiting when the loop gets to now
        continue;
      }
      const near = s.times.slice().sort((a, b) => Math.abs(a - tMs) - Math.abs(b - tMs));
      near.slice(0, 4).filter(open).forEach((t, i) => want.push({ name, s, t, rank: i }));
      const last = s.times[s.times.length - 1];
      s.times.filter((t) => last - t < PIC_BEHIND && open(t)).forEach((t) => want.push({ name, s, t, rank: 10 + (last - t) / PIC_MIN }));
    }
    want.sort((a, b) => a.rank - b.rank);
    for (const w of want) { if (this.going >= 4) break; if (!w.s.busy.has(w.t)) this._load(w); }
  }
  async _load({ name, s, t }) {
    s.busy.add(t); this.going++;
    try {
      const got = await RG_API.picture(this.name, name, t, this.size);
      if (got) s.blobs.set(t, got);
      else { s.times = s.times.filter((x) => x !== t); if (name === 'ahead') this.listedAt = Math.min(this.listedAt, Date.now() - 4.5 * PIC_MIN); }   // rolled off the list while we were asking; a forecast that did means a newer run
    } catch (e) { s.bad.set(t, e.message); }
    s.busy.delete(t); this.going--;
  }
  // Unpacked picture for a time, or null while it's still unpacking. Oldest-used ones are let go.
  _open(s, name, t) {
    const have = s.open.get(t);
    if (have) { s.open.delete(t); s.open.set(t, have); return have.cv ? have : null; }
    const b = s.blobs.get(t);
    if (!b) return null;
    const f = { tag: `${this.name}:${name}:${t}`, t, cv: null, lost: b.lost, _px: null };
    f.pixels = () => f._px || (f._px = f.cv.getContext('2d').getImageData(0, 0, f.cv.width, f.cv.height));
    s.open.set(t, f);
    for (const k of s.open.keys()) { if (s.open.size <= this.keep) break; if (k !== t) s.open.delete(k); }
    createImageBitmap(b.blob).then((bm) => {
      const cv = document.createElement('canvas');
      cv.width = bm.width; cv.height = bm.height;
      const x = cv.getContext('2d', { willReadFrequently: this.keep <= 3 });
      x.imageSmoothingEnabled = false; x.globalCompositeOperation = 'copy';   // pixel for pixel: alpha 0 and 1 mean different things
      x.drawImage(bm, 0, 0);
      if (bm.close) bm.close();
      f.cv = cv;
    }).catch(() => { s.open.delete(t); s.blobs.delete(t); s.bad.set(t, "A picture came through damaged."); });
    return null;
  }
  // NOAA's map server stretches the grays to whatever area was asked for, so the world picture and
  // the regional one don't agree and the box shows. This finds the line that takes one to the other,
  // from the part they both cover (a small copy of each is enough): gray = world * k + c.
  match(w, r) {
    const same = { k: 1, c: 0 };
    if (!w || !r || !w.cv || !r.cv || !this.slots.region) return same;
    if (!this.matches) this.matches = new Map();
    const key = w.tag + '|' + r.tag, have = this.matches.get(key) || this.matches.get(w.tag);
    if (have) return have;
    const W = 200, H = 100, box = this.slots.region.box, cv = document.createElement('canvas');
    cv.width = W; cv.height = H * 2;
    const x = cv.getContext('2d', { willReadFrequently: true });
    x.drawImage(r.cv, 0, 0, r.cv.width, r.cv.height, 0, 0, W, H);
    x.drawImage(w.cv, (box[0] + 180) / 360 * w.cv.width, (90 - box[1]) / 180 * w.cv.height, (box[2] - box[0]) / 360 * w.cv.width, (box[1] - box[3]) / 180 * w.cv.height, 0, H, W, H);
    const R = x.getImageData(0, 0, W, H).data, G = x.getImageData(0, H, W, H).data;
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < R.length; i += 4) {
      if (R[i + 3] < 250 || G[i + 3] < 250 || R[i] < 6 || R[i] > 249 || G[i] < 3) continue;   // off the edge, or already flat black or white
      n++; sx += G[i]; sy += R[i]; sxx += G[i] * G[i]; sxy += G[i] * R[i];
    }
    const d = n * sxx - sx * sx, k = d > 0 ? (n * sxy - sx * sy) / d : 1;
    const got = n > 800 && k > 0.3 && k < 5 ? { k: Math.round(k * 1000) / 1000, c: Math.round((sy - k * sx) / n * 10) / 10 } : same;
    this.matches.set(key, got);
    this.matches.set(w.tag, got);                           // one answer per world picture, so it doesn't flicker as the regional one moves on
    return got;
  }
  at(tMs) {
    const out = {}, ahead = this.isAhead(tMs);
    for (const [name, s] of Object.entries(this.slots)) {
      if (!s.times || (name === 'ahead' ? !ahead : ahead)) continue;   // forecast and real scans are never on screen together
      const gap = (name === 'world' && this.name !== 'radar' ? 130 : 45) * PIC_MIN;   // NOAA's global mosaics are hourly
      let lo = null, hi = null;
      for (const t of s.times) { if (!s.blobs.has(t)) continue; if (t <= tMs) lo = t; else { hi = t; break; } }
      if (lo !== null && tMs - lo > gap) lo = null;
      if (hi !== null && hi - tMs > gap) hi = null;
      const A = lo !== null ? this._open(s, name, lo) : null, B = hi !== null ? this._open(s, name, hi) : null;
      let a = A || B, b = B || A;
      if (!a) {                                             // both still unpacking: hold whatever's already open nearby
        let best = null;
        for (const f of s.open.values()) if (f.cv && Math.abs(f.t - tMs) <= gap && (!best || Math.abs(f.t - tMs) < Math.abs(best.t - tMs))) best = f;
        if (!best) continue;
        a = b = best;
      }
      out[name === 'ahead' ? 'region' : name] = { a, b, mix: a === b ? 0 : (tMs - a.t) / (b.t - a.t), box: s.box, marks: s.marks };
    }
    out.ahead = ahead;
    return out;
  }
}
window.PictureLayer = PictureLayer;
