import { ELMOS_PER_SQUARE, type Frame, type Point } from '../frame.ts';
import { blur, removeSmallRegions, signedDistance, type Grid, type Mask } from '../grid.ts';
import { clamp, degreesToRadians, smoothstep } from '../math.ts';

/** Landforms smaller than this (about 320 x 320 elmos) look like noise and are dropped. */
const MINIMUM_LANDFORM_CELLS = 1600;
/** Smooths the staircase that a binary outline leaves in its distance field. */
const DISTANCE_BLUR_CELLS = 1.6;

/** Horizontal length of a cliff per elmo of height: about 66 degrees. */
const CLIFF_RUN_PER_RISE = 0.45;
/** Ramps stay comfortably below the 27 degrees that every BAR vehicle handles. */
const RAMP_SLOPE_DEGREES = 17;
const RAMP_RUN_PER_RISE = 1 / Math.tan(degreesToRadians(RAMP_SLOPE_DEGREES));
const RAMP_HALF_WIDTH = 150;
const RAMP_SIDE_FADE = 110;
/** A ramp this far from the outline no longer connects the two levels, in elmos. */
const RAMP_MAX_DRIFT = 60;
/** Share of a cliff's height that forms the loose slope at its foot. */
const FOOT_SHARE = 0.1;
const FOOT_LENGTH = 90;

/** How closely the outline around a ramp must resemble a straight edge between two wide levels. */
export interface RampFit {
  /** Share of the ramp's reach that the levels above and below must extend. */
  readonly minimumDepth: number;
  /** Largest distance between the outline and the ramp's side edges, in elmos. */
  readonly maximumBend: number;
}

export const STRICT_FIT: RampFit = { minimumDepth: 0.72, maximumBend: 85 };
/** Accepts awkward places, for levels that would otherwise have no way up. */
export const RELAXED_FIT: RampFit = { minimumDepth: 0.3, maximumBend: 220 };

export interface Ramp extends Point {
  /** Unit vector pointing uphill. */
  readonly uphillX: number;
  readonly uphillZ: number;
  /** Horizontal length from foot to top, in elmos. */
  readonly run: number;
}

/** The outline between two terrain levels. */
export class Contour {
  readonly frame: Frame;
  /** Height difference between the two levels, in elmos. */
  readonly rise: number;
  readonly ramps: Ramp[] = [];
  /** 1 on the upper side of the outline, per heightmap vertex. */
  private mask: Mask;
  private currentDistance: Grid;

  constructor(frame: Frame, control: Grid, threshold: number, rise: number) {
    this.frame = frame;
    this.rise = rise;
    this.mask = removeSmallRegions({
      width: control.width,
      height: control.height,
      data: Uint8Array.from(control.data, (value) => (value > threshold ? 1 : 0)),
    }, MINIMUM_LANDFORM_CELLS);
    this.currentDistance = this.computeDistance();
  }

  /** Distance to the outline in elmos: positive on the upper side. */
  get distance(): Grid {
    return this.currentDistance;
  }

  private computeDistance(): Grid {
    const distance = blur(signedDistance(this.mask), DISTANCE_BLUR_CELLS);
    for (let i = 0; i < distance.data.length; i++) distance.data[i] *= ELMOS_PER_SQUARE;
    return this.frame.symmetrize(distance);
  }

  /** Moves the selected vertices to the upper (1) or lower (0) side and drops ramps that lose their edge. */
  reassign(value: 0 | 1, isSelected: (vertex: number) => boolean): void {
    const data = this.mask.data.map((current, vertex) => (isSelected(vertex) ? value : current));
    this.mask = removeSmallRegions({ ...this.mask, data }, MINIMUM_LANDFORM_CELLS);
    this.currentDistance = this.computeDistance();
    const kept = this.ramps.filter((ramp) => Math.abs(this.distanceAt(ramp.x, ramp.z)) < RAMP_MAX_DRIFT);
    this.ramps.splice(0, this.ramps.length, ...kept);
  }

  isUpper(vertex: number): boolean {
    return this.mask.data[vertex] === 1;
  }

  get cliffRun(): number {
    return this.rise * CLIFF_RUN_PER_RISE;
  }

  get rampRun(): number {
    return this.rise * RAMP_RUN_PER_RISE;
  }

  distanceAt(x: number, z: number): number {
    return this.distance.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
  }

  /** Unit vector pointing to the upper side, averaged over about 100 elmos. */
  uphillAt(x: number, z: number): { x: number; z: number } {
    const reach = 50;
    const dx = this.distanceAt(x + reach, z) - this.distanceAt(x - reach, z);
    const dz = this.distanceAt(x, z + reach) - this.distanceAt(x, z - reach);
    const length = Math.hypot(dx, dz) || 1;
    return { x: dx / length, z: dz / length };
  }

