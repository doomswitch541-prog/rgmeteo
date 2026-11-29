const MAX_AGE = 90;
const STEP = 0.10;
class ParticleField {
  constructor(field, count) {
    this.setField(field);
    this.count = count || 3000;
    this.speed = 1;
    this.region = null;
    this.particles = [];
    for (let i = 0; i < this.count; i++) this.particles.push(this._spawn());
  }
  setRegion(lon, lat, span) {
    this.region = span >= 200 ? null : { lon, lat, span };
  }
  setField(field) {
    this.header = field.header;
    this.frames = field.frames;
    this.nFrames = field.frames.length;
    this.fhours = field.fhours;
    this.cycleISO = field.cycleISO;
  }
  _spawn() {
    const maxAge = MAX_AGE * (0.6 + Math.random() * 0.8);
    let lon, lat;
    if (this.region) {
      const r = this.region;
      lon = ((r.lon + (Math.random() - 0.5) * r.span + 180) % 360 + 360) % 360 - 180;
      lat = Math.max(-89, Math.min(89, r.lat + (Math.random() - 0.5) * r.span));
    } else {
      lon = Math.random() * 360 - 180; lat = Math.random() * 180 - 90;
    }
    return { lon, lat, age: Math.random() * maxAge, maxAge, jit: 0.55 + Math.random() * 0.9 };
  }
  setCount(n) {
    n = Math.max(300, Math.round(n));
    if (n === this.count) return;
    if (n > this.count) for (let i = this.count; i < n; i++) this.particles.push(this._spawn());
    else this.particles.length = n;
    this.count = n;
  }
  sample(lon, lat, ft) {
    const h = this.header;
    let L = ((lon % 360) + 360) % 360;
    const gx = (L - h.lo1) / h.dx;
    const gy = (h.la1 - lat) / h.dy;
    const i0 = Math.floor(gx), j0 = Math.floor(gy);
    const fx = gx - i0, fy = gy - j0;
    const i1 = (i0 + 1) % h.nx, j1 = Math.min(j0 + 1, h.ny - 1);
    const ii0 = ((i0 % h.nx) + h.nx) % h.nx;
    if (j0 < 0 || j0 >= h.ny) return { u: 0, v: 0 };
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
    if (A.t && B.t) out.t = bil(A.t) * (1 - ftf) + bil(B.t) * ftf;
    if (A.rh && B.rh) out.rh = bil(A.rh) * (1 - ftf) + bil(B.rh) * ftf;
    if (A.mslp && B.mslp) out.mslp = bil(A.mslp) * (1 - ftf) + bil(B.mslp) * ftf;
    return out;
  }
  step(ft) {
    const mul = STEP * this.speed;
    for (const p of this.particles) {
      if (p.age > p.maxAge || p.lat > 89 || p.lat < -89) {
        Object.assign(p, this._spawn()); p.age = 0;
        p.pLon = p.lon; p.pLat = p.lat;
        continue;
      }
      const { u, v } = this.sample(p.lon, p.lat, ft);
      p.pLon = p.lon; p.pLat = p.lat;
      const coslat = Math.max(0.15, Math.cos(p.lat * Math.PI / 180));
      p.lon += (u * mul * p.jit) / coslat / 30;
      p.lat += (v * mul * p.jit) / 30;
      p.spd = Math.hypot(u, v);
      p.age++;
    }
  }
  drawTrails(ctx, globe, mode, boost) {
    const core = (mode === 'upper' ? 1.3 : 1.1) * (boost ? 1.7 : 1);
    const maxSeg = Math.min(globe.R * 0.3, 50);
    const NB = 8, maxS = mode === 'lower' ? 25 : 60;
    const halo = new Path2D();
    const bins = new Array(NB);
    for (let i = 0; i < NB; i++) bins[i] = new Path2D();
    let any = false;
    for (const p of this.particles) {
      if (p.pLon === undefined) continue;
      const a = globe.project(p.pLon, p.pLat), b = globe.project(p.lon, p.lat);
      if (!a.visible || !b.visible) continue;
      if (Math.hypot(b.x - a.x, b.y - a.y) > maxSeg) continue;
      halo.moveTo(a.x, a.y); halo.lineTo(b.x, b.y);
      let bi = ((p.spd || 0) / maxS * NB) | 0; if (bi < 0) bi = 0; else if (bi >= NB) bi = NB - 1;
      const bp = bins[bi]; bp.moveTo(a.x, a.y); bp.lineTo(b.x, b.y);
      any = true;
    }
    if (!any) return;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(4,10,16,0.55)'; ctx.lineWidth = core + 1.5; ctx.stroke(halo);
    ctx.lineWidth = core;
    for (let i = 0; i < NB; i++) {
      ctx.strokeStyle = layerColor(mode, (i + 0.5) / NB * maxS, boost);
      ctx.stroke(bins[i]);
    }
  }
}
function fadeFx(ctx, w, h) {
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = 'rgba(0,0,0,0.92)';
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';
}
function layerColor(mode, s, boost) {
  const a = boost ? 0.2 : 0;
  if (mode === 'lower') { const t = Math.min(1, s / 25); return `rgba(${boost ? 175 : 150},${boost ? 220 : 210},255,${Math.min(1, 0.55 + 0.4 * t + a)})`; }
  if (mode === 'upper') { const t = Math.min(1, s / 60); return `rgba(255,${boost ? 222 : 212},${boost ? 150 : 130},${Math.min(1, 0.6 + 0.4 * t + a)})`; }
  const t = Math.min(1, s / 60);
  if (t < 0.33) return `rgba(${boost ? 175 : 145},${boost ? 220 : 205},${boost ? 250 : 235},${Math.min(1, 0.6 + t + a)})`;
  if (t < 0.66) return `rgba(210,245,205,${Math.min(1, 0.95 + a)})`;
  return `rgba(255,${boost ? 228 : 220},${boost ? 150 : 130},1)`;
}
window.ParticleField = ParticleField;
window.rgFadeFx = fadeFx;
window.rgLayerColor = layerColor;
