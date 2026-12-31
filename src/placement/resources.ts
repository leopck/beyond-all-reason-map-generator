import { distanceBetween, ELMOS_PER_HALF_CELL, ELMOS_PER_SQUARE, type Point } from '../frame.ts';
import { createRandom, type Random, randomBetween } from '../random.ts';
import { knobScale, type MapSettings } from '../settings.ts';
import { heightAt, reliefAround, type Terrain } from '../terrain/terrain.ts';

/**
 * A metal spot covers 12 metal map cells: a 4x4 block without its corners. With maxMetal 0.65 it is
 * worth 7.8, the usual value of published BAR maps.
 */
export const MAX_METAL = 0.65;
export const EXTRACTOR_RADIUS = 90;

/** Every start position gets this many spots within BASE_SPOT_REACH. */
export const BASE_SPOT_COUNT = 3;
const BASE_SPOT_NEAR = 210;
export const BASE_SPOT_REACH = 340;
/** Other spots keep this distance from start positions, so that expanding takes a walk. */
const EXPANSION_START_DISTANCE = 780;
const SPOT_SPACING = 500;
/** Spots per map size unit squared (512 x 512 elmos) at the default metal setting. */
const SPOTS_PER_UNIT = 0.32;
/** Share of the spots that naval maps put on the sea floor. */
const SEA_SPOT_SHARE = 0.3;
const EDGE_MARGIN = 170;
/** An extractor's footprint must be nearly level. */
const SPOT_HALF_SIZE = 40;
const SPOT_MAX_RELIEF = 13;

const VENT_SPACING = 420;
const VENT_START_DISTANCE = 700;
const VENT_HALF_SIZE = 64;
const VENT_MAX_RELIEF = 14;

export interface Resources {
  /** Centres of the metal spots; always on a corner of the metal map grid. */
  readonly metalSpots: readonly Point[];
  readonly vents: readonly Point[];
}

export class PlacementError extends Error {
  override readonly name = 'PlacementError';
}

export function placeResources(terrain: Terrain, settings: MapSettings): Resources {
  const random = createRandom(settings.seed + '/resources');
  const metalSpots = placeBaseSpots(terrain, random);
  placeExpansionSpots(terrain, settings, random, metalSpots);
  return { metalSpots, vents: placeVents(terrain, settings, random, metalSpots) };
}

function snapToMetalGrid({ x, z }: Point): Point {
  return {
    x: Math.round(x / ELMOS_PER_HALF_CELL) * ELMOS_PER_HALF_CELL,
    z: Math.round(z / ELMOS_PER_HALF_CELL) * ELMOS_PER_HALF_CELL,
  };
}

function isRamp(terrain: Terrain, { x, z }: Point): boolean {
  return terrain.rampWeights.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE) > 0.05;
}

function isLevel(terrain: Terrain, point: Point): boolean {
  return reliefAround(terrain, point, SPOT_HALF_SIZE) <= SPOT_MAX_RELIEF;
}

function isFarFrom(point: Point, others: readonly Point[], spacing: number): boolean {
  return others.every((other) => distanceBetween(point, other) >= spacing);
}

/** Puts the same three spots around the matching start position of every team. */
function placeBaseSpots(terrain: Terrain, random: Random): Point[] {
  const { frame, starts } = terrain;
  const spots: Point[] = [];
  for (const start of starts.filter(({ team }) => team === 0)) {
    const firstAngle = random() * Math.PI * 2;
    for (let i = 0; i < BASE_SPOT_COUNT; i++) {
      const spot = findBaseSpot(terrain, random, start, firstAngle + (i * Math.PI * 2) / BASE_SPOT_COUNT, spots);
      spots.push(...frame.orbit(spot));
    }
  }
  return spots;
}

