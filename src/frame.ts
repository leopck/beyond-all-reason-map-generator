import { Grid } from './grid.ts';
import { ELMOS_PER_SIZE_UNIT, type MapSettings, type SymmetryName, type TeamCount } from './settings.ts';

/** World positions are in elmos: x runs west to east, z runs north to south. */
export interface Point {
  readonly x: number;
  readonly z: number;
}

export function distanceBetween(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Distance between heightmap vertices. */
export const ELMOS_PER_SQUARE = 8;
/** Metal, type and slope maps hold one cell per two squares. */
export const ELMOS_PER_HALF_CELL = 16;

/** Swaps the axes first (square maps only), then flips. */
interface Transform {
  readonly swap: boolean;
  readonly flipX: boolean;
  readonly flipZ: boolean;
}

const IDENTITY: Transform = { swap: false, flipX: false, flipZ: false };
const HALF_TURN: Transform = { swap: false, flipX: true, flipZ: true };
const FLIP_X: Transform = { swap: false, flipX: true, flipZ: false };
const FLIP_Z: Transform = { swap: false, flipX: false, flipZ: true };
const QUARTER_TURN: Transform = { swap: true, flipX: true, flipZ: false };
const THREE_QUARTER_TURN: Transform = { swap: true, flipX: false, flipZ: true };

function selectTransforms(teams: TeamCount, symmetry: SymmetryName, isTall: boolean): readonly Transform[] {
  if (teams === 4) {
    return symmetry === 'rotate'
      ? [IDENTITY, QUARTER_TURN, HALF_TURN, THREE_QUARTER_TURN]
      : [IDENTITY, FLIP_X, HALF_TURN, FLIP_Z];
  }
  if (symmetry === 'rotate') return [IDENTITY, HALF_TURN];
  return [IDENTITY, isTall ? FLIP_Z : FLIP_X];
}

/** The map's extent plus the symmetry that makes every team's side equivalent. */
export class Frame {
  readonly widthElmos: number;
  readonly lengthElmos: number;
  /** Squares along each axis (the engine's mapx and mapy). */
  readonly squaresX: number;
  readonly squaresZ: number;
  /**
   * BAR puts the default start boxes on the north and south edges of maps that are longer than wide,
   * and on the west and east edges of all others.
   */
  readonly isTall: boolean;
  private readonly transforms: readonly Transform[];

  constructor(settings: Pick<MapSettings, 'width' | 'length' | 'teams' | 'symmetry'>) {
    this.widthElmos = settings.width * ELMOS_PER_SIZE_UNIT;
    this.lengthElmos = settings.length * ELMOS_PER_SIZE_UNIT;
    this.squaresX = this.widthElmos / ELMOS_PER_SQUARE;
    this.squaresZ = this.lengthElmos / ELMOS_PER_SQUARE;
    this.isTall = settings.length > settings.width;
    this.transforms = selectTransforms(settings.teams, settings.symmetry, this.isTall);
  }

  get teamCount(): number {
    return this.transforms.length;
  }

  /** The point's equivalent for every team; index 0 is the point itself. */
  orbit(point: Point): Point[] {
    return this.transforms.map(({ swap, flipX, flipZ }) => {
      const x = swap ? point.z : point.x;
      const z = swap ? point.x : point.z;
      return { x: flipX ? this.widthElmos - x : x, z: flipZ ? this.lengthElmos - z : z };
    });
  }

  /** The point's equivalent for every team, by team number, when the point itself belongs to the given team. */
  orbitOfTeam(point: Point, team: number): Point[] {
    if (team === 0) return this.orbit(point);
    const first = this.orbit(point).find((candidate) => distanceBetween(this.orbit(candidate)[team], point) < 0.001);
    if (!first) throw new RangeError(`there is no team ${team}`);
    return this.orbit(first);
  }

  /** Smallest distance between two different images of the point. */
  orbitSpacing(point: Point): number {
    const [first, ...others] = this.orbit(point);
    return Math.min(...others.map((other) => distanceBetween(first, other)));
  }

  contains(point: Point, marginElmos = 0): boolean {
    return point.x >= marginElmos && point.z >= marginElmos
      && point.x <= this.widthElmos - marginElmos && point.z <= this.lengthElmos - marginElmos;
  }

  /** A grid with one value per heightmap vertex. */
  createVertexGrid(value: (x: number, z: number) => number): Grid {
    return Grid.fill(this.squaresX + 1, this.squaresZ + 1, (column, row) =>
      value(column * ELMOS_PER_SQUARE, row * ELMOS_PER_SQUARE));
  }

  /** Sums the images of every cell and divides, so that all teams see identical values. */
  private combineImages(grid: Grid, divisor: number): Grid {
    const { width, height, data } = grid;
    const result = new Grid(width, height);
    for (const { swap, flipX, flipZ } of this.transforms) {
      for (let row = 0, i = 0; row < height; row++) {
        for (let column = 0; column < width; column++, i++) {
          const x = swap ? row : column;
          const z = swap ? column : row;
          result.data[i] += data[(flipZ ? height - 1 - z : z) * width + (flipX ? width - 1 - x : x)];
        }
      }
    }
    for (let i = 0; i < data.length; i++) result.data[i] /= divisor;
    return result;
  }

  /** Averages every cell with its images. */
  symmetrize(grid: Grid): Grid {
    return this.combineImages(grid, this.transforms.length);
  }

  /** Like symmetrize, but keeps the variance of zero-mean noise. */
  symmetrizeNoise(grid: Grid): Grid {
    return this.combineImages(grid, Math.sqrt(this.transforms.length));
  }
}
