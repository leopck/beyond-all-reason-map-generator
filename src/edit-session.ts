import { type MapEdits, type MapFraction, NO_EDITS, type OwnStart, type OwnStartBox, snapMarker, type StartSlot, toFraction } from './edits.ts';
import { distanceBetween, type Frame, type Point } from './frame.ts';
import type { Grid } from './grid.ts';
import {
  applyDab, applyLayer, createEmptyLayer, type Dab, findDabRect, type HeightLayer, rescaleLayer, resizeLayer, type VertexRect,
} from './height-layer.ts';
import type { Project } from './project.ts';
import { mirrorBox, resolveStartBoxes, type StartBox } from './terrain/start-boxes.ts';
import { locateStarts, snapStart, type StartPosition } from './terrain/starts.ts';

export type MarkerKind = 'metalSpots' | 'vents';
export type HeightRange = readonly [lowest: number, highest: number];

/** Images of a marker closer together than this, near the centre of the map, become one marker. */
const MARKER_MERGE_DISTANCE = 100;
/** How far from its centre a marker can be grabbed, in elmos. */
export const MARKER_REACH = 110;
const MAX_UNDO_STEPS = 60;
const TILE_VERTICES = 64;

interface State extends MapEdits {
  /** Heights of black and white, while the layer comes from a picture. */
  readonly imageRange?: HeightRange;
}

interface SavedTile {
  readonly heights: Float32Array;
  readonly weights: Float32Array;
}

/** The user's edits while they work on them, with undo. */
export class EditSession {
  private state: State = NO_EDITS;
  private readonly undoSteps: (() => void)[] = [];
  private frame: Frame;
  private generated: Grid | undefined;
  private shownHeights: Grid | undefined;
  /** Parts of the layer as they were before the current stroke, by tile number. */
  private strokeTiles: Map<number, SavedTile> | undefined;

  constructor(frame: Frame) {
    this.frame = frame;
  }

  get edits(): MapEdits {
    const { imageRange: _, heights, ...edits } = this.state;
    return { ...edits, ...(heights && { heights }) };
  }

  get imageRange(): HeightRange | undefined {
    return this.state.imageRange;
  }

  get canUndo(): boolean {
    return this.undoSteps.length > 0;
  }

  /** The ground including edits that the generator has not seen yet. */
  get shown(): Grid | undefined {
    return this.shownHeights;
  }

  /** Takes over a newly generated map. */
  setGround(frame: Frame, generated: Grid): void {
    this.frame = frame;
    this.generated = generated;
    this.updateShown();
  }

  private updateShown(): void {
    const { generated, state: { heights } } = this;
    if (!generated) return;
    this.shownHeights = applyLayer(generated, heights
      ? resizeLayer(heights, generated.width, generated.height)
      : createEmptyLayer(generated.width, generated.height));
  }

  private change(next: Partial<State>): void {
    const previous = this.state;
    const setState = (state: State): void => {
      const isSameGround = state.heights === this.state.heights;
      this.state = state;
      if (!isSameGround) this.updateShown();
    };
    this.pushUndo(() => setState(previous));
    setState({ ...previous, ...next });
  }

  private pushUndo(step: () => void): void {
    this.undoSteps.push(step);
    if (this.undoSteps.length > MAX_UNDO_STEPS) this.undoSteps.shift();
  }

  undo(): void {
    this.undoSteps.pop()?.();
  }

  locate(kind: MarkerKind): Point[] {
    return this.state[kind].map(({ u, v }) => ({ x: u * this.frame.widthElmos, z: v * this.frame.lengthElmos }));
  }

  findMarker(kind: MarkerKind, point: Point): Point | undefined {
    return this.locate(kind).filter((marker) => distanceBetween(marker, point) <= MARKER_REACH)
      .sort((a, b) => distanceBetween(a, point) - distanceBetween(b, point))[0];
  }

  /** The places for every team, or only the given one. */
  private listImages(point: Point, isMirrored: boolean): Point[] {
    const images = isMirrored ? this.frame.orbit(point) : [point];
    return images.filter((image, i) => images.slice(0, i).every((other) => distanceBetween(image, other) >= MARKER_MERGE_DISTANCE));
  }

