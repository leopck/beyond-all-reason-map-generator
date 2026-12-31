/** Ground that the user shaped by hand or loaded from a picture, laid over the generated terrain. */

import { ELMOS_PER_SQUARE, type Point } from './frame.ts';
import { blur, Grid } from './grid.ts';
import { clamp, lerp, smoothstep } from './math.ts';

export interface HeightLayer {
  /** Vertices along each axis; the layer stretches over the whole map. */
  readonly width: number;
  readonly height: number;
  /** Height above the water surface, in elmos. Only meaningful where the weight is above 0. */
  readonly heights: Float32Array;
  /** 0 shows the generated ground, 1 shows this layer. */
  readonly weights: Float32Array;
}

/** A picture's brightness and opacity, each 0 to 1. */
export interface HeightImage {
  readonly width: number;
  readonly height: number;
  readonly values: Float32Array;
  readonly opacity?: Float32Array;
  readonly bitDepth: number;
}

/** Eight bits give steps of an elmo or more; this blur, in vertices, hides them. */
const COARSE_IMAGE_BLUR = 1.5;

export function createEmptyLayer(width: number, height: number): HeightLayer {
  return { width, height, heights: new Float32Array(width * height), weights: new Float32Array(width * height) };
}

/** Black becomes the lowest height and white the highest. Transparent parts leave the ground to the generator. */
export function createLayerFromImage(
  image: HeightImage, width: number, height: number, lowest: number, highest: number,
): HeightLayer {
  const opacity = image.opacity ?? new Float32Array(image.values.length).fill(1);
  // Weighting by opacity keeps the color of transparent pixels from bleeding into visible ones.
  const weighted = image.values.map((value, i) => value * opacity[i]);
  const shrink = Math.max(image.width / width, image.height / height);
  const sourceBlur = shrink > 1.5 ? shrink / 2 : 0;
  const coarseBlur = image.bitDepth <= 8 ? COARSE_IMAGE_BLUR : 0;
  const resample = (data: Float32Array): Float32Array => {
    const source = new Grid(image.width, image.height, data);
    const result = stretch(sourceBlur > 0 ? blur(source, sourceBlur) : source, width, height);
    return (coarseBlur > 0 ? blur(result, coarseBlur) : result).data;
  };
  const values = resample(weighted);
  const weights = resample(opacity);
  const heights = values.map((value, i) => lerp(lowest, highest, weights[i] > 0 ? value / weights[i] : 0));
  return { width, height, heights, weights: weights.map((weight) => clamp(weight, 0, 1)) };
}

function stretch(source: Grid, width: number, height: number): Grid {
  if (source.width === width && source.height === height) return source;
  const scaleX = (source.width - 1) / (width - 1);
  const scaleY = (source.height - 1) / (height - 1);
  return Grid.fill(width, height, (column, row) => source.sample(column * scaleX, row * scaleY));
}

export function resizeLayer(layer: HeightLayer, width: number, height: number): HeightLayer {
  if (layer.width === width && layer.height === height) return layer;
  const weights = stretch(new Grid(layer.width, layer.height, layer.weights), width, height).data;
  const weighted = layer.heights.map((value, i) => value * layer.weights[i]);
  const heights = stretch(new Grid(layer.width, layer.height, weighted), width, height).data
    .map((value, i) => (weights[i] > 0 ? value / weights[i] : 0));
  return { width, height, heights, weights };
}

/** Moves every height of the layer from one range to another. */
export function rescaleLayer(layer: HeightLayer, from: readonly [number, number], to: readonly [number, number]): HeightLayer {
  const scale = (to[1] - to[0]) / (from[1] - from[0]);
  return { ...layer, heights: layer.heights.map((height) => to[0] + (height - from[0]) * scale) };
}

/** Fraction of the map that the layer decides. */
export function computeCoverage({ weights }: HeightLayer): number {
  let sum = 0;
  for (const weight of weights) sum += weight;
  return sum / weights.length;
}

/** The ground as the map shows it: the layer over the generated heights. */
export function applyLayer(generated: Grid, layer: HeightLayer): Grid {
  const { heights, weights } = layer;
  return new Grid(generated.width, generated.height, generated.data.map((height, i) =>
    (weights[i] > 0 ? lerp(height, heights[i], weights[i]) : height)));
}

