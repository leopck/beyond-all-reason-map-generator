import { type BoxGrip, distanceToBox, dragBox, drawBox, findBoxGrip } from '../box-editing.ts';
import { type EditSession, MARKER_REACH, type MarkerKind } from '../edit-session.ts';
import { distanceBetween, ELMOS_PER_SQUARE, type Frame, type Point } from '../frame.ts';
import { BRUSHES, type BrushName, type Dab, type VertexRect } from '../height-layer.ts';
import type { StartBox } from '../terrain/start-boxes.ts';
import type { StartPosition } from '../terrain/starts.ts';

const PLACING_TOOLS = ['look', 'metal', 'vent', 'start', 'box'] as const;
export type ToolName = (typeof PLACING_TOOLS)[number] | BrushName;

const TOOL_LABELS: Readonly<Record<ToolName, string>> = {
  look: 'View', metal: 'Metal', vent: 'Vent', start: 'Start', box: 'Start box', raise: 'Raise', lower: 'Lower', flatten: 'Flatten', smooth: 'Smooth', restore: 'Restore',
};

const TOOL_HINTS: Readonly<Record<ToolName, string>> = {
  look: 'Choose a tool to place your own metal, vents and bases or to shape the ground.',
  metal: 'Click to place a metal spot or to keep a generated one. Drag yours to move them, click them to remove them.',
  vent: 'Click to place a vent or to keep a generated one. Drag yours to move them, click them to remove them.',
  start: 'Drag a start position, or click an empty place to bring the nearest generated one there. Click one to keep it, click yours to give it back.',
  box: 'Drag a box to move it or its edges to resize it. Drag elsewhere to draw a new box for the nearest team. Click yours to undo it.',
  raise: 'Hold and drag to raise the ground.',
  lower: 'Hold and drag to lower the ground. Anything below 0 is under water.',
  flatten: 'Drag to level the ground to the height where you start.',
  smooth: 'Hold and drag to soften slopes and edges.',
  restore: 'Hold and drag to give ground back to the generator.',
};

const MARKER_KINDS: Partial<Record<ToolName, MarkerKind>> = { metal: 'metalSpots', vent: 'vents' };

/** Elmos per second at full strength in the middle of the brush. */
const RAISE_SPEED = 400;
/** Share of the way to the goal per second at full strength. */
const SETTLE_SPEED = 14;
const MAX_FRAME_SECONDS = 0.05;
const DRAG_THRESHOLD = 24;
/** How close the pointer must come to a start position or the side of a box, in pixels on the screen. */
const GRAB_PIXELS = 10;

export interface EditToolsHost {
  readonly session: EditSession;
  /** The map on display, or undefined before the first one. */
  readonly getFrame: () => Frame | undefined;
  readonly getGenerated: (kind: MarkerKind) => readonly Point[];
  /** All start positions as they are on display. */
  readonly getStarts: () => readonly StartPosition[];
  readonly showProblem: (message: string) => void;
  /** Something looks different; rects lists the vertices whose height changed. */
  readonly onDraw: (rects?: readonly VertexRect[]) => void;
  /** An edit is complete and the map needs a new plan. */
  readonly onEdit: () => void;
}

type Gesture =
  | { readonly type: 'marker'; readonly kind: MarkerKind; readonly from: Point; marker: Point; isDragged: boolean }
  | { readonly type: 'start'; readonly from: Point; readonly start: StartPosition; isDragged: boolean }
  /** Without a grip, the drag draws a new box. */
  | { readonly type: 'box'; readonly from: Point; readonly team: number; readonly box: StartBox; readonly grip: BoxGrip | undefined; isDragged: boolean }
  | { readonly type: 'stroke'; readonly brush: BrushName; readonly level: number; last: Point; lastTime: number };

type GestureOf<Type extends Gesture['type']> = Extract<Gesture, { type: Type }>;

