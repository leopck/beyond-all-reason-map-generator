import { createRandom } from './random.ts';

const TABLE_SIZE = 256;
const GRADIENT_COUNT = 16;
/** Perlin noise with unit gradients peaks near 0.7; this brings it to about [-1, 1]. */
const NORMALIZE = 1.42;

/** Perlin gradient noise, optionally tiling with an integer period. */
export class GradientNoise {
  private readonly table = new Uint8Array(TABLE_SIZE * 2);
  private readonly gradientX = new Float32Array(GRADIENT_COUNT);
  private readonly gradientY = new Float32Array(GRADIENT_COUNT);

  constructor(seed: string) {
    const random = createRandom(seed);
    const order = Uint8Array.from({ length: TABLE_SIZE }, (_, i) => i);
    for (let i = TABLE_SIZE - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = order[i];
      order[i] = order[j];
      order[j] = swap;
    }
    this.table.set(order);
    this.table.set(order, TABLE_SIZE);
    for (let i = 0; i < GRADIENT_COUNT; i++) {
      const angle = ((i + 0.5) / GRADIENT_COUNT) * Math.PI * 2;
      this.gradientX[i] = Math.cos(angle);
      this.gradientY[i] = Math.sin(angle);
    }
  }

  /** Noise in about [-1, 1]. A period above 0 repeats every period lattice cells (at most 256). */
  at(x: number, y: number, period = 0): number {
    const floorX = Math.floor(x);
    const floorY = Math.floor(y);
    const fx = x - floorX;
    const fy = y - floorY;
    let x0 = floorX;
    let y0 = floorY;
    let x1 = floorX + 1;
    let y1 = floorY + 1;
    if (period > 0) {
      x0 = ((x0 % period) + period) % period;
      y0 = ((y0 % period) + period) % period;
      x1 = (x0 + 1) % period;
      y1 = (y0 + 1) % period;
    }
    const { table, gradientX, gradientY } = this;
    const column0 = table[x0 & 255];
    const column1 = table[x1 & 255];
    const g00 = table[column0 + (y0 & 255)] & 15;
    const g10 = table[column1 + (y0 & 255)] & 15;
    const g01 = table[column0 + (y1 & 255)] & 15;
    const g11 = table[column1 + (y1 & 255)] & 15;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = gradientX[g00] * fx + gradientY[g00] * fy;
    const b = gradientX[g10] * (fx - 1) + gradientY[g10] * fy;
    const c = gradientX[g01] * fx + gradientY[g01] * (fy - 1);
    const d = gradientX[g11] * (fx - 1) + gradientY[g11] * (fy - 1);
    const top = a + (b - a) * u;
    return (top + (c + (d - c) * u - top) * v) * NORMALIZE;
  }

  /** Sum of octaves, each at twice the frequency; normalized to about [-1, 1]. */
  fractal(x: number, y: number, octaves: number, persistence = 0.5, period = 0): number {
    let sum = 0;
    let amplitude = 1;
    let total = 0;
    let frequency = 1;
    for (let octave = 0; octave < octaves; octave++) {
      sum += amplitude * this.at(x * frequency + octave * 17, y * frequency + octave * 31, period * frequency);
      total += amplitude;
      amplitude *= persistence;
      frequency *= 2;
    }
    return sum / total;
  }

  /** Fractal of 1-|noise|: sharp crests, in [0, 1]. */
  ridged(x: number, y: number, octaves: number, persistence = 0.5, period = 0): number {
    let sum = 0;
    let amplitude = 1;
    let total = 0;
    let frequency = 1;
    for (let octave = 0; octave < octaves; octave++) {
      const value = this.at(x * frequency + octave * 13, y * frequency + octave * 47, period * frequency);
      const crest = Math.max(0, 1 - Math.abs(value));
      sum += amplitude * crest * crest;
      total += amplitude;
      amplitude *= persistence;
      frequency *= 2;
    }
    return sum / total;
  }
}
