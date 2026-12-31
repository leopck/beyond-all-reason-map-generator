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
import { isInBox, type StartBox } from './terrain/start-boxes.ts';
import type { StartPosition } from './terrain/starts.ts';

/** units/ArmBuildings/LandEconomy/armmex.lua: maxslope, applied over the 40 elmos that UnitDef.cpp uses. */
const EXTRACTOR_MAX_RISE = 40 * Math.tan((30 * Math.PI) / 180);
const EXTRACTOR_HALF_SIZE = 32;
/** units/ArmBuildings/LandEconomy/armgeo.lua: maxslope 20, maxwaterdepth 5 and a footprint of 5. */
const PLANT_MAX_RISE = 40 * Math.tan((20 * Math.PI) / 180);
const PLANT_HALF_SIZE = 40;
const PLANT_MAX_DEPTH = 5;
/** Published BAR maps keep 79 to 95 % of their surface below 15 degrees. */
const FLAT_SLOPE = 1 - Math.cos((15 * Math.PI) / 180);
const MIN_FLAT_FRACTION = 0.6;
/** Below this distance two commanders build on top of each other, in elmos. */
const MIN_START_DISTANCE = 250;

export interface MapReport {
  /** Reasons the map would not load or not be playable; empty for a good map. */
  readonly problems: readonly string[];
  /** The same kind of fault where the user's own edits cause it; these do not stop the map from being saved. */
  readonly warnings: readonly string[];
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

/** The parts of a map that the user decided. */
export interface OwnParts {
  readonly metalSpots: readonly Point[];
  readonly vents: readonly Point[];
  readonly isSculpted: boolean;
  /** Whether the user decided any start position or box. */
  readonly hasStarts: boolean;
  /** Whether the user left it to the generator to give every base metal. */
  readonly fillResources: boolean;
}

export const NO_OWN_PARTS: OwnParts = { metalSpots: [], vents: [], isSculpted: false, hasStarts: false, fillResources: true };

/** Something that makes a map worse to play, and where. */
export interface Finding {
  readonly message: string;
  readonly at?: Point;
  /** Whether it follows from the user's own edits. */
  readonly isOwn: boolean;
}

/** Where the teams start. */
export interface Bases {
  readonly starts: readonly StartPosition[];
  /** By team number. */
  readonly startBoxes: readonly StartBox[];
}

export interface Playground extends Bases {
  readonly heights: Grid;
  readonly regions: TankRegions;
  readonly metalSpots: readonly Point[];
  /** Whether the layout promises that tanks can drive between all bases. */
  readonly needsLandRoutes: boolean;
}

/** Checks everything that decides whether the bases and resources can be used. */
export function findPlayabilityIssues(ground: Playground, own: OwnParts): Finding[] {
  return [
    ...checkStarts(ground, own), ...(own.hasStarts ? checkOwnBases(ground) : []), ...checkMetalSpots(ground, own), ...checkOwnVents(ground, own), ...checkRoutes(ground, own),
  ];
}

/** Every message once; findings at several places can share one. */
export function listMessages(findings: readonly Finding[]): string[] {
  return [...new Set(findings.map(({ message }) => message))];
}

export function inspectMap(
  files: readonly ArchiveFile[], { starts, startBoxes }: Bases, own: OwnParts = NO_OWN_PARTS, needsLandRoutes = false,
): MapReport {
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
  const findings = findPlayabilityIssues({ heights: map.heights, regions, starts, startBoxes, metalSpots: spots, needsLandRoutes }, own);
  const warnings = listMessages(findings.filter(({ isOwn }) => isOwn));
  problems.push(...listMessages(findings.filter(({ isOwn }) => !isOwn)));

  const slopes = computeSlopeMap(map.heights).data;
  const flatFraction = countWhere(slopes, (slope) => slope <= FLAT_SLOPE) / slopes.length;
  if (flatFraction < MIN_FLAT_FRACTION) (own.isSculpted ? warnings : problems).push(`only ${Math.round(flatFraction * 100)} % of the ground is flat enough to build on`);
  const worths = spots.map(({ worth }) => worth);
  return {
    problems,
    warnings,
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

function checkStarts({ heights, regions, starts, metalSpots }: Playground, own: OwnParts): Finding[] {
  const findings: Finding[] = [];
  const isOwnGround = own.isSculpted || own.hasStarts;
  const width = (heights.width - 1) * ELMOS_PER_SQUARE;
  const length = (heights.height - 1) * ELMOS_PER_SQUARE;
  starts.forEach((start, i) => {
    const label = `start position ${i + 1}`;
    const report = (message: string, isOwn: boolean): void => { findings.push({ message: `${label} ${message}`, at: start, isOwn }); };
    if (start.x < 0 || start.z < 0 || start.x > width || start.z > length) {
      report('is outside the map', false);
      return;
    }
    if (heights.sample(start.x / ELMOS_PER_SQUARE, start.z / ELMOS_PER_SQUARE) <= 0) report('is under water', isOwnGround);
    if (regions.regionAt(start.x, start.z) === 0) report('is on ground that vehicles cannot use', isOwnGround);
    const near = metalSpots.filter((spot) => distanceBetween(spot, start) <= BASE_SPOT_REACH).length;
    if (near < BASE_SPOT_COUNT) {
      report(`has ${near} metal ${near === 1 ? 'spot' : 'spots'} nearby instead of ${BASE_SPOT_COUNT}`, isOwnGround || own.metalSpots.length > 0 || !own.fillResources);
    }
  });
  return findings;
}

/** Generated positions always lie in their own box and apart from each other. */
function checkOwnBases({ starts, startBoxes }: Playground): Finding[] {
  const report = (message: string, at: Point): Finding => ({ message, at, isOwn: true });
  const misplaced = starts.flatMap((start, i) => [
    ...(isInBox(startBoxes[start.team], start) ? [] : [report(`team ${start.team + 1} has start positions outside its start box`, start)]),
    ...starts.slice(i + 1).flatMap((other, j) => (distanceBetween(start, other) < MIN_START_DISTANCE
      ? [report(`start positions ${i + 1} and ${i + j + 2} are too close together`, start)] : [])),
  ]);
  const overlapping = startBoxes.flatMap((box, team) => startBoxes.slice(team + 1).flatMap((other, j) => {
    const [left, right] = [Math.max(box.left, other.left), Math.min(box.right, other.right)];
    const [top, bottom] = [Math.max(box.top, other.top), Math.min(box.bottom, other.bottom)];
    // Neighbouring boxes may share a side.
    if (right - left < 1 || bottom - top < 1) return [];
    return [report(`the start boxes of teams ${team + 1} and ${team + j + 2} overlap`, { x: (left + right) / 2, z: (top + bottom) / 2 })];
  }));
  return [...misplaced, ...overlapping];
}

function riseAround(heights: Grid, centre: Point, halfSize: number): number {
  let low = Infinity;
  let high = -Infinity;
  for (let z = centre.z - halfSize; z <= centre.z + halfSize; z += ELMOS_PER_SQUARE) {
    for (let x = centre.x - halfSize; x <= centre.x + halfSize; x += ELMOS_PER_SQUARE) {
      const height = heights.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
      low = Math.min(low, height);
      high = Math.max(high, height);
    }
  }
  return high - low;
}

function describePlace(kind: string, { x, z }: Point): string {
  return `${kind} at ${Math.round(x)}, ${Math.round(z)}`;
}

function checkMetalSpots({ heights, metalSpots }: Playground, own: OwnParts): Finding[] {
  const isOwnSpot = (spot: Point): boolean => own.metalSpots.some((other) => distanceBetween(spot, other) < EXTRACTOR_HALF_SIZE);
  return metalSpots.flatMap((spot, i) => {
    const findings: Finding[] = [];
    const where = describePlace('metal spot', spot);
    if (riseAround(heights, spot, EXTRACTOR_HALF_SIZE) > EXTRACTOR_MAX_RISE) {
      findings.push({ message: `${where} is too steep for an extractor`, at: spot, isOwn: isOwnSpot(spot) });
    }
    for (const other of metalSpots.slice(i + 1)) {
      if (distanceBetween(spot, other) >= EXTRACTOR_RADIUS * 2) continue;
      findings.push({ message: `${where} shares its extractor area with another spot`, at: spot, isOwn: isOwnSpot(spot) || isOwnSpot(other) });
    }
    return findings;
  });
}

/** Generated vents always stand on level, dry ground. */
function checkOwnVents({ heights }: Playground, own: OwnParts): Finding[] {
  return own.vents.flatMap((vent) => {
    const isDeep = heights.sample(vent.x / ELMOS_PER_SQUARE, vent.z / ELMOS_PER_SQUARE) < -PLANT_MAX_DEPTH;
    const isSteep = riseAround(heights, vent, PLANT_HALF_SIZE) > PLANT_MAX_RISE;
    if (!isDeep && !isSteep) return [];
    const reason = isDeep ? 'is under water, where no geothermal plant can stand' : 'is too steep for a geothermal plant';
    return [{ message: `${describePlace('vent', vent)} ${reason}`, at: vent, isOwn: true }];
  });
}

function checkRoutes({ heights, regions, starts, needsLandRoutes }: Playground, own: OwnParts): Finding[] {
  if (!needsLandRoutes) return [];
  const home = new Set(starts.map((start) => regions.regionAt(start.x, start.z)));
  if (home.size > 1) return [{ message: 'tanks cannot drive between all bases', isOwn: own.isSculpted || own.hasStarts }];
  return own.metalSpots.flatMap((spot) => {
    const isLand = heights.sample(spot.x / ELMOS_PER_SQUARE, spot.z / ELMOS_PER_SQUARE) > 0;
    if (!isLand || home.has(regions.regionAt(spot.x, spot.z))) return [];
    return [{ message: `${describePlace('metal spot', spot)} is out of reach for tanks`, at: spot, isOwn: true }];
  });
}
