/* rgmeteo — GLGlobe: the raw-WebGL lit globe (MeteoEarth-parity base). No framework, no
 * build; inline GLSL. A full-screen quad; the fragment shader raycasts an orthographic
 * sphere, reconstructs lon/lat by inverse camera-basis rotation (E,N,C — matches globe.js),
 * samples an equirect LAND texture (rasterized from Natural Earth 110m), and shades a
 * day/night terminator + specular ocean + blue atmosphere halo. The GPU wind advection
 * (particles) layers on top of this next. Verified via CPU reimplementation of this exact
 * math (headless Firefox here has no WebGL to screenshot). */
const GL_VERT = `
attribute vec2 p;
void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
const GL_FRAG = `
#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform vec2 res; uniform float R; uniform vec2 center;
uniform float lon0, lat0;
uniform vec3 sunDir;
uniform sampler2D land;
uniform sampler2D lines;
uniform sampler2D tempCol, tempColB;
uniform float tempMix;
uniform float overlayOn;
uniform float picMode;
uniform sampler2D wA, wB, rA, rB;
uniform float wOn, rOn, wMix, rMix;
uniform vec4 rBox;
uniform vec4 wMatch;
uniform float rMarks;
uniform float statesOn, riversOn;
uniform sampler2D ground;
uniform float groundOn, lightsOn;
uniform float soft;
const float PI = 3.14159265;
mat3 camBasis(float lo, float la){
  vec3 C = vec3(cos(la)*sin(lo), sin(la), cos(la)*cos(lo));
  vec3 E = vec3(cos(lo), 0.0, -sin(lo));
  vec3 N = cross(C, E);
  return mat3(E, N, C);
}
void main(){
  vec2 frag = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y);
  vec2 d = (frag - center) / R; d.y = -d.y;
  float r2 = dot(d, d);
  vec3 col = vec3(0.016, 0.024, 0.039);
  if(r2 > 1.0){
    float halo = exp(-(sqrt(r2) - 1.0) * 14.0);
    col += vec3(0.15, 0.35, 0.6) * halo * 0.9;
    gl_FragColor = vec4(col, 1.0); return;
  }
  float nz = sqrt(max(0.0, 1.0 - r2));
  vec3 view = vec3(d.x, d.y, nz);
  vec3 W = camBasis(lon0, lat0) * view;
  float lon = atan(W.x, W.z);
  float lat = asin(clamp(W.y, -1.0, 1.0));
  vec2 tuv = vec2(lon / (2.0*PI) + 0.5, 0.5 - lat / PI);
  float isLand = texture2D(land, tuv).r;
  vec2 guv = tuv;
#ifdef GL_OES_standard_derivatives
  float wrapped = fract(tuv.x + 0.5) - 0.5;
  if(fwidth(tuv.x) > fwidth(wrapped) + 0.001) guv.x = wrapped;
