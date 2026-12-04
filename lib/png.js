/* ============================================================================
   lib/png.js — streaming PNG encoder.
   Browsers cap canvas size (Safari at ~16.7 MP), so a 300 dpi A2 poster
   (~35 MP) cannot come out of canvas.toBlob. This encoder takes the image a
   few rows at a time, deflates them with the native CompressionStream and
   writes RGB 8-bit PNG chunks, including a pHYs chunk so the file opens at
   the right physical size in InDesign, Illustrator and Photoshop.

   LP.PNGWriter(width, height, dpi)
     await w.writeRows(rgbBytes, rowCount)   // top-down, 3 bytes per pixel
     const blob = await w.finish()
   ========================================================================= */
(function (LP) {

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes, crc = 0xFFFFFFFF) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return crc;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) ^ 0xFFFFFFFF) >>> 0);
  return out;
}

LP.canStreamPNG = () => typeof CompressionStream === 'function';

LP.PNGWriter = function (width, height, dpi) {
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])];

  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width); hv.setUint32(4, height);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // colour type: truecolour RGB
  parts.push(chunk('IHDR', ihdr));

  // pHYs: pixels per metre, unit = metre.
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(9);
  const pv = new DataView(phys.buffer);
  pv.setUint32(0, ppm); pv.setUint32(4, ppm); phys[8] = 1;
  parts.push(chunk('pHYs', phys));

  // sRGB, perceptual intent.
  parts.push(chunk('sRGB', new Uint8Array([0])));

  // 'deflate' in CompressionStream is the zlib wrapper, which is what IDAT wants.
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // Each compressed piece becomes its own IDAT; decoders concatenate them.
      for (let off = 0; off < value.length; off += 1 << 20)
        parts.push(chunk('IDAT', value.subarray(off, Math.min(value.length, off + (1 << 20)))));
    }
  })();

  const stride = width * 3;
  let prev = new Uint8Array(stride);
  let written = 0;

  // Paeth filter: smooth gradients compress far better than unfiltered.
  function filterRow(row) {
    const out = new Uint8Array(stride + 1);
    out[0] = 4;
    for (let i = 0; i < stride; i++) {
      const a = i >= 3 ? row[i - 3] : 0, b = prev[i], c = i >= 3 ? prev[i - 3] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      out[i + 1] = (row[i] - pred) & 0xFF;
    }
    prev = row;
    return out;
  }

  this.writeRows = async (rgb, rows) => {
    const block = new Uint8Array(rows * (stride + 1));
    for (let r = 0; r < rows; r++) {
      const row = rgb.slice(r * stride, (r + 1) * stride);
      block.set(filterRow(row), r * (stride + 1));
    }
    written += rows;
    await writer.ready;
    await writer.write(block);
  };

  this.finish = async () => {
    if (written !== height) throw new Error(`PNG expected ${height} rows, got ${written}`);
    await writer.close();
    await pump;
    parts.push(chunk('IEND', new Uint8Array(0)));
    return new Blob(parts, { type: 'image/png' });
  };
};

})(window.LP = window.LP || {});
