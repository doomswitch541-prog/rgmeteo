/* rgmeteo — the earth object: real coastlines/land on the orthographic globe.
 *
 * Approach (nullschool's, not WebGL): Natural Earth 110m land GeoJSON drawn on the same
 * canvas-2D orthographic globe as everything else — vanilla, no build step, no three.js.
 * The "powerful" part isn't the renderer; it's clipping land correctly to the sphere's
 * limb so the back hemisphere never folds onto the front.
 *
 * Each polygon ring is clipped against the visible-hemisphere plane (z >= 0, z = toward
 * the viewer) with Sutherland-Hodgman IN 3D view space, inserting points along the great-
 * circle horizon where an edge crosses it, THEN projected to screen and filled. This is
 * why continents stay whole at the limb instead of tearing. Data is vendored locally
 * (public/geo/land-110m.json) — loaded once, no runtime cloud (SPEC §6/§6a). */
const D2R_E = Math.PI / 180;
const Earth = {
  land: null,          // array of rings; each ring = array of [lon,lat]
  ready: false,
  async load() {
    const geo = await RG_API.geo('land-110m.json', 'The land map');
    const rings = [];
    for (const f of geo.features) {
      const g = f.geometry;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates; // MultiPolygon
      for (const poly of polys) for (const ring of poly) rings.push(ring);
    }
    this.land = rings;
    this.ready = true;
    return this;
  },
  // View-space unit vector for (lon,lat) given the globe's current rotation.
  // Matches globe.js exactly: z = cosc (visibility), screen x/y from (vx, vy).
  _vec(globe, lon, lat) {
    const l = (lon - globe.lon0) * D2R_E, p = lat * D2R_E, p0 = globe.lat0 * D2R_E;
    const cp = Math.cos(p), sp = Math.sin(p), cp0 = Math.cos(p0), sp0 = Math.sin(p0), cl = Math.cos(l);
    return {
      x: cp * Math.sin(l),                 // screen: cx + R*x
      y: cp0 * sp - sp0 * cp * cl,          // screen: cy - R*y
      z: sp0 * sp + cp0 * cp * cl,          // >= 0 means front hemisphere (visible)
    };
  },
  // Sutherland-Hodgman clip of a ring (view-space vecs) against z >= 0. Where an edge
  // crosses z=0 we linearly interpolate the crossing point — flagged limb:true, because
  // it sits on the horizon and the fill must follow the globe's edge ARC between two such
  // points, not cut a straight chord across the disc (that chord was the seam artifact).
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
  // Fill land + stroke coastlines for the currently-facing hemisphere.
  draw(ctx, globe, paint = true) {                          // paint = false: just find the shapes, for coast()
    if (!this.ready) return;
    const { cx, cy, R } = globe;
    const sx = v => cx + R * v.x, sy = v => cy - R * v.y;
    const ang = v => Math.atan2(sy(v) - cy, sx(v) - cx);   // boundary angle for a limb point
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.clip();  // disc clip (safety)
    // --- fill pass: closed land regions, following the limb arc across horizon cuts ---
    const rings = this._seen = [];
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
        if (prev.limb && cur.limb) {                 // both on the horizon → arc along the limb
          const a0 = ang(prev), a1 = ang(cur);
          const d = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          ctx.arc(cx, cy, R, a0, a1, d > Math.PI);   // shorter way around the edge
        } else {
          ctx.lineTo(sx(cur), sy(cur));
        }
      }
      ctx.closePath();
    }
    ctx.fillStyle = '#16242e';                         // land, a touch above the ocean value
    if (paint) ctx.fill('evenodd');
    ctx.restore();
  },
  // The coast of what draw() just filled, as one path: the real coastline only, not the horizon.
  coast(globe) {
    const { cx, cy, R } = globe, p = new Path2D();
    const sx = v => cx + R * v.x, sy = v => cy - R * v.y;
    for (const c of this._seen || []) {
      for (let i = 1; i < c.length; i++) {
        const prev = c[i - 1], cur = c[i];
        if (prev.limb && cur.limb) continue;           // horizon edge — not a coastline
        p.moveTo(sx(prev), sy(prev)); p.lineTo(sx(cur), sy(cur));
      }
    }
    return p;
  },
};
window.Earth = Earth;
