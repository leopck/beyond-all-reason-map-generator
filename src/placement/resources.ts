import { hasEdits, locateMarkers, type MapEdits, NO_EDITS } from '../edits.ts';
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
const BASE_SPOT_SPACING = EXTRACTOR_RADIUS * 2.2;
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
  /** Centres of the metal spots; always on a corner of the metal map grid. The user's own come first. */
  readonly metalSpots: readonly Point[];
  readonly vents: readonly Point[];
  readonly ownMetalSpots: readonly Point[];
  readonly ownVents: readonly Point[];
}

export class PlacementError extends Error {
  override readonly name = 'PlacementError';
}

export function placeResources(terrain: Terrain, settings: MapSettings, edits: MapEdits = NO_EDITS): Resources {
  const ownMetalSpots = locateMarkers(terrain.frame, edits.metalSpots);
  const ownVents = locateMarkers(terrain.frame, edits.vents);
  if (!edits.fillResources) return { metalSpots: ownMetalSpots, vents: ownVents, ownMetalSpots, ownVents };
  const random = createRandom(settings.seed + '/resources');
  const metalSpots = [...ownMetalSpots, ...placeBaseSpots(terrain, settings, random, ownMetalSpots)];
  const isSymmetric = !hasEdits(edits);
  placeExpansionSpots(terrain, settings, random, metalSpots, isSymmetric);
  const vents = placeVents(terrain, settings, random, metalSpots, ownVents, isSymmetric);
  return { metalSpots, vents, ownMetalSpots, ownVents };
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
function placeBaseSpots(terrain: Terrain, settings: MapSettings, random: Random, own: readonly Point[]): Point[] {
  const { frame, starts } = terrain;
  const isEdited = own.length > 0 || terrain.isSculpted || terrain.hasOwnStarts;
  const planned: Point[] = [];
  const spots: Point[] = [];
  const spare = createRandom(settings.seed + '/spare-base-spots');
  for (const start of starts.filter(({ team }) => team === 0)) {
    const firstAngle = random() * Math.PI * 2;
    const orbits: Point[][] = [];
    for (let i = 0; i < BASE_SPOT_COUNT; i++) {
      const spot = findBaseSpot(random, start, firstAngle + (i * Math.PI * 2) / BASE_SPOT_COUNT, (candidate) =>
        isFreeBaseSpot(terrain, candidate, planned));
      if (spot) orbits.push(frame.orbit(spot));
      else if (!isEdited) throw new PlacementError(`no level ground for metal near the start at ${Math.round(start.x)}, ${Math.round(start.z)}`);
      planned.push(...(spot ? frame.orbit(spot) : []));
    }
    if (!isEdited) spots.push(...orbits.flat());
    else {
      const group = starts.filter(({ player }) => player === start.player);
      spots.push(...adaptBaseSpots(terrain, spare, group, orbits, [...own, ...spots]));
    }
  }
  return spots;
}

function lacksMetal(start: Point, spots: readonly Point[]): boolean {
  return spots.filter((spot) => distanceBetween(spot, start) <= BASE_SPOT_REACH).length < BASE_SPOT_COUNT;
}

/**
 * Keeps only as many of the planned spots as the bases still need besides the ones already there, and
 * looks for others where the user's edits are in the way.
 */
function adaptBaseSpots(
  terrain: Terrain, random: Random, group: readonly Point[], planned: readonly (readonly Point[])[], taken: readonly Point[],
): Point[] {
  const spots: Point[] = [];
  const isFree = (point: Point): boolean => isFreeBaseSpot(terrain, point, [...taken, ...spots]);
  // Near the centre of the map, a spot can also come too close to its own images.
  const suitsAll = (images: readonly Point[]): boolean => terrain.frame.orbitSpacing(images[0]) >= BASE_SPOT_SPACING
    && images.every((image, team) => isFree(image) && distanceBetween(image, group[team]) <= BASE_SPOT_REACH);
  const isDone = (): boolean => !group.some((start) => lacksMetal(start, [...taken, ...spots]));
  for (const images of planned) if (!isDone() && suitsAll(images)) spots.push(...images);
  for (let i = 0; i < BASE_SPOT_COUNT && !isDone(); i++) {
    const spot = findBaseSpot(random, group[0], 0, (candidate) => suitsAll(terrain.frame.orbit(candidate)));
    if (spot) spots.push(...terrain.frame.orbit(spot));
  }
  // Teams may have different ground now, so the rest is searched for each base alone.
  for (const start of group) {
    for (let i = 0; i < BASE_SPOT_COUNT && lacksMetal(start, [...taken, ...spots]); i++) {
      const spot = findBaseSpot(random, start, 0, isFree);
      if (spot) spots.push(spot);
    }
  }
  return spots;
}

function isFreeBaseSpot(terrain: Terrain, spot: Point, taken: readonly Point[]): boolean {
  return terrain.frame.contains(spot, 80) && isFarFrom(spot, taken, BASE_SPOT_SPACING) && isLevel(terrain, spot)
    && heightAt(terrain, spot.x, spot.z) > 5;
}

function findBaseSpot(
  random: Random, start: Point, angle: number, isFree: (spot: Point) => boolean,
): Point | undefined {
  const attempts = 300;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const spread = 0.3 + (attempt / attempts) * Math.PI;
    const direction = angle + randomBetween(random, -spread, spread);
    const distance = randomBetween(random, BASE_SPOT_NEAR, BASE_SPOT_REACH - ELMOS_PER_HALF_CELL);
    const spot = snapToMetalGrid({ x: start.x + Math.cos(direction) * distance, z: start.z + Math.sin(direction) * distance });
    if (isFree(spot)) return spot;
  }
  return undefined;
}

