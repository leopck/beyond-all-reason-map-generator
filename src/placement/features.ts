import { distanceBetween, ELMOS_PER_SQUARE, type Point } from '../frame.ts';
import { GradientNoise } from '../noise.ts';
import { createRandom, type Random, randomBetween } from '../random.ts';
import type { MapSettings } from '../settings.ts';
import type { Biome } from '../surface/biomes.ts';
import { heightAt, reliefAround, type Terrain } from '../terrain/terrain.ts';
import type { Resources } from './resources.ts';

/** The engine defines this feature itself; it marks where geothermal plants can stand. */
const VENT_FEATURE = 'geovent';
/** Tree feature names defined by BAR in features/enginetrees_override.lua: small, medium, large, smallest. */
const TREE_FEATURES = ['treetype0', 'treetype1', 'treetype2', 'treetype3'] as const;
const FULL_TURN = 65536;

export interface Feature extends Point {
  /** Name of a feature definition that the game or the engine provides. */
  readonly name: string;
  /** Rotation in engine heading units: 65536 per turn, from -32768 to 32767. */
  readonly heading: number;
}

/** Attempts per square elmo at full density. */
const TREE_DENSITY = 1 / 5200;
const ROCK_DENSITY = 1 / 52000;
const CRYSTAL_DENSITY = 1 / 90000;
const START_CLEARANCE = 430;
const RESOURCE_CLEARANCE = 120;
const TREE_SPACING = 34;

export function placeFeatures(
  terrain: Terrain, resources: Resources, biome: Biome, settings: MapSettings, isSymmetric = true,
): Feature[] {
  const random = createRandom(settings.seed + '/features');
  const features: Feature[] = resources.vents.map((vent) => ({ ...vent, name: VENT_FEATURE, heading: 0 }));
  const scatter = new FeatureScatter(terrain, resources, random, isSymmetric);
  if (biome.hasTrees) {
    const forest = new GradientNoise(settings.seed + '/forest');
    features.push(...scatter.place(TREE_DENSITY * settings.trees * 2, TREE_SPACING, 26, (point) => {
      const density = forest.fractal(point.x / 900, point.z / 900, 3);
      return random() < (density - 0.08) * 3.2;
    }, () => TREE_FEATURES[Math.floor(random() * TREE_FEATURES.length)]));
  }
  features.push(...scatter.place(ROCK_DENSITY * settings.rocks * 2, 90, 40, (point) =>
    random() < (reliefAround(terrain, point, 160) > 30 ? 1 : 0.25), () => pickRock(random, biome.rockSet)));
  const { crystalColor } = biome;
  if (crystalColor !== undefined) {
    features.push(...scatter.place(CRYSTAL_DENSITY * settings.rocks * 2, 120, 24, () => true, () =>
      `pilha_crystal_${crystalColor}${1 + Math.floor(random() * 3)}`));
  }
  return features;
}

/** BAR's rocks30 set holds 30 models per biome; higher numbers are larger. */
function pickRock(random: Random, set: string): string {
  const number = 1 + Math.floor(30 * random() ** 1.6);
  return `rocks30_${set}_${String(Math.min(number, 30)).padStart(2, '0')}`;
}

class FeatureScatter {
  private readonly terrain: Terrain;
  private readonly random: Random;
  private readonly keepClear: readonly Point[];
  /** Whether a place that is free for one team is free for all. */
  private readonly isSymmetric: boolean;
  /** Occupied cells of a 32-elmo grid, for spacing checks. */
  private readonly placed = new Map<number, Point[]>();

  constructor(terrain: Terrain, resources: Resources, random: Random, isSymmetric: boolean) {
    this.terrain = terrain;
    this.random = random;
    this.isSymmetric = isSymmetric;
    this.keepClear = [...resources.metalSpots, ...resources.vents];
  }

  place(
    density: number, spacing: number, maximumRelief: number,
    accept: (point: Point) => boolean, pickName: () => string,
  ): Feature[] {
    const { frame } = this.terrain;
    const features: Feature[] = [];
    const attempts = (frame.widthElmos * frame.lengthElmos * density) / frame.teamCount;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const point = {
        x: randomBetween(this.random, 24, frame.widthElmos - 24),
        z: randomBetween(this.random, 24, frame.lengthElmos - 24),
      };
      if (!accept(point) || !this.isOpen(point, maximumRelief) || frame.orbitSpacing(point) < spacing) continue;
      if (this.isCrowded(point, spacing)) continue;
      const images = frame.orbit(point);
      if (!this.isSymmetric && !images.every((image) => this.isOpen(image, maximumRelief))) continue;
      const name = pickName();
      for (const image of images) {
        this.remember(image);
        features.push({ ...image, name, heading: Math.floor(this.random() * FULL_TURN) - FULL_TURN / 2 });
      }
    }
    return features;
  }

  private isOpen(point: Point, maximumRelief: number): boolean {
    const { terrain } = this;
    if (heightAt(terrain, point.x, point.z) < 12 || reliefAround(terrain, point, 24) > maximumRelief) return false;
    if (terrain.rampWeights.sample(point.x / ELMOS_PER_SQUARE, point.z / ELMOS_PER_SQUARE) > 0.1) return false;
    return terrain.starts.every((start) => distanceBetween(start, point) > START_CLEARANCE)
      && this.keepClear.every((spot) => distanceBetween(spot, point) > RESOURCE_CLEARANCE);
  }

  private isCrowded(point: Point, spacing: number): boolean {
    const reach = Math.ceil(spacing / 32);
    const column = Math.floor(point.x / 32);
    const row = Math.floor(point.z / 32);
    for (let z = row - reach; z <= row + reach; z++) {
      for (let x = column - reach; x <= column + reach; x++) {
        if (this.placed.get(z * 4096 + x)?.some((other) => distanceBetween(other, point) < spacing)) return true;
      }
    }
    return false;
  }

  private remember(point: Point): void {
    const key = Math.floor(point.z / 32) * 4096 + Math.floor(point.x / 32);
    const cell = this.placed.get(key);
    if (cell) cell.push(point);
    else this.placed.set(key, [point]);
  }
}
