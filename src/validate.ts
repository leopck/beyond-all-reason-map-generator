/**
 * Checks a finished map the way the game will see it. Everything is read back from the encoded files;
 * only the start positions come from the generator.
 */

import {
  MAP_FILE_MAGIC, MAP_HEADER_BYTES, MINIMAP_BYTES, TILE_BYTES, TILE_FILE_HEADER_BYTES, TILE_PIXELS,
} from './format/smf.ts';
import type { ArchiveFile } from './format/sd7.ts';
import { distanceBetween, ELMOS_PER_HALF_CELL, ELMOS_PER_SQUARE, type Point } from './frame.ts';
import { Grid } from './grid.ts';
import { BASE_SPOT_COUNT, BASE_SPOT_REACH, EXTRACTOR_RADIUS, MAX_METAL } from './placement/resources.ts';
import { computeSlopeMap, TankRegions } from './terrain/passability.ts';

/** units/ArmBuildings/LandEconomy/armmex.lua: maxslope, applied over the 40 elmos that UnitDef.cpp uses. */
const EXTRACTOR_MAX_RISE = 40 * Math.tan((30 * Math.PI) / 180);
const EXTRACTOR_HALF_SIZE = 32;
/** Published BAR maps keep 79 to 95 % of their surface below 15 degrees. */
const FLAT_SLOPE = 1 - Math.cos((15 * Math.PI) / 180);
const MIN_FLAT_FRACTION = 0.6;

export interface MapReport {
  /** Reasons the map would not load or not be playable; empty for a good map. */
  readonly problems: readonly string[];
  readonly flatFraction: number;
  readonly metalSpotCount: number;
  readonly metalPerSpot: number;
  readonly landReachableSpotCount: number;
  readonly featureCount: number;
  readonly waterFraction: number;
}

interface ParsedMap {
  readonly squaresX: number;
  readonly squaresZ: number;
  readonly heights: Grid;
  readonly metal: Uint8Array;
  readonly featureCount: number;
}

export function inspectMap(files: readonly ArchiveFile[], starts: readonly Point[]): MapReport {
  const problems: string[] = [];
  const findFile = (extension: string): Uint8Array => {
    const file = files.find(({ path }) => path.endsWith(extension));
    if (!file) throw new Error(`archive has no ${extension} file`);
    return file.data;
  };
  const map = parseMapFile(findFile('.smf'), findFile('.smt'), problems);
  const spots = findMetalSpots(map.metal, map.squaresX / 2);
  const regions = new TankRegions(map.heights);
  const reachable = countLandReachable(spots, starts, regions);
  checkStarts(map, starts, spots, regions, problems);
  checkMetalSpots(map, spots, problems);

  const slopes = computeSlopeMap(map.heights).data;
  const flatFraction = countWhere(slopes, (slope) => slope <= FLAT_SLOPE) / slopes.length;
  if (flatFraction < MIN_FLAT_FRACTION) problems.push(`only ${Math.round(flatFraction * 100)} % of the ground is flat enough to build on`);
  const worths = spots.map(({ worth }) => worth);
  return {
    problems,
    flatFraction,
    metalSpotCount: spots.length,
    metalPerSpot: worths.length > 0 ? Math.min(...worths) : 0,
    landReachableSpotCount: reachable,
    featureCount: map.featureCount,
    waterFraction: countWhere(map.heights.data, (height) => height < 0) / map.heights.data.length,
  };
}

function countWhere(values: Float32Array, matches: (value: number) => boolean): number {
  let count = 0;
  for (const value of values) if (matches(value)) count++;
  return count;
}

function parseMapFile(file: Uint8Array, tileFile: Uint8Array, problems: string[]): ParsedMap {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const int = (offset: number): number => view.getInt32(offset, true);
  const magic = new TextDecoder().decode(file.subarray(0, 15));
  if (magic !== MAP_FILE_MAGIC || int(16) !== 1) problems.push('map file header is wrong');
  const squaresX = int(24);
  const squaresZ = int(28);
  if (squaresX % 128 !== 0 || squaresZ % 128 !== 0) problems.push(`map size ${squaresX}x${squaresZ} is not a multiple of 128 squares`);
  if (int(32) !== 8 || int(36) !== 8 || int(40) !== TILE_PIXELS) problems.push('map file uses unsupported square or tile sizes');
  const minHeight = view.getFloat32(44, true);
  const maxHeight = view.getFloat32(48, true);
  const [heightOffset, typeOffset, tileOffset, minimapOffset, metalOffset, featureOffset] =
    [52, 56, 60, 64, 68, 72].map(int);
  const vertexCount = (squaresX + 1) * (squaresZ + 1);
  const halfCells = (squaresX * squaresZ) / 4;
  const sections: [name: string, offset: number, bytes: number][] = [
    ['height map', heightOffset, vertexCount * 2], ['type map', typeOffset, halfCells],
    ['minimap', minimapOffset, MINIMAP_BYTES], ['metal map', metalOffset, halfCells], ['features', featureOffset, 8],
  ];
  for (const [name, offset, bytes] of sections) {
    if (offset < MAP_HEADER_BYTES || offset + bytes > file.length) problems.push(`${name} lies outside the map file`);
  }
  checkTiles(file, int, tileOffset, (squaresX * squaresZ) / 16, tileFile, problems);
  const heights = new Grid(squaresX + 1, squaresZ + 1);
  for (let i = 0; i < vertexCount; i++) {
    heights.data[i] = minHeight + (view.getUint16(heightOffset + i * 2, true) * (maxHeight - minHeight)) / 65536;
  }
  return {
    squaresX, squaresZ, heights,
    metal: file.subarray(metalOffset, metalOffset + halfCells),
    featureCount: int(featureOffset + 4),
  };
}

