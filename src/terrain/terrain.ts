import { locateMarkers, type MapEdits, NO_EDITS } from '../edits.ts';
import { distanceBetween, ELMOS_PER_SQUARE, Frame, type Point } from '../frame.ts';
import { blur, type Grid, quantile, signedDistance } from '../grid.ts';
import { applyLayer, computeCoverage, type HeightLayer, layerWeightAt, resizeLayer } from '../height-layer.ts';
import { clamp, lerp, smoothstep } from '../math.ts';
import { GradientNoise } from '../noise.ts';
import { createRandom, type Random, shuffle } from '../random.ts';
import { knobScale, type MapSettings } from '../settings.ts';
import { Contour, type Ramp, type RampFit, RELAXED_FIT, slopeProfile, STRICT_FIT } from './contours.ts';
import { type Crater, placeCraters, raiseCraters } from './craters.ts';
import { type Layout, LAYOUT_DEFINITIONS } from './layouts.ts';
import { type Outcrop, placeOutcrops, raiseOutcrops } from './outcrops.ts';
import { TankRegions } from './passability.ts';
import { relocateStarts } from './relocate-starts.ts';
import { resolveStartBoxes, type StartBox } from './start-boxes.ts';
import { placeStarts, type StartPosition } from './starts.ts';

/** Ground around a start position that stays free of cliffs and water, in elmos. */
const START_CLEAR_RADIUS = 520;
const START_FADE_RADIUS = 1000;
/** Gentle swell of the flat ground; published maps measure about 4 elmos of deviation. */
const SWELL_HEIGHT = 9;
/** Regions smaller than this, about 500 x 500 elmos, may stay out of reach for tanks. */
const REACHABLE_REGION_AREA = 250_000;
const MAX_RAMP_ROUNDS = 14;
/** Covers the cliff around a region when that region is merged into another level. */
const LEVELLING_MARGIN_CELLS = 9;
const MAX_COVERAGE_ATTEMPTS = 8;
const COVERAGE_REDUCTION = 0.8;
/** The user's own terrain may block a base for good, so there is little point in trying for long. */
const MAX_SCULPTED_ATTEMPTS = 3;
/** Level ground around a metal spot or vent that the user put where a cliff would be, in elmos. */
const MARKER_CLEAR_RADIUS = 230;
const MARKER_FADE_RADIUS = 480;
/** Where markers crowd each other, each still gets a pad of this size that blends into the slope around it. */
const PAD_RADIUS = 72;
const PAD_FADE_RADIUS = 200;
const MARKER_HALF_SIZE = 48;
const MARKER_MAX_RELIEF = 13;
const MAX_LEVELLING_ROUNDS = 4;
/** Where the user's layer weighs more than this, the ground counts as theirs. */
const OWN_GROUND_WEIGHT = 0.3;
const START_HALF_SIZE = 64;
const START_MAX_RELIEF = 20;
/** Horizontal length of the slope between shore and sea floor per elmo of height. */
const STEEP_SHORE_RUN_PER_RISE = 0.7;
const BEACH_RUN_PER_RISE = 5;

export class TerrainError extends Error {
  override readonly name = 'TerrainError';
}

export interface Terrain {
  readonly frame: Frame;
  readonly layout: Layout;
  readonly starts: readonly StartPosition[];
  /** By team number. */
  readonly startBoxes: readonly StartBox[];
  /** Whether the user decided any start position or box; bases may then lie in awkward places. */
  readonly hasOwnStarts: boolean;
  /** Height above the water surface per heightmap vertex, in elmos. */
  readonly heights: Grid;
  /** The same without the user's height layer. */
  readonly generatedHeights: Grid;
  /** Whether the user's height layer shapes any of the ground; teams may then see different terrain. */
  readonly isSculpted: boolean;
  /** Ramp membership per vertex, 0 to 1. */
  readonly rampWeights: Grid;
  readonly craters: readonly Crater[];
  readonly outcrops: readonly Outcrop[];
  readonly tankRegions: TankRegions;
  readonly hasWater: boolean;
}

