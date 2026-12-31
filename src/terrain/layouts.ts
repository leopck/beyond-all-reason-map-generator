import type { LayoutName } from '../settings.ts';
import type { OutcropShape } from './outcrops.ts';

/** A flat step above the ground. Each plateau sits on top of the previous one. */
export interface Plateau {
  /** Fraction of the map inside this step's outline. */
  readonly area: number;
  /** Height gained over the step below, in elmos. */
  readonly rise: number;
}

export interface Layout {
  readonly label: string;
  /** Height of the main ground above the water surface, in elmos. */
  readonly ground: number;
  readonly plateaus: readonly Plateau[];
  /** Fraction of the map below the shoreline; 0 leaves the map dry. */
  readonly waterArea: number;
  readonly waterDepth: number;
  /** Typical distance between neighbouring landforms, in elmos. */
  readonly landformSpacing: number;
  /** Ring-shaped crater walls per 100 square map units. */
  readonly craterDensity: number;
  /** Small rock formations per 100 square map units. */
  readonly outcropDensity: number;
  readonly outcropShape: OutcropShape;
  /** Whether every start position must reach every other one over land. */
  readonly isLandConnected: boolean;
}

/**
 * Areas and heights follow published BAR maps, where 80 to 90 % of the surface is flatter than
 * 15 degrees and 2 to 9 % is cliff.
 */
export const LAYOUT_DEFINITIONS: Readonly<Record<LayoutName, Layout>> = {
  plains: {
    label: 'Plains: open ground, scattered plateaus',
    ground: 60, plateaus: [{ area: 0.15, rise: 110 }],
    waterArea: 0, waterDepth: 0, landformSpacing: 2300,
    craterDensity: 0, outcropDensity: 12, outcropShape: 'rock', isLandConnected: true,
  },
  mesas: {
    label: 'Mesas: two levels of high ground',
    ground: 60, plateaus: [{ area: 0.34, rise: 125 }, { area: 0.1, rise: 115 }],
    waterArea: 0, waterDepth: 0, landformSpacing: 2700,
    craterDensity: 0, outcropDensity: 7, outcropShape: 'rock', isLandConnected: true,
  },
  canyons: {
    label: 'Canyons: lanes cut through a high plateau',
    ground: 40, plateaus: [{ area: 0.55, rise: 160 }, { area: 0.12, rise: 110 }],
    waterArea: 0, waterDepth: 0, landformSpacing: 2500,
    craterDensity: 0, outcropDensity: 5, outcropShape: 'rock', isLandConnected: true,
  },
  lakes: {
    label: 'Lakes: land with water and plateaus',
    ground: 45, plateaus: [{ area: 0.14, rise: 115 }],
    waterArea: 0.22, waterDepth: 95, landformSpacing: 2700,
    craterDensity: 0, outcropDensity: 7, outcropShape: 'rock', isLandConnected: true,
  },
  islands: {
    label: 'Islands: naval, land bases',
    ground: 40, plateaus: [{ area: 0.07, rise: 95 }],
    waterArea: 0.6, waterDepth: 130, landformSpacing: 3000,
    craterDensity: 0, outcropDensity: 2, outcropShape: 'rock', isLandConnected: false,
  },
  craters: {
    label: 'Craters: flat ground, ringed craters',
    ground: 100, plateaus: [{ area: 0.05, rise: 100 }],
    waterArea: 0, waterDepth: 0, landformSpacing: 2400,
    craterDensity: 7, outcropDensity: 16, outcropShape: 'crater', isLandConnected: true,
  },
};
