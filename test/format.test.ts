import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeDds } from '../src/format/dds.ts';
import { type Image, writeDxt1, writeDxt5 } from '../src/format/dxt.ts';
import { toLua } from '../src/format/lua.ts';
import { createTileFile, encodeMapFile, type MapFileContents, TILE_BYTES, TILE_FILE_HEADER_BYTES } from '../src/format/smf.ts';

function decodeColors(block: Uint8Array): number[][] {
  const color0 = block[0] | (block[1] << 8);
  const color1 = block[2] | (block[3] << 8);
  const unpack = (c: number): number[] => [((c >> 11) * 255) / 31, (((c >> 5) & 63) * 255) / 63, ((c & 31) * 255) / 31];
  const [a, b] = [unpack(color0), unpack(color1)];
  const mix = (t: number): number[] => a.map((value, i) => value + (b[i] - value) * t);
  const palette = [a, b, mix(1 / 3), mix(2 / 3)];
  return Array.from({ length: 16 }, (_, i) => palette[(block[4 + (i >> 2)] >> ((i & 3) * 2)) & 3]);
}

function createImage(width: number, height: number, channels: 3 | 4, pixel: (x: number, y: number) => number[]): Image {
  const data = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) data.set(pixel(i % width, Math.floor(i / width)), i * channels);
  return { width, height, channels, data };
}

test('DXT1 reproduces gradients in every channel direction, including opposed ones', () => {
  const gradients = [
    (t: number): number[] => [40 + t * 90, 60 + t * 80, 30 + t * 70],
    (t: number): number[] => [200 - t * 90, 60 + t * 80, 180 - t * 70],
    (t: number): number[] => [120, 90, 60 + t * 40],
  ];
  for (const gradient of gradients) {
    const image = createImage(4, 4, 3, (x, y) => gradient((x + y) / 6));
    const block = new Uint8Array(8);
    writeDxt1(image, block, 0);
    decodeColors(block).forEach((color, i) => color.forEach((value, c) =>
      assert.ok(Math.abs(value - image.data[i * 3 + c]) < 22, `pixel ${i} channel ${c}: ${value} vs ${image.data[i * 3 + c]}`)));
  }
});

test('DXT1 blocks never use the transparent palette mode', () => {
  const image = createImage(64, 64, 3, (x, y) => [(x * 37 + y * 11) % 256, (x * y) % 256, (y * 53) % 256]);
  const blocks = new Uint8Array(16 * 16 * 8);
  writeDxt1(image, blocks, 0);
  for (let i = 0; i < blocks.length; i += 8) {
    const color0 = blocks[i] | (blocks[i + 1] << 8);
    const color1 = blocks[i + 2] | (blocks[i + 3] << 8);
    const usesFourthEntry = blocks.subarray(i + 4, i + 8).some((byte) => (byte & (byte >> 1) & 0x55) !== 0);
    assert.ok(color0 > color1 || !usesFourthEntry);
  }
});

test('DXT5 keeps alpha within one interpolation step', () => {
  const image = createImage(4, 4, 4, (x, y) => [0, 0, 0, 20 + (y * 4 + x) * 14]);
  const block = new Uint8Array(16);
  writeDxt5(image, block, 0);
  const [high, low] = block;
  const bits = block.subarray(2, 8).reduce((sum, byte, i) => sum + BigInt(byte) * (1n << BigInt(i * 8)), 0n);
  for (let i = 0; i < 16; i++) {
    const index = Number((bits >> BigInt(i * 3)) & 7n);
    const level = index === 0 ? 0 : index === 1 ? 7 : index - 1;
    const alpha = high + ((low - high) * level) / 7;
    assert.ok(Math.abs(alpha - image.data[i * 4 + 3]) <= 16);
  }
});

test('DDS files store the bottom row first and a mipmap for every size down to 1x1', () => {
  const image = createImage(16, 8, 3, (_, y) => (y < 4 ? [255, 0, 0] : [0, 0, 255]));
  const file = encodeDds(image, 'DXT1');
  assert.equal(new DataView(file.buffer).getUint32(28, true), 5);
  assert.equal(file.length, 128 + (8 + 2 + 1 + 1 + 1) * 8);
  assert.deepEqual(decodeColors(file.subarray(128, 136))[0], [0, 0, 255]);
});

function createContents(overrides: Partial<MapFileContents> = {}): MapFileContents {
  const heights = Float32Array.from({ length: 129 * 129 }, (_, i) => -50 + (i % 300));
  return {
    mapId: 7, squaresX: 128, squaresZ: 128, minHeight: -60, maxHeight: 260, heights,
    typeMap: new Uint8Array(64 * 64), metalMap: new Uint8Array(64 * 64), grassMap: new Uint8Array(32 * 32),
    minimap: createImage(1024, 1024, 3, () => [90, 90, 90]),
    features: [{ name: 'geovent', x: 100, z: 200, heading: 0 }],
    tileFileName: 'test.smt',
    ...overrides,
  };
}

test('map files keep heights within one 16-bit step', () => {
  const contents = createContents();
  const view = new DataView(encodeMapFile(contents).buffer);
  const offset = view.getInt32(52, true);
  for (let i = 0; i < contents.heights.length; i += 97) {
    const height = -60 + (view.getUint16(offset + i * 2, true) * 320) / 65536;
    assert.ok(Math.abs(height - contents.heights[i]) <= 320 / 65536);
  }
});

test('map files give every ground cell its own tile', () => {
  const file = encodeMapFile(createContents());
  const view = new DataView(file.buffer);
  const indexOffset = file.indexOf(0, view.getInt32(60, true) + 12) + 1;
  for (let i = 0; i < 1024; i++) assert.equal(view.getInt32(indexOffset + i * 4, true), i);
  assert.equal(createTileFile(1024).length, TILE_FILE_HEADER_BYTES + 1024 * TILE_BYTES);
});

test('map files reject heights outside the declared range and wrongly sized layers', () => {
  assert.throws(() => encodeMapFile(createContents({ maxHeight: 100 })), RangeError);
  assert.throws(() => encodeMapFile(createContents({ metalMap: new Uint8Array(10) })), /metalMap must hold 4096/);
});

test('Lua strings cannot break out of their quotes', () => {
  assert.equal(toLua('a"b\\c\n'), '"a\\"b\\\\c\\010"');
  assert.equal(toLua({ 0: { startPos: { x: 1.5 } }, 'odd key': true }), '{ [0] = { startPos = { x = 1.5 } }, ["odd key"] = true }');
  assert.throws(() => toLua(Number.NaN), RangeError);
});