  addMarker(kind: MarkerKind, point: Point, isMirrored: boolean): void {
    this.replaceMarkers(kind, [], this.listImages(snapMarker(this.frame, point), isMirrored));
  }

  removeMarker(kind: MarkerKind, marker: Point, isMirrored: boolean): void {
    this.replaceMarkers(kind, this.listImages(marker, isMirrored), []);
  }

  moveMarker(kind: MarkerKind, marker: Point, target: Point, isMirrored: boolean): void {
    this.replaceMarkers(kind, this.listImages(marker, isMirrored), this.listImages(snapMarker(this.frame, target), isMirrored));
  }

  private replaceMarkers(kind: MarkerKind, removed: readonly Point[], added: readonly Point[]): void {
    const isNearAny = (point: Point, others: readonly Point[]): boolean => others.some((other) => distanceBetween(point, other) < 24);
    const points = this.locate(kind);
    const kept = this.state[kind].filter((_, i) => !isNearAny(points[i], removed));
    const keptPoints = points.filter((point) => !isNearAny(point, removed));
    const fresh = added.filter((point) => !isNearAny(point, keptPoints)).map((point) => toFraction(this.frame, point));
    this.change({ [kind]: [...kept, ...fresh] });
  }

  /** Makes everything on the map the user's own, so that nothing moves any more. */
  keepMarkers(metalSpots: readonly Point[], vents: readonly Point[]): void {
    const toFractions = (points: readonly Point[]): MapFraction[] => points.map((point) => toFraction(this.frame, point));
    this.change({
      metalSpots: [...this.state.metalSpots, ...toFractions(metalSpots)],
      vents: [...this.state.vents, ...toFractions(vents)],
      fillResources: false,
    });
  }

  /** The user's own start positions. */
  locateStarts(): StartPosition[] {
    return locateStarts(this.frame, this.state.starts);
  }

  /** Puts a player's start position somewhere, for every team or only the player's own. */
  setStart({ team, player }: StartSlot, point: Point, isMirrored: boolean): void {
    const images = this.frame.orbitOfTeam(snapStart(this.frame, point), team);
    const moved = images.flatMap((image, i): OwnStart[] =>
      (isMirrored || i === team ? [{ team: i, player, ...toFraction(this.frame, image) }] : []));
    this.change({ starts: [...this.listOtherStarts(moved), ...moved] });
  }

  /** Lets the generator place a player again. */
  releaseStart({ team, player }: StartSlot, isMirrored: boolean): void {
    this.change({ starts: this.state.starts.filter((start) => start.player !== player || !(isMirrored || start.team === team)) });
  }

  private listOtherStarts(slots: readonly StartSlot[]): OwnStart[] {
    return this.state.starts.filter((start) => !slots.some(({ team, player }) => team === start.team && player === start.player));
  }

  /** The box of every team, own or default. */
  get startBoxes(): StartBox[] {
    return resolveStartBoxes(this.frame, this.state.startBoxes);
  }

  hasOwnBox(team: number): boolean {
    return this.state.startBoxes.some((box) => box.team === team);
  }

  setStartBox(team: number, box: StartBox, isMirrored: boolean): void {
    const { widthElmos, lengthElmos } = this.frame;
    const drawn = mirrorBox(this.frame, box, team).flatMap(({ left, top, right, bottom }, i): OwnStartBox[] => (isMirrored || i === team
      ? [{ team: i, left: left / widthElmos, top: top / lengthElmos, right: right / widthElmos, bottom: bottom / lengthElmos }] : []));
    const others = this.state.startBoxes.filter((other) => !drawn.some((own) => own.team === other.team));
    this.change({ startBoxes: [...others, ...drawn] });
  }

  /** Goes back to the default box. */
  releaseStartBox(team: number, isMirrored: boolean): void {
    this.change({ startBoxes: isMirrored ? [] : this.state.startBoxes.filter((box) => box.team !== team) });
  }