function findBaseSpot(terrain: Terrain, random: Random, start: Point, angle: number, taken: readonly Point[]): Point {
  const attempts = 300;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const spread = 0.3 + (attempt / attempts) * Math.PI;
    const direction = angle + randomBetween(random, -spread, spread);
    const distance = randomBetween(random, BASE_SPOT_NEAR, BASE_SPOT_REACH - ELMOS_PER_HALF_CELL);
    const spot = snapToMetalGrid({ x: start.x + Math.cos(direction) * distance, z: start.z + Math.sin(direction) * distance });
    if (terrain.frame.contains(spot, 80) && isFarFrom(spot, taken, EXTRACTOR_RADIUS * 2.2) && isLevel(terrain, spot)
      && heightAt(terrain, spot.x, spot.z) > 5) return spot;
  }
  throw new PlacementError(`no level ground for metal near the start at ${Math.round(start.x)}, ${Math.round(start.z)}`);
}

function placeExpansionSpots(terrain: Terrain, settings: MapSettings, random: Random, spots: Point[]): void {
  const { frame, starts, layout } = terrain;
  const target = Math.max(
    spots.length + frame.teamCount * 2,
    Math.round(settings.width * settings.length * SPOTS_PER_UNIT * knobScale(settings.metal, 0.5, 1.9)),
  );
  const seaLimit = layout.isLandConnected ? 0 : Math.round(target * SEA_SPOT_SHARE);
  let seaSpots = 0;
  const homeRegions = new Set(starts.map((start) => terrain.tankRegions.regionAt(start.x, start.z)));
  // Spacing tightens over time so that small maps still reach their target.
  for (let attempt = 0; attempt < 12000 && spots.length < target; attempt++) {
    const spacing = SPOT_SPACING * (attempt < 5000 ? 1.25 : attempt < 9000 ? 1 : 0.8);
    const spot = snapToMetalGrid({ x: random() * frame.widthElmos, z: random() * frame.lengthElmos });
    const height = heightAt(terrain, spot.x, spot.z);
    const isSea = height < -30;
    if (isSea ? seaSpots >= seaLimit : height < 6) continue;
    if (!frame.contains(spot, EDGE_MARGIN) || isRamp(terrain, spot) || !isLevel(terrain, spot)) continue;
    if (!isSea && !isWorthReaching(terrain, spot, homeRegions)) continue;
    if (!isFarFrom(spot, starts, EXPANSION_START_DISTANCE) || !isFarFrom(spot, spots, spacing)) continue;
    if (frame.orbitSpacing(spot) < spacing) continue;
    const images = frame.orbit(spot);
    spots.push(...images);
    if (isSea) seaSpots += images.length;
  }
}

/** Land positions must be reachable by tank, or lie on another island that is big enough to hold a base. */
function isWorthReaching(terrain: Terrain, spot: Point, homeRegions: ReadonlySet<number>): boolean {
  const region = terrain.tankRegions.regionAt(spot.x, spot.z);
  if (homeRegions.has(region)) return true;
  return !terrain.layout.isLandConnected && region !== 0 && terrain.tankRegions.areaFraction(region) > 0.002;
}

function placeVents(terrain: Terrain, settings: MapSettings, random: Random, metalSpots: readonly Point[]): Point[] {
  const { frame, starts } = terrain;
  const vents: Point[] = [];
  const homeRegions = new Set(starts.map((start) => terrain.tankRegions.regionAt(start.x, start.z)));
  const target = settings.ventsPerTeam * frame.teamCount;
  for (let attempt = 0; attempt < 6000 && vents.length < target; attempt++) {
    // Vents sit on the footprint grid, where geothermal plants can be centred on them.
    const vent = snapToMetalGrid({ x: random() * frame.widthElmos, z: random() * frame.lengthElmos });
    if (!frame.contains(vent, EDGE_MARGIN) || heightAt(terrain, vent.x, vent.z) < 8) continue;
    if (isRamp(terrain, vent) || reliefAround(terrain, vent, VENT_HALF_SIZE) > VENT_MAX_RELIEF) continue;
    if (!isWorthReaching(terrain, vent, homeRegions)) continue;
    if (!isFarFrom(vent, starts, VENT_START_DISTANCE) || !isFarFrom(vent, metalSpots, 260)) continue;
    if (!isFarFrom(vent, vents, VENT_SPACING) || frame.orbitSpacing(vent) < VENT_SPACING) continue;
    vents.push(...frame.orbit(vent));
  }
  return vents;
}
