import type { OwnStartBox } from '../edits.ts';
import type { Frame, Point } from '../frame.ts';

/**
 * Depth of the two-team start boxes as a fraction of the map. The game falls back to 20 % strips when a
 * lobby sends no boxes (buildFallback in luarules/gadgets/include/startbox_utilities.lua), so bases
 * have to lie inside them.
 */
export const START_STRIP_DEPTH = 0.2;
/** Side of the square corner boxes used with four teams, as a fraction of the map. */
export const START_CORNER_SIZE = 0.26;

/** The part of the map where a team may start, in elmos. */
export interface StartBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The box between two opposite corners. */
export function spanBox(a: Point, b: Point): StartBox {
  return { left: Math.min(a.x, b.x), top: Math.min(a.z, b.z), right: Math.max(a.x, b.x), bottom: Math.max(a.z, b.z) };
}

/** The same box for every team, by team number, given the box of one team. */
export function mirrorBox(frame: Frame, { left, top, right, bottom }: StartBox, team: number): StartBox[] {
  const farCorners = frame.orbitOfTeam({ x: right, z: bottom }, team);
  return frame.orbitOfTeam({ x: left, z: top }, team).map((corner, i) => spanBox(corner, farCorners[i]));
}

/** The boxes that the generator plans with unless the user draws others. */
export function computeStartBoxes(frame: Frame): StartBox[] {
  const { widthElmos, lengthElmos, isTall, teamCount } = frame;
  const [right, bottom] = teamCount === 4
    ? [widthElmos * START_CORNER_SIZE, lengthElmos * START_CORNER_SIZE]
    : [isTall ? widthElmos : widthElmos * START_STRIP_DEPTH, isTall ? lengthElmos * START_STRIP_DEPTH : lengthElmos];
  return mirrorBox(frame, { left: 0, top: 0, right, bottom }, 0);
}

/** The box of every team: the user's own where there is one, the default elsewhere. */
export function resolveStartBoxes(frame: Frame, own: readonly OwnStartBox[]): StartBox[] {
  const { widthElmos, lengthElmos } = frame;
  return computeStartBoxes(frame).map((standard, team) => {
    const box = own.find((candidate) => candidate.team === team);
    if (!box) return standard;
    return { left: box.left * widthElmos, top: box.top * lengthElmos, right: box.right * widthElmos, bottom: box.bottom * lengthElmos };
  });
}

export function isInBox({ left, top, right, bottom }: StartBox, { x, z }: Point, margin = 0): boolean {
  return x >= left + margin && x <= right - margin && z >= top + margin && z <= bottom - margin;
}
