/** Spring Map File and Spring Tile File, as defined in the engine's rts/Map/SMF/SMFFormat.h. */

import { halveImage, type Image, writeDxt1 } from './dxt.ts';
import type { Feature } from '../placement/features.ts';

export const TILE_PIXELS = 32;
const TILE_MIP_LEVELS = 4;
/** 512 + 128 + 32 + 8 bytes: DXT1 at 32, 16, 8 and 4 pixels. */
export const TILE_BYTES = 680;
export const TILE_FILE_HEADER_BYTES = 32;
const TILE_FILE_MAGIC = 'spring tilefile';

export const MAP_FILE_MAGIC = 'spring map file';
export const MAP_HEADER_BYTES = 80;
export const MINIMAP_PIXELS = 1024;
const MINIMAP_LEVELS = 9;
export const MINIMAP_BYTES = 699048;
const SQUARES_PER_TILE = 4;
const VEGETATION_HEADER_TYPE = 1;
const VEGETATION_HEADER_BYTES = 12;
const FEATURE_BYTES = 24;
/** The engine reads feature names into 32-byte buffers. */
const MAX_FEATURE_NAME_BYTES = 31;
const HEIGHT_STEPS = 65536;

const encoder = new TextEncoder();

/** Allocates a tile file with its header; tiles follow at TILE_FILE_HEADER_BYTES. */
export function createTileFile(tileCount: number): Uint8Array {
  const file = new Uint8Array(TILE_FILE_HEADER_BYTES + tileCount * TILE_BYTES);
  file.set(encoder.encode(TILE_FILE_MAGIC));
  const view = new DataView(file.buffer);
  [1, tileCount, TILE_PIXELS, 1].forEach((value, i) => view.setInt32(16 + i * 4, value, true));
  return file;
}

/** Compresses one 32x32 tile with its mipmaps. */
export function writeTile(tile: Image, target: Uint8Array, offset: number): void {
  let level = tile;
  for (let i = 0; i < TILE_MIP_LEVELS; i++) {
    offset = writeDxt1(level, target, offset);
    if (i < TILE_MIP_LEVELS - 1) level = halveImage(level);
  }
}

export interface MapFileContents {
  readonly mapId: number;
  readonly squaresX: number;
  readonly squaresZ: number;
  readonly minHeight: number;
  readonly maxHeight: number;
  /** Heights in elmos, (squaresX + 1) * (squaresZ + 1) values. */
  readonly heights: Float32Array;
  /** One byte per 2x2 squares. */
  readonly typeMap: Uint8Array;
  readonly metalMap: Uint8Array;
  /** Grass size per 4x4 squares: 0 for none, up to 254. */
  readonly grassMap: Uint8Array;
  readonly minimap: Image;
  readonly features: readonly Feature[];
  readonly tileFileName: string;
}

/**
 * Encodes the map file. Every tile of the ground texture is used exactly once, in order: sharing
 * "similar" tiles, as other map compilers do, leaves visible patchwork on the ground.
 */
export function encodeMapFile(contents: MapFileContents): Uint8Array {
  const { squaresX, squaresZ } = contents;
  const grass = contents.grassMap;
  const heights = encodeHeights(contents);
  const minimap = encodeMinimap(contents.minimap);
  const tiles = encodeTileIndex(contents);
  const features = encodeFeatures(contents.features);
  requireLength('typeMap', contents.typeMap, (squaresX * squaresZ) / 4);
  requireLength('metalMap', contents.metalMap, (squaresX * squaresZ) / 4);
  requireLength('grassMap', grass, (squaresX * squaresZ) / 16);

  const sections = [grass, heights, contents.typeMap, tiles, minimap, contents.metalMap, features];
  const offsets: number[] = [];
  let size = MAP_HEADER_BYTES + VEGETATION_HEADER_BYTES;
  for (const section of sections) {
    offsets.push(size);
    size += section.length;
  }
  const file = new Uint8Array(size);
  sections.forEach((section, i) => file.set(section, offsets[i]));
  const [grassOffset, ...dataOffsets] = offsets;

  file.set(encoder.encode(MAP_FILE_MAGIC));
  const view = new DataView(file.buffer);
  const [version, squareSize, texelsPerSquare] = [1, 8, 8];
  [version, contents.mapId, squaresX, squaresZ, squareSize, texelsPerSquare, TILE_PIXELS]
    .forEach((value, i) => view.setInt32(16 + i * 4, value, true));
  view.setFloat32(44, contents.minHeight, true);
  view.setFloat32(48, contents.maxHeight, true);
  // Header order: heights, types, tiles, minimap, metal, features.
  dataOffsets.forEach((offset, i) => view.setInt32(52 + i * 4, offset, true));
  view.setInt32(76, 1, true);
  [VEGETATION_HEADER_BYTES, VEGETATION_HEADER_TYPE, grassOffset]
    .forEach((value, i) => view.setInt32(MAP_HEADER_BYTES + i * 4, value, true));
  return file;
}

