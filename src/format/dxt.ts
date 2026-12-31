/** DXT1 and DXT5 block compression, and the mipmap chains the engine expects. */

export const DXT1_BLOCK_BYTES = 8;
export const DXT5_BLOCK_BYTES = 16;

/** Row-major pixels with 3 (RGB) or 4 (RGBA) bytes each. */
export interface Image {
  readonly width: number;
  readonly height: number;
  readonly channels: 3 | 4;
  readonly data: Uint8Array;
}

function packRgb565(r: number, g: number, b: number): number {
  return (Math.round((r * 31) / 255) << 11) | (Math.round((g * 63) / 255) << 5) | Math.round((b * 31) / 255);
}

const blockPixels = new Uint8Array(16 * 4);

/** Copies a 4x4 block; pixels past the image edge repeat the last row or column. */
function loadBlock({ width, height, channels, data }: Image, left: number, top: number): void {
  for (let y = 0, out = 0; y < 4; y++) {
    const row = Math.min(top + y, height - 1) * width;
    for (let x = 0; x < 4; x++, out += 4) {
      const i = (row + Math.min(left + x, width - 1)) * channels;
      blockPixels[out] = data[i];
      blockPixels[out + 1] = data[i + 1];
      blockPixels[out + 2] = data[i + 2];
      blockPixels[out + 3] = channels === 4 ? data[i + 3] : 255;
    }
  }
}

/**
 * Encodes the loaded block's colours along the diagonal of their bounding box that matches the sign of
 * their covariance.
 */
function encodeColorBlock(target: Uint8Array, offset: number): void {
  const p = blockPixels;
  let minR = 255, minG = 255, minB = 255, maxR = 0, maxG = 0, maxB = 0;
  let sumR = 0, sumG = 0, sumB = 0;
  for (let i = 0; i < 64; i += 4) {
    const r = p[i], g = p[i + 1], b = p[i + 2];
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (g < minG) minG = g;
    if (g > maxG) maxG = g;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
    sumR += r; sumG += g; sumB += b;
  }
  const meanR = sumR / 16, meanG = sumG / 16, meanB = sumB / 16;
  let covarianceRG = 0, covarianceBG = 0;
  for (let i = 0; i < 64; i += 4) {
    const g = p[i + 1] - meanG;
    covarianceRG += (p[i] - meanR) * g;
    covarianceBG += (p[i + 2] - meanB) * g;
  }
  // Pulling the ends in by 1/16 lowers the average error of the two interpolated colours.
  const insetR = (maxR - minR) / 16, insetG = (maxG - minG) / 16, insetB = (maxB - minB) / 16;
  let r0 = maxR - insetR, r1 = minR + insetR;
  let b0 = maxB - insetB, b1 = minB + insetB;
  const g0 = maxG - insetG, g1 = minG + insetG;
  if (covarianceRG < 0) { const swap = r0; r0 = r1; r1 = swap; }
  if (covarianceBG < 0) { const swap = b0; b0 = b1; b1 = swap; }
  let color0 = packRgb565(r0, g0, b0);
  let color1 = packRgb565(r1, g1, b1);
  let indices = 0;
  if (color0 !== color1) {
    // The first colour must be the larger number; otherwise the block decodes with punch-through alpha.
    if (color0 < color1) { const swap = color0; color0 = color1; color1 = swap; }
    const er = ((color0 >> 11) * 255) / 31, eg = (((color0 >> 5) & 63) * 255) / 63, eb = ((color0 & 31) * 255) / 31;
    const dr = ((color1 >> 11) * 255) / 31 - er;
    const dg = (((color1 >> 5) & 63) * 255) / 63 - eg;
    const db = ((color1 & 31) * 255) / 31 - eb;
    const scale = 3 / (dr * dr + dg * dg + db * db);
    for (let i = 15; i >= 0; i--) {
      const position = ((p[i * 4] - er) * dr + (p[i * 4 + 1] - eg) * dg + (p[i * 4 + 2] - eb) * db) * scale;
      // Positions 0, 1, 2, 3 along the line are palette entries 0, 2, 3, 1.
      const index = position < 0.5 ? 0 : position < 1.5 ? 2 : position < 2.5 ? 3 : 1;
      indices = (indices << 2) | index;
    }
  }
  target[offset] = color0 & 255;
  target[offset + 1] = color0 >> 8;
  target[offset + 2] = color1 & 255;
  target[offset + 3] = color1 >> 8;
  target[offset + 4] = indices & 255;
  target[offset + 5] = (indices >> 8) & 255;
  target[offset + 6] = (indices >> 16) & 255;
  target[offset + 7] = indices >>> 24;
}

/** Encodes the loaded block's alpha with eight interpolated levels. */
function encodeAlphaBlock(target: Uint8Array, offset: number): void {
  let low = 255, high = 0;
  for (let i = 3; i < 64; i += 4) {
    low = Math.min(low, blockPixels[i]);
    high = Math.max(high, blockPixels[i]);
  }
  target[offset] = high;
  target[offset + 1] = low;
  target.fill(0, offset + 2, offset + 8);
  if (high === low) return;
  for (let pixel = 0; pixel < 16; pixel++) {
    const level = Math.round(((high - blockPixels[pixel * 4 + 3]) * 7) / (high - low));
    // Level 0 is entry 0, level 7 is entry 1, and the levels between are entries 2 to 7.
    const index = level === 0 ? 0 : level === 7 ? 1 : level + 1;
    const bit = pixel * 3;
    const byte = offset + 2 + (bit >> 3);
    const shifted = index << (bit & 7);
    target[byte] |= shifted & 255;
    if (shifted > 255) target[byte + 1] |= shifted >> 8;
  }
}

export function compressedSize(width: number, height: number, blockBytes: number): number {
  return Math.ceil(width / 4) * Math.ceil(height / 4) * blockBytes;
}

/** Writes the image as DXT1 at the offset and returns the offset after it. */
export function writeDxt1(image: Image, target: Uint8Array, offset: number): number {
  for (let top = 0; top < image.height; top += 4) {
    for (let left = 0; left < image.width; left += 4) {
      loadBlock(image, left, top);
      encodeColorBlock(target, offset);
      offset += DXT1_BLOCK_BYTES;
    }
  }
  return offset;
}

/** Writes the image as DXT5 at the offset and returns the offset after it. */
export function writeDxt5(image: Image, target: Uint8Array, offset: number): number {
  for (let top = 0; top < image.height; top += 4) {
    for (let left = 0; left < image.width; left += 4) {
      loadBlock(image, left, top);
      encodeAlphaBlock(target, offset);
      encodeColorBlock(target, offset + 8);
      offset += DXT5_BLOCK_BYTES;
    }
  }
  return offset;
}

/** Halves both sides by averaging 2x2 pixels. */
export function halveImage(image: Image): Image {
  const { width, height, channels, data } = image;
  const halfWidth = Math.max(1, width >> 1);
  const halfHeight = Math.max(1, height >> 1);
  const result = new Uint8Array(halfWidth * halfHeight * channels);
  const right = width > 1 ? channels : 0;
  const down = height > 1 ? width * channels : 0;
  for (let y = 0, out = 0; y < halfHeight; y++) {
    for (let x = 0; x < halfWidth; x++) {
      const i = (y * 2 * width + x * 2) * channels;
      for (let c = 0; c < channels; c++, out++) {
        result[out] = (data[i + c] + data[i + right + c] + data[i + down + c] + data[i + right + down + c] + 2) >> 2;
      }
    }
  }
  return { width: halfWidth, height: halfHeight, channels, data: result };
}
