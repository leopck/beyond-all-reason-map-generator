import { type MapEdits, NO_EDITS, type OwnStart, snapPoint } from '../edits.ts';
import { distanceBetween, type Frame, type Point } from '../frame.ts';
import { clamp } from '../math.ts';
import { createRandom, randomBetween } from '../random.ts';
import type { MapSettings } from '../settings.ts';
import { mirrorBox, resolveStartBoxes, START_CORNER_SIZE, START_STRIP_DEPTH, type StartBox } from './start-boxes.ts';

/** Two bases of a team closer together than this have no room for their own metal, in elmos. */
export const START_SPACING = 400;
/** Room for a commander's first buildings between a start position and the map edge, in elmos. */
const START_EDGE_MARGIN = 120;
const SEARCH_STEP = 64;

export interface StartPosition extends Point {
  readonly team: number;
  readonly player: number;
  /** Whether the user put it there; nothing may move it. */
  readonly isOwn: boolean;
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

/** All start positions, ordered by team and then by player. The user's own replace the planned ones. */
export function placeStarts(frame: Frame, settings: MapSettings, edits: MapEdits = NO_EDITS): StartPosition[] {
  const anchors = placeInDefaultBox(frame, settings);
  const own = locateStarts(frame, edits.starts);
  return resolveStartBoxes(frame, edits.startBoxes).flatMap((teamBox, team) => {
    // Planning on the first team's side gives teams with equal boxes equal positions.
    const box = mirrorBox(frame, teamBox, team)[0];
    const hasOwnBox = edits.startBoxes.some((candidate) => candidate.team === team);
    const planned = hasOwnBox ? placeInOwnBox(frame, box, settings.playersPerTeam) : anchors;
    const fixed = planned.map((_, player) => own.find((start) => start.team === team && start.player === player));
    return makeRoom(box, planned, fixed.map((start) => start && frame.orbitOfTeam(start, team)[0])).map((place, player) =>
      fixed[player] ?? { ...frame.orbit(place)[team], team, player, isOwn: false });
  });
}

/** Moves planned positions that the user's own ones crowd to the nearest free place in the box. */
function makeRoom(box: StartBox, planned: readonly Point[], fixed: readonly (Point | undefined)[]): Point[] {
  const isFree = (point: Point, others: readonly Point[]): boolean =>
    others.every((other) => distanceBetween(point, other) >= START_SPACING);
  const fixedPlaces = fixed.filter((place) => place !== undefined);
  const places = planned.map((place, player) => fixed[player] ?? place);
  planned.forEach((place, player) => {
    if (fixed[player] || isFree(place, fixedPlaces)) return;
    const others = places.filter((_, i) => i !== player);
    places[player] = listPlacesInBox(box, place).find((candidate) => isFree(candidate, others)) ?? place;
  });
  return places;
}

function placeInDefaultBox(frame: Frame, { seed, teams, playersPerTeam }: MapSettings): Point[] {
  return teams === 2
    ? placeInStrip(frame, playersPerTeam, createRandom(seed + '/starts'))
    : placeInCorner(frame, playersPerTeam);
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

/** Spreads the players over a box of any shape, as far apart as rows and columns allow. */
function placeInOwnBox(frame: Frame, { left, top, right, bottom }: StartBox, count: number): Point[] {
  const [width, length] = [(right - left) * 0.76, (bottom - top) * 0.76];
  const spacingOf = (columns: number): number => {
    const rows = Math.ceil(count / columns);
    return Math.min(columns > 1 ? width / columns : Infinity, rows > 1 ? length / rows : Infinity);
  };
  const columns = Array.from({ length: count }, (_, i) => i + 1)
    .reduce((best, candidate) => (spacingOf(candidate) > spacingOf(best) ? candidate : best), 1);
  return layOutPlayers(count, columns).map(({ depth, breadth }) => clampStart(frame, {
    x: left + (right - left) * 0.12 + width * depth,
    z: top + (bottom - top) * 0.12 + length * breadth,
  }));
}

function clampStart({ widthElmos, lengthElmos }: Frame, { x, z }: Point): Point {
  return {
    x: clamp(x, START_EDGE_MARGIN, widthElmos - START_EDGE_MARGIN),
    z: clamp(z, START_EDGE_MARGIN, lengthElmos - START_EDGE_MARGIN),
  };
}

/** The nearest place where a start position can lie. */
export function snapStart(frame: Frame, point: Point): Point {
  return snapPoint(frame, point, START_EDGE_MARGIN);
}

export function locateStarts(frame: Frame, starts: readonly OwnStart[]): StartPosition[] {
  return starts.map(({ team, player, u, v }) =>
    ({ ...snapStart(frame, { x: u * frame.widthElmos, z: v * frame.lengthElmos }), team, player, isOwn: true }));
}

/** Places inside a start box, nearest first. */
export function listPlacesInBox({ left, top, right, bottom }: StartBox, from: Point): Point[] {
  const places: Point[] = [];
  for (let z = top + START_EDGE_MARGIN; z <= bottom - START_EDGE_MARGIN; z += SEARCH_STEP) {
    for (let x = left + START_EDGE_MARGIN; x <= right - START_EDGE_MARGIN; x += SEARCH_STEP) places.push({ x, z });
  }
  return places.sort((a, b) => distanceBetween(a, from) - distanceBetween(b, from));
}
