import { ELMOS_PER_HALF_CELL, type Frame, type Point } from './frame.ts';
import { computeCoverage, type HeightLayer } from './height-layer.ts';
import { clamp } from './math.ts';
import { hashNumbers } from './random.ts';
import type { MapSettings } from './settings.ts';

/** A place on the map as fractions of its width and length, so that it survives a change of map size. */
export interface MapFraction {
  readonly u: number;
  readonly v: number;
}

/** One player's place in a team. */
export interface StartSlot {
  readonly team: number;
  readonly player: number;
}

export interface OwnStart extends StartSlot, MapFraction {}

/** A team's start box; the sides are fractions of the map's width and length. */
export interface OwnStartBox {
  readonly team: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** What the user placed or shaped by hand. Regenerating a map changes everything except this. */
export interface MapEdits {
  readonly metalSpots: readonly MapFraction[];
  readonly vents: readonly MapFraction[];
  /** At most one per slot. The generator places the players that are left. */
  readonly starts: readonly OwnStart[];
  /** At most one per team. Other teams keep the default box. */
  readonly startBoxes: readonly OwnStartBox[];
  readonly heights?: HeightLayer;
  /** Whether the generator adds metal spots and vents around the user's own. */
  readonly fillResources: boolean;
}

export const NO_EDITS: MapEdits = { metalSpots: [], vents: [], starts: [], startBoxes: [], fillResources: true };

/** Room for an extractor or geothermal plant between a marker and the map edge, in elmos. */
const MARKER_EDGE_MARGIN = 64;

export function hasEdits({ metalSpots, vents, starts, startBoxes, heights, fillResources }: MapEdits): boolean {
  return [metalSpots, vents, starts, startBoxes].some(({ length }) => length > 0) || heights !== undefined || !fillResources;
}

/** Leaves out start positions and boxes of players and teams that the map does not have at the moment. */
export function withoutUnusedStarts(edits: MapEdits, { teams, playersPerTeam }: Pick<MapSettings, 'teams' | 'playersPerTeam'>): MapEdits {
  return {
    ...edits,
    starts: edits.starts.filter(({ team, player }) => team < teams && player < playersPerTeam),
    startBoxes: edits.startBoxes.filter(({ team }) => team < teams),
  };
}

/** Drops a height layer that no longer shows anywhere. */
export function withoutEmptyLayer(edits: MapEdits): MapEdits {
  if (!edits.heights || computeCoverage(edits.heights) > 0) return edits;
  const { heights: _, ...others } = edits;
  return others;
}

/** The nearest corner of the metal map grid that keeps the given distance from the map edge. */
export function snapPoint(frame: Frame, { x, z }: Point, margin: number): Point {
  const snap = (value: number, size: number): number =>
    clamp(Math.round(value / ELMOS_PER_HALF_CELL) * ELMOS_PER_HALF_CELL, margin, size - margin);
  return { x: snap(x, frame.widthElmos), z: snap(z, frame.lengthElmos) };
}

/** The nearest place where a metal spot or vent can be centred. */
export function snapMarker(frame: Frame, point: Point): Point {
  return snapPoint(frame, point, MARKER_EDGE_MARGIN);
}

export function toFraction(frame: Frame, { x, z }: Point): MapFraction {
  return { u: x / frame.widthElmos, v: z / frame.lengthElmos };
}

export function locateMarkers(frame: Frame, markers: readonly MapFraction[]): Point[] {
  return markers.map(({ u, v }) => snapMarker(frame, { x: u * frame.widthElmos, z: v * frame.lengthElmos }));
}

/** Changes with every edit. */
export function hashEdits({ metalSpots, vents, starts, startBoxes, heights, fillResources }: MapEdits): number {
  const markers = [metalSpots.length, ...[...metalSpots, ...vents].flatMap(({ u, v }) => [u, v]), fillResources ? 1 : 0];
  const bases = [
    ...starts.flatMap(({ team, player, u, v }) => [team, player, u, v]),
    ...startBoxes.flatMap(({ team, left, top, right, bottom }) => [team, left, top, right, bottom]),
  ];
  const parts = [
    Float32Array.from(markers), ...(bases.length > 0 ? [Float32Array.from([starts.length, ...bases])] : []),
    ...(heights ? [heights.heights, heights.weights] : []),
  ];
  return parts.reduce((hash, part) => hashNumbers(part, hash), 0);
}
