import { ELMOS_PER_HALF_CELL, type Frame, type Point } from './frame.ts';
import { computeCoverage, type HeightLayer } from './height-layer.ts';
import { clamp } from './math.ts';
import { hashNumbers } from './random.ts';

/** A place on the map as fractions of its width and length, so that it survives a change of map size. */
export interface MapFraction {
  readonly u: number;
  readonly v: number;
}

/** What the user placed or shaped by hand. Regenerating a map changes everything except this. */
export interface MapEdits {
  readonly metalSpots: readonly MapFraction[];
  readonly vents: readonly MapFraction[];
  readonly heights?: HeightLayer;
  /** Whether the generator adds metal spots and vents around the user's own. */
  readonly fillResources: boolean;
}

export const NO_EDITS: MapEdits = { metalSpots: [], vents: [], fillResources: true };

/** Room for an extractor or geothermal plant between a marker and the map edge, in elmos. */
const MARKER_EDGE_MARGIN = 64;

export function hasEdits({ metalSpots, vents, heights, fillResources }: MapEdits): boolean {
  return metalSpots.length > 0 || vents.length > 0 || heights !== undefined || !fillResources;
}

/** Drops a height layer that no longer shows anywhere. */
export function withoutEmptyLayer(edits: MapEdits): MapEdits {
  if (!edits.heights || computeCoverage(edits.heights) > 0) return edits;
  return { metalSpots: edits.metalSpots, vents: edits.vents, fillResources: edits.fillResources };
}

/** The nearest place where a metal spot or vent can be centred: a corner of the metal map grid. */
export function snapMarker(frame: Frame, { x, z }: Point): Point {
  const snap = (value: number, size: number): number =>
    clamp(Math.round(value / ELMOS_PER_HALF_CELL) * ELMOS_PER_HALF_CELL, MARKER_EDGE_MARGIN, size - MARKER_EDGE_MARGIN);
  return { x: snap(x, frame.widthElmos), z: snap(z, frame.lengthElmos) };
}

export function toFraction(frame: Frame, { x, z }: Point): MapFraction {
  return { u: x / frame.widthElmos, v: z / frame.lengthElmos };
}

export function locateMarkers(frame: Frame, markers: readonly MapFraction[]): Point[] {
  return markers.map(({ u, v }) => snapMarker(frame, { x: u * frame.widthElmos, z: v * frame.lengthElmos }));
}

/** Changes with every edit. */
export function hashEdits({ metalSpots, vents, heights, fillResources }: MapEdits): number {
  const markers = [metalSpots.length, ...[...metalSpots, ...vents].flatMap(({ u, v }) => [u, v]), fillResources ? 1 : 0];
  const parts = [Float32Array.from(markers), ...(heights ? [heights.heights, heights.weights] : [])];
  return parts.reduce((hash, part) => hashNumbers(part, hash), 0);
}
