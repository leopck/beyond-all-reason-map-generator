import { ELMOS_PER_SQUARE } from '../frame.ts';
import { findRegions, Grid, type Mask, type Regions } from '../grid.ts';
import { degreesToRadians } from '../math.ts';

/**
 * The engine multiplies a move definition's maxslope by 1.5 (DegreesToMaxSlope in MoveDefHandler.cpp),
 * so BAR's 27-degree tanks climb 40.5 degrees.
 */
const ENGINE_SLOPE_FACTOR = 1.5;
const TANK_MAX_SLOPE_DEGREES = 27;
/** gamedata/movedefs.lua: DEPTH.MAX_SHALLOW for land units and DEPTH.SUBMERGED for large ships. */
const TANK_MAX_DEPTH = 20;

const TANK_MAX_SLOPE = 1 - Math.cos(degreesToRadians(TANK_MAX_SLOPE_DEGREES * ENGINE_SLOPE_FACTOR));

/** Upward component of a heightmap triangle's normal, given the height change along each axis. */
function normalY(riseX: number, riseZ: number): number {
  return ELMOS_PER_SQUARE / Math.sqrt(ELMOS_PER_SQUARE * ELMOS_PER_SQUARE + riseX * riseX + riseZ * riseZ);
}

/** The engine's slope map: 1 - normal.y per 2x2 squares (CReadMap::UpdateSlopemap). */
export function computeSlopeMap(heights: Grid): Grid {
  const { width, data } = heights;
  return Grid.fill((width - 1) / 2, (heights.height - 1) / 2, (column, row) => {
    let sum = 0;
    let steepest = 1;
    for (let square = 0; square < 4; square++) {
      const i = (row * 2 + (square >> 1)) * width + column * 2 + (square & 1);
      const topLeft = data[i];
      const topRight = data[i + 1];
      const bottomLeft = data[i + width];
      const bottomRight = data[i + width + 1];
      const first = normalY(topRight - topLeft, bottomLeft - topLeft);
      const second = normalY(bottomLeft - bottomRight, topRight - bottomRight);
      sum += first + second;
      steepest = Math.min(steepest, first, second);
    }
    const average = sum / 8;
    const blend = steepest / average;
    return 1 - (steepest + (average - steepest) * blend);
  });
}

/** Cells of the slope map where a three-square-wide tank fits. */
function findTankGround(heights: Grid): Mask {
  const slopes = computeSlopeMap(heights);
  const { width, height } = slopes;
  const open = new Uint8Array(width * height);
  for (let row = 0, i = 0; row < height; row++) {
    for (let column = 0; column < width; column++, i++) {
      const centre = heights.data[(row * 2 + 1) * heights.width + column * 2 + 1];
      open[i] = slopes.data[i] <= TANK_MAX_SLOPE && centre >= -TANK_MAX_DEPTH ? 1 : 0;
    }
  }
  return erode({ width, height, data: open });
}

/** Clears cells that touch a cleared cell; cells beyond the map edge count as set. */
function erode(mask: Mask): Mask {
  const { width, height, data } = mask;
  const result = new Uint8Array(data.length);
  for (let row = 0, i = 0; row < height; row++) {
    for (let column = 0; column < width; column++, i++) {
      let isOpen = data[i];
      for (let dz = -1; dz <= 1 && isOpen; dz++) {
        for (let dx = -1; dx <= 1 && isOpen; dx++) {
          const x = column + dx;
          const z = row + dz;
          if (x >= 0 && z >= 0 && x < width && z < height) isOpen = data[z * width + x];
        }
      }
      result[i] = isOpen;
    }
  }
  return { width, height, data: result };
}

/** Which parts of the map tanks can travel between. */
export class TankRegions {
  private readonly regions: Regions;
  private readonly width: number;
  private readonly height: number;

  constructor(heights: Grid) {
    const ground = findTankGround(heights);
    this.width = ground.width;
    this.height = ground.height;
    this.regions = findRegions(ground);
  }

  /** Region number at a world position; 0 where tanks cannot stand. */
  regionAt(x: number, z: number): number {
    const column = Math.min(this.width - 1, Math.max(0, Math.floor(x / (ELMOS_PER_SQUARE * 2))));
    const row = Math.min(this.height - 1, Math.max(0, Math.floor(z / (ELMOS_PER_SQUARE * 2))));
    return this.regions.labels[row * this.width + column];
  }

  /** Area of a region as a fraction of the map. */
  areaFraction(region: number): number {
    return region === 0 ? 0 : this.regions.areas[region] / this.regions.labels.length;
  }

  /** Every region number covering at least the given fraction of the map. */
  regionsLargerThan(fraction: number): number[] {
    return this.regions.areas.flatMap((_, region) =>
      region > 0 && this.areaFraction(region) >= fraction ? [region] : []);
  }
}
