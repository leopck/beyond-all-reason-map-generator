import { distanceBetween, ELMOS_PER_SQUARE, Frame, type Point } from '../frame.ts';
import { blur, type Grid, quantile, signedDistance } from '../grid.ts';
import { clamp, lerp, smoothstep } from '../math.ts';
import { GradientNoise } from '../noise.ts';
import { createRandom, type Random, shuffle } from '../random.ts';
import { knobScale, type MapSettings } from '../settings.ts';
import { Contour, type Ramp, type RampFit, RELAXED_FIT, slopeProfile, STRICT_FIT } from './contours.ts';
import { type Crater, placeCraters, raiseCraters } from './craters.ts';
import { type Layout, LAYOUT_DEFINITIONS } from './layouts.ts';
import { type Outcrop, placeOutcrops, raiseOutcrops } from './outcrops.ts';
import { TankRegions } from './passability.ts';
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
  /** Height above the water surface per heightmap vertex, in elmos. */
  readonly heights: Grid;
  /** Ramp membership per vertex, 0 to 1. */
  readonly rampWeights: Grid;
  readonly craters: readonly Crater[];
  readonly outcrops: readonly Outcrop[];
  readonly tankRegions: TankRegions;
  readonly hasWater: boolean;
}

export function createTerrain(settings: MapSettings): Terrain {
  const frame = new Frame(settings);
  const layout = LAYOUT_DEFINITIONS[settings.layout];
  const starts = placeStarts(frame, settings);
  // Water and cliffs shrink until every base can reach the others.
  let coverage = 1;
  for (let attempt = 0; attempt < MAX_COVERAGE_ATTEMPTS; attempt++) {
    const terrain = new TerrainBuilder(settings, frame, layout, starts, coverage).build();
    if (areStartsUsable(terrain)) return terrain;
    coverage *= COVERAGE_REDUCTION;
  }
  throw new TerrainError(`seed "${settings.seed}" leaves start positions without a land route; try another seed`);
}

function areStartsUsable({ starts, tankRegions, layout }: Terrain): boolean {
  const regions = new Set(starts.map((start) => tankRegions.regionAt(start.x, start.z)));
  return !regions.has(0) && (regions.size === 1 || !layout.isLandConnected);
}

class TerrainBuilder {
  private readonly settings: MapSettings;
  private readonly frame: Frame;
  private readonly layout: Layout;
  private readonly starts: readonly StartPosition[];
  private readonly random: Random;
  private readonly reliefScale: number;
  /** 1 at start positions, 0 far from them. */
  private readonly startWeights: Grid;
  private readonly shore: Contour | undefined;
  private readonly plateaus: readonly Contour[];
  /** Irregular offsets that keep cliffs from following the outline exactly. */
  private readonly cliffOffsets: Grid;
  private readonly swell: Grid;
  private readonly beachWeights: Grid;

  constructor(
    settings: MapSettings, frame: Frame, layout: Layout, starts: readonly StartPosition[], coverage: number,
  ) {
    this.settings = settings;
    this.frame = frame;
    this.layout = layout;
    this.starts = starts;
    this.random = createRandom(settings.seed + '/terrain');
    this.reliefScale = knobScale(settings.relief, 0.6, 1.5);
    this.startWeights = this.computeStartWeights();

    const control = this.computeControl();
    const areaScale = coverage * knobScale(settings.plateaus, 0.3, 1.4);
    const waterArea = coverage * layout.waterArea * knobScale(settings.water, 0.35, 1.3);
    const shoreLevel = quantile(control, waterArea);
    const plateauLevels = layout.plateaus.map(({ area }) => quantile(control, 1 - area * areaScale));
    const groundLevel = (shoreLevel + plateauLevels[0]) / 2;
    for (let i = 0; i < control.data.length; i++) {
      control.data[i] = lerp(control.data[i], groundLevel, this.startWeights.data[i]);
    }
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
    let heights = this.composeHeights(craters, outcrops);
    let tankRegions = new TankRegions(heights);
    for (let round = 0; round < MAX_RAMP_ROUNDS && this.connectRegions(tankRegions); round++) {
      heights = this.composeHeights(craters, outcrops);
      tankRegions = new TankRegions(heights);
    }
    return {
      frame: this.frame,
      layout: this.layout,
      starts: this.starts,
      heights,
      rampWeights: this.combineRampWeights(),
      craters,
      outcrops,
      tankRegions,
      hasWater: this.shore !== undefined,
    };
  }

  private computeNoise(name: string, value: (noise: GradientNoise, x: number, z: number) => number): Grid {
    const noise = new GradientNoise(`${this.settings.seed}/${name}`);
    return this.frame.symmetrizeNoise(this.frame.createVertexGrid((x, z) => value(noise, x, z)));
  }

  private computeStartWeights(): Grid {
    const outline = this.computeNoise('start-outline', (noise, x, z) => 260 * noise.fractal(x / 900, z / 900, 3));
    const { width } = outline;
    return this.frame.createVertexGrid((x, z) => {
      const offset = Math.max(0, outline.data[(z / ELMOS_PER_SQUARE) * width + x / ELMOS_PER_SQUARE] + 60);
      let weight = 0;
      for (const start of this.starts) {
        const distance = Math.hypot(x - start.x, z - start.z) - offset;
        if (distance < START_FADE_RADIUS) {
          weight = Math.max(weight, smoothstep(START_FADE_RADIUS, START_CLEAR_RADIUS, distance));
        }
      }
      return weight;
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
      this.starts.every((start) => distanceBetween(start, centre) > reach + START_CLEAR_RADIUS)
      && this.contours().every((contour) => Math.abs(contour.distanceAt(centre.x, centre.z)) > reach + 160)
      && this.plateaus.every((plateau) => plateau.distanceAt(centre.x, centre.z) < 0));
  }

  private placeOutcrops(craters: readonly Crater[]): Outcrop[] {
    const { width, length } = this.settings;
    const count = (this.layout.outcropDensity * width * length) / 100 * knobScale(this.settings.plateaus, 0.4, 1.8);
    return placeOutcrops(this.frame, this.random, count, this.reliefScale, (centre, radius) =>
      this.starts.every((start) => distanceBetween(start, centre) > radius + START_CLEAR_RADIUS)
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
    const reached = new Set(this.starts.map((start) => tankRegions.regionAt(start.x, start.z)));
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
      for (let i = 0; i < cells.length; i++) {
        const x = (i % width) * ELMOS_PER_SQUARE;
        const z = Math.floor(i / width) * ELMOS_PER_SQUARE;
        cells[i] = tankRegions.regionAt(x, z) === region ? 1 : 0;
      }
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
    return this.frame.symmetrize(blur(heights, 0.8));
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
