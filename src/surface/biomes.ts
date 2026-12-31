import type { BiomeName } from '../settings.ts';

/** 8-bit sRGB. */
export type Rgb = readonly [red: number, green: number, blue: number];
/** Engine colours: 1 is full intensity, and light may exceed it. */
export type Light = readonly [red: number, green: number, blue: number];

export interface GroundColors {
  /** The two tones that alternate over flat ground. */
  readonly ground: Rgb;
  readonly groundAlternate: Rgb;
  /** Loose stones on moderate slopes, at cliff feet and on ramps. */
  readonly gravel: Rgb;
  /** Light and dark cliff strata. */
  readonly rock: Rgb;
  readonly rockDark: Rgb;
  readonly sand: Rgb;
  readonly seabed: Rgb;
  readonly metal: Rgb;
}

export interface Environment {
  readonly sunDirection: Light;
  readonly sun: Light;
  readonly groundAmbient: Light;
  readonly groundDiffuse: Light;
  readonly unitAmbient: Light;
  readonly unitDiffuse: Light;
  readonly sky: Light;
  readonly fog: Light;
  readonly cloud: Light;
  /** Water colour at the surface, its darkest value, and how fast depth absorbs each channel. */
  readonly waterBase: Light;
  readonly waterMinimum: Light;
  readonly waterAbsorb: Light;
  readonly waterSurface: Light;
  readonly gravity: number;
}

export interface Biome {
  readonly label: string;
  readonly colors: GroundColors;
  readonly environment: Environment;
  readonly hasTrees: boolean;
  readonly hasGrass: boolean;
  /** Suffix of BAR's rocks30 feature set. */
  readonly rockSet: 'def' | 'snow' | 'moss' | 'desert';
  /** Colour of BAR's pilha_crystal features, for biomes that have crystals. */
  readonly crystalColor?: 'violet' | 'teal' | 'obsidian' | 'quartz';
}

const CLEAR_WATER = {
  waterBase: [0.32, 0.55, 0.6], waterMinimum: [0.04, 0.17, 0.25], waterAbsorb: [0.008, 0.0045, 0.0034],
  waterSurface: [0.67, 0.8, 1.0],
} as const satisfies Partial<Environment>;