function checkTiles(
  file: Uint8Array, int: (offset: number) => number, tileOffset: number, tileCount: number,
  tileFile: Uint8Array, problems: string[],
): void {
  const stored = new DataView(tileFile.buffer, tileFile.byteOffset).getInt32(20, true);
  if (stored !== tileCount || tileFile.length !== TILE_FILE_HEADER_BYTES + tileCount * TILE_BYTES) {
    problems.push(`tile file holds ${stored} tiles, the map needs ${tileCount}`);
  }
  const indexOffset = file.indexOf(0, tileOffset + 12) + 1;
  for (let i = 0; i < tileCount; i++) {
    if (int(indexOffset + i * 4) !== i) {
      problems.push(`ground cell ${i} does not show its own tile`);
      return;
    }
  }
}

interface MetalSpot extends Point {
  readonly worth: number;
}

/** Groups touching metal cells, like GetSpotsMetal in BAR's common/upgets/api_resource_spot_finder.lua. */
function findMetalSpots(metal: Uint8Array, width: number): MetalSpot[] {
  const visited = new Uint8Array(metal.length);
  const spots: MetalSpot[] = [];
  for (let seed = 0; seed < metal.length; seed++) {
    if (metal[seed] === 0 || visited[seed]) continue;
    const stack = [seed];
    visited[seed] = 1;
    let worth = 0;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let cell = stack.pop(); cell !== undefined; cell = stack.pop()) {
      const column = cell % width;
      const row = Math.floor(cell / width);
      worth += (metal[cell] / 255) * MAX_METAL;
      left = Math.min(left, column);
      right = Math.max(right, column);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const neighbour = cell + dz * width + dx;
          const isInside = column + dx >= 0 && column + dx < width && neighbour >= 0 && neighbour < metal.length;
          if (isInside && metal[neighbour] > 0 && !visited[neighbour]) {
            visited[neighbour] = 1;
            stack.push(neighbour);
          }
        }
      }
    }
    spots.push({
      x: ((left + right + 1) / 2) * ELMOS_PER_HALF_CELL,
      z: ((top + bottom + 1) / 2) * ELMOS_PER_HALF_CELL,
      worth,
    });
  }
  return spots;
}

function countLandReachable(spots: readonly Point[], starts: readonly Point[], regions: TankRegions): number {
  const home = new Set(starts.map((start) => regions.regionAt(start.x, start.z)));
  home.delete(0);
  return spots.filter((spot) => home.has(regions.regionAt(spot.x, spot.z))).length;
}

function checkStarts(
  { squaresX, squaresZ, heights }: ParsedMap, starts: readonly Point[], spots: readonly Point[],
  regions: TankRegions, problems: string[],
): void {
  starts.forEach((start, i) => {
    const label = `start position ${i + 1}`;
    if (start.x < 0 || start.z < 0 || start.x > squaresX * ELMOS_PER_SQUARE || start.z > squaresZ * ELMOS_PER_SQUARE) {
      problems.push(`${label} is outside the map`);
      return;
    }
    if (heights.sample(start.x / ELMOS_PER_SQUARE, start.z / ELMOS_PER_SQUARE) <= 0) problems.push(`${label} is under water`);
    if (regions.regionAt(start.x, start.z) === 0) problems.push(`${label} is on ground that vehicles cannot use`);
    const near = spots.filter((spot) => distanceBetween(spot, start) <= BASE_SPOT_REACH).length;
    if (near < BASE_SPOT_COUNT) problems.push(`${label} has ${near} metal spots nearby instead of ${BASE_SPOT_COUNT}`);
  });
}

function checkMetalSpots({ heights }: ParsedMap, spots: readonly MetalSpot[], problems: string[]): void {
  spots.forEach((spot, i) => {
    let low = Infinity;
    let high = -Infinity;
    for (let z = spot.z - EXTRACTOR_HALF_SIZE; z <= spot.z + EXTRACTOR_HALF_SIZE; z += ELMOS_PER_SQUARE) {
      for (let x = spot.x - EXTRACTOR_HALF_SIZE; x <= spot.x + EXTRACTOR_HALF_SIZE; x += ELMOS_PER_SQUARE) {
        const height = heights.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
        low = Math.min(low, height);
        high = Math.max(high, height);
      }
    }
    const where = `metal spot at ${Math.round(spot.x)}, ${Math.round(spot.z)}`;
    if (high - low > EXTRACTOR_MAX_RISE) problems.push(`${where} is too steep for an extractor`);
    for (const other of spots.slice(i + 1)) {
      if (distanceBetween(spot, other) < EXTRACTOR_RADIUS * 2) problems.push(`${where} shares its extractor area with another spot`);
    }
  });
}
