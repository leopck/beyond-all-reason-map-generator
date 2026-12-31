import { decodePng, isPng, UnsupportedPngError } from '../format/png.ts';
import type { HeightImage } from '../height-layer.ts';

export function saveFile(fileName: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Reads any picture the browser knows; grayscale and color PNGs keep their 16 bits. */
export async function readHeightImage(file: File): Promise<HeightImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isPng(bytes)) {
    try {
      return await decodePng(bytes);
    } catch (error) {
      if (!(error instanceof UnsupportedPngError)) throw error;
    }
  }
  return decodeWithBrowser(file);
}

async function decodeWithBrowser(file: File): Promise<HeightImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  } catch (cause) {
    throw new Error(`${file.name} is not a picture this browser can read`, { cause });
  }
  const { width, height } = bitmap;
  const context = new OffscreenCanvas(width, height).getContext('2d');
  if (!context) throw new Error('this browser cannot read pictures');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = context.getImageData(0, 0, width, height);
  const count = width * height;
  return {
    width, height, bitDepth: 8,
    values: Float32Array.from({ length: count }, (_, i) =>
      (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255),
    opacity: Float32Array.from({ length: count }, (_, i) => data[i * 4 + 3] / 255),
  };
}