export function createTerrain(settings: MapSettings, edits: MapEdits = NO_EDITS): Terrain {
  const frame = new Frame(settings);
  const layer = edits.heights && resizeLayer(edits.heights, frame.squaresX + 1, frame.squaresZ + 1);
  const metalSpots = locateMarkers(frame, edits.metalSpots);
  const vents = locateMarkers(frame, edits.vents);
  const levelPlaces: Point[] = [];
  let terrain = createConnectedTerrain(settings, edits, frame, layer, levelPlaces);
  // Ground is only changed where it must be, so that adding a marker to a good place moves nothing.
  // Levelling one place can push a cliff onto the next, hence the repetition.
  for (let round = 0; round < MAX_LEVELLING_ROUNDS; round++) {
    const unusable = [
      ...metalSpots.filter((spot) => !isUsableForMarker(terrain, spot, -Infinity)),
      ...vents.filter((vent) => !isUsableForMarker(terrain, vent, 0)),
    ].filter((marker) => !(layer && layerWeightAt(layer, marker) > OWN_GROUND_WEIGHT)
      && !levelPlaces.some((place) => distanceBetween(place, marker) < ELMOS_PER_SQUARE));
    if (unusable.length === 0) break;
    levelPlaces.push(...unusable.flatMap((marker) => frame.orbit(marker)));
    terrain = createConnectedTerrain(settings, edits, frame, layer, levelPlaces);
  }
  return terrain;
}

/** Evens out a building site on finished ground. */
function raisePad(heights: Grid, place: Point): void {
  const level = Math.max(heights.sample(place.x / ELMOS_PER_SQUARE, place.z / ELMOS_PER_SQUARE), 0);
  const reach = Math.ceil(PAD_FADE_RADIUS / ELMOS_PER_SQUARE);
  const centreColumn = Math.round(place.x / ELMOS_PER_SQUARE);
  const centreRow = Math.round(place.z / ELMOS_PER_SQUARE);
  for (let row = Math.max(0, centreRow - reach); row <= Math.min(heights.height - 1, centreRow + reach); row++) {
    for (let column = Math.max(0, centreColumn - reach); column <= Math.min(heights.width - 1, centreColumn + reach); column++) {
      const distance = Math.hypot(column - centreColumn, row - centreRow) * ELMOS_PER_SQUARE;
      const i = row * heights.width + column;
      heights.data[i] = lerp(heights.data[i], level, smoothstep(PAD_FADE_RADIUS, PAD_RADIUS, distance));
    }
  }
}

/** Whether a building fits here and, on land, tanks can get to it. */
function isUsableForMarker(terrain: Terrain, marker: Point, lowestHeight: number): boolean {
  const height = heightAt(terrain, marker.x, marker.z);
  if (height < lowestHeight || reliefAround(terrain, marker, MARKER_HALF_SIZE) > MARKER_MAX_RELIEF) return false;
  const region = terrain.tankRegions.regionAt(marker.x, marker.z);
  return height <= 0 || !terrain.layout.isLandConnected
    || terrain.starts.some((start) => terrain.tankRegions.regionAt(start.x, start.z) === region);
}

/** Shrinks water and cliffs until every base can reach the others. */
function createConnectedTerrain(
  settings: MapSettings, edits: MapEdits, frame: Frame, layer: HeightLayer | undefined, levelPlaces: readonly Point[],
): Terrain {
  const layout = LAYOUT_DEFINITIONS[settings.layout];
  const bases: Bases = {
    starts: placeStarts(frame, settings, edits),
    startBoxes: resolveStartBoxes(frame, edits.startBoxes),
    hasOwnStarts: edits.starts.length > 0 || edits.startBoxes.length > 0,
    defaultStarts: placeStarts(frame, settings),
  };
  const isAllOwnGround = layer !== undefined && computeCoverage(layer) > 0.999;
  const attempts = isAllOwnGround ? 1 : layer ? MAX_SCULPTED_ATTEMPTS : MAX_COVERAGE_ATTEMPTS;
  let coverage = 1;
  let first: Terrain | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const built = new TerrainBuilder({ settings, frame, layout, bases, coverage, layer, levelPlaces }).build();
    const terrain = layer ? adaptStarts(built) : built;
    if (areStartsUsable(terrain)) return terrain;
    first ??= terrain;
    coverage *= COVERAGE_REDUCTION;
  }
  if ((layer || bases.hasOwnStarts) && first) return { ...first, layout: { ...layout, isLandConnected: false } };
  throw new TerrainError(`seed "${settings.seed}" leaves start positions without a land route; try another seed`);
}

