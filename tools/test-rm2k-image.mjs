// RPG Maker 2000/2003 BMP/XYZ -> PNG (tools/rm2k-image.mjs): synthetic palette BMP and XYZ files, plus every .bmp of the
// installed projects under RPGM_versions/ when present. Run: node tools/test-rm2k-image.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { decodeBmp, decodeXyz, encodePng, toPng } from './rm2k-image.mjs';

// A 3x2 8-bit BMP, bottom-up, palette 0 black / 1 red / 2 green; rows are padded to 4 bytes.
function makeBmp(width, height, pixels, palette) {
  const stride = Math.ceil(width / 4) * 4;
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[(height - 1 - y) * stride + x] = pixels[y * width + x];
  const header = Buffer.alloc(54 + palette.length * 4);
  header.write('BM', 0); header.writeUInt32LE(header.length + data.length, 2); header.writeUInt32LE(header.length, 10);
  header.writeUInt32LE(40, 14); header.writeInt32LE(width, 18); header.writeInt32LE(height, 22); header.writeUInt16LE(1, 26); header.writeUInt16LE(8, 28);
  header.writeUInt32LE(palette.length, 46);
  palette.forEach(([r, g, b], i) => { header[54 + i * 4] = b; header[55 + i * 4] = g; header[56 + i * 4] = r; });
  return Buffer.concat([header, data]);
}

// Decodes our own PNG output back to RGBA (filter 0 only, as encodePng writes).
function readPng(png) {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  let at = 8, width = 0, height = 0; const idat = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); assert.equal(body[8], 8); assert.equal(body[9], 6); }
    if (type === 'IDAT') idat.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) { assert.equal(raw[y * (width * 4 + 1)], 0, 'filter 0'); raw.copy(rgba, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)); }
  return { width, height, rgba };
}

let checks = 0;
const palette = [[0, 0, 0], [255, 0, 0], [0, 255, 0]];
const bmp = makeBmp(3, 2, [0, 1, 2, 2, 1, 0], palette);
const decoded = decodeBmp(bmp);
assert.equal(decoded.width, 3); assert.equal(decoded.height, 2); checks += 2;
assert.deepEqual([...decoded.indices], [0, 1, 2, 2, 1, 0], 'rows come out top-down'); checks++;

const png = readPng(toPng(bmp, '.bmp'));
assert.equal(png.width, 3); assert.equal(png.height, 2); checks += 2;
assert.deepEqual([...png.rgba.subarray(0, 4)], [0, 0, 0, 0], 'palette entry 0 is transparent'); checks++;
assert.deepEqual([...png.rgba.subarray(4, 8)], [255, 0, 0, 255], 'other entries are opaque'); checks++;
assert.deepEqual([...readPng(toPng(bmp, '.bmp', { transparent: false })).rgba.subarray(0, 4)], [0, 0, 0, 255], 'opaque on request'); checks++;

const xyzBody = Buffer.alloc(4 + 768 + 4);
xyzBody.writeUInt16LE(2, 0); xyzBody.writeUInt16LE(2, 2);
palette.forEach(([r, g, b], i) => { xyzBody[4 + i * 3] = r; xyzBody[5 + i * 3] = g; xyzBody[6 + i * 3] = b; });
[0, 1, 2, 1].forEach((index, i) => { xyzBody[4 + 768 + i] = index; });
const xyz = Buffer.concat([Buffer.from('XYZ1'), deflateSync(xyzBody)]);
const fromXyz = readPng(toPng(xyz, '.xyz'));
assert.equal(fromXyz.width, 2); assert.deepEqual([...fromXyz.rgba.subarray(8, 12)], [0, 255, 0, 255]); assert.equal(fromXyz.rgba[3], 0); checks += 3;

assert.throws(() => decodeBmp(Buffer.from('not an image')), /not a BMP/); checks++;
assert.ok(encodePng({ width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) }).length > 40); checks++;

// Real projects: every BMP under a RPG Maker 2000/2003 folder decodes (compressed ones are reported, not failed).
const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const games = join(root, 'RPGM_versions');
let real = 0, skipped = 0;
if (existsSync(games)) {
  for (const game of readdirSync(games, { withFileTypes: true })) {
    if (!game.isDirectory() || !existsSync(join(games, game.name, 'RPG_RT.ldb'))) continue;
    for (const folder of ['ChipSet', 'CharSet', 'Picture', 'FaceSet', 'Panorama', 'Title']) {
      const dir = join(games, game.name, folder);
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir).filter(name => /\.bmp$/i.test(name))) {
        const source = readFileSync(join(dir, file));
        try { const out = readPng(toPng(source, '.bmp')); assert.equal(out.width, source.readInt32LE(18)); real++; }
        catch (error) { if (/compressed|unsupported/.test(error.message)) skipped++; else throw new Error(`${game.name}/${folder}/${file}: ${error.message}`); }
      }
    }
  }
}
console.log(`rm2k-image ok: ${checks} synthetic checks, ${real} real BMP(s) decoded${skipped ? `, ${skipped} unsupported` : ''}`);