/**
 * Spreads spots over the map, the same for every team. Ground that the user changed can differ between
 * teams, so what is still missing there may end up on one side only.
 */
function placeExpansionSpots(terrain: Terrain, settings: MapSettings, random: Random, spots: Point[], isSymmetric: boolean): void {
  const { frame, starts, layout } = terrain;
  const target = Math.max(
    starts.length * BASE_SPOT_COUNT + frame.teamCount * 2,
    Math.round(settings.width * settings.length * SPOTS_PER_UNIT * knobScale(settings.metal, 0.5, 1.9)),
  );
  const seaLimit = layout.isLandConnected ? 0 : Math.round(target * SEA_SPOT_SHARE);
  let seaSpots = 0;
  const homeRegions = new Set(starts.map((start) => terrain.tankRegions.regionAt(start.x, start.z)));
  const tryPlace = (spacing: number, toImages: (spot: Point) => Point[]): void => {
    const spot = snapToMetalGrid({ x: random() * frame.widthElmos, z: random() * frame.lengthElmos });
    const isSea = heightAt(terrain, spot.x, spot.z) < -30;
    if (isSea && seaSpots >= seaLimit) return;
    const isFree = (point: Point): boolean => {
      const height = heightAt(terrain, point.x, point.z);
      return (isSea ? height < -30 : height >= 6)
        && frame.contains(point, EDGE_MARGIN) && !isRamp(terrain, point) && isLevel(terrain, point)
        && (isSea || isWorthReaching(terrain, point, homeRegions))
        && isFarFrom(point, starts, EXPANSION_START_DISTANCE) && isFarFrom(point, spots, spacing);
    };
    const images = toImages(spot);
    if (!(isSymmetric ? isFree(spot) : images.every(isFree))) return;
    if (images.length > 1 && frame.orbitSpacing(spot) < spacing) return;
    spots.push(...images);
    if (isSea) seaSpots += images.length;
  };
  // Spacing tightens over time so that small maps still reach their target.
  for (let attempt = 0; attempt < 12000 && spots.length < target; attempt++) {
    tryPlace(SPOT_SPACING * (attempt < 5000 ? 1.25 : attempt < 9000 ? 1 : 0.8), (spot) => frame.orbit(spot));
  }
  if (!terrain.isSculpted) return;
  for (let attempt = 0; attempt < 8000 && spots.length < target; attempt++) tryPlace(SPOT_SPACING, (spot) => [spot]);
}

/** Land positions must be reachable by tank, or lie on another island that is big enough to hold a base. */
function isWorthReaching(terrain: Terrain, spot: Point, homeRegions: ReadonlySet<number>): boolean {
  const region = terrain.tankRegions.regionAt(spot.x, spot.z);
  if (homeRegions.has(region)) return true;
  return !terrain.layout.isLandConnected && region !== 0 && terrain.tankRegions.areaFraction(region) > 0.002;
}

function placeVents(
  terrain: Terrain, settings: MapSettings, random: Random, metalSpots: readonly Point[], own: readonly Point[], isSymmetric: boolean,
): Point[] {
  const { frame, starts } = terrain;
  const vents: Point[] = [...own];
  const homeRegions = new Set(starts.map((start) => terrain.tankRegions.regionAt(start.x, start.z)));
  const target = settings.ventsPerTeam * frame.teamCount;
  const isFree = (vent: Point): boolean => frame.contains(vent, EDGE_MARGIN) && heightAt(terrain, vent.x, vent.z) >= 8
    && !isRamp(terrain, vent) && reliefAround(terrain, vent, VENT_HALF_SIZE) <= VENT_MAX_RELIEF
    && isWorthReaching(terrain, vent, homeRegions)
    && isFarFrom(vent, starts, VENT_START_DISTANCE) && isFarFrom(vent, metalSpots, 260) && isFarFrom(vent, vents, VENT_SPACING);
  for (let attempt = 0; attempt < 6000 && vents.length < target; attempt++) {
    // Vents sit on the footprint grid, where geothermal plants can be centred on them.
    const vent = snapToMetalGrid({ x: random() * frame.widthElmos, z: random() * frame.lengthElmos });
    const images = frame.orbit(vent);
    if (!(isSymmetric ? isFree(vent) : images.every(isFree)) || frame.orbitSpacing(vent) < VENT_SPACING) continue;
    vents.push(...images);
  }
  return vents;
}