function adaptStarts(terrain: Terrain): Terrain {
  const isLevel = (point: Point): boolean => heightAt(terrain, point.x, point.z) > 5
    && reliefAround(terrain, point, START_HALF_SIZE) <= START_MAX_RELIEF;
  return { ...terrain, starts: relocateStarts(terrain.frame, terrain.starts, terrain.startBoxes, terrain.tankRegions, isLevel) };
}

function areStartsUsable({ starts, tankRegions, layout }: Terrain): boolean {
  const regions = new Set(starts.map((start) => tankRegions.regionAt(start.x, start.z)));
  return !regions.has(0) && (regions.size === 1 || !layout.isLandConnected);
}

interface Bases extends Pick<Terrain, 'starts' | 'startBoxes' | 'hasOwnStarts'> {
  /** Where the starts would be without the user's own. */
  readonly defaultStarts: readonly StartPosition[];
}

interface TerrainPlan {
  readonly settings: MapSettings;
  readonly frame: Frame;
  readonly layout: Layout;
  readonly bases: Bases;
  /** Scales the area of water and plateaus. */
  readonly coverage: number;
  /** The user's own ground, with one value per heightmap vertex. */
  readonly layer: HeightLayer | undefined;
  /** Places, for every team, that must become level ground. */
  readonly levelPlaces: readonly Point[];
}

class TerrainBuilder {
  private readonly settings: MapSettings;
  private readonly frame: Frame;
  private readonly layout: Layout;
  private readonly bases: Bases;
  /** The start positions, plus their images for the other teams because the land is the same for all. */
  private readonly basePlaces: readonly Point[];
  private readonly layer: HeightLayer | undefined;
  private readonly levelPlaces: readonly Point[];
  private readonly random: Random;
  private readonly reliefScale: number;
  /** 1 at base places, 0 far from them. */
  private readonly startWeights: Grid;
  /** Index of the base place that has the strongest effect on each vertex. */
  private readonly strongestBases: Uint8Array;
  private readonly shore: Contour | undefined;
  private readonly plateaus: readonly Contour[];
  /** Irregular offsets that keep cliffs from following the outline exactly. */
  private readonly cliffOffsets: Grid;
  private readonly swell: Grid;
  private readonly beachWeights: Grid;

  constructor({ settings, frame, layout, bases, coverage, layer, levelPlaces }: TerrainPlan) {
    this.settings = settings;
    this.frame = frame;
    this.layout = layout;
    this.bases = bases;
    this.basePlaces = listDistinctPlaces([...bases.starts, ...bases.starts.flatMap(({ team, ...place }) => frame.orbitOfTeam(place, team))]);
    this.layer = layer;
    this.levelPlaces = levelPlaces;
    this.random = createRandom(settings.seed + '/terrain');
    this.reliefScale = knobScale(settings.relief, 0.6, 1.5);
    this.strongestBases = new Uint8Array((frame.squaresX + 1) * (frame.squaresZ + 1));
    this.startWeights = this.computeStartWeights();

    const control = this.computeControl();
    const areaScale = coverage * knobScale(settings.plateaus, 0.3, 1.4);
    const waterArea = coverage * layout.waterArea * knobScale(settings.water, 0.35, 1.3);
    const shoreLevel = quantile(control, waterArea);
    const plateauLevels = layout.plateaus.map(({ area }) => quantile(control, 1 - area * areaScale));
    const groundLevel = (shoreLevel + plateauLevels[0]) / 2;
    const baseLevels = this.basePlaces.map((place) => this.chooseBaseLevel(control, place, groundLevel, plateauLevels));
    for (let i = 0; i < control.data.length; i++) {
      control.data[i] = lerp(control.data[i], baseLevels[this.strongestBases[i]], this.startWeights.data[i]);
    }
    this.levelControl(control, groundLevel, plateauLevels);
    this.shore = waterArea > 0
      ? new Contour(frame, control, shoreLevel, layout.ground + layout.waterDepth)
      : undefined;
    this.plateaus = layout.plateaus.map(({ rise }, i) =>
      new Contour(frame, control, plateauLevels[i], rise * this.reliefScale));

    this.cliffOffsets = this.computeNoise('cliffs', (noise, x, z) =>
      34 * (noise.ridged(x / 260, z / 260, 4, 0.55) - 0.55) * 2);
    this.swell = this.computeNoise('swell', (noise, x, z) =>
      SWELL_HEIGHT * noise.fractal(x / 1300, z / 1300, 3, 0.4));
    this.beachWeights = this.computeNoise('beach', (noise, x, z) => noise.fractal(x / 1500, z / 1500, 2));
    for (let i = 0; i < this.beachWeights.data.length; i++) {
      this.beachWeights.data[i] = smoothstep(-0.35, 0.15, this.beachWeights.data[i]);
    }
  }

