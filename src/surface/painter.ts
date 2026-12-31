import { ELMOS_PER_SQUARE, type Point } from '../frame.ts';
import { blur, Grid } from '../grid.ts';
import { clamp, smoothstep } from '../math.ts';
import { GradientNoise } from '../noise.ts';
import type { Resources } from '../placement/resources.ts';
import type { Terrain } from '../terrain/terrain.ts';
import type { Biome } from './biomes.ts';
import { MATERIAL_PIXELS, type Materials } from './materials.ts';

const MATERIAL_MASK = MATERIAL_PIXELS - 1;
const METAL_PATCH_RADIUS = 62;
const VENT_PATCH_RADIUS = 84;
const STRATA_STEPS = 256;

/** Share of each material at one place; the four sum to 1. */
export interface MaterialWeights {
  rock: number;
  gravel: number;
  soil: number;
  sand: number;
}

/** Steepness in degrees per heightmap vertex. */
function computeSlopeDegrees(heights: Grid): Grid {
  const { width, height, data } = heights;
  return Grid.fill(width, height, (column, row) => {
    const i = row * width + column;
    const left = column > 0 ? 1 : 0;
    const right = column < width - 1 ? 1 : 0;
    const up = row > 0 ? width : 0;
    const down = row < height - 1 ? width : 0;
    const riseX = (data[i + right] - data[i - left]) / ((left + right) * ELMOS_PER_SQUARE);
    const riseZ = (data[i + down] - data[i - up]) / (((up + down) / width) * ELMOS_PER_SQUARE);
    return (Math.atan(Math.hypot(riseX, riseZ)) * 180) / Math.PI;
  });
}

/** How far each vertex stands above its surroundings, in elmos. */
function computeProminence(heights: Grid, radiusCells: number): Grid {
  const average = blur(heights, radiusCells);
  return new Grid(heights.width, heights.height, heights.data.map((value, i) => value - average.data[i]));
}

function computeMetalWeights(heights: Grid, spots: readonly Point[]): Grid {
  const weights = new Grid(heights.width, heights.height);
  const reach = 5;
  for (const spot of spots) {
    const centreColumn = Math.round(spot.x / ELMOS_PER_SQUARE);
    const centreRow = Math.round(spot.z / ELMOS_PER_SQUARE);
    for (let dz = -reach; dz <= reach; dz++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const i = (centreRow + dz) * weights.width + centreColumn + dx;
        weights.data[i] = smoothstep(40, 22, Math.hypot(dx, dz) * ELMOS_PER_SQUARE);
      }
    }
  }
  return weights;
}

/** The vertex grids that the painter interpolates, in the order of its row buffers. */
const FIELD_NAMES = ['height', 'slope', 'cavity', 'prominence', 'tone', 'ramp'] as const;
type FieldName = (typeof FIELD_NAMES)[number];

/** Paints the ground: decides material and colour for every elmo of the map. */
export class GroundPainter {
  readonly terrain: Terrain;
  readonly biome: Biome;
  private readonly materials: Materials;
  private readonly resources: Resources;
  private readonly fields: Readonly<Record<FieldName, Grid>>;
  private readonly rows: Readonly<Record<FieldName, Float32Array>>;
  /** Metal share per heightmap vertex, 0 to 1. */
  private readonly metalWeights: Grid;
  /** Brightness of the horizontal rock layers by height. */
  private readonly strata: Float32Array;

  constructor(terrain: Terrain, resources: Resources, biome: Biome, materials: Materials, seed: string) {
    this.terrain = terrain;
    this.resources = resources;
    this.biome = biome;
    this.materials = materials;
    const tone = new GradientNoise(seed + '/tone');
    this.fields = {
      height: terrain.heights,
      slope: computeSlopeDegrees(terrain.heights),
      cavity: computeProminence(terrain.heights, 2.5),
      prominence: computeProminence(terrain.heights, 12),
      tone: terrain.frame.createVertexGrid((x, z) => tone.fractal(x / 1100, z / 1100, 5, 0.55)),
      ramp: terrain.rampWeights,
    };
    this.metalWeights = computeMetalWeights(terrain.heights, resources.metalSpots);
    const { width } = terrain.heights;
    this.rows = Object.fromEntries(FIELD_NAMES.map((name) => [name, new Float32Array(width)])) as Record<FieldName, Float32Array>;
    const layers = new GradientNoise(seed + '/strata');
    this.strata = Float32Array.from({ length: STRATA_STEPS }, (_, i) =>
      smoothstep(-0.45, 0.45, layers.fractal((i / STRATA_STEPS) * 12, 0.5, 3, 0.6, 12)));
  }