export function layerWeightAt(layer: HeightLayer, { x, z }: Point): number {
  return new Grid(layer.width, layer.height, layer.weights).sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
}

export const BRUSHES = ['raise', 'lower', 'flatten', 'smooth', 'restore'] as const;
export type BrushName = (typeof BRUSHES)[number];

export interface Dab {
  readonly brush: BrushName;
  readonly centre: Point;
  /** In elmos. */
  readonly radius: number;
  /** Elmos for raise and lower; the share of the way to the goal, 0 to 1, for the others. */
  readonly amount: number;
  /** Height that flatten aims for, in elmos. */
  readonly level: number;
}

/** Vertices from first (inclusive) to last (inclusive). */
export interface VertexRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function findDabRect({ centre, radius }: Dab, width: number, height: number): VertexRect {
  return {
    left: Math.max(0, Math.ceil((centre.x - radius) / ELMOS_PER_SQUARE)),
    top: Math.max(0, Math.ceil((centre.z - radius) / ELMOS_PER_SQUARE)),
    right: Math.min(width - 1, Math.floor((centre.x + radius) / ELMOS_PER_SQUARE)),
    bottom: Math.min(height - 1, Math.floor((centre.z + radius) / ELMOS_PER_SQUARE)),
  };
}

/** A layer may not ask for more than this change at full weight, or faint brush edges would store absurd heights. */
const MAX_CHANGE_PER_WEIGHT = 300;
const SMOOTHING_REACH = 3;

/**
 * Applies one touch of a brush. Both the layer and the shown heights change in place, and the shown
 * heights always equal applyLayer(generated, layer).
 */
export function applyDab(layer: HeightLayer, generated: Grid, shown: Grid, dab: Dab): void {
  const rect = findDabRect(dab, layer.width, layer.height);
  const averages = dab.brush === 'smooth' ? averageAround(shown, rect) : undefined;
  let cell = 0;
  for (let row = rect.top; row <= rect.bottom; row++) {
    for (let column = rect.left; column <= rect.right; column++, cell++) {
      const distance = Math.hypot(column * ELMOS_PER_SQUARE - dab.centre.x, row * ELMOS_PER_SQUARE - dab.centre.z) / dab.radius;
      const strength = dab.amount * smoothstep(1, 0.2, distance);
      if (strength === 0) continue;
      const i = row * layer.width + column;
      const base = generated.data[i];
      if (dab.brush === 'restore') {
        const kept = layer.weights[i] * (1 - Math.min(1, strength));
        layer.weights[i] = kept < 0.01 ? 0 : kept;
      } else {
        const before = shown.data[i];
        const goal = averages ? averages[cell] : dab.level;
        const after = dab.brush === 'raise' ? before + strength
          : dab.brush === 'lower' ? before - strength
            : lerp(before, goal, Math.min(1, strength));
        const change = after - base;
        const weight = Math.min(1, Math.max(layer.weights[i], smoothstep(1, 0.6, distance), Math.abs(change) / MAX_CHANGE_PER_WEIGHT));
        layer.weights[i] = weight;
        layer.heights[i] = base + change / weight;
      }
      shown.data[i] = lerp(base, layer.heights[i], layer.weights[i]);
    }
  }
}

/** Mean height around every vertex of the rectangle, row by row. */
function averageAround(heights: Grid, { left, top, right, bottom }: VertexRect): Float32Array {
  const columns = Math.max(0, right - left + 1);
  const averages = new Float32Array(columns * Math.max(0, bottom - top + 1));
  for (let row = top, cell = 0; row <= bottom; row++) {
    for (let column = left; column <= right; column++, cell++) {
      let sum = 0;
      let count = 0;
      for (let y = Math.max(0, row - SMOOTHING_REACH); y <= Math.min(heights.height - 1, row + SMOOTHING_REACH); y++) {
        for (let x = Math.max(0, column - SMOOTHING_REACH); x <= Math.min(heights.width - 1, column + SMOOTHING_REACH); x++) {
          sum += heights.data[y * heights.width + x];
          count++;
        }
      }
      averages[cell] = sum / count;
    }
  }
  return averages;
}