  build(): Terrain {
    const craters = this.placeCraters();
    this.addScatteredRamps();
    const outcrops = this.placeOutcrops(craters);
    let generatedHeights = this.composeHeights(craters, outcrops);
    let heights = this.applyOwnGround(generatedHeights);
    let tankRegions = new TankRegions(heights);
    for (let round = 0; round < MAX_RAMP_ROUNDS && this.connectRegions(tankRegions); round++) {
      generatedHeights = this.composeHeights(craters, outcrops);
      heights = this.applyOwnGround(generatedHeights);
      tankRegions = new TankRegions(heights);
    }
    return {
      frame: this.frame,
      layout: this.layout,
      starts: this.bases.starts,
      startBoxes: this.bases.startBoxes,
      hasOwnStarts: this.bases.hasOwnStarts,
      heights,
      generatedHeights,
      isSculpted: this.layer !== undefined,
      rampWeights: this.combineRampWeights(),
      craters,
      outcrops,
      tankRegions,
      hasWater: this.shore !== undefined || (this.layer !== undefined && heights.data.some((height) => height < 0)),
    };
  }

  private applyOwnGround(heights: Grid): Grid {
    return this.layer ? applyLayer(heights, this.layer) : heights;
  }

  /** Whether the generator would have put a base here, which keeps it at ground level. */
  private isDefaultBase(place: Point): boolean {
    return this.bases.defaultStarts.some((start) => distanceBetween(start, place) < START_CLEAR_RADIUS);
  }

  /** Bases elsewhere stay on the high ground where the user put them; in water they get an island. */
  private chooseBaseLevel(control: Grid, place: Point, groundLevel: number, plateauLevels: readonly number[]): number {
    return this.isDefaultBase(place) ? groundLevel : chooseLevel(measureSurroundings(control, place), groundLevel, plateauLevels);
  }

  /** Evens out the field where the user put a metal spot or vent, so that no cliff or shore runs there. */
  private levelControl(control: Grid, groundLevel: number, plateauLevels: readonly number[]): void {
    const reach = Math.ceil(MARKER_FADE_RADIUS / ELMOS_PER_SQUARE);
    const goals = this.levelPlaces.map((place) => chooseLevel(measureSurroundings(control, place), groundLevel, plateauLevels));
    this.levelPlaces.forEach((place, i) => {
      const goal = goals[i];
      const centreColumn = Math.round(place.x / ELMOS_PER_SQUARE);
      const centreRow = Math.round(place.z / ELMOS_PER_SQUARE);
      for (let row = Math.max(0, centreRow - reach); row <= Math.min(control.height - 1, centreRow + reach); row++) {
        for (let column = Math.max(0, centreColumn - reach); column <= Math.min(control.width - 1, centreColumn + reach); column++) {
          const distance = Math.hypot(column - centreColumn, row - centreRow) * ELMOS_PER_SQUARE;
          const vertex = row * control.width + column;
          control.data[vertex] = lerp(control.data[vertex], goal, smoothstep(MARKER_FADE_RADIUS, MARKER_CLEAR_RADIUS, distance));
        }
      }
    });
  }

  /** Whether a landform stays off the places that must be level. */
  private isClearOfLevelPlaces(centre: Point, reach: number): boolean {
    return this.levelPlaces.every((place) => distanceBetween(place, centre) > reach + MARKER_CLEAR_RADIUS);
  }

  private isOwnGround(point: Point): boolean {
    const { layer } = this;
    return layer !== undefined && this.frame.orbit(point).some((image) => layerWeightAt(layer, image) > OWN_GROUND_WEIGHT);
  }

  private computeNoise(name: string, value: (noise: GradientNoise, x: number, z: number) => number): Grid {
    const noise = new GradientNoise(`${this.settings.seed}/${name}`);
    return this.frame.symmetrizeNoise(this.frame.createVertexGrid((x, z) => value(noise, x, z)));
  }

