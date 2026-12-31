import { clamp } from './math.ts';

/** A row-major 2D array of numbers. */
export class Grid {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;

  constructor(width: number, height: number, data: Float32Array = new Float32Array(width * height)) {
    if (data.length !== width * height) throw new RangeError(`grid data must hold ${width}x${height} values`);
    this.width = width;
    this.height = height;
    this.data = data;
  }

  static fill(width: number, height: number, value: (column: number, row: number) => number): Grid {
    const grid = new Grid(width, height);
    for (let row = 0, i = 0; row < height; row++) {
      for (let column = 0; column < width; column++, i++) grid.data[i] = value(column, row);
    }
    return grid;
  }

  /** Bilinear sample at fractional cell coordinates, clamped to the edges. */
  sample(column: number, row: number): number {
    const x = clamp(column, 0, this.width - 1);
    const y = clamp(row, 0, this.height - 1);
    const x0 = Math.min(Math.floor(x), this.width - 2);
    const y0 = Math.min(Math.floor(y), this.height - 2);
    const i = y0 * this.width + x0;
    const { data, width } = this;
    const top = data[i] + (data[i + 1] - data[i]) * (x - x0);
    const bottom = data[i + width] + (data[i + width + 1] - data[i + width]) * (x - x0);
    return top + (bottom - top) * (y - y0);
  }
}