export const BIOME_DEFINITIONS: Readonly<Record<BiomeName, Biome>> = {
  temperate: {
    label: 'Temperate',
    colors: {
      ground: [84, 100, 46], groundAlternate: [112, 108, 64], gravel: [122, 112, 92],
      rock: [128, 120, 106], rockDark: [74, 68, 60], sand: [172, 156, 118], seabed: [84, 88, 74], metal: [150, 128, 84],
    },
    environment: {
      ...CLEAR_WATER, sunDirection: [-0.62, 0.72, -0.5], sun: [1, 0.94, 0.82],
      groundAmbient: [0.44, 0.45, 0.48], groundDiffuse: [1.06, 1.02, 0.94], unitAmbient: [0.56, 0.56, 0.57], unitDiffuse: [1, 0.98, 0.92],
      sky: [0.43, 0.58, 0.72], fog: [0.62, 0.72, 0.8], cloud: [0.9, 0.9, 0.9], gravity: 120,
    },
    hasTrees: true, hasGrass: true, rockSet: 'moss',
  },
  desert: {
    label: 'Desert',
    colors: {
      ground: [186, 156, 110], groundAlternate: [168, 132, 88], gravel: [164, 132, 94],
      rock: [174, 122, 82], rockDark: [104, 66, 46], sand: [204, 180, 134], seabed: [120, 108, 84], metal: [92, 84, 78],
    },
    environment: {
      ...CLEAR_WATER, sunDirection: [0.66, 0.74, -0.42], sun: [1, 0.92, 0.76],
      groundAmbient: [0.46, 0.43, 0.42], groundDiffuse: [1.02, 0.96, 0.85], unitAmbient: [0.57, 0.55, 0.53], unitDiffuse: [1, 0.96, 0.88],
      sky: [0.52, 0.62, 0.72], fog: [0.8, 0.72, 0.6], cloud: [0.95, 0.9, 0.84], gravity: 120,
    },
    hasTrees: false, hasGrass: false, rockSet: 'desert',
  },
  arctic: {
    label: 'Arctic',
    colors: {
      ground: [196, 204, 212], groundAlternate: [172, 184, 196], gravel: [138, 142, 148],
      rock: [118, 122, 130], rockDark: [66, 70, 80], sand: [156, 160, 162], seabed: [76, 90, 100], metal: [96, 104, 122],
    },
    environment: {
      ...CLEAR_WATER, waterBase: [0.3, 0.46, 0.55], sunDirection: [-0.7, 0.62, 0.45], sun: [0.96, 0.95, 1],
      groundAmbient: [0.46, 0.49, 0.55], groundDiffuse: [0.86, 0.85, 0.84], unitAmbient: [0.56, 0.58, 0.62], unitDiffuse: [0.96, 0.96, 0.98],
      sky: [0.55, 0.65, 0.76], fog: [0.75, 0.82, 0.9], cloud: [0.92, 0.94, 0.97], gravity: 120,
    },
    hasTrees: true, hasGrass: false, rockSet: 'snow',
  },
  volcanic: {
    label: 'Volcanic',
    colors: {
      ground: [82, 76, 74], groundAlternate: [104, 86, 76], gravel: [92, 78, 70],
      rock: [94, 80, 76], rockDark: [42, 36, 38], sand: [70, 64, 62], seabed: [46, 46, 48], metal: [176, 112, 60],
    },
    environment: {
      ...CLEAR_WATER, waterBase: [0.26, 0.36, 0.34], sunDirection: [0.6, 0.66, 0.5], sun: [1, 0.84, 0.68],
      groundAmbient: [0.5, 0.46, 0.46], groundDiffuse: [1.16, 1.04, 0.94], unitAmbient: [0.58, 0.54, 0.53], unitDiffuse: [1, 0.92, 0.84],
      sky: [0.42, 0.38, 0.4], fog: [0.44, 0.36, 0.33], cloud: [0.6, 0.54, 0.52], gravity: 130,
    },
    hasTrees: false, hasGrass: false, rockSet: 'def', crystalColor: 'obsidian',
  },
  alien: {
    label: 'Alien',
    colors: {
      ground: [66, 104, 96], groundAlternate: [92, 96, 118], gravel: [96, 92, 108],
      rock: [118, 98, 134], rockDark: [58, 46, 78], sand: [138, 142, 120], seabed: [54, 78, 84], metal: [196, 168, 92],
    },
    environment: {
      ...CLEAR_WATER, waterBase: [0.24, 0.52, 0.5], sunDirection: [-0.55, 0.74, 0.5], sun: [0.92, 1, 0.94],
      groundAmbient: [0.47, 0.48, 0.52], groundDiffuse: [1, 1.04, 1], unitAmbient: [0.56, 0.57, 0.6], unitDiffuse: [0.95, 1, 0.96],
      sky: [0.36, 0.5, 0.56], fog: [0.45, 0.56, 0.6], cloud: [0.8, 0.86, 0.88], gravity: 90,
    },
    hasTrees: false, hasGrass: true, rockSet: 'def', crystalColor: 'violet',
  },
  lunar: {
    label: 'Lunar',
    colors: {
      ground: [142, 138, 134], groundAlternate: [120, 117, 115], gravel: [118, 115, 112],
      rock: [116, 112, 109], rockDark: [58, 56, 57], sand: [130, 127, 124], seabed: [80, 80, 82], metal: [184, 186, 194],
    },
    environment: {
      ...CLEAR_WATER, sunDirection: [0.78, 0.56, -0.44], sun: [1, 0.95, 0.9],
      groundAmbient: [0.42, 0.41, 0.42], groundDiffuse: [1.08, 1.05, 1.02], unitAmbient: [0.56, 0.55, 0.55], unitDiffuse: [1, 0.97, 0.94],
      sky: [0.05, 0.05, 0.07], fog: [0.08, 0.08, 0.09], cloud: [0.12, 0.12, 0.13], gravity: 70,
    },
    hasTrees: false, hasGrass: false, rockSet: 'def', crystalColor: 'quartz',
  },
};