function requireLength(name: string, data: { length: number }, expected: number): void {
  if (data.length !== expected) throw new RangeError(`${name} must hold ${expected} values, got ${data.length}`);
}

function encodeHeights({ heights, minHeight, maxHeight, squaresX, squaresZ }: MapFileContents): Uint8Array {
  requireLength('heights', heights, (squaresX + 1) * (squaresZ + 1));
  const bytes = new Uint8Array(heights.length * 2);
  const view = new DataView(bytes.buffer);
  const scale = HEIGHT_STEPS / (maxHeight - minHeight);
  for (let i = 0; i < heights.length; i++) {
    const step = Math.round((heights[i] - minHeight) * scale);
    if (step < 0 || step > HEIGHT_STEPS) throw new RangeError(`height ${heights[i]} is outside ${minHeight}..${maxHeight}`);
    view.setUint16(i * 2, Math.min(step, HEIGHT_STEPS - 1), true);
  }
  return bytes;
}

function encodeMinimap(image: Image): Uint8Array {
  if (image.width !== MINIMAP_PIXELS || image.height !== MINIMAP_PIXELS) throw new RangeError('minimap must be 1024x1024');
  const bytes = new Uint8Array(MINIMAP_BYTES);
  let offset = 0;
  let level = image;
  for (let i = 0; i < MINIMAP_LEVELS; i++) {
    offset = writeDxt1(level, bytes, offset);
    if (i < MINIMAP_LEVELS - 1) level = halveImage(level);
  }
  return bytes;
}

function encodeTileIndex({ squaresX, squaresZ, tileFileName }: MapFileContents): Uint8Array {
  const tileCount = (squaresX / SQUARES_PER_TILE) * (squaresZ / SQUARES_PER_TILE);
  const name = encoder.encode(tileFileName + '\0');
  const bytes = new Uint8Array(12 + name.length + tileCount * 4);
  const view = new DataView(bytes.buffer);
  const tileFileCount = 1;
  view.setInt32(0, tileFileCount, true);
  view.setInt32(4, tileCount, true);
  view.setInt32(8, tileCount, true);
  bytes.set(name, 12);
  for (let i = 0; i < tileCount; i++) view.setInt32(12 + name.length + i * 4, i, true);
  return bytes;
}

function encodeFeatures(features: readonly Feature[]): Uint8Array {
  const names = [...new Set(features.map(({ name }) => name))].sort();
  const indexByName = new Map(names.map((name, i) => [name, i]));
  const encodedNames = names.map((name) => {
    const bytes = encoder.encode(name + '\0');
    if (bytes.length > MAX_FEATURE_NAME_BYTES) throw new RangeError(`feature name "${name}" is too long`);
    return bytes;
  });
  const namesLength = encodedNames.reduce((sum, bytes) => sum + bytes.length, 0);
  const result = new Uint8Array(8 + namesLength + features.length * FEATURE_BYTES);
  const view = new DataView(result.buffer);
  view.setInt32(0, names.length, true);
  view.setInt32(4, features.length, true);
  let offset = 8;
  for (const bytes of encodedNames) {
    result.set(bytes, offset);
    offset += bytes.length;
  }
  for (const { name, x, z, heading } of features) {
    view.setInt32(offset, indexByName.get(name)!, true);
    // The engine places features on the ground itself and ignores the stored height.
    [x, 0, z, heading, 1].forEach((value, i) => view.setFloat32(offset + 4 + i * 4, value, true));
    offset += FEATURE_BYTES;
  }
  return result;
}
