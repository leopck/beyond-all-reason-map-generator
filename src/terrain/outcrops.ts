import { distanceBetween, ELMOS_PER_SQUARE, type Frame, type Point } from '../frame.ts';
import type { Grid } from '../grid.ts';
import { smoothstep } from '../math.ts';
import { GradientNoise } from '../noise.ts';
import { randomBetween, type Random } from '../random.ts';

/** A pile of rock, or the raised rim of a small impact crater. */
export type OutcropShape = 'rock' | 'crater';

/** A small formation that blocks units and gives cover on open ground. */
export interface Outcrop extends Point {
  readonly radius: number;
  readonly rise: number;
}

const SPACING = 520;
const PLACEMENT_ATTEMPTS = 40;

export function placeOutcrops(
  frame: Frame, random: Random, count: number, reliefScale: number, isClear: (point: Point, radius: number) => boolean,
): Outcrop[] {
  const outcrops: Outcrop[] = [];
  const orbits = Math.round(count / frame.teamCount);
  for (let i = 0; i < orbits; i++) {
    // Squaring favours small formations, with a few large ones.
    const radius = 65 + 125 * random() ** 2;
    const rise = radius * randomBetween(random, 0.5, 0.8) * reliefScale;
    for (let attempt = 0; attempt < PLACEMENT_ATTEMPTS; attempt++) {
      const centre = { x: random() * frame.widthElmos, z: random() * frame.lengthElmos };
      if (frame.orbitSpacing(centre) < SPACING || !isClear(centre, radius)) continue;
      if (outcrops.some((other) => distanceBetween(centre, other) < SPACING)) continue;
      outcrops.push(...frame.orbit(centre).map((image) => ({ ...image, radius, rise })));
      break;
    }
  }
  return outcrops;
}

/** Raises the outcrops on the heightmap. */
export function raiseOutcrops(heights: Grid, outcrops: readonly Outcrop[], shape: OutcropShape, seed: string): void {
  const noise = new GradientNoise(seed + '/outcrops');
  for (const { x: centreX, z: centreZ, radius, rise } of outcrops) {
    const reach = radius * 1.9;
    const firstRow = Math.max(0, Math.floor((centreZ - reach) / ELMOS_PER_SQUARE));
    const lastRow = Math.min(heights.height - 1, Math.ceil((centreZ + reach) / ELMOS_PER_SQUARE));
    const firstColumn = Math.max(0, Math.floor((centreX - reach) / ELMOS_PER_SQUARE));
    const lastColumn = Math.min(heights.width - 1, Math.ceil((centreX + reach) / ELMOS_PER_SQUARE));
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const x = column * ELMOS_PER_SQUARE;
        const z = row * ELMOS_PER_SQUARE;
        const distance = Math.hypot(x - centreX, z - centreZ) / radius;
        const roughness = shape === 'rock' ? 0.8 : 0.3;
        const outline = distance - roughness * noise.fractal(x / (radius * 1.5), z / (radius * 1.5), 4, 0.6);
        const foot = 0.12 * smoothstep(1.5, 0.85, outline);
        const bowl = shape === 'rock' ? 1 : smoothstep(0.1, 0.72, outline);
        const body = 0.88 * smoothstep(1, 0.45, outline) * bowl;
        const crags = 0.35 + 0.95 * noise.ridged(x / 130, z / 130, 3, 0.6);
        heights.data[row * heights.width + column] += rise * (foot + body * crags);
      }
    }
  }
}
