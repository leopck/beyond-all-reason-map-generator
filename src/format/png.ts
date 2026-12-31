import type { HeightImage } from '../height-layer.ts';

/** Reads and writes the PNG kinds that carry height maps, at their full 16 bits; browsers only decode 8. */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_PIXELS = 8192 * 8192;
/** Channels per color type: gray, RGB, gray with alpha, RGB with alpha. */
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export class PngError extends Error {
  override readonly name = 'PngError';
}

/** A valid PNG of a kind this reader leaves to the browser: palettes, interlacing, fewer than 8 bits. */
export class UnsupportedPngError extends PngError {}

export function isPng(file: Uint8Array): boolean {
  return SIGNATURE.every((byte, i) => file[i] === byte);
}

async function transform(data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
}

interface Header {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
}

export async function decodePng(file: Uint8Array): Promise<HeightImage> {
  if (!isPng(file)) throw new PngError('this is not a PNG file');
  const { header, compressed } = readChunks(file);
  const { width, height, bitDepth, colorType } = header;
  const channels = CHANNELS[colorType];
  let rows: Uint8Array;
  try {
    rows = await transform(compressed, new DecompressionStream('deflate'));
  } catch (cause) {
    throw new PngError('the PNG file is damaged', { cause });
  }
  const pixelBytes = (channels * bitDepth) / 8;
  if (rows.length < (width * pixelBytes + 1) * height) throw new PngError('the PNG file is cut off');
  const samples = undoFilters(rows, width * pixelBytes, height, pixelBytes);
  return readSamples(samples, header, channels);
}

function readChunks(file: Uint8Array): { header: Header; compressed: Uint8Array<ArrayBuffer> } {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let header: Header | undefined;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = SIGNATURE.length; offset + 12 <= file.length;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...file.subarray(offset + 4, offset + 8));
    if (offset + 12 + length > file.length) throw new PngError('the PNG file is cut off');
    if (type === 'IHDR') header = readHeader(view, offset + 8);
    if (type === 'IDAT') parts.push(new Uint8Array(file.subarray(offset + 8, offset + 8 + length)));
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!header || parts.length === 0) throw new PngError('the PNG file has no picture');
  const compressed = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let position = 0;
  for (const part of parts) {
    compressed.set(part, position);
    position += part.length;
  }
  return { header, compressed };
}

function readHeader(view: DataView, offset: number): Header {
  const header = {
    width: view.getUint32(offset), height: view.getUint32(offset + 4),
    bitDepth: view.getUint8(offset + 8), colorType: view.getUint8(offset + 9),
  };
  const isInterlaced = view.getUint8(offset + 12) !== 0;
  if (header.width < 2 || header.height < 2) throw new PngError('the picture must be at least 2 x 2 pixels');
  if (header.width * header.height > MAX_PIXELS) throw new PngError('the picture is larger than 8192 x 8192 pixels');
  if (!(header.colorType in CHANNELS) || header.bitDepth < 8 || isInterlaced) {
    throw new UnsupportedPngError('this kind of PNG is not supported; save it as 8 or 16 bit grayscale without interlacing');
  }
  return header;
}

function undoFilters(rows: Uint8Array, rowBytes: number, height: number, pixelBytes: number): Uint8Array {
  const result = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row++) {
    const source = row * (rowBytes + 1);
    const filter = rows[source];
    if (filter > 4) throw new PngError('the PNG file is damaged');
    const start = row * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= pixelBytes ? result[start + i - pixelBytes] : 0;
      const up = row > 0 ? result[start + i - rowBytes] : 0;
      const upLeft = row > 0 && i >= pixelBytes ? result[start + i - rowBytes - pixelBytes] : 0;
      const predicted = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1
        : filter === 4 ? predictPaeth(left, up, upLeft) : 0;
      result[start + i] = rows[source + 1 + i] + predicted;
    }
  }
  return result;
}

function predictPaeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

function readSamples(samples: Uint8Array, { width, height, bitDepth }: Header, channels: number): HeightImage {
  const sampleBytes = bitDepth / 8;
  const highest = bitDepth === 16 ? 65535 : 255;
  const read = (index: number): number =>
    (bitDepth === 16 ? (samples[index * sampleBytes] << 8) | samples[index * sampleBytes + 1] : samples[index]) / highest;
  const count = width * height;
  const colors = channels >= 3 ? 3 : 1;
  const values = Float32Array.from({ length: count }, (_, i) =>
    (colors === 1 ? read(i * channels)
      : 0.299 * read(i * channels) + 0.587 * read(i * channels + 1) + 0.114 * read(i * channels + 2)));
  if (channels === colors) return { width, height, bitDepth, values };
  const opacity = Float32Array.from({ length: count }, (_, i) => read(i * channels + colors));
  return { width, height, bitDepth, values, opacity };
}

/** Writes 16-bit grayscale, with an alpha channel when opacity is given. */
export async function encodePng({ width, height, values, opacity }: Omit<HeightImage, 'bitDepth'>): Promise<Uint8Array<ArrayBuffer>> {
  const pixelBytes = opacity ? 4 : 2;
  const rowBytes = width * pixelBytes;
  const samples = new Uint8Array(rowBytes * height);
  const view = new DataView(samples.buffer);
  for (let i = 0; i < width * height; i++) {
    view.setUint16(i * pixelBytes, Math.round(values[i] * 65535));
    if (opacity) view.setUint16(i * pixelBytes + 2, Math.round(opacity[i] * 65535));
  }
  const rows = new Uint8Array((rowBytes + 1) * height);
  for (let row = 0; row < height; row++) {
    const target = row * (rowBytes + 1);
    rows[target] = 2; // Each byte is stored as the difference from the row above.
    for (let i = 0; i < rowBytes; i++) {
      rows[target + 1 + i] = samples[row * rowBytes + i] - (row > 0 ? samples[(row - 1) * rowBytes + i] : 0);
    }
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([16, opacity ? 4 : 0, 0, 0, 0], 8);
  const parts = [
    new Uint8Array(SIGNATURE), createChunk('IHDR', header),
    createChunk('IDAT', await transform(rows, new CompressionStream('deflate'))), createChunk('IEND', new Uint8Array()),
  ];
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

function createChunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(data.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(new TextEncoder().encode(type), 4);
  chunk.set(data, 8);
  view.setUint32(data.length + 8, computeCrc(chunk.subarray(4, data.length + 8)));
  return chunk;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function computeCrc(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