/** The toolbar above the preview and everything the pointer does on the map. */
export class EditTools {
  private readonly canvas: HTMLCanvasElement;
  private readonly host: EditToolsHost;
  private readonly hint: HTMLElement;
  private readonly brushOptions: HTMLElement;
  private readonly mirror: HTMLInputElement;
  private readonly size: HTMLInputElement;
  private readonly strength: HTMLInputElement;
  private tool: ToolName = 'look';
  private pointer: Point | undefined;
  private gesture: Gesture | undefined;

  constructor(toolbar: HTMLElement, canvas: HTMLCanvasElement, hint: HTMLElement, host: EditToolsHost) {
    this.canvas = canvas;
    this.host = host;
    this.hint = hint;
    const buttons = document.createElement('div');
    buttons.className = 'tools';
    buttons.append(this.createToolRow(PLACING_TOOLS), this.createToolRow(BRUSHES));
    this.size = createRange('Brush size', 100, 1500, 50, 450);
    this.strength = createRange('Brush strength', 0.05, 1, 0.05, 0.4);
    this.brushOptions = document.createElement('div');
    this.brushOptions.className = 'brush-options';
    this.brushOptions.append(wrapInLabel('Size', this.size), wrapInLabel('Strength', this.strength));
    this.mirror = document.createElement('input');
    this.mirror.type = 'checkbox';
    this.mirror.name = 'mirror-edits';
    this.mirror.checked = true;
    toolbar.append(buttons, wrapInLabel('Same for every team', this.mirror), this.brushOptions);
    this.size.addEventListener('input', () => host.onDraw());
    canvas.addEventListener('pointerdown', (event) => this.handlePress(event));
    canvas.addEventListener('pointermove', (event) => this.handleMove(event));
    canvas.addEventListener('pointerup', () => this.handleRelease());
    canvas.addEventListener('pointercancel', () => this.handleRelease());
    canvas.addEventListener('pointerleave', () => {
      if (this.gesture) return;
      this.pointer = undefined;
      host.onDraw();
    });
    this.selectTool('look');
  }

  /** Buttons that stay together when the toolbar needs a second line. */
  private createToolRow(tools: readonly ToolName[]): HTMLDivElement {
    const row = document.createElement('div');
    row.append(...tools.map((tool) => this.createToolButton(tool)));
    return row;
  }

  private createToolButton(tool: ToolName): HTMLLabelElement {
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'tool';
    radio.value = tool;
    radio.checked = tool === this.tool;
    radio.addEventListener('change', () => this.selectTool(tool));
    const label = document.createElement('label');
    label.append(radio, TOOL_LABELS[tool]);
    return label;
  }

  private selectTool(tool: ToolName): void {
    this.tool = tool;
    this.hint.textContent = TOOL_HINTS[tool];
    // Invisible instead of hidden, so that the map keeps its size when the tool changes.
    this.brushOptions.classList.toggle('unused', !this.isShaping);
    this.canvas.classList.toggle('editing', tool !== 'look');
    this.canvas.style.cursor = '';
    this.host.onDraw();
  }

  /** Whether the current tool changes the ground, which calls for the relief view. */
  get isShaping(): boolean {
    return BRUSHES.includes(this.tool as BrushName);
  }

  /** The kind of marker that the current tool places. */
  get markerKind(): MarkerKind | undefined {
    return MARKER_KINDS[this.tool];
  }

  /** Whether the current tool works on start positions or boxes. */
  get isPlacingBases(): boolean {
    return this.tool === 'start' || this.tool === 'box';
  }

  get isEditingBoxes(): boolean {
    return this.tool === 'box';
  }

  /** Where the brush would work now. */
  get brushes(): readonly Point[] {
    const frame = this.host.getFrame();
    if (!this.pointer || !frame || !this.isShaping) return [];
    return this.mirror.checked ? frame.orbit(this.pointer) : [this.pointer];
  }

  get brushRadius(): number {
    return Number(this.size.value);
  }

