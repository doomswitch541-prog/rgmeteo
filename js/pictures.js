const PIC_MIN = 60e3;
const PIC_BEHIND = 3 * 60 * PIC_MIN;
class PictureLayer {
  constructor(name, size, keep) {
    this.name = name; this.size = size; this.keep = keep;
    this.slots = {};
    this.err = ''; this.notFetching = [];
    this.listedAt = 0; this.listing = false; this.going = 0; this.tickAt = 0;
  }
  async refresh() {
    if (this.listing) return;
    this.listing = true;
    try {
      const d = await RG_API.pictureList(this.name, this.size);
      for (const name of ['world', 'region']) {
        if (!d[name]) continue;
        const s = this.slots[name] || (this.slots[name] = { blobs: new Map(), bad: new Map(), busy: new Set(), open: new Map() });
        Object.assign(s, { source: d[name].source, box: d[name].box, times: d[name].times, marks: d[name].marks !== false });
        const live = new Set(s.times);
        for (const t of s.blobs.keys()) if (!live.has(t)) s.blobs.delete(t);
        for (const t of s.bad.keys()) if (!live.has(t)) s.bad.delete(t);
      }
      this.notFetching = d.notFetching || [];
      this.err = Object.keys(this.slots).length ? '' : (this.notFetching[0] || {}).reason || 'Nothing came back.';
    } catch (e) { this.err = e.message; }
    this.listedAt = Date.now(); this.listing = false;
  }
  retry() {
    for (const s of Object.values(this.slots)) {
      s.bad.clear();
      for (const [t, b] of s.blobs) if (b.lost) { s.blobs.delete(t); s.open.delete(t); }
    }
    this.refresh();
  }
  window() {
    const s = this.slots.region || this.slots.world;
    return s && s.times.length ? { t0: s.times[0], t1: s.times[s.times.length - 1] } : null;
  }
  missed() {
    for (const s of Object.values(this.slots)) if (s.bad.size) return { n: s.bad.size, source: s.source, reason: s.bad.values().next().value };
    return null;
  }
  tick(tMs) {
    const now = performance.now();
    if (now - this.tickAt < 200) return;
    this.tickAt = now;
    if (!this.err && this.listedAt && Date.now() - this.listedAt > 5 * PIC_MIN) this.refresh();
    if (tMs === null) return;
    const want = [];
    for (const [name, s] of Object.entries(this.slots)) {
      if (!s.times) continue;
      const open = (t) => !s.blobs.has(t) && !s.bad.has(t) && !s.busy.has(t);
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
      else s.times = s.times.filter((x) => x !== t);
    } catch (e) { s.bad.set(t, e.message); }
    s.busy.delete(t); this.going--;
  }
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
      x.imageSmoothingEnabled = false; x.globalCompositeOperation = 'copy';
      x.drawImage(bm, 0, 0);
      if (bm.close) bm.close();
      f.cv = cv;
    }).catch(() => { s.open.delete(t); s.blobs.delete(t); s.bad.set(t, "A picture came through damaged."); });
    return null;
  }
  at(tMs) {
    const out = {};
    for (const [name, s] of Object.entries(this.slots)) {
      if (!s.times) continue;
      const gap = (name === 'world' && this.name !== 'radar' ? 130 : 45) * PIC_MIN;
      let lo = null, hi = null;
      for (const t of s.times) { if (!s.blobs.has(t)) continue; if (t <= tMs) lo = t; else { hi = t; break; } }
      if (lo !== null && tMs - lo > gap) lo = null;
      if (hi !== null && hi - tMs > gap) hi = null;
      const A = lo !== null ? this._open(s, name, lo) : null, B = hi !== null ? this._open(s, name, hi) : null;
      let a = A || B, b = B || A;
      if (!a) {
        let best = null;
        for (const f of s.open.values()) if (f.cv && Math.abs(f.t - tMs) <= gap && (!best || Math.abs(f.t - tMs) < Math.abs(best.t - tMs))) best = f;
        if (!best) continue;
        a = b = best;
      }
      out[name] = { a, b, mix: a === b ? 0 : (tMs - a.t) / (b.t - a.t), box: s.box, marks: s.marks };
    }
    return out;
  }
}
window.PictureLayer = PictureLayer;