  /**
   * The ramp that would cross the outline here, or undefined when the outline is too curved or the
   * level above or below is too narrow to hold it.
   */
  fitRamp(point: Point, { minimumDepth, maximumBend }: RampFit): Ramp | undefined {
    const uphill = this.uphillAt(point.x, point.z);
    const run = this.rampRun;
    const reach = run / 2 + 60;
    const top = { x: point.x + uphill.x * reach, z: point.z + uphill.z * reach };
    const foot = { x: point.x - uphill.x * reach, z: point.z - uphill.z * reach };
    if (!this.frame.contains(top, 60) || !this.frame.contains(foot, 60)) return undefined;
    if (this.distanceAt(top.x, top.z) < reach * minimumDepth) return undefined;
    if (this.distanceAt(foot.x, foot.z) > -reach * minimumDepth) return undefined;
    for (const side of [-RAMP_HALF_WIDTH, RAMP_HALF_WIDTH]) {
      if (Math.abs(this.distanceAt(point.x - uphill.z * side, point.z + uphill.x * side)) > maximumBend) return undefined;
    }
    return { ...point, uphillX: uphill.x, uphillZ: uphill.z, run };
  }

  /** Adds the ramp for every team. */
  addRamp(ramp: Ramp): void {
    const tips = this.frame.orbit({ x: ramp.x + ramp.uphillX, z: ramp.z + ramp.uphillZ });
    this.frame.orbit(ramp).forEach((image, team) => {
      this.ramps.push({ ...image, uphillX: tips[team].x - image.x, uphillZ: tips[team].z - image.z, run: ramp.run });
    });
  }

  /** How strongly each vertex belongs to a ramp, 0 to 1. */
  computeRampWeights(): Grid {
    return computeRampWeights(this.frame, this.ramps);
  }

  /** Points on the outline, spread about 56 elmos apart. */
  findOutlinePoints(): Point[] {
    const step = 7;
    const points: Point[] = [];
    const { width, height, data } = this.distance;
    for (let row = step; row < height - step; row += step) {
      for (let column = step; column < width - step; column += step) {
        const distance = data[row * width + column];
        if (Math.abs(distance) > step * ELMOS_PER_SQUARE) continue;
        const x = column * ELMOS_PER_SQUARE;
        const z = row * ELMOS_PER_SQUARE;
        const uphill = this.uphillAt(x, z);
        points.push({ x: x - uphill.x * distance, z: z - uphill.z * distance });
      }
    }
    return points;
  }
}

function computeRampWeights(frame: Frame, ramps: readonly Ramp[]): Grid {
  const weights = frame.createVertexGrid(() => 0);
  for (const ramp of ramps) {
    const reach = ramp.run / 2 + 80 + RAMP_SIDE_FADE;
    const radius = Math.hypot(reach, RAMP_HALF_WIDTH + RAMP_SIDE_FADE);
    const firstRow = Math.max(0, Math.floor((ramp.z - radius) / ELMOS_PER_SQUARE));
    const lastRow = Math.min(weights.height - 1, Math.ceil((ramp.z + radius) / ELMOS_PER_SQUARE));
    const firstColumn = Math.max(0, Math.floor((ramp.x - radius) / ELMOS_PER_SQUARE));
    const lastColumn = Math.min(weights.width - 1, Math.ceil((ramp.x + radius) / ELMOS_PER_SQUARE));
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const dx = column * ELMOS_PER_SQUARE - ramp.x;
        const dz = row * ELMOS_PER_SQUARE - ramp.z;
        const along = Math.abs(dx * ramp.uphillX + dz * ramp.uphillZ);
        const across = Math.abs(dz * ramp.uphillX - dx * ramp.uphillZ);
        const weight = smoothstep(RAMP_HALF_WIDTH + RAMP_SIDE_FADE, RAMP_HALF_WIDTH, across)
          * smoothstep(reach, reach - RAMP_SIDE_FADE, along);
        const i = row * weights.width + column;
        if (weight > weights.data[i]) weights.data[i] = weight;
      }
    }
  }
  return weights;
}

/** Straight slope from 0 to 1 over position -0.5 to 0.5, with rounded ends. */
function rampProfile(position: number): number {
  const t = clamp(position + 0.5, 0, 1);
  const rounding = 0.12;
  const scale = 1 / (1 - rounding);
  if (t < rounding) return (scale * t * t) / (2 * rounding);
  if (t > 1 - rounding) return 1 - (scale * (1 - t) * (1 - t)) / (2 * rounding);
  return scale * (t - rounding / 2);
}

/** Height share (0 to 1) of a cliff at a distance from its outline. */
function cliffProfile(distance: number, run: number): number {
  const foot = smoothstep(-run / 2 - FOOT_LENGTH, -run / 2 + 10, distance);
  return FOOT_SHARE * foot + (1 - FOOT_SHARE) * rampProfile(distance / run);
}

/** Height share of the slope between two levels, blending from cliff to ramp. */
export function slopeProfile(distance: number, cliffRun: number, rampRun: number, rampWeight: number): number {
  if (rampWeight <= 0) return cliffProfile(distance, cliffRun);
  const run = cliffRun + (rampRun - cliffRun) * rampWeight;
  const smooth = rampProfile(distance / run);
  return rampWeight >= 1 ? smooth : cliffProfile(distance, run) * (1 - rampWeight) + smooth * rampWeight;
}