  /** Interpolates every field to one line of constant z. */
  private loadRow(z: number): void {
    const { width, height } = this.terrain.heights;
    const position = clamp(z / ELMOS_PER_SQUARE, 0, height - 1);
    const row = Math.min(Math.floor(position), height - 2);
    const t = position - row;
    for (const name of FIELD_NAMES) {
      const { data } = this.fields[name];
      const target = this.rows[name];
      const start = row * width;
      for (let column = 0; column < width; column++) {
        const upper = data[start + column];
        target[column] = upper + (data[start + width + column] - upper) * t;
      }
    }
  }

  /**
   * Writes count RGB pixels for the points (firstX + i * step, z). Positions are elmos; the caller
   * must stay inside the map.
   */
  paintRow(z: number, firstX: number, step: number, count: number, target: Uint8Array, offset: number): void {
    this.loadRow(z);
    const { rows, strata } = this;
    const { rock, gravel, soil, sand } = this.materials;
    const { colors } = this.biome;
    const { hasWater } = this.terrain;
    const lastColumn = this.terrain.heights.width - 2;
    const materialRow = (Math.floor(z) & MATERIAL_MASK) * MATERIAL_PIXELS;
    for (let pixel = 0, out = offset; pixel < count; pixel++, out += 3) {
      const x = firstX + pixel * step;
      const position = x / ELMOS_PER_SQUARE;
      const column = Math.min(position | 0, lastColumn);
      const t = position - column;
      const height = rows.height[column] + (rows.height[column + 1] - rows.height[column]) * t;
      const slope = rows.slope[column] + (rows.slope[column + 1] - rows.slope[column]) * t;
      const cavity = rows.cavity[column] + (rows.cavity[column + 1] - rows.cavity[column]) * t;
      const prominence = rows.prominence[column] + (rows.prominence[column + 1] - rows.prominence[column]) * t;
      const tone = rows.tone[column] + (rows.tone[column + 1] - rows.tone[column]) * t;
      const ramp = rows.ramp[column] + (rows.ramp[column + 1] - rows.ramp[column]) * t;
      const i = materialRow + (x & MATERIAL_MASK);
      const rockDetail = rock.data[i];
      const gravelDetail = gravel.data[i];
      const soilDetail = soil.data[i];
      const sandDetail = sand.data[i];

      const mix = smoothstep(-0.35, 0.4, tone + (soilDetail - 0.5) * 0.5);
      const soilLight = 0.88 + 0.24 * soilDetail;
      let r = (colors.ground[0] + (colors.groundAlternate[0] - colors.ground[0]) * mix) * soilLight;
      let g = (colors.ground[1] + (colors.groundAlternate[1] - colors.ground[1]) * mix) * soilLight;
      let b = (colors.ground[2] + (colors.groundAlternate[2] - colors.ground[2]) * mix) * soilLight;

      // Loose stones: moderate slopes, the foot of cliffs, worn ramps.
      const looseness = Math.max(slope - 14, -prominence * 0.9 - 6) + ramp * (1 + tone * 10);
      const gravelWeight = 0.85 * smoothstep(0, 14, looseness + (gravelDetail - 0.5) * 16);
      const gravelLight = 0.82 + 0.36 * gravelDetail;
      r += (colors.gravel[0] * gravelLight - r) * gravelWeight;
      g += (colors.gravel[1] * gravelLight - g) * gravelWeight;
      b += (colors.gravel[2] * gravelLight - b) * gravelWeight;

      if (hasWater && height < 40) {
        const sandWeight = smoothstep(20, 7, height + (sandDetail - 0.5) * 10 + tone * 10);
        const depth = smoothstep(-6, -75, height);
        const sandLight = 0.86 + 0.28 * sandDetail;
        r += ((colors.sand[0] + (colors.seabed[0] - colors.sand[0]) * depth) * sandLight - r) * sandWeight;
        g += ((colors.sand[1] + (colors.seabed[1] - colors.sand[1]) * depth) * sandLight - g) * sandWeight;
        b += ((colors.sand[2] + (colors.seabed[2] - colors.sand[2]) * depth) * sandLight - b) * sandWeight;
      }

      const rockWeight = smoothstep(25, 37, slope + (rockDetail - 0.5) * 24);
      if (rockWeight > 0) {
        const layer = strata[Math.floor(height * 1.3 + tone * 40 + (rockDetail - 0.5) * 34 + 4096) & (STRATA_STEPS - 1)];
        const rockLight = 0.52 + 0.96 * rockDetail;
        r += ((colors.rockDark[0] + (colors.rock[0] - colors.rockDark[0]) * layer) * rockLight - r) * rockWeight;
        g += ((colors.rockDark[1] + (colors.rock[1] - colors.rockDark[1]) * layer) * rockLight - g) * rockWeight;
        b += ((colors.rockDark[2] + (colors.rock[2] - colors.rockDark[2]) * layer) * rockLight - b) * rockWeight;
      }

      // Hollows gather shade and edges catch light, which the engine's own lighting does not model.
      const light = clamp(1 + clamp(cavity * 0.035, -0.22, 0.2) + clamp(prominence * 0.006, -0.2, 0.12), 0.6, 1.3);
      target[out] = clamp(r * light, 0, 255);
      target[out + 1] = clamp(g * light, 0, 255);
      target[out + 2] = clamp(b * light, 0, 255);
    }
    this.paintPatches(z, firstX, step, count, target, offset);
  }

