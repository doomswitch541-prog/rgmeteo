const MAX_AGE = 150;        // beats (sixtieths of a second) a particle lives before respawn
const STEP = 0.10;          // deg-per-(m/s) advance scale — tuned for visible motion
// A latitude picked so the same amount of globe gets the same number of arrows; plain degrees would crowd the poles.
const even = (a, b) => { const s = Math.sin(a * Math.PI / 180); return Math.asin(s + Math.random() * (Math.sin(b * Math.PI / 180) - s)) * 180 / Math.PI; };
class ParticleField {
  constructor(field, count) {
    this.setField(field);
    this.count = count || 3000;
    this.speed = 1;             // global motion multiplier (driven by the Speed control)
    this.reach = 1;             // scales motion to the globe's size on screen, so a small globe still shows streaks
    this.region = null;         // {lon,lat,w,h} in degrees — when zoomed in, spawn only where the screen is looking
    this.particles = [];
    for (let i = 0; i < this.count; i++) this.particles.push(this._spawn());
  }
  // Spawn only in the part of the world that's on screen (null = all of it), so a close view gets
  // all of the arrows instead of a share of them.
  setRegion(r) { this.region = r; }
  setField(field) {
    this.header = field.header;
    this.frames = field.frames;      // [{u:[],v:[]}]
    this.nFrames = field.frames.length;
    this.fhours = field.fhours;      // forecast-hour axis + cycle time, for the timeline
    this.cycleISO = field.cycleISO;
  }
  // Each particle carries its OWN pace (jit) and lifetime (maxAge) so the field flows in a
  // staggered, organic way instead of every trail advancing and respawning in lockstep.
  _spawn() {
    const maxAge = MAX_AGE * (0.6 + Math.random() * 0.8);
    let lon, lat;
    if (this.region) {
      const r = this.region;
      lon = ((r.lon + (Math.random() - 0.5) * r.w + 180) % 360 + 360) % 360 - 180;
      lat = even(Math.max(-89, r.lat - r.h / 2), Math.min(89, r.lat + r.h / 2));
    } else {
      lon = Math.random() * 360 - 180; lat = even(-89, 89);
    }
    return { lon, lat, age: Math.random() * maxAge, maxAge, jit: 0.55 + Math.random() * 0.9 };
  }
  // Grow/shrink the particle budget in place (used when zoom changes so density holds).
  setCount(n) {
    n = Math.max(300, Math.round(n));
    if (n === this.count) return;
    if (n > this.count) for (let i = this.count; i < n; i++) this.particles.push(this._spawn());
    else this.particles.length = n;
    this.count = n;
  }
  // Bilinear sample of {u,v} at (lon,lat) for a fractional frame position `ft`.
  sample(lon, lat, ft) {
    const h = this.header;
    let L = ((lon % 360) + 360) % 360;              // 0..360
    const gx = (L - h.lo1) / h.dx;
    const gy = (h.la1 - lat) / h.dy;
    const i0 = Math.floor(gx), j0 = Math.floor(gy);
    const fx = gx - i0, fy = gy - j0;
    const i1 = (i0 + 1) % h.nx, j1 = Math.min(j0 + 1, h.ny - 1);
    const ii0 = ((i0 % h.nx) + h.nx) % h.nx;
    if (j0 < 0 || j0 >= h.ny) return { u: 0, v: 0 };
    // two bracketing frames for temporal interpolation
    // (the last hour holds; it never blends around into the first one, which was weather that
    // no model ever said)
    const f0 = Math.min(Math.floor(ft), this.nFrames - 1);
    const f1 = Math.min(f0 + 1, this.nFrames - 1);
    const ftf = ft - Math.floor(ft);
    const A = this.frames[f0], B = this.frames[f1];
    const bil = (arr) => {
      const a = arr[j0 * h.nx + ii0], b = arr[j0 * h.nx + i1];
      const c = arr[j1 * h.nx + ii0], d = arr[j1 * h.nx + i1];
      const top = a + (b - a) * fx, bot = c + (d - c) * fx;
      return top + (bot - top) * fy;
    };
    const u = bil(A.u) * (1 - ftf) + bil(B.u) * ftf;
    const v = bil(A.v) * (1 - ftf) + bil(B.v) * ftf;
    const out = { u, v };
    if (A.t && B.t) out.t = bil(A.t) * (1 - ftf) + bil(B.t) * ftf;         // temperature (°C)
    if (A.rh && B.rh) out.rh = bil(A.rh) * (1 - ftf) + bil(B.rh) * ftf;    // humidity (%)
    if (A.mslp && B.mslp) out.mslp = bil(A.mslp) * (1 - ftf) + bil(B.mslp) * ftf; // pressure (hPa)
    if (A.hgt && B.hgt) out.hgt = bil(A.hgt) * (1 - ftf) + bil(B.hgt) * ftf;  // how high this pressure level is (m)
    if (this.frames[0].elev) out.elev = bil(this.frames[0].elev);             // how high the ground is (m)
    return out;
  }
  // `beat` = how many sixtieths of a second this step covers, so every screen moves the same
  // amount of air per second no matter how often it draws.
  step(ft, beat = 1) {
    const mul = STEP * this.speed * this.reach * beat;
    for (const p of this.particles) {
      if (p.age > p.maxAge || p.lat > 89 || p.lat < -89) {
        Object.assign(p, this._spawn()); p.age = 0;
        p.pLon = p.lon; p.pLat = p.lat;      // reset trail origin — no streak across the respawn jump
        continue;
      }
      const { u, v } = this.sample(p.lon, p.lat, ft);
      const coslat = Math.max(0.15, Math.cos(p.lat * Math.PI / 180));
      p.lon += (u * mul * p.jit) / coslat / 30;    // p.jit = this particle's own pace (stagger)
      p.lat += (v * mul * p.jit) / 30;
      p.spd = Math.hypot(u, v);
      p.age += beat;
    }
  }
  // Draw each visible particle's short trail. Color depends on `mode` so two layers
  // (surface vs upper) read as distinct flows on one globe. The canvas fade is a
  // SEPARATE step (fadeFx below) run once per frame BEFORE any layer draws — otherwise
  // stacking two layers would double-fade and stomp each other.
  // `boost` = an overlay (temp/radar) is showing, so pop the trails: thicker, brighter, with
  // a dark halo so they read over the busy background. The jump guard is an ABSOLUTE screen
  // cap (not R*0.3, which grows with zoom and let wrap-segments through as streaks when
  // zoomed in) — normal per-frame motion is only a few px even at max zoom, so 50px is safe.
  drawTrails(ctx, globe, mode, boost) {
    const core = (mode === 'upper' ? 1.3 : 1.1) * (boost ? 1.7 : 1);
    const maxSeg = Math.min(globe.R * 0.3, 50);
    const NB = 8, maxS = this.top || (mode === 'lower' ? 25 : 60);   // the speed that's drawn brightest; a higher layer underneath gets the higher scale
    const halo = new Path2D();
    const bins = new Array(NB);
    for (let i = 0; i < NB; i++) bins[i] = new Path2D();
    let any = false;
    for (const p of this.particles) {
      if (p.pLon === undefined) continue;
      const a = globe.project(p.pLon, p.pLat), b = globe.project(p.lon, p.lat);
      const far = a.visible && b.visible ? Math.hypot(b.x - a.x, b.y - a.y) : Infinity;
      if (far < 0.9) continue;                                   // not a pixel yet: the next piece of its trail starts where the last one ended
      p.pLon = p.lon; p.pLat = p.lat;
      if (far > maxSeg) continue;                                // skip wrap/respawn jumps (streaks)
      halo.moveTo(a.x, a.y); halo.lineTo(b.x, b.y);
      let bi = ((p.spd || 0) / maxS * NB) | 0; if (bi < 0) bi = 0; else if (bi >= NB) bi = NB - 1;
      const bp = bins[bi]; bp.moveTo(a.x, a.y); bp.lineTo(b.x, b.y);
      any = true;
    }
    if (!any) return;
    ctx.lineCap = 'round';
    ctx.lineWidth = core;
    for (let i = 0; i < NB; i++) {
      ctx.strokeStyle = layerColor(mode, (i + 0.5) / NB * (mode === 'lower' ? 25 : 60), boost);
      ctx.stroke(bins[i]);
    }
    // The dark edge goes in underneath. On top it would paint over the trail behind every arrow, and on
    // slow air that left a dot and no trail at all.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.strokeStyle = 'rgba(4,10,16,0.55)'; ctx.lineWidth = core + 1.5; ctx.stroke(halo);
    ctx.globalCompositeOperation = 'source-over';
  }
}
// Trails decay in real time: `keep` is what's left after one sixtieth of a second. It fades every
// other beat, in bigger steps, so the last faint bits round away instead of sitting there.
let owed = 0;
function fadeFx(ctx, w, h, beat = 1, keep = 0.92) {
  owed += beat;
  if (owed < Math.max(1.8, 0.075 / -Math.log(keep))) return;
  const k = Math.pow(keep, owed); owed = 0;
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = `rgba(0,0,0,${k.toFixed(4)})`;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';
}
// 'speed' = single-level calm→jet ramp. 'lower'/'upper' = the compare palette:
// surface reads COOL (blue-white), upper reads WARM (amber-gold), brightness by speed.
// Scales differ because surface winds are weaker than the upper jet.
function layerColor(mode, s, boost) {
  const a = boost ? 0.2 : 0;                                       // extra opacity to pop over an overlay
  if (mode === 'lower') { const t = Math.min(1, s / 25); return `rgba(${boost ? 175 : 150},${boost ? 220 : 210},255,${Math.min(1, 0.55 + 0.4 * t + a)})`; }
  if (mode === 'upper') { const t = Math.min(1, s / 60); return `rgba(255,${boost ? 222 : 212},${boost ? 150 : 130},${Math.min(1, 0.6 + 0.4 * t + a)})`; }
  const t = Math.min(1, s / 60);                                   // 'speed'
  if (t < 0.33) return `rgba(${boost ? 175 : 145},${boost ? 220 : 205},${boost ? 250 : 235},${Math.min(1, 0.6 + t + a)})`;
  if (t < 0.66) return `rgba(210,245,205,${Math.min(1, 0.95 + a)})`;
  return `rgba(255,${boost ? 228 : 220},${boost ? 150 : 130},1)`;
}
window.ParticleField = ParticleField;
window.rgFadeFx = fadeFx;
window.rgLayerColor = layerColor;
