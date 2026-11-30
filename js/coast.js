/* rgmeteo — the close-up map. Natural Earth 10m shapes (public domain) in one small file (geo/fine.json),
 * asked for the first time the view comes in close, plus the big lakes for the whole globe (geo/lakes.json).
 *   rgFine.load()                     asks for it once; a promise
 *   rgFine.loadLakes()                the big lakes; a promise
 *   rgFine.ready                      the fine shapes are here
 *   rgFine.fill(ctx, globe, w, h, landStyle)        land, for Flow
 *   rgFine.lakes(ctx, globe, w, h, style, fine)     lakes, for Flow
 *   rgFine.paths(globe, w, h)         { coast, borders, states, lakes } as Path2D, both pages
 *   rgFine.rings, rgFine.lakeRings    flat [lon, lat, lon, lat…] lists, for the GL globe's own picture of the land
 * Every point is kept as a spot on a unit sphere, so turning the globe is nine multiplications a point. */
window.rgFine = (function () {
  const RAD = Math.PI / 180, CELL = 12, LAP = 0.05;         // land is cut into 12-degree squares that overlap a hair
  let asked = null, askedLakes = null, mid = null, fine = null, lakesFar = [], kept = null;
  function open(a, scale) {                                 // steps between points -> flat lon, lat
    const o = new Float32Array(a.length);
    let x = 0, y = 0;
    for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; o[i] = x / scale; o[i + 1] = y / scale; }
    return o;
  }
  function sphere(f) {
    const o = new Float32Array(f.length / 2 * 3);
    for (let i = 0, k = 0; i < f.length; i += 2) {
      const a = f[i] * RAD, b = f[i + 1] * RAD, c = Math.cos(b);
      o[k++] = c * Math.sin(a); o[k++] = Math.sin(b); o[k++] = c * Math.cos(a);
    }
    return o;
  }
  // The middle of some points and how far they reach from it, to skip whatever isn't near the screen.
  function reachOf(list) {
    let x = 0, y = 0, z = 0;
    for (const v of list) for (let i = 0; i < v.length; i += 3) { x += v[i]; y += v[i + 1]; z += v[i + 2]; }
    const n = Math.hypot(x, y, z) || 1, c = [x / n, y / n, z / n];
    let low = 1;
    for (const v of list) for (let i = 0; i < v.length; i += 3) low = Math.min(low, v[i] * c[0] + v[i + 1] * c[1] + v[i + 2] * c[2]);
    return { c, far: Math.acos(Math.max(-1, low)) };
  }
  const piece = (f) => { const v = sphere(f); return { v, ...reachOf([v]) }; };
  function chunks(f, skip) {                                // a long line in pieces of 48 points
    const out = [];
    let run = [];
    const flush = () => { if (run.length > 3) out.push(piece(Float32Array.from(run))); run = run.slice(-2); };
    for (let i = 0; i < f.length; i += 2) {
      if (run.length && skip && skip(f[i - 2], f[i - 1], f[i], f[i + 1])) { flush(); run = []; }
      run.push(f[i], f[i + 1]);
      if (run.length >= 96) flush();
    }
    if (run.length > 3) out.push(piece(Float32Array.from(run)));
    return out;
  }
  // One side of a straight cut: axis 0 = longitude, 1 = latitude; sign 1 keeps what's above `at`, -1 what's below.
  function cut(f, axis, at, sign) {
    const o = [];
    for (let i = 0; i < f.length; i += 2) {
      const j = (i + 2) % f.length, a = (f[i + axis] - at) * sign, b = (f[j + axis] - at) * sign;
      if (a >= 0) o.push(f[i], f[i + 1]);
      if ((a >= 0) !== (b >= 0)) { const t = a / (a - b); o.push(f[i] + (f[j] - f[i]) * t, f[i + 1] + (f[j + 1] - f[i + 1]) * t); }
    }
    return o;
  }
  const span = (f, axis) => { let lo = Infinity, hi = -Infinity; for (let i = axis; i < f.length; i += 2) { lo = Math.min(lo, f[i]); hi = Math.max(hi, f[i]); } return [lo, hi]; };
  function tile(rings) {
    const cells = new Map();
    for (const f of rings) {
      const [x0, x1] = span(f, 0);
      for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) {
        let s = f;
        if (x0 < i * CELL) s = cut(s, 0, i * CELL - LAP, 1);
        if (x1 > (i + 1) * CELL) s = cut(s, 0, (i + 1) * CELL + LAP, -1);
        if (s.length < 6) continue;
        const [y0, y1] = span(s, 1);
        for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) {
          let q = s;
          if (y0 < j * CELL) q = cut(q, 1, j * CELL - LAP, 1);
          if (y1 > (j + 1) * CELL) q = cut(q, 1, (j + 1) * CELL + LAP, -1);
          if (q.length < 6) continue;
          const key = i + ':' + j;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(sphere(q));
        }
      }
    }
    return [...cells.values()].map((list) => ({ list, ...reachOf(list) }));
  }
  // The same line with fewer points, never off by more than `tol` degrees.
  function thin(f, tol) {
    const n = f.length / 2, keep = new Uint8Array(n), stack = [[0, n - 1]];
    if (n < 3) return f;
    keep[0] = keep[n - 1] = 1;
    while (stack.length) {
      const [a, b] = stack.pop();
      if (b - a < 2) continue;
      const ax = f[a * 2], ay = f[a * 2 + 1], k = Math.cos(Math.max(-80, Math.min(80, ay)) * RAD), bx = (f[b * 2] - ax) * k, by = f[b * 2 + 1] - ay, L = bx * bx + by * by;
      let best = 0, at = -1;
      for (let i = a + 1; i < b; i++) {
        const x = (f[i * 2] - ax) * k, y = f[i * 2 + 1] - ay, t = L ? Math.max(0, Math.min(1, (x * bx + y * by) / L)) : 0, d = (x - t * bx) ** 2 + (y - t * by) ** 2;
        if (d > best) { best = d; at = i; }
      }
      if (best > tol * tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    const o = [];
    for (let i = 0; i < n; i++) if (keep[i]) o.push(f[i * 2], f[i * 2 + 1]);
    return Float32Array.from(o);
  }
  // A closed shape is thinned in two halves, so it keeps its form; null when it's smaller than `least`.
  function thinRing(f, tol, least) {
    const [x0, x1] = span(f, 0), [y0, y1] = span(f, 1);
    if (Math.hypot((x1 - x0) * Math.cos(Math.max(-80, Math.min(80, y0)) * RAD), y1 - y0) < least) return null;
    let far = 0, best = 0;
    for (let i = 2; i < f.length; i += 2) { const d = (f[i] - f[0]) ** 2 + (f[i + 1] - f[1]) ** 2; if (d > best) { best = d; far = i; } }
    const a = thin(f.subarray(0, far + 2), tol), b = thin(f.subarray(far), tol), o = new Float32Array(a.length + b.length - 2);
    o.set(a); o.set(b.subarray(2), a.length);
    return o.length >= 8 ? o : null;
  }
  const seam = (x0, y0, x1, y1) => (Math.abs(x0) > 179.9 && Math.abs(x1) > 179.9) || (y0 < -89.5 && y1 < -89.5);   // the map's own edges, not a shore
  function build(land, lakes, borders, states) {
    return { tiles: tile(land), coast: land.flatMap((f) => chunks(shutRing(f), seam)), borders: borders.flatMap((f) => chunks(f)), states: states.flatMap((f) => chunks(f)), lakes: lakes.map(piece) };
  }
  const pick = (globe) => (globe.R * RAD < 24 ? mid : fine);   // under 24 pixels a degree the lighter shapes look the same
  /* ---- what's on screen ---- */
  function view(globe, w, h) {
    const a = globe.lon0 * RAD, b = globe.lat0 * RAD, sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b);
    const corner = Math.hypot(Math.max(globe.cx, w - globe.cx), Math.max(globe.cy, h - globe.cy));
    return { e: [ca, 0, -sa], n: [-sb * sa, cb, -sb * ca], c: [cb * sa, sb, cb * ca], R: globe.R, cx: globe.cx, cy: globe.cy, out: corner >= globe.R ? Math.PI / 2 : Math.asin(corner / globe.R) };
  }
  const away = (V, p) => Math.acos(Math.max(-1, Math.min(1, p.c[0] * V.c[0] + p.c[1] * V.c[1] + p.c[2] * V.c[2])));
  function closed(path, v, V, whole) {                      // one closed shape
    const { e, n, c, R, cx, cy } = V;
    if (whole) {
      for (let i = 0; i < v.length; i += 3) {
        const x = cx + R * (v[i] * e[0] + v[i + 2] * e[2]), y = cy - R * (v[i] * n[0] + v[i + 1] * n[1] + v[i + 2] * n[2]);
        if (i) path.lineTo(x, y); else path.moveTo(x, y);
      }
      path.closePath();
      return;
    }
    const pts = [];                                         // part of it is around the back: cut at the horizon and follow the globe's edge
    for (let i = 0; i < v.length; i += 3) {
      const j = (i + 3) % v.length, x = v[i] * e[0] + v[i + 2] * e[2], y = v[i] * n[0] + v[i + 1] * n[1] + v[i + 2] * n[2], z = v[i] * c[0] + v[i + 1] * c[1] + v[i + 2] * c[2];
      const X = v[j] * e[0] + v[j + 2] * e[2], Y = v[j] * n[0] + v[j + 1] * n[1] + v[j + 2] * n[2], Z = v[j] * c[0] + v[j + 1] * c[1] + v[j + 2] * c[2];
      if (z >= 0) pts.push([x, y, false]);
      if ((z >= 0) !== (Z >= 0)) { const t = z / (z - Z), q = x + (X - x) * t, r = y + (Y - y) * t, m = Math.hypot(q, r) || 1; pts.push([q / m, r / m, true]); }
    }
    if (pts.length < 3) return;
    path.moveTo(cx + R * pts[0][0], cy - R * pts[0][1]);
    for (let i = 1; i <= pts.length; i++) {
      const p = pts[i - 1], q = pts[i % pts.length];
      if (p[2] && q[2]) {
        const a0 = Math.atan2(-p[1], p[0]), a1 = Math.atan2(-q[1], q[0]), d = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        path.arc(cx, cy, R, a0, a1, d > Math.PI);
      } else path.lineTo(cx + R * q[0], cy - R * q[1]);
    }
    path.closePath();
  }
  function trace(list, V, shut) {
    const path = new Path2D(), { e, n, c, R, cx, cy } = V;
    for (const p of list) {
      const d = away(V, p);
      if (d > V.out + p.far + 0.01) continue;
      let pen = false;
      for (let i = 0; i < p.v.length + (shut ? 3 : 0); i += 3) {
        const k = i % p.v.length, v = p.v;
        if (v[k] * c[0] + v[k + 1] * c[1] + v[k + 2] * c[2] < 0) { pen = false; continue; }
        const x = cx + R * (v[k] * e[0] + v[k + 2] * e[2]), y = cy - R * (v[k] * n[0] + v[k + 1] * n[1] + v[k + 2] * n[2]);
        if (pen) path.lineTo(x, y); else path.moveTo(x, y);
        pen = true;
      }
    }
    return path;
  }
  const api = {
    ready: false, rings: [], lakeRings: [], farLakeRings: [],
    load() {
      if (!asked) {
        asked = RG_API.geo('fine.json', 'The close-up map').then((d) => {
          const all = (k) => d[k].map((a) => open(a, d.scale));
          api.rings = all('land'); api.lakeRings = all('lakes');
          const b = all('borders'), s = all('states');
          fine = build(api.rings, api.lakeRings, b, s);
          mid = build(api.rings.map((f) => thinRing(f, 0.05, 0.25)).filter(Boolean), api.lakeRings.map((f) => thinRing(f, 0.05, 0.45)).filter(Boolean), b.map((f) => thin(f, 0.05)), s.map((f) => thin(f, 0.05)));
          kept = null; api.ready = true;
        });
        asked.catch(() => { asked = null; });
      }
      return asked;
    },
    loadLakes() {
      if (!askedLakes) {
        askedLakes = RG_API.geo('lakes.json', 'The lakes').then((d) => { api.farLakeRings = d.lakes.map((a) => open(a, d.scale)); lakesFar = api.farLakeRings.map(piece); });
        askedLakes.catch(() => { askedLakes = null; });
      }
      return askedLakes;
    },
    fill(ctx, globe, w, h, style) {
      const V = view(globe, w, h);
      ctx.save();
      ctx.beginPath(); ctx.arc(V.cx, V.cy, V.R, 0, 2 * Math.PI); ctx.clip();
      ctx.fillStyle = style;
      for (const t of pick(globe).tiles) {
        const d = away(V, t);
        if (d > V.out + t.far + 0.01 || d - t.far > Math.PI / 2) continue;
        const path = new Path2D();
        for (const v of t.list) closed(path, v, V, d + t.far < Math.PI / 2 - 0.001);
        ctx.fill(path, 'evenodd');
      }
      ctx.restore();
    },
    lakes(ctx, globe, w, h, style, close) {
      const V = view(globe, w, h), path = new Path2D();
      for (const p of close ? pick(globe).lakes : lakesFar) {
        const d = away(V, p);
        if (d > V.out + p.far + 0.01 || d + p.far > Math.PI / 2) continue;   // one that's on the horizon is too thin to see
        closed(path, p.v, V, true);
      }
      if (style) { ctx.fillStyle = style; ctx.fill(path, 'evenodd'); }   // no style: just the shores
      return path;
    },
    paths(globe, w, h) {
      const key = [globe.lon0, globe.lat0, globe.R, globe.cx, globe.cy, w, h].join();
      if (!kept || kept.key !== key) {
        const V = view(globe, w, h), m = pick(globe);
        kept = { key, coast: trace(m.coast, V), borders: trace(m.borders, V), states: trace(m.states, V), lakes: trace(m.lakes, V, true) };
      }
      return kept;
    },
  };
  function shutRing(f) { const o = new Float32Array(f.length + 2); o.set(f); o[f.length] = f[0]; o[f.length + 1] = f[1]; return o; }
  return api;
})();
