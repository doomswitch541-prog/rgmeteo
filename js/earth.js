const D2R_E = Math.PI / 180;
const Earth = {
  land: null,
  ready: false,
  async load() {
    const geo = await RG_API.geo('land-110m.json', 'The land map');
    const rings = [];
    for (const f of geo.features) {
      const g = f.geometry;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      for (const poly of polys) for (const ring of poly) rings.push(ring);
    }
    this.land = rings;
    this.ready = true;
    return this;
  },
  _vec(globe, lon, lat) {
    const l = (lon - globe.lon0) * D2R_E, p = lat * D2R_E, p0 = globe.lat0 * D2R_E;
    const cp = Math.cos(p), sp = Math.sin(p), cp0 = Math.cos(p0), sp0 = Math.sin(p0), cl = Math.cos(l);
    return {
      x: cp * Math.sin(l),
      y: cp0 * sp - sp0 * cp * cl,
      z: sp0 * sp + cp0 * cp * cl,
    };
  },
  _clipFront(vecs) {
    const out = [];
    const n = vecs.length;
    for (let i = 0; i < n; i++) {
      const A = vecs[i], B = vecs[(i + 1) % n];
      const Ain = A.z >= 0, Bin = B.z >= 0;
      if (Ain) out.push({ x: A.x, y: A.y, limb: false });
      if (Ain !== Bin) {
        const t = A.z / (A.z - B.z);
        out.push({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, limb: true });
      }
    }
    return out;
  },
  draw(ctx, globe) {
    if (!this.ready) return;
    const { cx, cy, R } = globe;
    const sx = v => cx + R * v.x, sy = v => cy - R * v.y;
    const ang = v => Math.atan2(sy(v) - cy, sx(v) - cx);
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.clip();
    const rings = [];
    ctx.beginPath();
    for (const ring of this.land) {
      const vecs = new Array(ring.length);
      for (let i = 0; i < ring.length; i++) vecs[i] = this._vec(globe, ring[i][0], ring[i][1]);
      const c = this._clipFront(vecs);
      if (c.length < 3) continue;
      rings.push(c);
      ctx.moveTo(sx(c[0]), sy(c[0]));
      for (let i = 1; i < c.length; i++) {
        const prev = c[i - 1], cur = c[i];
        if (prev.limb && cur.limb) {
          const a0 = ang(prev), a1 = ang(cur);
          const d = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          ctx.arc(cx, cy, R, a0, a1, d > Math.PI);
        } else {
          ctx.lineTo(sx(cur), sy(cur));
        }
      }
      ctx.closePath();
    }
    ctx.fillStyle = '#16242e';
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(140,170,190,0.5)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    for (const c of rings) {
      for (let i = 1; i < c.length; i++) {
        const prev = c[i - 1], cur = c[i];
        if (prev.limb && cur.limb) continue;
        ctx.moveTo(sx(prev), sy(prev)); ctx.lineTo(sx(cur), sy(cur));
      }
    }
    ctx.stroke();
    ctx.restore();
  },
};
window.Earth = Earth;
