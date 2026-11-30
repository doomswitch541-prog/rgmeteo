/* rgmeteo — orthographic globe: project (lon,lat)->screen, invert screen->(lon,lat)
 * for click-to-read, and drag-to-rotate. Standard orthographic math (Snyder), y-up
 * corrected for canvas y-down. No dependencies. */
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
class Globe {
  constructor(cx, cy, radius) {
    this.cx = cx; this.cy = cy; this.R = radius;
    this.lon0 = -90;   // rotation (center longitude) — start over the Americas / Gulf
    this.lat0 = 25;    // rotation (center latitude)
  }
  resize(cx, cy, radius) { this.cx = cx; this.cy = cy; this.R = radius; }
  rotate(dLonDeg, dLatDeg) {
    this.lon0 += dLonDeg;
    this.lat0 = clamp(this.lat0 + dLatDeg, -89, 89);
    if (this.lon0 > 180) this.lon0 -= 360;
    if (this.lon0 < -180) this.lon0 += 360;
  }
  // -> { x, y, visible }  (visible=false means back of the globe)
  project(lon, lat) {
    const l = (lon - this.lon0) * D2R, p = lat * D2R, p0 = this.lat0 * D2R;
    const cosc = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l);
    const x = this.cx + this.R * Math.cos(p) * Math.sin(l);
    const y = this.cy - this.R * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l));
    return { x, y, visible: cosc >= 0 };
  }
  // screen -> { lon, lat } or null if the point is off the globe disc
  invert(px, py) {
    const x = px - this.cx, y = -(py - this.cy);
    const rho = Math.hypot(x, y);
    if (rho > this.R) return null;
    const p0 = this.lat0 * D2R;
    if (rho < 1e-6) return { lon: this.lon0, lat: this.lat0 };
    const c = Math.asin(clamp(rho / this.R, -1, 1));
    const sinc = Math.sin(c), cosc = Math.cos(c);
    const lat = Math.asin(clamp(cosc * Math.sin(p0) + (y * sinc * Math.cos(p0)) / rho, -1, 1)) * R2D;
    let lon = this.lon0 + Math.atan2(x * sinc, rho * cosc * Math.cos(p0) - y * sinc * Math.sin(p0)) * R2D;
    lon = ((lon + 180) % 360 + 360) % 360 - 180;   // normalize to [-180,180)
    return { lon, lat };
  }
}
window.Globe = Globe;