  /** Marks metal spots and vents on a painted row. */
  private paintPatches(z: number, firstX: number, step: number, count: number, target: Uint8Array, offset: number): void {
    const { metalSpots, vents } = this.resources;
    const materialRow = (Math.floor(z) & MATERIAL_MASK) * MATERIAL_PIXELS;
    const forEachPixel = (
      centres: readonly Point[], radius: number,
      paint: (out: number, distance: number, material: number) => void,
    ): void => {
      for (const centre of centres) {
        const dz = z - centre.z;
        if (Math.abs(dz) >= radius) continue;
        const reach = Math.sqrt(radius * radius - dz * dz);
        const first = Math.max(0, Math.ceil((centre.x - reach - firstX) / step));
        const last = Math.min(count - 1, Math.floor((centre.x + reach - firstX) / step));
        for (let pixel = first; pixel <= last; pixel++) {
          const x = firstX + pixel * step;
          paint(offset + pixel * 3, Math.hypot(x - centre.x, dz), materialRow + (x & MATERIAL_MASK));
        }
      }
    };
    const blend = (out: number, color: readonly number[], light: number, weight: number): void => {
      for (let c = 0; c < 3; c++) target[out + c] += (Math.min(255, color[c] * light) - target[out + c]) * weight;
    };
    const { gravel, rock } = this.materials;
    const { metal, rockDark } = this.biome.colors;
    forEachPixel(metalSpots, METAL_PATCH_RADIUS, (out, distance, i) => {
      const ragged = distance + (rock.data[i] - 0.5) * 80;
      blend(out, rockDark, 0.8, 0.5 * smoothstep(62, 30, ragged));
      blend(out, metal, 0.35 + 1.2 * rock.data[i], smoothstep(36, 26, ragged));
    });
    forEachPixel(vents, VENT_PATCH_RADIUS, (out, distance, i) => {
      const scorch = smoothstep(84, 20, distance + (gravel.data[i] - 0.5) * 50);
      blend(out, rockDark, 0.75, 0.7 * scorch);
      const crack = smoothstep(0.62, 0.72, rock.data[i] + 0.22 * smoothstep(40, 0, distance));
      blend(out, [16, 12, 10], 1, crack * scorch);
    });
  }

  /** Material shares at a world position, without the fine detail of the painted texture. */
  weightsAt(x: number, z: number, result: MaterialWeights): void {
    const column = x / ELMOS_PER_SQUARE;
    const row = z / ELMOS_PER_SQUARE;
    const slope = this.fields.slope.sample(column, row);
    const height = this.fields.height.sample(column, row);
    const looseness = Math.max(slope - 14, -this.fields.prominence.sample(column, row) * 0.9 - 6)
      + this.fields.ramp.sample(column, row) * (1 + this.toneAt(x, z) * 10);
    result.rock = smoothstep(25, 37, slope);
    let rest = 1 - result.rock;
    result.sand = this.terrain.hasWater ? rest * smoothstep(20, 7, height) : 0;
    rest -= result.sand;
    result.gravel = rest * smoothstep(0, 14, looseness);
    result.soil = rest - result.gravel;
  }

  /** The slow variation between the two ground tones, about -1 to 1. */
  toneAt(x: number, z: number): number {
    return this.fields.tone.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
  }

  /** Metal share at a world position, 0 to 1. */
  metalAt(x: number, z: number): number {
    return this.metalWeights.sample(x / ELMOS_PER_SQUARE, z / ELMOS_PER_SQUARE);
  }
}