  private computeStartWeights(): Grid {
    const outline = this.computeNoise('start-outline', (noise, x, z) => 260 * noise.fractal(x / 900, z / 900, 3));
    const { width } = outline;
    return this.frame.createVertexGrid((x, z) => {
      const vertex = (z / ELMOS_PER_SQUARE) * width + x / ELMOS_PER_SQUARE;
      const offset = Math.max(0, outline.data[vertex] + 60);
      let nearest = Infinity;
      this.basePlaces.forEach((place, i) => {
        const distance = Math.hypot(x - place.x, z - place.z);
        if (distance >= nearest) return;
        nearest = distance;
        this.strongestBases[vertex] = i;
      });
      return smoothstep(START_FADE_RADIUS, START_CLEAR_RADIUS, nearest - offset);
    });
  }

  /** The field whose level lines become shores and cliffs. */
  private computeControl(): Grid {
    const spacing = this.layout.landformSpacing;
    return this.computeNoise('control', (noise, x, z) => {
      const warpX = 0.22 * noise.fractal(x / spacing + 40, z / spacing + 7, 2);
      const warpZ = 0.22 * noise.fractal(x / spacing + 91, z / spacing + 63, 2);
      return noise.fractal(x / spacing + warpX, z / spacing + warpZ, 4, 0.42);
    });
  }

  private placeCraters(): Crater[] {
    const { width, length } = this.settings;
    const count = (this.layout.craterDensity * width * length) / 100 * knobScale(this.settings.plateaus, 0.4, 1.6);
    return placeCraters(this.frame, this.random, count, this.reliefScale, (centre, reach) =>
      this.isClearOfLevelPlaces(centre, reach)
      && this.basePlaces.every((place) => distanceBetween(place, centre) > reach + START_CLEAR_RADIUS)
      && this.contours().every((contour) => Math.abs(contour.distanceAt(centre.x, centre.z)) > reach + 160)
      && this.plateaus.every((plateau) => plateau.distanceAt(centre.x, centre.z) < 0));
  }

  private placeOutcrops(craters: readonly Crater[]): Outcrop[] {
    const { width, length } = this.settings;
    const count = (this.layout.outcropDensity * width * length) / 100 * knobScale(this.settings.plateaus, 0.4, 1.8);
    return placeOutcrops(this.frame, this.random, count, this.reliefScale, (centre, radius) =>
      this.isClearOfLevelPlaces(centre, radius)
      && this.basePlaces.every((place) => distanceBetween(place, centre) > radius + START_CLEAR_RADIUS)
      && this.contours().every((contour) => Math.abs(contour.distanceAt(centre.x, centre.z)) > radius + 330)
      && (this.shore === undefined || this.shore.distanceAt(centre.x, centre.z) > 0)
      && craters.every((crater) => Math.abs(distanceBetween(crater, centre) - crater.radius) > radius + 230));
  }

  private contours(): Contour[] {
    return this.shore ? [this.shore, ...this.plateaus] : [...this.plateaus];
  }

  /** Gives long cliffs more than one way up. */
  private addScatteredRamps(): void {
    const spacing = 1500 / knobScale(this.settings.ramps, 0.55, 1.8);
    for (const plateau of this.plateaus) {
      for (const point of shuffle(this.random, plateau.findOutlinePoints())) {
        const ramp = this.fitClearRamp(plateau, point, STRICT_FIT);
        if (ramp && plateau.ramps.every((other) => distanceBetween(other, ramp) > spacing)) plateau.addRamp(ramp);
      }
    }
  }

  /** A ramp that crosses only this plateau's edge, with flat ground at its foot and top. */
  private fitClearRamp(plateau: Contour, point: Point, fit: RampFit): Ramp | undefined {
    const ramp = plateau.fitRamp(point, fit);
    if (!ramp || this.frame.orbitSpacing(ramp) < ramp.run) return undefined;
    if (!this.isClearOfLevelPlaces(ramp, ramp.run / 2) || this.isOwnGround(ramp)) return undefined;
    const reach = ramp.run / 2 + 40;
    for (const other of this.contours()) {
      if (other === plateau) continue;
      const [foot, top] = [-reach, reach].map((offset) =>
        other.distanceAt(ramp.x + ramp.uphillX * offset, ramp.z + ramp.uphillZ * offset));
      const clearance = other.cliffRun / 2 + 60;
      if (Math.min(Math.abs(foot), Math.abs(top)) < clearance || foot > 0 !== top > 0) return undefined;
    }
    return ramp;
  }

