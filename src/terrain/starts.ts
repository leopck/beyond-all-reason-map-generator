import type { Frame, Point } from '../frame.ts';
import { createRandom, randomBetween } from '../random.ts';
import type { MapSettings } from '../settings.ts';

/**
 * Depth of the two-team start boxes as a fraction of the map. The game falls back to 20 % strips when a
 * lobby sends no boxes (buildFallback in luarules/gadgets/include/startbox_utilities.lua), so bases
 * have to lie inside them.
 */
const START_STRIP_DEPTH = 0.2;
/** Side of the square corner boxes used with four teams, as a fraction of the map. */
const START_CORNER_SIZE = 0.26;

export interface StartPosition extends Point {
  readonly team: number;
  readonly player: number;
}

/** Start positions of the first team as fractions of (depth, breadth) of its box. */
function layOutPlayers(count: number, columns: number): { depth: number; breadth: number }[] {
  const rows = Math.ceil(count / columns);
  return Array.from({ length: count }, (_, player) => {
    const column = Math.floor(player / rows);
    const rowsHere = Math.min(rows, count - column * rows);
    const row = player % rows;
    return { depth: (column + 0.5) / columns, breadth: (row + 0.5) / rowsHere };
  });
}

/** All start positions, ordered by team and then by player. */
export function placeStarts(frame: Frame, settings: MapSettings): StartPosition[] {
  const random = createRandom(settings.seed + '/starts');
  const { playersPerTeam, teams } = settings;
  const anchors = teams === 2
    ? placeInStrip(frame, playersPerTeam, random)
    : placeInCorner(frame, playersPerTeam);
  const starts = anchors.flatMap((anchor, player) =>
    frame.orbit(anchor).map((image, team) => ({ ...image, team, player })));
  return starts.sort((a, b) => a.team - b.team || a.player - b.player);
}

function placeInStrip(frame: Frame, count: number, random: () => number): Point[] {
  const depthElmos = frame.isTall ? frame.lengthElmos : frame.widthElmos;
  const breadthElmos = frame.isTall ? frame.widthElmos : frame.lengthElmos;
  // A lone player may start anywhere along the strip's middle half.
  const slide = count === 1 ? randomBetween(random, -0.22, 0.22) : 0;
  const columns = count > 1 && breadthElmos / count < 1000 ? 2 : 1;
  return layOutPlayers(count, columns).map(({ depth, breadth }) => {
    const inward = depthElmos * START_STRIP_DEPTH * (columns === 1 ? 0.55 : 0.16 + depth * 0.72);
    const along = breadthElmos * (0.06 + 0.88 * (breadth + slide));
    return frame.isTall ? { x: along, z: inward } : { x: inward, z: along };
  });
}

function placeInCorner(frame: Frame, count: number): Point[] {
  const columns = Math.ceil(Math.sqrt(count));
  return layOutPlayers(count, columns).map(({ depth, breadth }) => ({
    x: frame.widthElmos * START_CORNER_SIZE * (0.16 + depth * 0.72),
    z: frame.lengthElmos * START_CORNER_SIZE * (0.16 + breadth * 0.72),
  }));
}

/** Default start box of each team, in elmos. */
export interface StartBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function computeStartBoxes(frame: Frame): StartBox[] {
  const { widthElmos, lengthElmos, isTall, teamCount } = frame;
  const far = teamCount === 4
    ? { x: widthElmos * START_CORNER_SIZE, z: lengthElmos * START_CORNER_SIZE }
    : { x: isTall ? widthElmos : widthElmos * START_STRIP_DEPTH, z: isTall ? lengthElmos * START_STRIP_DEPTH : lengthElmos };
  const nearImages = frame.orbit({ x: 0, z: 0 });
  return frame.orbit(far).map((corner, team) => ({
    left: Math.min(corner.x, nearImages[team].x),
    top: Math.min(corner.z, nearImages[team].z),
    right: Math.max(corner.x, nearImages[team].x),
    bottom: Math.max(corner.z, nearImages[team].z),
  }));
}
