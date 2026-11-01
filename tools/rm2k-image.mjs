// RPG Maker 2000/2003 image files -> PNG. The editor stores art as palette BMPs (and, in some games, as XYZ files: "XYZ1" +
// zlib of width, height, a 256-entry RGB palette and one palette index per pixel). Browsers cannot use palette index 0 as the
// transparent colour the way the engine does for charsets, chipsets, faces and most pictures, so the converter turns each
// file into a PNG with that entry fully transparent (EasyRPG's Bitmap does the same for palette images).
import { deflateSync, inflateSync, crc32 } from 'node:zlib';

// An 8-bit (or 1/4-bit) palette BMP, or a 24/32-bit one (no transparency: the engine treats those as opaque).
export function decodeBmp(buffer) {
  if (buffer.length < 54 || buffer.toString('latin1', 0, 2) !== 'BM') throw new Error('not a BMP file');
  const dataOffset = buffer.readUInt32LE(10);
  const headerSize = buffer.readUInt32LE(14);
  if (headerSize < 40) throw new Error(`unsupported BMP header (${headerSize} bytes)`);
  const width = buffer.readInt32LE(18);
  let height = buffer.readInt32LE(22);
  const bitsPerPixel = buffer.readUInt16LE(28);
  const compression = buffer.readUInt32LE(30);
  if (compression !== 0) throw new Error(`compressed BMP (type ${compression}) is not supported`);
  const topDown = height < 0;
  height = Math.abs(height);
  if (!(width > 0 && height > 0)) throw new Error('empty BMP');
  const stride = Math.floor((width * bitsPerPixel + 31) / 32) * 4;
  const colors = [];
  if (bitsPerPixel <= 8) {
    const count = buffer.readUInt32LE(46) || (1 << bitsPerPixel);
    for (let i = 0; i < count; i++) {
      const at = 14 + headerSize + i * 4;
      colors.push([buffer[at + 2], buffer[at + 1], buffer[at]]);
    }
  }
  const indices = bitsPerPixel <= 8 ? new Uint8Array(width * height) : null;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = dataOffset + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4;
      if (bitsPerPixel === 8) { const index = buffer[row + x]; indices[y * width + x] = index; const c = colors[index] || [0, 0, 0]; rgba.set([c[0], c[1], c[2], 255], out); }
      else if (bitsPerPixel === 4) { const byte = buffer[row + (x >> 1)]; const index = x & 1 ? byte & 15 : byte >> 4; indices[y * width + x] = index; const c = colors[index] || [0, 0, 0]; rgba.set([c[0], c[1], c[2], 255], out); }
      else if (bitsPerPixel === 1) { const index = (buffer[row + (x >> 3)] >> (7 - (x & 7))) & 1; indices[y * width + x] = index; const c = colors[index] || [0, 0, 0]; rgba.set([c[0], c[1], c[2], 255], out); }
      else if (bitsPerPixel === 24 || bitsPerPixel === 32) { const at = row + x * (bitsPerPixel / 8); rgba.set([buffer[at + 2], buffer[at + 1], buffer[at], 255], out); }
      else throw new Error(`unsupported BMP depth ${bitsPerPixel}`);
    }
  }
  return { width, height, rgba, indices };
}

// "XYZ1" + zlib(width u16, height u16, 256 x RGB, width*height palette indices).
export function decodeXyz(buffer) {
  if (buffer.length < 8 || buffer.toString('latin1', 0, 4) !== 'XYZ1') throw new Error('not an XYZ file');
  const data = inflateSync(buffer.subarray(4));
  const width = data.readUInt16LE(0), height = data.readUInt16LE(2);
  if (data.length < 4 + 768 + width * height) throw new Error('truncated XYZ file');
  const indices = new Uint8Array(width * height);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const index = data[4 + 768 + i];
    indices[i] = index;
    rgba.set([data[4 + index * 3], data[5 + index * 3], data[6 + index * 3], 255], i * 4);
  }
  return { width, height, rgba, indices };
}

const chunk = (type, body) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
};

// 8-bit RGBA PNG, one filter-0 scanline at a time.
export function encodePng({ width, height, rgba }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bits per channel, RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(rows, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// A BMP or XYZ file as PNG bytes. `transparent` makes palette entry 0 see-through (palette images only: a 24-bit BMP has none).
export function toPng(buffer, extension, { transparent = true } = {}) {
  const image = extension.toLowerCase() === '.xyz' ? decodeXyz(buffer) : decodeBmp(buffer);
  if (transparent && image.indices) for (let i = 0; i < image.indices.length; i++) if (image.indices[i] === 0) image.rgba[i * 4 + 3] = 0;
  return encodePng(image);
}