  /** Connects regions that tanks cannot reach yet. Returns whether the terrain changed. */
  private connectRegions(tankRegions: TankRegions): boolean {
    const homes = [...new Set(this.bases.starts.map((start) => tankRegions.regionAt(start.x, start.z)))];
    const main = homes.reduce((best, region) => (tankRegions.areaFraction(region) > tankRegions.areaFraction(best) ? region : best));
    // A base that the user put on high ground needs a way down like any other plateau.
    const areBasesApart = this.layout.isLandConnected && !this.basePlaces.every((place) => this.isDefaultBase(place));
    const reached = new Set(areBasesApart ? [main] : homes);
    const smallest = REACHABLE_REGION_AREA / (this.frame.widthElmos * this.frame.lengthElmos);
    const pending = new Set(tankRegions.regionsLargerThan(smallest).filter((region) => !reached.has(region)));
    if (pending.size === 0) return false;
    return this.addConnectingRamps(tankRegions, pending, STRICT_FIT)
      || this.addConnectingRamps(tankRegions, pending, RELAXED_FIT)
      || this.levelRegions(tankRegions, pending);
  }

  /** Merges regions that have no room for a ramp into a neighbouring level. Returns whether any changed. */
  private levelRegions(tankRegions: TankRegions, pending: ReadonlySet<number>): boolean {
    const { width, height } = this.startWeights;
    let hasChanged = false;
    for (const region of pending) {
      const cells = new Uint8Array(width * height);
      let isBesideOwnGround = false;
      for (let i = 0; i < cells.length; i++) {
        const x = (i % width) * ELMOS_PER_SQUARE;
        const z = Math.floor(i / width) * ELMOS_PER_SQUARE;
        cells[i] = tankRegions.regionAt(x, z) === region ? 1 : 0;
        if (cells[i] && this.layer && this.layer.weights[i] > 0) isBesideOwnGround = true;
      }
      // Walls that the user drew may close an area off on purpose.
      if (isBesideOwnGround) continue;
      const level = this.findLevel(cells);
      // Ground that water surrounds is an island: leave it to hovercraft.
      if (level === 0 && this.shore) continue;
      const distance = signedDistance({ width, height, data: cells });
      const isNear = (vertex: number): boolean => distance.data[vertex] > -LEVELLING_MARGIN_CELLS;
      if (level === 0) this.plateaus[0].reassign(1, isNear);
      else {
        const above = this.plateaus.at(level);
        this.plateaus[level - 1].reassign(0, (vertex) => isNear(vertex) && !above?.isUpper(vertex));
      }
      hasChanged = true;
    }
    return hasChanged;
  }

  /** How many plateaus lie under most of the given vertices. */
  private findLevel(cells: Uint8Array): number {
    return this.plateaus.filter((plateau) => {
      let balance = 0;
      cells.forEach((isInside, vertex) => { if (isInside) balance += plateau.isUpper(vertex) ? 1 : -1; });
      return balance > 0;
    }).length;
  }

  /** Adds a ramp to each pending region that borders one tanks can already use. */
  private addConnectingRamps(tankRegions: TankRegions, pending: Set<number>, fit: RampFit): boolean {
    let hasAdded = false;
    for (const plateau of this.plateaus) {
      for (const point of shuffle(this.random, plateau.findOutlinePoints())) {
        if (pending.size === 0) return hasAdded;
        const ramp = this.fitClearRamp(plateau, point, fit);
        if (!ramp) continue;
        const reach = ramp.run / 2 + 50;
        const [foot, top] = [-reach, reach].map((offset) =>
          tankRegions.regionAt(ramp.x + ramp.uphillX * offset, ramp.z + ramp.uphillZ * offset));
        const joined = pending.has(top) && !pending.has(foot) ? top : pending.has(foot) && !pending.has(top) ? foot : 0;
        if (joined === 0 || foot === 0 || top === 0) continue;
        plateau.addRamp(ramp);
        pending.delete(joined);
        hasAdded = true;
      }
    }
    return hasAdded;
  }

  private combineRampWeights(): Grid {
    const combined = this.frame.createVertexGrid(() => 0);
    for (const plateau of this.plateaus) {
      const weights = plateau.computeRampWeights();
      for (let i = 0; i < combined.data.length; i++) combined.data[i] = Math.max(combined.data[i], weights.data[i]);
    }
    if (this.layer) {
      for (let i = 0; i < combined.data.length; i++) combined.data[i] *= 1 - this.layer.weights[i];
    }
    return combined;
  }

