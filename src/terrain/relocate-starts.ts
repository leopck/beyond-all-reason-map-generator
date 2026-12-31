import { distanceBetween, type Frame, type Point } from '../frame.ts';
import type { TankRegions } from './passability.ts';
import { computeStartBoxes, type StartBox, type StartPosition } from './starts.ts';

const SEARCH_STEP = 64;
const BOX_MARGIN = 120;
const START_SPACING = 400;
/** Smaller patches of ground cannot hold a base; the fraction is of the whole map. */
const MIN_REGION_FRACTION = 0.01;

/**
 * Moves start positions that the user's own terrain made unusable to the nearest good place in their
 * start box, the same way for every team where the terrain allows it. Positions without one stay put.
 */
export function relocateStarts(
  frame: Frame, starts: readonly StartPosition[], regions: TankRegions, isLevel: (point: Point) => boolean,
): StartPosition[] {
  const isUsable = (point: Point): boolean =>
    regions.areaFraction(regions.regionAt(point.x, point.z)) >= MIN_REGION_FRACTION && isLevel(point);
  if (starts.every(isUsable)) return [...starts];
  const boxes = computeStartBoxes(frame);
  const mainRegion = regions.regionsLargerThan(0)
    .reduce((best, region) => (regions.areaFraction(region) > regions.areaFraction(best) ? region : best), 0);
  const moved = [...starts];
  const place = (indices: readonly number[], toPoints: (candidate: Point) => Point[]): boolean => {
    const first = starts[indices[0]];
    const candidates = listCandidates(boxes[first.team], first);
    const fits = (points: Point[]): boolean => points.every((point, i) => isUsable(point)
      && moved.every((other, index) => indices.includes(index) || other.team !== starts[indices[i]].team
        || distanceBetween(other, point) >= START_SPACING));
    const isMain = (point: Point): boolean => regions.regionAt(point.x, point.z) === mainRegion;
    const found = candidates.find((candidate) => toPoints(candidate).every(isMain) && fits(toPoints(candidate)))
      ?? candidates.find((candidate) => fits(toPoints(candidate)));
    if (!found) return false;
    toPoints(found).forEach((point, i) => { moved[indices[i]] = { ...starts[indices[i]], ...point }; });
    return true;
  };
  for (const start of starts.filter(({ team }) => team === 0)) {
    const group = starts.flatMap(({ player }, i) => (player === start.player ? [i] : []));
    if (group.every((i) => isUsable(starts[i])) || place(group, (candidate) => frame.orbit(candidate))) continue;
    for (const i of group) if (!isUsable(starts[i])) place([i], (candidate) => [candidate]);
  }
  return moved;
}

/** Places inside a start box, nearest first. */
function listCandidates({ left, top, right, bottom }: StartBox, from: Point): Point[] {
  const candidates: Point[] = [];
  for (let z = top + BOX_MARGIN; z <= bottom - BOX_MARGIN; z += SEARCH_STEP) {
    for (let x = left + BOX_MARGIN; x <= right - BOX_MARGIN; x += SEARCH_STEP) candidates.push({ x, z });
  }
  return candidates.sort((a, b) => distanceBetween(a, from) - distanceBetween(b, from));
}