  setFillResources(fillResources: boolean): void {
    this.change({ fillResources });
  }

  setHeightImage(heights: HeightLayer, imageRange: HeightRange): void {
    this.change({ heights, imageRange });
  }

  setImageRange(imageRange: HeightRange): void {
    const { heights, imageRange: current } = this.state;
    if (heights && current) this.change({ heights: rescaleLayer(heights, current, imageRange), imageRange });
  }

  clear(): void {
    this.change({ ...NO_EDITS, heights: undefined, imageRange: undefined });
  }

  load({ edits }: Project): void {
    this.change({ ...edits, heights: edits.heights, imageRange: undefined });
  }

  /** Starts a brush stroke; undo takes back everything until endStroke at once. */
  beginStroke(): void {
    const { generated, state } = this;
    if (!generated) return;
    const { heights } = state;
    if (heights && heights.width === generated.width && heights.height === generated.height) {
      this.strokeTiles = new Map();
      return;
    }
    this.change({
      heights: heights ? resizeLayer(heights, generated.width, generated.height) : createEmptyLayer(generated.width, generated.height),
    });
  }

  /** Touches the ground for one or all teams. Returns the vertices that changed. */
  dab(dab: Dab, isMirrored: boolean): VertexRect[] {
    const { generated, shownHeights, state: { heights } } = this;
    if (!generated || !shownHeights || !heights) return [];
    const images = isMirrored ? this.frame.orbit(dab.centre) : [dab.centre];
    return images.map((centre) => {
      const image = { ...dab, centre };
      const rect = findDabRect(image, heights.width, heights.height);
      this.saveTiles(heights, rect);
      applyDab(heights, generated, shownHeights, image);
      return rect;
    });
  }

  endStroke(): void {
    const tiles = this.strokeTiles;
    this.strokeTiles = undefined;
    const { heights } = this.state;
    if (!tiles || tiles.size === 0 || !heights) return;
    this.pushUndo(() => {
      for (const [tile, saved] of tiles) {
        forEachTileRow(heights, tile, (start, end, offset) => {
          heights.heights.set(saved.heights.subarray(offset, offset + end - start), start);
          heights.weights.set(saved.weights.subarray(offset, offset + end - start), start);
        });
      }
      this.updateShown();
    });
  }

  private saveTiles(layer: HeightLayer, { left, top, right, bottom }: VertexRect): void {
    if (!this.strokeTiles) return;
    const tilesPerRow = Math.ceil(layer.width / TILE_VERTICES);
    for (let row = Math.floor(top / TILE_VERTICES); row <= Math.floor(bottom / TILE_VERTICES); row++) {
      for (let column = Math.floor(left / TILE_VERTICES); column <= Math.floor(right / TILE_VERTICES); column++) {
        const tile = row * tilesPerRow + column;
        if (this.strokeTiles.has(tile)) continue;
        const saved: SavedTile = {
          heights: new Float32Array(TILE_VERTICES * TILE_VERTICES), weights: new Float32Array(TILE_VERTICES * TILE_VERTICES),
        };
        forEachTileRow(layer, tile, (start, end, offset) => {
          saved.heights.set(layer.heights.subarray(start, end), offset);
          saved.weights.set(layer.weights.subarray(start, end), offset);
        });
        this.strokeTiles.set(tile, saved);
      }
    }
  }
}

/** Visits a tile's rows: their range in the layer and their offset in a saved tile. */
function forEachTileRow(layer: HeightLayer, tile: number, visit: (start: number, end: number, offset: number) => void): void {
  const tilesPerRow = Math.ceil(layer.width / TILE_VERTICES);
  const left = (tile % tilesPerRow) * TILE_VERTICES;
  const top = Math.floor(tile / tilesPerRow) * TILE_VERTICES;
  const right = Math.min(left + TILE_VERTICES, layer.width);
  for (let row = top; row < Math.min(top + TILE_VERTICES, layer.height); row++) {
    visit(row * layer.width + left, row * layer.width + right, (row - top) * TILE_VERTICES);
  }
}