  private toMap(event: PointerEvent): Point | undefined {
    const frame = this.host.getFrame();
    if (!frame) return undefined;
    const box = this.canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * frame.widthElmos,
      z: ((event.clientY - box.top) / box.height) * frame.lengthElmos,
    };
  }

  /** The reach of the pointer in elmos, which is the same on the screen for every map size. */
  private get grabReach(): number {
    const frame = this.host.getFrame();
    return frame ? (GRAB_PIXELS * frame.widthElmos) / this.canvas.getBoundingClientRect().width : 0;
  }

  private handlePress(event: PointerEvent): void {
    const point = this.toMap(event);
    if (!point || event.button !== 0 || this.tool === 'look') return;
    event.preventDefault();
    this.canvas.setPointerCapture(event.pointerId);
    this.pointer = point;
    const kind = this.markerKind;
    if (kind) this.pressMarker(kind, point);
    else if (this.tool === 'start') this.pressStart(point);
    else if (this.tool === 'box') this.pressBox(point);
    else this.startStroke(this.tool as BrushName, point);
  }

  private pressMarker(kind: MarkerKind, point: Point): void {
    const { session } = this.host;
    const own = session.findMarker(kind, point);
    if (own) {
      this.gesture = { type: 'marker', kind, from: point, marker: own, isDragged: false };
      return;
    }
    session.addMarker(kind, this.findGenerated(kind, point) ?? point, this.mirror.checked);
    this.host.onDraw();
    this.host.onEdit();
  }

  private findGenerated(kind: MarkerKind, point: Point): Point | undefined {
    return this.host.getGenerated(kind).find((marker) => distanceBetween(marker, point) < 90);
  }

  private findStart(point: Point): StartPosition | undefined {
    const reach = Math.max(MARKER_REACH, this.grabReach);
    return findNearest(this.host.getStarts().filter((start) => distanceBetween(start, point) <= reach), point);
  }

  private pressStart(point: Point): void {
    const start = this.findStart(point);
    if (start) {
      this.gesture = { type: 'start', from: point, start, isDragged: false };
      return;
    }
    const generated = findNearest(this.host.getStarts().filter(({ isOwn }) => !isOwn), point);
    if (!generated) {
      this.host.showProblem('All start positions are yours. Drag one of them, or choose more players per team.');
      return;
    }
    this.host.session.setStart(generated, point, this.mirror.checked);
    this.host.onDraw();
    this.host.onEdit();
  }

  private pressBox(point: Point): void {
    const { startBoxes } = this.host.session;
    const grip = findBoxGrip(startBoxes, point, this.grabReach);
    const distances = startBoxes.map((box) => distanceToBox(box, point));
    const team = grip?.team ?? distances.indexOf(Math.min(...distances));
    this.gesture = { type: 'box', from: point, team, box: startBoxes[team], grip, isDragged: false };
  }

  private startStroke(brush: BrushName, point: Point): void {
    const { session } = this.host;
    if (!session.shown) return;
    session.beginStroke();
    const level = session.shown.sample(point.x / ELMOS_PER_SQUARE, point.z / ELMOS_PER_SQUARE);
    this.gesture = { type: 'stroke', brush, level, last: point, lastTime: performance.now() };
    requestAnimationFrame((time) => this.continueStroke(time));
  }

  private handleMove(event: PointerEvent): void {
    this.pointer = this.toMap(event);
    const { gesture, pointer } = this;
    if (gesture && gesture.type !== 'stroke' && pointer) this.drag(gesture, pointer);
    else if (!gesture && this.isShaping) this.host.onDraw();
    else if (!gesture && this.isPlacingBases && pointer) this.canvas.style.cursor = this.chooseCursor(pointer);
  }

  private chooseCursor(pointer: Point): string {
    if (this.tool === 'start') return this.findStart(pointer) ? 'grab' : '';
    const grip = findBoxGrip(this.host.session.startBoxes, pointer, this.grabReach);
    if (!grip) return '';
    if (grip.x === 'both') return 'move';
    if (grip.x === 'none') return 'ns-resize';
    if (grip.z === 'none') return 'ew-resize';
    return grip.x === grip.z ? 'nwse-resize' : 'nesw-resize';
  }

  private drag(gesture: Exclude<Gesture, { type: 'stroke' }>, pointer: Point): void {
    if (!gesture.isDragged && distanceBetween(gesture.from, pointer) < DRAG_THRESHOLD) return;
    const { session } = this.host;
    // Each step replaces the previous one, so that undo returns to where the drag began.
    if (gesture.isDragged) session.undo();
    if (gesture.type === 'marker') session.moveMarker(gesture.kind, gesture.marker, pointer, this.mirror.checked);
    else if (gesture.type === 'start') session.setStart(gesture.start, pointer, this.mirror.checked);
    else session.setStartBox(gesture.team, this.shapeBox(gesture, pointer), this.mirror.checked);
    gesture.isDragged = true;
    this.host.onDraw();
  }

  private shapeBox({ box, grip, from }: GestureOf<'box'>, pointer: Point): StartBox {
    const frame = this.host.getFrame();
    if (!frame) return box;
    return grip ? dragBox(frame, box, grip, from, pointer) : drawBox(frame, from, pointer);
  }

  /** Works the ground for as long as the pointer is down, also when it rests. */
  private continueStroke(time: number): void {
    const { gesture, pointer } = this;
    if (gesture?.type !== 'stroke') return;
    const seconds = Math.min(MAX_FRAME_SECONDS, Math.max(0, time - gesture.lastTime) / 1000);
    gesture.lastTime = time;
    if (pointer) this.work(gesture, pointer, seconds);
    requestAnimationFrame((next) => this.continueStroke(next));
  }

  private work(gesture: GestureOf<'stroke'>, pointer: Point, seconds: number): void {
    const radius = this.brushRadius;
    const steps = Math.min(12, Math.max(1, Math.ceil(distanceBetween(gesture.last, pointer) / (radius * 0.25))));
    const speed = gesture.brush === 'raise' || gesture.brush === 'lower' ? RAISE_SPEED : SETTLE_SPEED;
    const amount = (Number(this.strength.value) * speed * seconds) / steps;
    const rects: VertexRect[] = [];
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const centre = { x: gesture.last.x + (pointer.x - gesture.last.x) * t, z: gesture.last.z + (pointer.z - gesture.last.z) * t };
      const dab: Dab = { brush: gesture.brush, centre, radius, amount, level: gesture.level };
      rects.push(...this.host.session.dab(dab, this.mirror.checked));
    }
    gesture.last = pointer;
    this.host.onDraw(rects);
  }

  private handleRelease(): void {
    const { gesture } = this;
    this.gesture = undefined;
    if (!gesture) return;
    if (gesture.type === 'stroke') this.host.session.endStroke();
    else if (!gesture.isDragged && !this.click(gesture)) return;
    this.host.onDraw();
    this.host.onEdit();
  }

  /** Handles a press without a drag. Returns whether it changed anything. */
  private click(gesture: Exclude<Gesture, { type: 'stroke' }>): boolean {
    const { session } = this.host;
    const isMirrored = this.mirror.checked;
    if (gesture.type === 'marker') session.removeMarker(gesture.kind, gesture.marker, isMirrored);
    else if (gesture.type === 'start') {
      if (gesture.start.isOwn) session.releaseStart(gesture.start, isMirrored);
      else session.setStart(gesture.start, gesture.start, isMirrored);
    } else {
      if (!gesture.grip || !session.hasOwnBox(gesture.team)) return false;
      session.releaseStartBox(gesture.team, isMirrored);
    }
    return true;
  }
}

function findNearest<T extends Point>(places: readonly T[], point: Point): T | undefined {
  return [...places].sort((a, b) => distanceBetween(a, point) - distanceBetween(b, point))[0];
}

function createRange(name: string, min: number, max: number, step: number, value: number): HTMLInputElement {
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
  input.setAttribute('aria-label', name);
  return input;
}

function wrapInLabel(text: string, input: HTMLInputElement): HTMLLabelElement {
  const label = document.createElement('label');
  if (input.type === 'checkbox') label.append(input, text);
  else label.append(text, input);
  return label;
}
