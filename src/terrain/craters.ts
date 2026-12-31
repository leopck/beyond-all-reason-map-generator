import { distanceBetween, ELMOS_PER_SQUARE, type Frame, type Point } from '../frame.ts';
import type { Grid } from '../grid.ts';
import { lerp, smoothstep } from '../math.ts';
import { GradientNoise } from '../noise.ts';
import { randomBetween, type Random } from '../random.ts';

export interface Crater extends Point {
  /** Distance from the centre to the crest of the wall, in elmos. */
  readonly radius: number;
  readonly wallHeight: number;
  /** Directions of the openings in the wall, in radians. */
  readonly openings: readonly number[];
}

const WALL_HALF_THICKNESS = 95;
/** Half the length of wall missing at an opening, in elmos. */
const OPENING_HALF_WIDTH = 120;
const OPENING_FADE = 90;
const PLACEMENT_ATTEMPTS = 60;

export function placeCraters(
  frame: Frame, random: Random, count: number, reliefScale: number, isClear: (point: Point, radius: number) => boolean,
): Crater[] {
  const craters: Crater[] = [];
  const orbits = Math.round(count / frame.teamCount);
  for (let i = 0; i < orbits; i++) {
    const radius = randomBetween(random, i === 0 ? 620 : 330, i === 0 ? 820 : 620);
    for (let attempt = 0; attempt < PLACEMENT_ATTEMPTS; attempt++) {
      const reach = radius + WALL_HALF_THICKNESS;
      const centre = {
        x: randomBetween(random, reach * 0.6, frame.widthElmos - reach * 0.6),
        z: randomBetween(random, reach * 0.6, frame.lengthElmos - reach * 0.6),
      };
      const isSpaced = craters.every((other) => distanceBetween(centre, other) > other.radius + reach + 350);
      if (!isSpaced || frame.orbitSpacing(centre) < reach * 2 + 350 || !isClear(centre, reach)) continue;
      craters.push(...createCraterOrbit(frame, centre, radius, random, reliefScale));
      break;
    }
  }
  return craters;
}

function createCraterOrbit(frame: Frame, centre: Point, radius: number, random: Random, reliefScale: number): Crater[] {
  const wallHeight = randomBetween(random, 95, 135) * reliefScale;
  const firstOpening = random() * Math.PI * 2;
  const openingCount = radius > 550 ? 3 : 2;
  const angles = Array.from({ length: openingCount }, (_, i) =>
    firstOpening + ((i + randomBetween(random, -0.15, 0.15)) * Math.PI * 2) / openingCount);
  const tips = angles.map((angle) => frame.orbit({ x: centre.x + Math.cos(angle), z: centre.z + Math.sin(angle) }));
  return frame.orbit(centre).map((image, team) => ({
    ...image,
    radius,
    wallHeight,
    openings: tips.map((tip) => Math.atan2(tip[team].z - image.z, tip[team].x - image.x)),
  }));
}

/** Raises the crater walls on the heightmap. */
export function raiseCraters(heights: Grid, craters: readonly Crater[], seed: string): void {
  const noise = new GradientNoise(seed + '/craters');
  for (const crater of craters) {
    const reach = crater.radius + WALL_HALF_THICKNESS * 2;
    const firstRow = Math.max(0, Math.floor((crater.z - reach) / ELMOS_PER_SQUARE));
    const lastRow = Math.min(heights.height - 1, Math.ceil((crater.z + reach) / ELMOS_PER_SQUARE));
    const firstColumn = Math.max(0, Math.floor((crater.x - reach) / ELMOS_PER_SQUARE));
    const lastColumn = Math.min(heights.width - 1, Math.ceil((crater.x + reach) / ELMOS_PER_SQUARE));
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const x = column * ELMOS_PER_SQUARE;
        const z = row * ELMOS_PER_SQUARE;
        heights.data[row * heights.width + column] += wallHeightAt(crater, x, z, noise);
      }
    }
  }
}

function wallHeightAt(crater: Crater, x: number, z: number, noise: GradientNoise): number {
  const dx = x - crater.x;
  const dz = z - crater.z;
  const centreDistance = Math.hypot(dx, dz);
  const wobble = 60 * noise.fractal(x / 330, z / 330, 4, 0.55);
  const fromCrest = centreDistance - crater.radius + wobble;
  // The inner face is steeper than the outer one, as on real impact craters.
  const thickness = fromCrest < 0 ? WALL_HALF_THICKNESS * 0.75 : WALL_HALF_THICKNESS * 1.25;
  const profile = smoothstep(1, 0.2, Math.abs(fromCrest) / thickness);
  if (profile === 0) return 0;
  const angle = Math.atan2(dz, dx);
  let openness = 0;
  for (const opening of crater.openings) {
    const turn = Math.abs(Math.atan2(Math.sin(angle - opening), Math.cos(angle - opening)));
    openness = Math.max(openness, smoothstep(OPENING_HALF_WIDTH + OPENING_FADE, OPENING_HALF_WIDTH, turn * crater.radius));
  }
  const erosion = smoothstep(-0.75, 0.1, noise.fractal(x / 420 + 50, z / 420 + 50, 2));
  return crater.wallHeight * profile * (1 - openness) * lerp(0.45, 1, erosion);
}
