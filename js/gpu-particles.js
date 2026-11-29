class GPUParticles {
  constructor(canvas, dim = 180) {
    this.cv = canvas;
    const gl = this.gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: true, depth: false });
    if (!gl) throw new Error('WebGL unavailable');
    if (gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) < 2) throw new Error('no vertex texture fetch');
    this.DIM = dim; this.N = dim * dim;
    this.uvMax = 60;
    this.fade = 0.93;
    this.dt = 0.0033;
    this.speedMul = 1;
    this.dropRate = 0.012;
    this.windTex = [null, null]; this.windReady = false;
    this.trail = [null, null]; this.trailFB = [null, null]; this.tw = 0; this.th = 0;
    this._programs();
    this._quad();
    this._particleBuffer();
    this._positionTextures();
    this.resize();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.posFB[0]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('RGBA8 FBO incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  _compile(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [src, t] of [[vs, gl.VERTEX_SHADER], [fs, gl.FRAGMENT_SHADER]]) {
      const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    return p;
  }
  _programs() {
    const packUnpack = `
      vec2 enc16(float v){ v=fract(v); vec2 e=vec2(v, fract(v*256.0)); e.x-=e.y/256.0; return e; }
      float dec16(vec2 c){ return c.x + c.y/256.0; }`;
    const quadVS = `attribute vec2 p; varying vec2 uv; void main(){ uv=p*0.5+0.5; gl_Position=vec4(p,0.0,1.0); }`;
    this.pUpdate = this._compile(quadVS, `
      precision highp float;
      varying vec2 uv;
      uniform sampler2D u_pos, u_windA, u_windB;
      uniform float u_mix, u_uvMax, u_dt, u_rand, u_drop;
      ${packUnpack}
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453123); }
      void main(){
        vec4 s = texture2D(u_pos, uv);
        float lon = dec16(s.rg)*360.0-180.0;
        float lat = dec16(s.ba)*180.0-90.0;
        vec2 wuv = vec2(mod(lon+360.0,360.0)/360.0, (90.0-lat)/180.0);
        vec4 wa = texture2D(u_windA, wuv), wb = texture2D(u_windB, wuv);
        float u = mix(wa.r-0.5, wb.r-0.5, u_mix)*2.0*u_uvMax;
        float v = mix(wa.g-0.5, wb.g-0.5, u_mix)*2.0*u_uvMax;
        float coslat = max(0.15, cos(lat*0.01745329));
        lon += (u*u_dt)/coslat;
        lat += (v*u_dt);
        lon = mod(lon+180.0,360.0)-180.0;
        float r = hash(uv + u_rand);
        if(r < u_drop || lat > 89.0 || lat < -89.0){         // respawn (probabilistic or out of bounds)
          lon = hash(uv + u_rand + 0.13)*360.0-180.0;
          lat = hash(uv + u_rand + 0.71)*180.0-90.0;
        }
        gl_FragColor = vec4(enc16((lon+180.0)/360.0), enc16((lat+90.0)/180.0));
      }`);
    this.pLines = this._compile(`
      precision highp float;
      attribute vec2 a_uv; attribute float a_end;
      uniform sampler2D u_prev, u_cur;
      uniform vec2 u_res, u_center; uniform float u_R, u_lon0, u_lat0, u_dt;
      varying float v_speed, v_vis;
      float dec16(vec2 c){ return c.x + c.y/256.0; }
      void main(){
        vec4 sp = texture2D(u_prev, a_uv), sc = texture2D(u_cur, a_uv);
        float lonP = dec16(sp.rg)*360.0-180.0, latP = dec16(sp.ba)*180.0-90.0;
        float lonC = dec16(sc.rg)*360.0-180.0, latC = dec16(sc.ba)*180.0-90.0;
        float dlon = lonC-lonP, dlat = latC-latP;
        float jump = abs(dlon)+abs(dlat);
        // respawn/wrap → collapse the segment to a point so it never streaks
        float lon = (a_end < 0.5 && jump < 5.0) ? lonP : lonC;
        float lat = (a_end < 0.5 && jump < 5.0) ? latP : latC;
        float D2R = 0.01745329;
        float p = lat*D2R, l = lon*D2R - u_lon0, p0 = u_lat0;
        float cosc = sin(p0)*sin(p)+cos(p0)*cos(p)*cos(l);
        float x = u_center.x + u_R*cos(p)*sin(l);
        float y = u_center.y - u_R*(cos(p0)*sin(p) - sin(p0)*cos(p)*cos(l));
        v_vis = cosc;
        vec2 clip = vec2(x/u_res.x*2.0-1.0, -(y/u_res.y*2.0-1.0));
        gl_Position = (cosc < 0.0) ? vec4(2.0,2.0,2.0,1.0) : vec4(clip,0.0,1.0);
        float sp2 = sqrt(pow(dlon*cos(latC*D2R),2.0)+dlat*dlat)/max(u_dt,1e-4);
        v_speed = (jump < 5.0) ? sp2 : 0.0;
      }`, `
      precision highp float;
      varying float v_speed, v_vis;
      void main(){
        if(v_vis < 0.0) discard;
        float t = clamp(v_speed/60.0, 0.0, 1.0);
        vec3 c = (t < 0.33) ? mix(vec3(0.60,0.82,0.95), vec3(0.78,0.95,0.78), t/0.33)
               : (t < 0.66) ? mix(vec3(0.78,0.95,0.78), vec3(1.00,0.92,0.55), (t-0.33)/0.33)
                            : vec3(1.00,0.86,0.50);
        gl_FragColor = vec4(c, 0.95);
      }`);
    this.pFade = this._compile(quadVS, `
      precision highp float; varying vec2 uv;
      uniform sampler2D u_tex; uniform float u_fade;
      void main(){ vec4 t = texture2D(u_tex, uv); gl_FragColor = vec4(t.rgb, t.a*u_fade); }`);
    this.pBlit = this._compile(quadVS, `
      precision highp float; varying vec2 uv; uniform sampler2D u_tex;
      void main(){ gl_FragColor = texture2D(u_tex, uv); }`);
  }
  _quad() {
    const gl = this.gl;
    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  }
  _particleBuffer() {
    const gl = this.gl, data = new Float32Array(this.N * 2 * 3);
    let k = 0;
    for (let j = 0; j < this.DIM; j++) for (let i = 0; i < this.DIM; i++) {
      const u = (i + 0.5) / this.DIM, v = (j + 0.5) / this.DIM;
      data[k++] = u; data[k++] = v; data[k++] = 0;
      data[k++] = u; data[k++] = v; data[k++] = 1;
    }
    this.partBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  }
  _mkTex(w, h, data, filter) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data || null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  _positionTextures() {
    const gl = this.gl, D = this.DIM, data = new Uint8Array(D * D * 4);
    const enc = (v, o) => { v = v - Math.floor(v); const hi = Math.floor(v * 256), lo = Math.floor((v * 256 - hi) * 256); data[o] = hi; data[o + 1] = lo; };
    for (let i = 0; i < D * D; i++) { enc(Math.random(), i * 4); enc(Math.random(), i * 4 + 2); }
    this.pos = [this._mkTex(D, D, data, gl.NEAREST), this._mkTex(D, D, null, gl.NEAREST)];
    this.posFB = [gl.createFramebuffer(), gl.createFramebuffer()];
    for (let n = 0; n < 2; n++) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.posFB[n]); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pos[n], 0); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.cur = 0;
  }
  resize() {
    const gl = this.gl, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.cv.clientWidth * dpr)), h = Math.max(1, Math.round(this.cv.clientHeight * dpr));
    if (w === this.tw && h === this.th) return;
    this.cv.width = w; this.cv.height = h; this.tw = w; this.th = h;
    for (let n = 0; n < 2; n++) {
      this.trail[n] = this._mkTex(w, h, null, gl.LINEAR);
      this.trailFB[n] = this.trailFB[n] || gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFB[n]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.trail[n], 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.trailCur = 0;
  }
  clear() {
    const gl = this.gl;
    for (let n = 0; n < 2; n++) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFB[n]); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  }
  setWind(header, frameA, frameB) {
    const gl = this.gl, { nx, ny } = header, k = this.uvMax;
    const pack = (fr) => {
      const d = new Uint8Array(nx * ny * 4);
      for (let i = 0; i < nx * ny; i++) {
        d[i * 4] = Math.max(0, Math.min(255, Math.round((fr.u[i] / (2 * k) + 0.5) * 255)));
        d[i * 4 + 1] = Math.max(0, Math.min(255, Math.round((fr.v[i] / (2 * k) + 0.5) * 255)));
        d[i * 4 + 3] = 255;
      }
      return d;
    };
    for (let n = 0; n < 2; n++) {
      const fr = n === 0 ? frameA : frameB;
      if (!this.windTex[n]) this.windTex[n] = this._mkTex(nx, ny, pack(fr), gl.LINEAR);
      else { gl.bindTexture(gl.TEXTURE_2D, this.windTex[n]); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, nx, ny, 0, gl.RGBA, gl.UNSIGNED_BYTE, pack(fr)); }
      gl.bindTexture(gl.TEXTURE_2D, this.windTex[n]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    this.windReady = true;
  }
  _bindQuadAttrib(prog) {
    const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    const l = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
  }
  update(globe, ft) {
    if (!this.windReady) return;
    const gl = this.gl, D2R = Math.PI / 180;
    const src = this.cur, dst = 1 - this.cur;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.posFB[dst]);
    gl.viewport(0, 0, this.DIM, this.DIM);
    gl.useProgram(this.pUpdate); this._bindQuadAttrib(this.pUpdate);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.pos[src]); gl.uniform1i(gl.getUniformLocation(this.pUpdate, 'u_pos'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.windTex[0]); gl.uniform1i(gl.getUniformLocation(this.pUpdate, 'u_windA'), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.windTex[1]); gl.uniform1i(gl.getUniformLocation(this.pUpdate, 'u_windB'), 2);
    gl.uniform1f(gl.getUniformLocation(this.pUpdate, 'u_mix'), ft - Math.floor(ft));
    gl.uniform1f(gl.getUniformLocation(this.pUpdate, 'u_uvMax'), this.uvMax);
    gl.uniform1f(gl.getUniformLocation(this.pUpdate, 'u_dt'), this.dt * this.speedMul);
    gl.uniform1f(gl.getUniformLocation(this.pUpdate, 'u_rand'), Math.random() * 1000);
    gl.uniform1f(gl.getUniformLocation(this.pUpdate, 'u_drop'), this.dropRate);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const tp = this.trailCur, tn = 1 - this.trailCur;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFB[tn]);
    gl.viewport(0, 0, this.tw, this.th);
    gl.useProgram(this.pFade); this._bindQuadAttrib(this.pFade);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.trail[tp]); gl.uniform1i(gl.getUniformLocation(this.pFade, 'u_tex'), 0);
    gl.uniform1f(gl.getUniformLocation(this.pFade, 'u_fade'), this.fade);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.pLines);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuf);
    const la = gl.getAttribLocation(this.pLines, 'a_uv'), lb = gl.getAttribLocation(this.pLines, 'a_end');
    gl.enableVertexAttribArray(la); gl.vertexAttribPointer(la, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(lb); gl.vertexAttribPointer(lb, 1, gl.FLOAT, false, 12, 8);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.pos[src]); gl.uniform1i(gl.getUniformLocation(this.pLines, 'u_prev'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.pos[dst]); gl.uniform1i(gl.getUniformLocation(this.pLines, 'u_cur'), 1);
    gl.uniform2f(gl.getUniformLocation(this.pLines, 'u_res'), this.tw, this.th);
    gl.uniform2f(gl.getUniformLocation(this.pLines, 'u_center'), this.tw / 2, this.th / 2);
    gl.uniform1f(gl.getUniformLocation(this.pLines, 'u_R'), globe.R * (this.tw / this.cv.clientWidth));
    gl.uniform1f(gl.getUniformLocation(this.pLines, 'u_lon0'), globe.lon0 * D2R);
    gl.uniform1f(gl.getUniformLocation(this.pLines, 'u_lat0'), globe.lat0 * D2R);
    gl.uniform1f(gl.getUniformLocation(this.pLines, 'u_dt'), this.dt * this.speedMul);
    gl.drawArrays(gl.LINES, 0, this.N * 2);
    gl.disableVertexAttribArray(lb);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.tw, this.th);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.pBlit); this._bindQuadAttrib(this.pBlit);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.trail[tn]); gl.uniform1i(gl.getUniformLocation(this.pBlit, 'u_tex'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.cur = dst; this.trailCur = tn;
  }
}
window.GPUParticles = GPUParticles;