  private composeHeights(craters: readonly Crater[], outcrops: readonly Outcrop[]): Grid {
    const { ground, waterDepth } = this.layout;
    const heights = this.frame.createVertexGrid(() => (this.shore ? -waterDepth : ground));
    if (this.shore) this.raiseLand(heights, this.shore);
    for (const plateau of this.plateaus) this.raisePlateau(heights, plateau);
    for (let i = 0; i < heights.data.length; i++) {
      // Shorelines and bases stay level; everything else swells gently.
      const calm = 1 - 0.85 * this.startWeights.data[i];
      const wet = clamp(heights.data[i] / 30, 0, 1);
      heights.data[i] += this.swell.data[i] * calm * (this.shore ? wet : 1);
    }
    raiseCraters(heights, craters, this.settings.seed);
    raiseOutcrops(heights, outcrops, this.layout.outcropShape, this.settings.seed);
    const smooth = this.frame.symmetrize(blur(heights, 0.8));
    for (const place of this.levelPlaces) {
      if (reliefAround({ heights: smooth }, place, MARKER_HALF_SIZE) > MARKER_MAX_RELIEF) raisePad(smooth, place);
    }
    return smooth;
  }

  private raiseLand(heights: Grid, shore: Contour): void {
    for (let i = 0; i < heights.data.length; i++) {
      const runPerRise = lerp(STEEP_SHORE_RUN_PER_RISE, BEACH_RUN_PER_RISE, this.beachWeights.data[i]);
      const distance = shore.distance.data[i] + this.cliffOffsets.data[i];
      heights.data[i] += shore.rise * slopeProfile(distance, shore.rise * runPerRise, shore.rise * runPerRise, 1);
    }
  }

  private raisePlateau(heights: Grid, plateau: Contour): void {
    const rampWeights = plateau.computeRampWeights();
    const { cliffRun, rampRun, rise } = plateau;
    for (let i = 0; i < heights.data.length; i++) {
      const rampWeight = rampWeights.data[i];
      const distance = plateau.distance.data[i] + this.cliffOffsets.data[i] * (1 - rampWeight);
      heights.data[i] += rise * slopeProfile(distance, cliffRun, rampRun, rampWeight);
    }
  }
}

function listDistinctPlaces(places: readonly Point[]): Point[] {
  return places.filter((place, i) => places.slice(0, i).every((other) => distanceBetween(place, other) >= 1));
}

/** The median of the field on a circle around a place that is about to be levelled. */
function measureSurroundings(control: Grid, { x, z }: Point): number {
  const samples = Array.from({ length: 24 }, (_, i) => {
    const angle = (i / 24) * Math.PI * 2;
    return control.sample(
      (x + Math.cos(angle) * MARKER_FADE_RADIUS) / ELMOS_PER_SQUARE, (z + Math.sin(angle) * MARKER_FADE_RADIUS) / ELMOS_PER_SQUARE,
    );
  });
  return samples.sort((a, b) => a - b)[12];
}

/** A field value well inside the plateau that surrounds a place, or that of the main ground. */
function chooseLevel(surroundings: number, groundLevel: number, plateauLevels: readonly number[]): number {
  const plateau = plateauLevels.findLastIndex((level) => surroundings > level);
  if (plateau === -1) return groundLevel;
  const above = plateauLevels.at(plateau + 1);
  return above === undefined ? surroundings : (plateauLevels[plateau] + above) / 2;
}

/** Terrain height at a world position, in elmos. */
export function heightAt(terrain: Pick<Terrain, 'heights'>, x: number, z: number): number {
  return terrain.heights.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
}

/** Difference between the highest and lowest vertex within a square around a position, in elmos. */
export function reliefAround(terrain: Pick<Terrain, 'heights'>, centre: Point, halfSize: number): number {
  let low = Infinity;
  let high = -Infinity;
  for (let z = centre.z - halfSize; z <= centre.z + halfSize; z += ELMOS_PER_SQUARE) {
    for (let x = centre.x - halfSize; x <= centre.x + halfSize; x += ELMOS_PER_SQUARE) {
      const height = heightAt(terrain, x, z);
      low = Math.min(low, height);
      high = Math.max(high, height);
    }
  }
  return high - low;
}
