import { Grid } from '../grid.ts';
import { clamp, smoothstep } from '../math.ts';
import { GradientNoise } from '../noise.ts';
import { createRandom } from '../random.ts';

export const MATERIAL_PIXELS = 1024;
/** Standard deviation of every material's height values around their mean of 0.5. */
const CONTRAST = 0.17;

/** Seamlessly tiling height textures, values 0 to 1. One pixel is one elmo on the ground texture. */
export interface Materials {
  readonly rock: Grid;
  readonly gravel: Grid;
  readonly soil: Grid;
  readonly sand: Grid;
}

export function createMaterials(): Materials {
  return { rock: createRock(), gravel: createGravel(), soil: createSoil(), sand: createSand() };
}

function createTile(value: (u: number, v: number) => number): Grid {
  const tile = Grid.fill(MATERIAL_PIXELS, MATERIAL_PIXELS, (x, y) => value(x / MATERIAL_PIXELS, y / MATERIAL_PIXELS));
  return normalize(tile);
}

function normalize(tile: Grid): Grid {
  const { data } = tile;
  let sum = 0;
  for (const value of data) sum += value;
  const mean = sum / data.length;
  let squares = 0;
  for (const value of data) squares += (value - mean) ** 2;
  const scale = CONTRAST / Math.sqrt(squares / data.length);
  for (let i = 0; i < data.length; i++) data[i] = clamp(0.5 + (data[i] - mean) * scale, 0, 1);
  return tile;
}

/** Fractured rock: crests of ridged noise over broad lumps. */
function createRock(): Grid {
  const noise = new GradientNoise('material/rock');
  return createTile((u, v) => {
    const warp = 0.35 * noise.at(u * 8, v * 8, 8);
    return noise.ridged(u * 16 + warp, v * 16 - warp, 4, 0.6, 16) + 0.7 * noise.fractal(u * 8, v * 8, 6, 0.6, 8);
  });
}

/** Rounded stones of two sizes with dark gaps. */
function createGravel(): Grid {
  const large = new CellNoise('material/gravel-large', 46);
  const small = new CellNoise('material/gravel-small', 118);
  const noise = new GradientNoise('material/gravel');
  return createTile((u, v) => {
    // Large stones come in patches, so the texture does not read as paving.
    const patches = smoothstep(0, 0.5, noise.fractal(u * 6, v * 6, 3, 0.5, 6));
    return 0.8 * patches * Math.max(0, 0.75 - large.at(u, v)) + 0.5 * Math.max(0, 0.85 - small.at(u, v))
      + 0.75 * noise.fractal(u * 14, v * 14, 6, 0.7, 14);
  });
}

/** Fine, slightly clumped earth. */
function createSoil(): Grid {
  const noise = new GradientNoise('material/soil');
  return createTile((u, v) => noise.fractal(u * 26, v * 26, 5, 0.85, 26));
}

/** Wind ripples with fine grain. */
function createSand(): Grid {
  const noise = new GradientNoise('material/sand');
  return createTile((u, v) => {
    const warp = 1.4 * noise.fractal(u * 5, v * 5, 3, 0.5, 5);
    // Whole numbers of waves along both axes keep the pattern seamless.
    const ripples = Math.sin((u * 7 + v * 26 + warp) * Math.PI * 2);
    return 0.35 * ripples + 0.8 * noise.fractal(u * 32, v * 32, 4, 0.75, 32);
  });
}

/** Distance to the nearest of one random point per cell, in cell sizes; tiles over the unit square. */
class CellNoise {
  private readonly cells: number;
  private readonly offsets: Float32Array;

  constructor(seed: string, cells: number) {
    const random = createRandom(seed);
    this.cells = cells;
    this.offsets = Float32Array.from({ length: cells * cells * 2 }, () => 0.1 + 0.8 * random());
  }

  at(u: number, v: number): number {
    const { cells, offsets } = this;
    const x = u * cells;
    const y = v * cells;
    const column = Math.floor(x);
    const row = Math.floor(y);
    let nearest = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      const wrappedRow = (row + dy + cells) % cells;
      for (let dx = -1; dx <= 1; dx++) {
        const i = (wrappedRow * cells + ((column + dx + cells) % cells)) * 2;
        const distanceX = column + dx + offsets[i] - x;
        const distanceY = row + dy + offsets[i + 1] - y;
        nearest = Math.min(nearest, distanceX * distanceX + distanceY * distanceY);
      }
    }
    return Math.sqrt(nearest) * 1.35;
  }
}