/** A row-major 2D array of 0/1 flags. */
export interface Mask {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** The value below which the given fraction of cells lies. */
export function quantile(grid: Grid, fraction: number): number {
  const sorted = grid.data.slice().sort();
  return sorted[clamp(Math.floor(fraction * sorted.length), 0, sorted.length - 1)];
}

/** Approximates a Gaussian blur with three box passes; cost does not depend on the radius. */
export function blur(grid: Grid, sigmaCells: number): Grid {
  const radius = Math.max(1, Math.round((Math.sqrt(4 * sigmaCells * sigmaCells + 1) - 1) / 2));
  const result = new Float32Array(grid.data);
  const rows = new Float32Array(result.length);
  for (let pass = 0; pass < 3; pass++) {
    boxBlurRows(result, rows, grid.width, grid.height, radius);
    boxBlurColumns(rows, result, grid.width, grid.height, radius);
  }
  return new Grid(grid.width, grid.height, result);
}

function boxBlurRows(source: Float32Array, target: Float32Array, width: number, height: number, radius: number): void {
  const scale = 1 / (radius * 2 + 1);
  for (let y = 0; y < height; y++) {
    const start = y * width;
    const end = start + width - 1;
    let sum = source[start] * radius;
    for (let x = 0; x <= radius; x++) sum += source[Math.min(start + x, end)];
    for (let i = start; i <= end; i++) {
      target[i] = sum * scale;
      sum += source[Math.min(i + radius + 1, end)] - source[Math.max(i - radius, start)];
    }
  }
}

function boxBlurColumns(source: Float32Array, target: Float32Array, width: number, height: number, radius: number): void {
  const scale = 1 / (radius * 2 + 1);
  const sums = new Float64Array(width);
  const last = (height - 1) * width;
  for (let x = 0; x < width; x++) {
    sums[x] = source[x] * radius;
    for (let y = 0; y <= radius; y++) sums[x] += source[Math.min(y * width, last) + x];
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const entering = Math.min((y + radius + 1) * width, last);
    const leaving = Math.max((y - radius) * width, 0);
    for (let x = 0; x < width; x++) {
      target[row + x] = sums[x] * scale;
      sums[x] += source[entering + x] - source[leaving + x];
    }
  }
}

/**
 * Distance in cells to the edge of the mask: positive inside, negative outside.
 * Uses the exact Euclidean transform of Felzenszwalb and Huttenlocher.
 */
export function signedDistance(mask: Mask): Grid {
  const inside = squaredDistanceTo(mask, 0);
  const outside = squaredDistanceTo(mask, 1);
  const result = new Grid(mask.width, mask.height);
  for (let i = 0; i < result.data.length; i++) {
    result.data[i] = mask.data[i] ? Math.sqrt(inside[i]) - 0.5 : 0.5 - Math.sqrt(outside[i]);
  }
  return result;
}

/** Larger than any squared distance on a map, small enough to keep Float64 sums exact. */
const FAR = 1e9;

function squaredDistanceTo(mask: Mask, target: 0 | 1): Float64Array {
  const { width, height } = mask;
  const distances = new Float64Array(width * height);
  for (let i = 0; i < distances.length; i++) distances[i] = mask.data[i] === target ? 0 : FAR;
  const longest = Math.max(width, height);
  const line = new Float64Array(longest);
  const parabolas = new Int32Array(longest);
  const bounds = new Float64Array(longest + 1);
  for (let x = 0; x < width; x++) transformLine(distances, x, width, height, line, parabolas, bounds);
  for (let y = 0; y < height; y++) transformLine(distances, y * width, 1, width, line, parabolas, bounds);
  return distances;
}

/** Lower envelope of parabolas along one row or column, in place. */
function transformLine(
  values: Float64Array, offset: number, stride: number, count: number,
  line: Float64Array, parabolas: Int32Array, bounds: Float64Array,
): void {
  for (let i = 0; i < count; i++) line[i] = values[offset + i * stride];
  let last = 0;
  parabolas[0] = 0;
  bounds[0] = -Infinity;
  bounds[1] = Infinity;
  for (let q = 1; q < count; q++) {
    let crossing: number;
    for (;;) {
      const p = parabolas[last];
      crossing = (line[q] + q * q - line[p] - p * p) / (2 * (q - p));
      if (crossing > bounds[last]) break;
      last--;
    }
    last++;
    parabolas[last] = q;
    bounds[last] = crossing;
    bounds[last + 1] = Infinity;
  }
  for (let q = 0, k = 0; q < count; q++) {
    while (bounds[k + 1] < q) k++;
    const p = parabolas[k];
    values[offset + q * stride] = (q - p) * (q - p) + line[p];
  }
}

export interface Regions {
  /** Region number per cell; 0 marks cells whose mask value is not the requested one. */
  readonly labels: Int32Array;
  /** Cell count per region number; index 0 is unused. */
  readonly areas: number[];
}

/** Numbers the 4-connected regions of cells equal to the given value. */
export function findRegions(mask: Mask, value: 0 | 1 = 1): Regions {
  const { width, height, data } = mask;
  const labels = new Int32Array(data.length);
  const areas = [0];
  const stack = new Int32Array(data.length);
  for (let seed = 0; seed < data.length; seed++) {
    if (data[seed] !== value || labels[seed] !== 0) continue;
    const label = areas.length;
    let depth = 0;
    let area = 0;
    stack[depth++] = seed;
    labels[seed] = label;
    while (depth > 0) {
      const cell = stack[--depth];
      area++;
      const x = cell % width;
      if (x > 0 && data[cell - 1] === value && labels[cell - 1] === 0) { labels[cell - 1] = label; stack[depth++] = cell - 1; }
      if (x < width - 1 && data[cell + 1] === value && labels[cell + 1] === 0) { labels[cell + 1] = label; stack[depth++] = cell + 1; }
      if (cell >= width && data[cell - width] === value && labels[cell - width] === 0) { labels[cell - width] = label; stack[depth++] = cell - width; }
      if (cell < width * (height - 1) && data[cell + width] === value && labels[cell + width] === 0) { labels[cell + width] = label; stack[depth++] = cell + width; }
    }
    areas.push(area);
  }
  return { labels, areas };
}

/** Flips every region of either value that is smaller than the given area. */
export function removeSmallRegions(mask: Mask, minimumCells: number): Mask {
  const data = mask.data.slice();
  for (const value of [1, 0] as const) {
    const { labels, areas } = findRegions({ ...mask, data }, value);
    for (let i = 0; i < data.length; i++) {
      if (labels[i] !== 0 && areas[labels[i]] < minimumCells) data[i] = 1 - value;
    }
  }
  return { ...mask, data };
}
