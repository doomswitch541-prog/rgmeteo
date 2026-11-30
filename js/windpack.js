/* rgmeteo — reads one small wind file (lib/windpack.js made it) back into a frame of arrays, and
 * says which of the euro's hours cover a stretch of time. */
window.rgUnpackWind = async function rgUnpackWind(blob) {
  const b = new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const hl = new DataView(b.buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + hl)));
  const { nx, ny, fields } = head, n = nx * ny, low = 4 + hl, high = low + n * fields.length;
  if (b.length !== high + n * fields.length) throw new Error('it came through short');
  const frame = {};
  fields.forEach(([k, step], f) => {
    const out = new Float32Array(n);
    let first = 0;                                          // the value at the start of the row above
    for (let y = 0; y < ny; y++) {
      let q = first;
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x, d = b[low + f * n + i] | (b[high + f * n + i] << 8);
        q += (d >>> 1) ^ -(d & 1);
        if (x === 0) first = q;
        out[i] = q * step;
      }
    }
    frame[k] = out;
  });
  return frame;
};
// The euro starts at a different hour than GFS, so its hours get picked by the real time they're for.
// t0 and t1 are GFS's first and last hour; step = how many hours apart.
window.rgEuroHours = (cycleISO, hours, t0, t1, step) => {
  const c = Date.parse(cycleISO), a = (t0 - c) / 3600e3, b = (t1 - c) / 3600e3;
  const got = hours.filter((h) => h >= a && h <= b && (h - a) % step === 0);
  if (!got.length) throw new Error("The euro's newest run doesn't reach these hours.");
  return got;
};
