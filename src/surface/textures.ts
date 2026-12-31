import type { Image } from '../format/dxt.ts';
import { ELMOS_PER_SQUARE } from '../frame.ts';
import { ELMOS_PER_SIZE_UNIT } from '../settings.ts';
import { clamp, lerp, smoothstep } from '../math.ts';
import { heightAt } from '../terrain/terrain.ts';
import { MATERIAL_PIXELS, type Materials } from './materials.ts';
import type { GroundPainter, MaterialWeights } from './painter.ts';
import type { Grid } from '../grid.ts';

/** Largest side of the normal map; bigger maps get fewer pixels per elmo. */
const NORMAL_MAP_MAX_PIXELS = 4096;
const NORMAL_MAP_ELMOS_PER_PIXEL = 2;
/** Specular and splat distribution resolution. */
const MASK_ELMOS_PER_PIXEL = 8;

interface PixelGrid {
  readonly width: number;
  readonly height: number;
  readonly elmosPerPixel: number;
}

function createPixelGrid(painter: GroundPainter, elmosPerPixel: number): PixelGrid {
  const { widthElmos, lengthElmos } = painter.terrain.frame;
  return { width: widthElmos / elmosPerPixel, height: lengthElmos / elmosPerPixel, elmosPerPixel };
}

/**
 * Fine relief of the ground in tangent space: red is +x, green is +z, blue is up, as GetFragmentNormal
 * and the stnMatrix in the engine's SMFFragProg.glsl expect.
 */
export function renderNormalMap(painter: GroundPainter, materials: Materials): Image {
  const { widthElmos, lengthElmos } = painter.terrain.frame;
  let elmosPerPixel = NORMAL_MAP_ELMOS_PER_PIXEL;
  while (Math.max(widthElmos, lengthElmos) / elmosPerPixel > NORMAL_MAP_MAX_PIXELS) elmosPerPixel *= 2;
  const { width, height } = createPixelGrid(painter, elmosPerPixel);
  const data = new Uint8Array(width * height * 3);
  const mask = MATERIAL_PIXELS - 1;
  const reach = elmosPerPixel;
  /** Height in elmos of each material's relief. */
  const relief = { rock: 26, gravel: 3.4, soil: 1.5, sand: 2.2 };
  const names = ['rock', 'gravel', 'soil', 'sand'] as const;
  // Weights change slowly, so one lookup serves a block of pixels.
  const block = ELMOS_PER_SQUARE / elmosPerPixel;
  const weights: MaterialWeights = { rock: 0, gravel: 0, soil: 0, sand: 0 };
  for (let top = 0; top < height; top += block) {
    for (let left = 0; left < width; left += block) {
      painter.weightsAt((left + block / 2) * elmosPerPixel, (top + block / 2) * elmosPerPixel, weights);
      for (let y = top; y < top + block; y++) {
        const row = ((y * elmosPerPixel) & mask) * MATERIAL_PIXELS;
        const above = ((y * elmosPerPixel - reach) & mask) * MATERIAL_PIXELS;
        const below = ((y * elmosPerPixel + reach) & mask) * MATERIAL_PIXELS;
        for (let x = left; x < left + block; x++) {
          const column = (x * elmosPerPixel) & mask;
          const before = (x * elmosPerPixel - reach) & mask;
          const after = (x * elmosPerPixel + reach) & mask;
          let slopeX = 0;
          let slopeZ = 0;
          for (const name of names) {
            const amount = weights[name] * relief[name];
            if (amount < 0.01) continue;
            const tile = materials[name].data;
            slopeX += amount * (tile[row + after] - tile[row + before]);
            slopeZ += amount * (tile[below + column] - tile[above + column]);
          }
          slopeX = clamp(slopeX / (reach * 2), -1.6, 1.6);
          slopeZ = clamp(slopeZ / (reach * 2), -1.6, 1.6);
          const scale = 127 / Math.sqrt(slopeX * slopeX + slopeZ * slopeZ + 1);
          const out = (y * width + x) * 3;
          data[out] = 128 - slopeX * scale;
          data[out + 1] = 128 - slopeZ * scale;
          data[out + 2] = 128 + scale;
        }
      }
    }
  }
  return { width, height, channels: 3, data };
}

/** Runs a function for the centre of every pixel. */
function forEachPixel({ width, height, elmosPerPixel }: PixelGrid, visit: (x: number, z: number, out: number) => void): void {
  for (let row = 0, out = 0; row < height; row++) {
    for (let column = 0; column < width; column++, out += 4) {
      visit((column + 0.5) * elmosPerPixel, (row + 0.5) * elmosPerPixel, out);
    }
  }
}

/** Highlight colour, with the exponent divided by 16 in alpha. Without it the engine makes everything shiny. */
export function renderSpecularMap(painter: GroundPainter): Image {
  const grid = createPixelGrid(painter, MASK_ELMOS_PER_PIXEL);
  const data = new Uint8Array(grid.width * grid.height * 4);
  const weights: MaterialWeights = { rock: 0, gravel: 0, soil: 0, sand: 0 };
  forEachPixel(grid, (x, z, out) => {
    painter.weightsAt(x, z, weights);
    const height = heightAt(painter.terrain, x, z);
    const wetness = painter.terrain.hasWater ? smoothstep(9, 1, height) : 0;
    const metal = painter.metalAt(x, z);
    const strength = lerp(weights.rock * 20 + weights.gravel * 11 + weights.soil * 7 + weights.sand * 12, 34, wetness);
    const value = lerp(strength, 110, metal);
    data[out] = value;
    data[out + 1] = value;
    data[out + 2] = value * 0.94;
    data[out + 3] = lerp(110, 210, Math.max(wetness, metal));
  });
  return { width: grid.width, height: grid.height, channels: 4, data };
}

