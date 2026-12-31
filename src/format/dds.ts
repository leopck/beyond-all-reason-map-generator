import { compressedSize, DXT1_BLOCK_BYTES, DXT5_BLOCK_BYTES, halveImage, type Image, writeDxt1, writeDxt5 } from './dxt.ts';

const HEADER_BYTES = 128;
const CAPS_PIXEL_FORMAT_SIZE_LINEAR_MIPMAPS = 0x000a1007;
const PIXEL_FORMAT_FOURCC = 0x4;
const SURFACE_COMPLEX_TEXTURE_MIPMAP = 0x00401008;

export type DdsFormat = 'DXT1' | 'DXT5';

/**
 * Encodes a DDS file with a full mipmap chain. The engine turns every DDS upside down while loading
 * (CBitmap::Load passes flipDDS), so the rows are stored bottom-up to come out the right way.
 */
export function encodeDds(image: Image, format: DdsFormat): Uint8Array {
  const levels = [flipRows(image)];
  while (levels[levels.length - 1].width > 1 || levels[levels.length - 1].height > 1) {
    levels.push(halveImage(levels[levels.length - 1]));
  }
  const blockBytes = format === 'DXT1' ? DXT1_BLOCK_BYTES : DXT5_BLOCK_BYTES;
  const sizes = levels.map(({ width, height }) => compressedSize(width, height, blockBytes));
  const file = new Uint8Array(HEADER_BYTES + sizes.reduce((sum, size) => sum + size, 0));
  writeHeader(file, image, format, sizes[0], levels.length);
  const writeLevel = format === 'DXT1' ? writeDxt1 : writeDxt5;
  let offset = HEADER_BYTES;
  for (const level of levels) offset = writeLevel(level, file, offset);
  return file;
}

function writeHeader(file: Uint8Array, image: Image, format: DdsFormat, topLevelBytes: number, levelCount: number): void {
  const encoder = new TextEncoder();
  file.set(encoder.encode('DDS '));
  file.set(encoder.encode(format), 84);
  const view = new DataView(file.buffer);
  const fields: [offset: number, value: number][] = [
    [4, 124], [8, CAPS_PIXEL_FORMAT_SIZE_LINEAR_MIPMAPS], [12, image.height], [16, image.width],
    [20, topLevelBytes], [28, levelCount], [76, 32], [80, PIXEL_FORMAT_FOURCC], [108, SURFACE_COMPLEX_TEXTURE_MIPMAP],
  ];
  for (const [offset, value] of fields) view.setUint32(offset, value, true);
}

function flipRows(image: Image): Image {
  const stride = image.width * image.channels;
  const data = new Uint8Array(image.data.length);
  for (let row = 0; row < image.height; row++) {
    data.set(image.data.subarray(row * stride, (row + 1) * stride), (image.height - 1 - row) * stride);
  }
  return { ...image, data };
}
