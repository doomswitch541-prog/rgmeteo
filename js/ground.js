/* rgmeteo — what the land and the sea floor look like, and the city lights on the night side. NASA's Blue
 * Marble and Black Marble, toned down once and kept with the page (img/), so nothing is asked of NASA.
 *   rgGround.load(size)     'full' | 'phone'; a promise
 *   rgGround.data, .w, .h   red, green, blue, lights for every spot, whole world (the GL globe's texture)
 *   rgGround.paint(...)     Flow: the same, laid on the canvas sphere */
window.rgGround = (function () {
  const RAD = Math.PI / 180;
  let asked = null, half = null, uv = null, land = null, lights = null;
  const api = { ready: false, data: null, w: 0, h: 0 };
  api.load = (size) => {
    if (!asked) {
      const n = size === 'phone' ? 2048 : 4096;
      asked = Promise.all([RG_API.img(`ground-${n}.webp`, 'Land color'), RG_API.img(`lights-${n}.webp`, 'City lights')]).then(([g, l]) => {
        const cv = document.createElement('canvas'), x = cv.getContext('2d', { willReadFrequently: true });
        cv.width = g.width; cv.height = g.height;
        x.drawImage(g, 0, 0);
        const a = x.getImageData(0, 0, cv.width, cv.height);
        x.drawImage(l, 0, 0, cv.width, cv.height);
        const b = x.getImageData(0, 0, cv.width, cv.height).data;
        for (let i = 0; i < b.length; i += 4) a.data[i + 3] = b[i];
        if (g.close) { g.close(); l.close(); }
        Object.assign(api, { data: a.data, w: cv.width, h: cv.height, ready: true });
        half = shrink(a.data, cv.width, cv.height);
      });
      asked.catch(() => { asked = null; });
    }
    return asked;
  };
  // Half the size, four into one, for a globe that's small on the screen: otherwise the lights sparkle as it turns.
  function shrink(d, w, h) {
    const W = w >> 1, H = h >> 1, o = new Uint8ClampedArray(W * H * 4);
    for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k += 4) {
      const i = (y * 2 * w + x * 2) * 4, j = i + w * 4;
      for (let c = 0; c < 4; c++) o[k + c] = (d[i + c] + d[i + 4 + c] + d[j + c] + d[j + 4 + c] + 2) >> 2;
    }
    return { d: o, w: W, h: H };
  }
  // The part of the sphere that's on screen, at no more than `cap` points: two small canvases (color, and
  // lights where it's night) and where they go. `sun` is the spot under the sun as a unit vector.
  api.paint = (globe, W, H, cap, sun, rough) => {
    const { cx, cy, R } = globe;
    const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), w = Math.min(W, cx + R) - x0, h = Math.min(H, cy + R) - y0;
    if (w < 2 || h < 2) return null;
    const s = Math.min(1.5, Math.sqrt(cap / (w * h))), bw = Math.max(2, Math.round(w * s)), bh = Math.max(2, Math.round(h * s));
    const src = R * RAD * s < api.w / 360 * 0.7 && half ? half : { d: api.data, w: api.w, h: api.h };
    const a0 = globe.lon0 * RAD, b0 = globe.lat0 * RAD, sa = Math.sin(a0), ca = Math.cos(a0), sb = Math.sin(b0), cb = Math.cos(b0);
    const key = [globe.lon0, globe.lat0, R, cx, cy, bw, bh, W, H, src.w].join();
    if (!uv || uv.key !== key) {                            // where every point is on the picture; kept until the view moves
      const n = bw * bh, fx = new Float32Array(n), fy = new Float32Array(n), kx = src.w / (2 * Math.PI), ky = src.h / Math.PI;
      for (let j = 0, k = 0; j < bh; j++) {
        const y = -(y0 + (j + 0.5) / bh * h - cy) / R;
        for (let i = 0; i < bw; i++, k++) {
          const x = (x0 + (i + 0.5) / bw * w - cx) / R, r2 = x * x + y * y;
          if (r2 >= 1) { fx[k] = -1; continue; }
          const z = Math.sqrt(1 - r2), la = Math.asin(Math.max(-1, Math.min(1, z * sb + y * cb)));
          let u = (a0 + Math.atan2(x, z * cb - y * sb) + Math.PI) * kx;
          if (u < 0) u += src.w; else if (u >= src.w) u -= src.w;
          fx[k] = u; fy[k] = (Math.PI / 2 - la) * ky;
        }
      }
      uv = { key, fx, fy };
    }
    if (!land) { land = document.createElement('canvas'); lights = document.createElement('canvas'); }
    for (const c of [land, lights]) if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    const lx = land.getContext('2d'), nx = lights.getContext('2d'), A = lx.createImageData(bw, bh), B = nx.createImageData(bw, bh), o = A.data, p = B.data;
    const se = sun[0] * ca - sun[2] * sa, sn = -sun[0] * sb * sa + sun[1] * cb - sun[2] * sb * ca, sc = sun[0] * cb * sa + sun[1] * sb + sun[2] * cb * ca;   // the sun as the screen sees it
    const { d, w: SW, h: SH } = src, { fx, fy } = uv;
    for (let j = 0, k = 0, q = 0; j < bh; j++) {
      const y = -(y0 + (j + 0.5) / bh * h - cy) / R;
      for (let i = 0; i < bw; i++, k++, q += 4) {
        const u = fx[k]; if (u < 0) continue;
        const v = fy[k];
        let r, g, b, l;
        if (rough) {
          const t = ((v < SH ? v | 0 : SH - 1) * SW + (u | 0)) * 4;
          r = d[t]; g = d[t + 1]; b = d[t + 2]; l = d[t + 3];
        } else {
          const uu = u - 0.5, vv = v - 0.5, X = Math.floor(uu), Y = Math.floor(vv), tx = uu - X, ty = vv - Y;
          const X0 = X < 0 ? SW - 1 : X, X1 = X + 1 >= SW ? 0 : X + 1, Y0 = (Y < 0 ? 0 : Y) * SW, Y1 = (Y + 1 >= SH ? SH - 1 : Y + 1) * SW;
          const e = (Y0 + X0) * 4, f = (Y0 + X1) * 4, m = (Y1 + X0) * 4, n = (Y1 + X1) * 4, wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty;
          r = d[e] * wa + d[f] * wb + d[m] * wc + d[n] * wd; g = d[e + 1] * wa + d[f + 1] * wb + d[m + 1] * wc + d[n + 1] * wd;
          b = d[e + 2] * wa + d[f + 2] * wb + d[m + 2] * wc + d[n + 2] * wd; l = d[e + 3] * wa + d[f + 3] * wb + d[m + 3] * wc + d[n + 3] * wd;
        }
        o[q] = r; o[q + 1] = g; o[q + 2] = b; o[q + 3] = 255;
        if (l < 3) continue;
        const x = (x0 + (i + 0.5) / bw * w - cx) / R, z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
        let t = (x * se + y * sn + z * sc + 0.12) / 0.37;   // 0 in the dark, 1 in daylight
        t = t < 0 ? 0 : t > 1 ? 1 : t; t = 1 - t * t * (3 - 2 * t);
        if (t <= 0) continue;
        p[q] = 255; p[q + 1] = 208; p[q + 2] = 138; p[q + 3] = l * t * 0.78;
      }
    }
    lx.putImageData(A, 0, 0); nx.putImageData(B, 0, 0);
    return { land, lights, x: x0, y: y0, w, h };
  };
  return api;
})();