/** Blend weights of the four close-up textures: rock, gravel, soil and sand. */
export function renderSplatDistribution(painter: GroundPainter): Image {
  const grid = createPixelGrid(painter, MASK_ELMOS_PER_PIXEL);
  const data = new Uint8Array(grid.width * grid.height * 4);
  const weights: MaterialWeights = { rock: 0, gravel: 0, soil: 0, sand: 0 };
  forEachPixel(grid, (x, z, out) => {
    painter.weightsAt(x, z, weights);
    data[out] = weights.rock * 255;
    data[out + 1] = weights.gravel * 255;
    data[out + 2] = weights.soil * 255;
    data[out + 3] = weights.sand * 255;
  });
  return { width: grid.width, height: grid.height, channels: 4, data };
}

/** A close-up texture: normals in RGB and brightness in alpha ("DNTS" in map files). */
export function renderDetailTexture(material: Grid, relief: number, brightnessContrast: number): Image {
  const { width, height, data: tile } = material;
  const data = new Uint8Array(width * height * 4);
  const mask = width - 1;
  for (let y = 0, out = 0; y < height; y++) {
    const above = ((y - 1) & mask) * width;
    const below = ((y + 1) & mask) * width;
    for (let x = 0; x < width; x++, out += 4) {
      const slopeX = (tile[y * width + ((x + 1) & mask)] - tile[y * width + ((x - 1) & mask)]) * relief;
      const slopeZ = (tile[below + x] - tile[above + x]) * relief;
      const scale = 127 / Math.sqrt(slopeX * slopeX + slopeZ * slopeZ + 1);
      data[out] = 128 - slopeX * scale;
      data[out + 1] = 128 - slopeZ * scale;
      data[out + 2] = 128 + scale;
      data[out + 3] = clamp(128 + (tile[y * width + x] - 0.5) * 255 * brightnessContrast, 0, 255);
    }
  }
  return { width, height, channels: 4, data };
}

/** Grass size per 32 elmos: 0 for bare ground, up to 254. */
export function renderGrassMap(painter: GroundPainter, coverage: number): Uint8Array {
  const { frame, starts } = painter.terrain;
  const width = frame.squaresX / 4;
  const grass = new Uint8Array(width * (frame.squaresZ / 4));
  if (!painter.biome.hasGrass || coverage === 0) return grass;
  const weights: MaterialWeights = { rock: 0, gravel: 0, soil: 0, sand: 0 };
  const cell = ELMOS_PER_SQUARE * 4;
  for (let i = 0; i < grass.length; i++) {
    const x = ((i % width) + 0.5) * cell;
    const z = (Math.floor(i / width) + 0.5) * cell;
    painter.weightsAt(x, z, weights);
    const lushness = smoothstep(0.42 - coverage * 0.75, 0.75 - coverage * 0.75, -painter.toneAt(x, z));
    const nearest = Math.min(...starts.map((start) => Math.hypot(start.x - x, start.z - z)));
    const size = weights.soil ** 2 * lushness * smoothstep(120, 320, nearest) * (1 - painter.metalAt(x, z));
    grass[i] = size < 0.08 ? 0 : Math.round(size * 254);
  }
  return grass;
}

/** The map seen from above with sunlight and water, stretched to the given size. */
export function renderOverview(painter: GroundPainter, width: number, height: number): Image {
  const { terrain, biome } = painter;
  const { widthElmos, lengthElmos } = terrain.frame;
  const step = widthElmos / width;
  const data = new Uint8Array(width * height * 3);
  const [sunX, sunY, sunZ] = normalizeVector(biome.environment.sunDirection);
  const { waterBase, waterMinimum } = biome.environment;
  for (let row = 0; row < height; row++) {
    const z = ((row + 0.5) * lengthElmos) / height;
    painter.paintRow(z, step / 2, step, width, data, row * width * 3);
    for (let column = 0; column < width; column++) {
      const x = (column + 0.5) * step;
      const out = (row * width + column) * 3;
      const riseX = (heightAt(terrain, x + 8, z) - heightAt(terrain, x - 8, z)) / 16;
      const riseZ = (heightAt(terrain, x, z + 8) - heightAt(terrain, x, z - 8)) / 16;
      const facing = Math.max(0, (sunY - riseX * sunX - riseZ * sunZ) / Math.hypot(riseX, 1, riseZ));
      const light = 0.5 + 0.72 * facing;
      const ground = heightAt(terrain, x, z);
      const tint = ground < 0 ? 0.5 + 0.42 * smoothstep(0, -60, ground) : 0;
      const depth = smoothstep(0, -110, ground);
      for (let c = 0; c < 3; c++) {
        const water = 255 * lerp(waterBase[c], waterMinimum[c], depth * 0.75);
        data[out + c] = clamp(lerp(data[out + c] * light, water, tint), 0, 255);
      }
    }
  }
  return { width, height, channels: 3, data };
}

function normalizeVector([x, y, z]: readonly [number, number, number]): [number, number, number] {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

export function overviewSize(widthUnits: number, lengthUnits: number, longestSide: number): { width: number; height: number } {
  const scale = longestSide / (Math.max(widthUnits, lengthUnits) * ELMOS_PER_SIZE_UNIT);
  return {
    width: Math.round(widthUnits * ELMOS_PER_SIZE_UNIT * scale),
    height: Math.round(lengthUnits * ELMOS_PER_SIZE_UNIT * scale),
  };
}