#endif
  vec4 gd = texture2D(ground, guv);
  float diff = clamp(dot(W, normalize(sunDir)), -1.0, 1.0);
  float day = smoothstep(-0.12, 0.25, diff);
  vec3 base = mix(mix(vec3(0.02,0.05,0.09), vec3(0.06,0.22,0.36), day),
                  mix(vec3(0.05,0.08,0.07), vec3(0.20,0.30,0.22), day), isLand);
  if(groundOn > 0.5){
    vec3 lit = gd.rgb * mix(1.25, 1.35, isLand), dark = gd.rgb * mix(0.36, 0.34, isLand) + vec3(0.004, 0.008, 0.016);
    base = mix(dark, lit, day);
  }
  base += pow(max(diff,0.0), 6.0) * (1.0 - isLand) * 0.25 * vec3(0.6,0.75,0.85);
  base += vec3(0.12,0.30,0.55) * pow(1.0 - nz, 3.0) * 0.8 * max(day, 0.25);
  base += vec3(0.35,0.18,0.08) * exp(-abs(diff)*9.0) * 0.5 * isLand;
  base += vec3(1.0, 0.80, 0.50) * gd.a * 0.74 * (1.0 - day) * lightsOn;
  if(overlayOn > 0.5){
    vec4 oc = mix(texture2D(tempCol, tuv), texture2D(tempColB, tuv), tempMix);
    vec3 tcol = oc.rgb * (0.4 + 0.6*day);
    base = mix(base, tcol, 0.62 * oc.a);
    base += vec3(0.12,0.30,0.55) * pow(1.0 - nz, 3.0) * 0.5 * oc.a;
  }
  if(picMode > 0.5){
    vec4 wp = vec4(0.0);
    if(wOn > 0.5){
      vec4 a = texture2D(wA, tuv), b = texture2D(wB, tuv);
      if(picMode > 1.5 && picMode < 2.5){
        a.rgb = clamp(a.rgb * wMatch.x + wMatch.y * a.a, 0.0, 1.0);
        b.rgb = clamp(b.rgb * wMatch.z + wMatch.w * b.a, 0.0, 1.0);
      }
      wp = mix(a, b, wMix);
    }
    vec4 rp = vec4(0.0); float seen = 0.0, inbox = 0.0;
    if(rOn > 0.5){
      vec2 ruv = vec2((degrees(lon) - rBox.x) / rBox.z, (rBox.y - degrees(lat)) / rBox.w);
      vec2 edge = min(ruv, 1.0 - ruv) * rBox.zw;
      inbox = clamp(min(edge.x, edge.y) / (picMode < 1.5 ? 0.15 : 1.5), 0.0, 1.0);
      if(inbox > 0.0){
        rp = mix(texture2D(rA, ruv), texture2D(rB, ruv), rMix);
        seen = (rMarks > 0.5 ? clamp(rp.a * 255.0, 0.0, 1.0) : 1.0) * inbox;
        rp *= inbox;
      }
    }
    vec4 pc = rp + wp * (1.0 - seen);
    float lit = picMode < 1.5 ? 0.80 + 0.20*day : picMode < 2.5 ? 1.0 : 0.55 + 0.45*day;
    float k = picMode < 2.5 ? 0.95 : 0.92;
    if(picMode < 1.5 && rMarks > 0.5) base *= 1.0 - 0.34 * inbox * (1.0 - clamp(rp.a * 255.0, 0.0, 1.0)) * (1.0 - clamp(wp.a * 8.0, 0.0, 1.0));
    base = base * (1.0 - pc.a * k) + pc.rgb * lit * k;
  }
  vec3 lc = texture2D(lines, tuv).rgb * soft;
  if(picMode > 1.5 && picMode < 2.5){
    base = mix(base, vec3(0.45,0.78,0.88), lc.r * 0.70);
    base = mix(base, vec3(0.40,0.62,0.70), lc.g * 0.38 * statesOn);
  } else {
    base = mix(base, base * 0.30 + vec3(0.01,0.02,0.03), lc.r * 0.75);
    base = mix(base, base * 0.45 + vec3(0.06,0.08,0.10), lc.g * 0.60 * statesOn);
  }
  base = mix(base, vec3(0.32,0.60,0.90), lc.b * 0.80 * riversOn);
  gl_FragColor = vec4(base, 1.0);
}`;
class GLGlobe {
  constructor(canvas) {
    this.cv = canvas;
    this.gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!this.gl) throw new Error('WebGL not available in this browser');
    this.derivs = !!this.gl.getExtension('OES_standard_derivatives');
    this.lon0 = -90 * Math.PI / 180;   // start over the Americas / Gulf
    this.lat0 = 22 * Math.PI / 180;
    this.zoom = 1;
    this.overlayOn = false;            // temperature / CAPE / wind color (set via scalar)
    this.sc = { A: { tex: null, tag: null }, B: { tex: null, tag: null }, mix: 0 };
    this.time = 0;                     // the playhead, for where the sun is (0 = right now)
    this._was = '';                    // what was on screen last, so an unchanged globe isn't drawn again
    this.picMode = 0;                  // radar / vapor / clouds (set via picFrame)
    const slot = () => ({ A: { tex: null, tag: null }, B: { tex: null, tag: null }, mix: 0, on: false, box: null });
    this.pic = { world: slot(), region: slot() };
    this.picMatch = [{ k: 1, c: 0 }, { k: 1, c: 0 }];
    this.statesOn = true;              // state/province borders (baked in the lines texture)
    this.riversOn = true;              // river landmarks (baked in the lines texture)
    this.soft = 1;                     // how much of the lines texture shows (close up the page draws its own)
    this.map = null;                   // the lines themselves, for that
    this.groundTex = null; this.showGround = this.showLights = true;
    this.landNo = 0;                   // which picture of the land is up: 0 none, 1 whole-globe, 2 close-up
    this._initGL();
  }
  _initGL() {
    const gl = this.gl;
    const prog = gl.createProgram();
    for (const [src, type] of [[GL_VERT, gl.VERTEX_SHADER], [GL_FRAG, gl.FRAGMENT_SHADER]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog); this.prog = prog;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pl = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(pl); gl.vertexAttribPointer(pl, 2, gl.FLOAT, false, 0, 0);
    this.U = (n) => gl.getUniformLocation(prog, n);
  }
  // Rasterize the 110m land rings onto an equirect 2D canvas (land fill = R channel) AND a
  // second canvas of coastlines + country borders as white lines — uploaded as two textures.
  // The shader fills land from the first and strokes borders on top from the second, so
  // countries stay legible even under the temperature overlay.
  async loadLand() {
    const missing = [];                       // map files that didn't load, announced by the caller
    const geo = await RG_API.geo('land-110m.json', 'The land map');
    const rings = [];
    for (const f of geo.features) {
      const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      for (const poly of polys) for (const r of poly) rings.push(r);
    }
    const TW = 2048, TH = 1024;
    const toXY = (lon, lat) => [(lon + 180) / 360 * TW, (90 - lat) / 180 * TH];
    // Pull line features (LineString / MultiLineString) out of a GeoJSON FeatureCollection.
    const linesOf = async (u, name) => {
      const out = [];
      try {
        const gj = await RG_API.geo(u, name);
        for (const f of gj.features) {
          const g = f.geometry; if (!g) continue;
          if (g.type === 'LineString') out.push(g.coordinates);
          else if (g.type === 'MultiLineString') for (const l of g.coordinates) out.push(l);
        }
      } catch (e) { missing.push(name); console.warn('lines load', u, e); }
      return out;
    };
    // Rivers carry a `kind` (river = stroked centerline, lake = filled blob), kept for baking.
    const riversOf = async (u, name) => {
      const out = [];
      try {
        const gj = await RG_API.geo(u, name);
        for (const f of gj.features) {
          const g = f.geometry; if (!g || g.type !== 'LineString') continue;
          out.push({ pts: g.coordinates, kind: (f.properties && f.properties.kind) || 'river' });
        }
      } catch (e) { missing.push(name); console.warn('rivers load', u, e); }
      return out;
    };
    // --- land fill texture ---
    const tc = document.createElement('canvas'); tc.width = TW; tc.height = TH;
    const tx = tc.getContext('2d');
    tx.fillStyle = '#000'; tx.fillRect(0, 0, TW, TH);
    tx.fillStyle = '#fff'; tx.beginPath();
    for (const r of rings) {
      for (let j = 0; j < r.length; j++) { const [x, y] = toXY(r[j][0], r[j][1]); if (j === 0) tx.moveTo(x, y); else tx.lineTo(x, y); }
      tx.closePath();
    }
    tx.fill('evenodd');
    try { await rgFine.loadLakes(); this._cutLakes(tx, rgFine.farLakeRings, TW, TH); } catch (e) { missing.push('lakes'); console.warn('lakes load', e); }
    if (!this.landNo) { this.landTex = this._uploadTex(tc); this.landNo = 1; }     // 2 = the finer one beat it here
    // --- line texture: coasts+borders (R), states (G), rivers+lakes (B); broken at the dateline ---
    const [borderLines, stateLines, riverFeats] = await Promise.all([linesOf('borders-110m.json', 'country borders'), linesOf('states-50m.json', 'state borders'), riversOf('rivers.json', 'rivers')]);
    const big = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) >= 8192 ? 2 : 1;   // twice as sharp where the device can hold it
    const lc = document.createElement('canvas'); lc.width = TW * big; lc.height = TH * big;
    const lx = lc.getContext('2d');
    lx.fillStyle = '#000'; lx.fillRect(0, 0, TW * big, TH * big);
    lx.setTransform(big, 0, 0, big, 0, 0);
    lx.lineJoin = 'round'; lx.lineCap = 'round';
    // Additive so channels stay separable (a river crossing a border keeps its own channel).
    lx.globalCompositeOperation = 'lighter';
    const strokePath = (pts, w, color) => {
      lx.strokeStyle = color; lx.lineWidth = w; lx.beginPath(); let px = null;
      for (const p of pts) {
        const lon = p[0], lat = p[1], [x, y] = toXY(lon, lat);
        if (px !== null && Math.abs(lon - px) > 180) lx.moveTo(x, y);   // dateline jump → break
        else if (px === null) lx.moveTo(x, y); else lx.lineTo(x, y);
        px = lon;
      }
      lx.stroke();
    };
    for (const r of rings) strokePath(r, 1.1 / Math.sqrt(big), '#f00');          // coastlines  → R
    for (const l of borderLines) strokePath(l, 1.6 / Math.sqrt(big), '#f00');    // country borders → R (heavier)
    for (const l of stateLines) strokePath(l, 1.0 / Math.sqrt(big), '#0f0');     // state/province borders → G
    for (const rv of riverFeats) {                              // rivers + lakes → B
      if (rv.kind === 'lake') {
        lx.fillStyle = '#00f'; lx.beginPath();
        for (let i = 0; i < rv.pts.length; i++) { const [x, y] = toXY(rv.pts[i][0], rv.pts[i][1]); if (i === 0) lx.moveTo(x, y); else lx.lineTo(x, y); }
        lx.closePath(); lx.fill();
        strokePath(rv.pts, 1.2, '#00f');                        // outline so tiny lakes still read
      } else strokePath(rv.pts, 1.2, '#00f');
    }
    this.linesTex = this._uploadTex(lc);
    this.map = { coast: rings, borders: borderLines, states: stateLines, rivers: riverFeats };
    return missing;
  }
  // Lakes are water: painted back out of the land. An island in a lake is a ring inside its ring, so it stays land.
  _cutLakes(tx, lakes, TW, TH) {
    tx.fillStyle = '#000'; tx.beginPath();
    for (const r of lakes) { for (let i = 0; i < r.length; i += 2) { const x = (r[i] + 180) / 360 * TW, y = (90 - r[i + 1]) / 180 * TH; if (i) tx.lineTo(x, y); else tx.moveTo(x, y); } tx.closePath(); }
    tx.fill('evenodd');
  }
  // The land again, from the close-up shapes.
  fineLand(rings, lakes) {
    const gl = this.gl, TW = gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 4096 ? 4096 : 2048, TH = TW / 2;
    const c = document.createElement('canvas'); c.width = TW; c.height = TH;
    const tx = c.getContext('2d');
    tx.fillStyle = '#000'; tx.fillRect(0, 0, TW, TH);
    tx.fillStyle = '#fff'; tx.beginPath();
    for (const r of rings) { for (let i = 0; i < r.length; i += 2) { const x = (r[i] + 180) / 360 * TW, y = (90 - r[i + 1]) / 180 * TH; if (i) tx.lineTo(x, y); else tx.moveTo(x, y); } tx.closePath(); }
    tx.fill('evenodd');
    this._cutLakes(tx, lakes, TW, TH);
    const old = this.landTex;
    this.landTex = this._uploadTex(c, gl.LUMINANCE); this.landNo = 2;
    if (old) gl.deleteTexture(old);
  }
  _uploadTex(canvas, kind = this.gl.RGBA) {
    const gl = this.gl, tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, kind, kind, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }
  // Meteo temperature ramp (°C -> [r,g,b]): deep blue (bitter) → cyan → green → yellow →
  // orange → red (hot). Piecewise-linear over stops; the same palette earth.nullschool/
  // MeteoEarth read as "temperature" at a glance. Kept on the CPU so we can retune freely
  // without touching GLSL, and so the shader stays a dumb texture lookup (iGPU-cheap).
  static tempColor(c) {
    const stops = [
      [-40, 28, 20, 70], [-25, 40, 60, 160], [-10, 40, 140, 210], [0, 90, 200, 210],
      [8, 90, 200, 120], [16, 180, 220, 70], [24, 245, 210, 60], [32, 240, 130, 40],
      [40, 210, 50, 40], [50, 150, 20, 30],
    ];
    if (c <= stops[0][0]) return stops[0].slice(1);
    if (c >= stops[stops.length - 1][0]) return stops[stops.length - 1].slice(1);
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i], b = stops[i + 1];
      if (c <= b[0]) {
        const t = (c - a[0]) / (b[0] - a[0]);
        return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
      }
    }
    return [255, 255, 255];
  }
  // Build the temperature overlay texture from a real GFS frame. Rasterizes the grid to an
  // equirect canvas (bilinear in space) with the meteo ramp, matching the shader's lon/lat
  // convention (x: -180..180 → 0..1, y: 90..-90 → 0..1). Rebuilt only when the forecast
  // frame changes (the caller gates that), not every animation frame — so it's near-free.
  setTempField(header, tArr) {
    const TW = 512, TH = 256;
    if (!this._tc) { this._tc = document.createElement('canvas'); this._tc.width = TW; this._tc.height = TH; }
    const tx = this._tc.getContext('2d'), img = tx.createImageData(TW, TH);
    const { lo1, la1, dx, dy, nx, ny } = header;
    for (let py = 0; py < TH; py++) {
      const lat = 90 - (py + 0.5) / TH * 180;
      let gj = (la1 - lat) / dy; gj = Math.max(0, Math.min(ny - 1, gj));
      const j0 = Math.floor(gj), j1 = Math.min(ny - 1, j0 + 1), fj = gj - j0;
      for (let px = 0; px < TW; px++) {
        const lon = (px + 0.5) / TW * 360 - 180;
        const gl = (((lon - lo1) % 360) + 360) % 360 / dx;
        const i0 = Math.floor(gl) % nx, i1 = (i0 + 1) % nx, fi = gl - Math.floor(gl);
        const a = tArr[j0 * nx + i0], b = tArr[j0 * nx + i1], c2 = tArr[j1 * nx + i0], d = tArr[j1 * nx + i1];
        const top = a + (b - a) * fi, bot = c2 + (d - c2) * fi, t = top + (bot - top) * fj;
        const [r, g, bl] = GLGlobe.tempColor(t);
        const o = (py * TW + px) * 4;
        img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = bl; img.data[o + 3] = 255;
      }
    }
    tx.putImageData(img, 0, 0);
    const gl = this.gl;
    if (!this.tempTex) this.tempTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tempTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._tc);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  // The color map at the hours on both sides of the playhead. a and b are { tag, f }; bake(f) paints
  // hour f onto a canvas (or returns null when it isn't loaded). Moving on swaps B into A.
  scalar(a, b, mix, bake) {
    const s = this.sc;
    if (s.A.tag !== a.tag && s.B.tag === a.tag) { const t = s.A; s.A = s.B; s.B = t; }
    for (const [slot, want] of [[s.A, a], [s.B, b]]) {
      if (slot.tag === want.tag) continue;
      const cv = bake(want.f);
      if (!cv) return false;
      slot.tex = this._overlayTex(slot.tex, cv); slot.tag = want.tag;
    }
    s.mix = mix;
    return true;
  }
  // One slot's two pictures around the playhead: a and b are { tag, cv }, mix 0..1 between them.
  // Moving forward swaps B into A, so each step uploads one picture, not two.
  picFrame(name, a, b, mix, box, marks) {
    const s = this.pic[name];
    if (s.A.tag !== a.tag && s.B.tag === a.tag) { const t = s.A; s.A = s.B; s.B = t; }
    this._picPut(s.A, a);
    if (b.tag !== a.tag) this._picPut(s.B, b);
    s.mix = b.tag !== a.tag ? mix : 0; s.box = box; s.marks = marks; s.on = true;
  }
  picOff(name) { this.pic[name].on = false; }
  _picPut(t, f) {
    if (t.tag === f.tag) return;
    const gl = this.gl;
    if (!t.tex) t.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t.tex);       // a unit nothing else draws from
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f.cv);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const pow2 = (n) => (n & (n - 1)) === 0;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, pow2(f.cv.width) && pow2(f.cv.height) ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    t.tag = f.tag;
  }
  _overlayTex(tex, canvas) {
    const gl = this.gl;
    if (!tex) tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, window.rgMaxDpr || 2);
    this.cv.width = this.cv.clientWidth * dpr;
    this.cv.height = this.cv.clientHeight * dpr;
  }
  rotate(dLonDeg, dLatDeg) {
    this.lon0 += dLonDeg * Math.PI / 180;
    this.lat0 = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.lat0 + dLatDeg * Math.PI / 180));
  }
  // The land, sea floor and city lights (js/ground.js). Needs a ninth texture; a chip with only eight keeps the plain colors.
  setGround(data, w, h) {
    const gl = this.gl;
    if (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < 9) return;
    this.groundTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, this.groundTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, this.derivs ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (this.derivs) gl.generateMipmap(gl.TEXTURE_2D);
  }
  setZoom(z) { this.zoom = z; }            // app.js keeps it in range
  render() {
    const gl = this.gl, w = this.cv.width, h = this.cv.height;
    const p = this.pic, now = this.time || Date.now();
    const is = [this.lon0, this.lat0, this.zoom, w, h, this.soft, this.statesOn, this.riversOn, this.landNo, !!this.groundTex, this.showGround, this.showLights, !!this.linesTex, Math.round(now / 60000),
      this.overlayOn, this.sc.A.tag, this.sc.B.tag, this.sc.mix.toFixed(3), this.picMode,
      p.world.on, p.world.A.tag, p.world.B.tag, p.world.mix.toFixed(3), p.region.on, p.region.A.tag, p.region.B.tag, p.region.mix.toFixed(3), this.picMatch.map((m) => m.k + ':' + m.c).join()].join();
    if (is === this._was) return;                   // nothing changed: the last picture is still up, and the phone stays cool
    this._was = is;
    const s = GLGlobe.sunDir(new Date(now));        // real subsolar direction at the playhead, so day/night is calibrated
    gl.viewport(0, 0, w, h);
    gl.uniform2f(this.U('res'), w, h);
    gl.uniform1f(this.U('R'), Math.min(w, h) * 0.46 * this.zoom);
    gl.uniform2f(this.U('center'), w / 2, h / 2);
    gl.uniform1f(this.U('lon0'), this.lon0);
    gl.uniform1f(this.U('lat0'), this.lat0);
    gl.uniform3f(this.U('sunDir'), s[0], s[1], s[2]);
    if (this.landTex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.landTex); gl.uniform1i(this.U('land'), 0); }
    if (this.linesTex) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.linesTex); gl.uniform1i(this.U('lines'), 2); }
    gl.uniform1f(this.U('statesOn'), this.statesOn ? 1 : 0);
    gl.uniform1f(this.U('riversOn'), this.riversOn ? 1 : 0);
    gl.uniform1f(this.U('soft'), this.soft);
    const ov = (this.overlayOn && this.sc.A.tex && this.sc.B.tex) ? 1 : 0;   // only if data is actually loaded
    gl.uniform1f(this.U('overlayOn'), ov);
    const bare = !!this.groundTex && this.picMode !== 2;      // water vapor covers everything, so nothing goes under it
    gl.uniform1f(this.U('groundOn'), bare && this.showGround && !ov ? 1 : 0); gl.uniform1f(this.U('lightsOn'), bare && this.showLights && !ov ? 1 : 0);
    gl.uniform1i(this.U('ground'), this.groundTex ? 8 : 0);
    if (this.groundTex) { gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, this.groundTex); }
    gl.uniform1i(this.U('tempCol'), 1); gl.uniform1i(this.U('tempColB'), 7); gl.uniform1f(this.U('tempMix'), this.sc.mix);
    if (ov) {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.sc.A.tex);
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, this.sc.B.tex);
    }
    gl.uniform1f(this.U('picMode'), this.picMode);
    const bindPic = (name, u, unit) => {                         // u = 'w' | 'r'
      const s = this.pic[name], on = this.picMode && s.on && s.A.tex;
      gl.uniform1f(this.U(u + 'On'), on ? 1 : 0);
      gl.uniform1i(this.U(u + 'A'), unit); gl.uniform1i(this.U(u + 'B'), unit + 1);
      if (!on) return;
      gl.uniform1f(this.U(u + 'Mix'), s.B.tex ? s.mix : 0);
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, s.A.tex);
      gl.activeTexture(gl.TEXTURE0 + unit + 1); gl.bindTexture(gl.TEXTURE_2D, s.B.tex || s.A.tex);
      if (u === 'r') gl.uniform1f(this.U('rMarks'), s.marks === false ? 0 : 1);
      if (u === 'r') gl.uniform4f(this.U('rBox'), s.box[0], s.box[1], s.box[2] - s.box[0], s.box[1] - s.box[3]);
    };
    const [ma, mb] = this.picMatch;
    gl.uniform4f(this.U('wMatch'), ma.k, ma.c / 255, mb.k, mb.c / 255);
    bindPic('world', 'w', 3); bindPic('region', 'r', 5);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  // World-space unit vector to the sun (the subsolar point) for a given time — drives the
  // real day/night terminator. Declination from day-of-year; subsolar longitude from UTC
  // (15°/hour, noon over Greenwich at 12:00 UTC). Equation-of-time (~±4°) omitted — plenty
  // for a light/dark visual. Same lon/lat→vector convention as the shader.
  static sunDir(date = new Date()) {
    const D2R = Math.PI / 180;
    const start = Date.UTC(date.getUTCFullYear(), 0, 0);
    const day = (date - start) / 86400000;                                   // day of year
    const dec = -23.44 * Math.cos(2 * Math.PI / 365 * (day + 10)) * D2R;      // solar declination
    const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
    const lonSun = (15 * (12 - utcH)) * D2R;                                  // subsolar longitude
    return [Math.cos(dec) * Math.sin(lonSun), Math.sin(dec), Math.cos(dec) * Math.cos(lonSun)];
  }
  // Drag-to-rotate + a slow idle auto-spin (the "alive" feel). Call once after loadLand.
  start() {
    const cv = this.cv;
    let down = false, lx = 0, ly = 0, idle = 0;
    cv.addEventListener('pointerdown', e => { down = true; lx = e.offsetX; ly = e.offsetY; idle = 0; });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); this.setZoom(this.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); idle = 0; }, { passive: false });
    window.addEventListener('pointerup', () => { down = false; });
    window.addEventListener('pointermove', e => {
      if (!down) return;
      this.rotate(-(e.offsetX - lx) * 0.3, (e.offsetY - ly) * 0.3);
      lx = e.offsetX; ly = e.offsetY; idle = 0;
    });
    const loop = () => {
      if (!down) { idle++; if (idle > 90) this.rotate(0.03, 0); }   // gentle spin after a pause
      this.render();
      requestAnimationFrame(loop);
    };
    this.resize();
    window.addEventListener('resize', () => this.resize());
    requestAnimationFrame(loop);
  }
}
window.GLGlobe = GLGlobe;
