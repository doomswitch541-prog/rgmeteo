/* rgmeteo — reads one small wind file (lib/windpack.js made it) back into a frame of arrays. */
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
