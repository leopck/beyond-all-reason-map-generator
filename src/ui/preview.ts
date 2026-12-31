import type { Point } from '../frame.ts';
import type { StartBox } from '../terrain/start-boxes.ts';
import type { StartPosition } from '../terrain/starts.ts';
import type { MapPreview } from '../worker.ts';

export const OVERLAYS = ['Start boxes', 'Metal', 'Vents', 'Trees and rocks'] as const;
export type Overlay = (typeof OVERLAYS)[number];

const TEAM_COLORS = ['#4aa3ff', '#ff5d5d', '#5ddb6a', '#ffc24a'] as const;
const METAL_COLOR = '#f4f4f4';
const VENT_COLOR = '#ff8a1f';
const OWN_RING_COLOR = '#35c8ff';
const TROUBLE_COLOR = '#ff3b3b';
const HANDLE_SIZE = 9;

export interface ShownBox extends StartBox {
  readonly isOwn: boolean;
}

export interface PreviewScene {
  readonly preview: MapPreview;
  readonly overlays: ReadonlySet<Overlay>;
  /** Shown instead of the painted ground while the user shapes the terrain. */
  readonly relief: ImageData | undefined;
  readonly starts: readonly StartPosition[];
  /** By team number. */
  readonly startBoxes: readonly ShownBox[];
  /** Whether to mark the places where a box can be resized. */
  readonly hasBoxHandles: boolean;
  readonly ownMetalSpots: readonly Point[];
  readonly ownVents: readonly Point[];
  /** Outlines of the brush, one per team it works for. */
  readonly brushes: readonly Point[];
  readonly brushRadius: number;
}

/** Draws the map and the chosen overlays. */
export function drawPreview(canvas: HTMLCanvasElement, scene: PreviewScene): void {
  const { preview, overlays, relief } = scene;
  if (canvas.width !== preview.width) canvas.width = preview.width;
  if (canvas.height !== preview.height) canvas.height = preview.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('this browser cannot draw the preview');
  context.putImageData(relief ?? new ImageData(preview.pixels, preview.width, preview.height), 0, 0);
  const scaleX = preview.width / preview.widthElmos;
  const scaleY = preview.height / preview.lengthElmos;
  const drawCircles = (points: readonly Point[], radius: number, stroke: string, lineWidth: number, fill?: string): void => {
    context.strokeStyle = stroke;
    context.lineWidth = lineWidth;
    for (const { x, z } of points) {
      context.beginPath();
      context.arc(x * scaleX, z * scaleY, radius, 0, Math.PI * 2);
      if (fill) {
        context.fillStyle = fill;
        context.fill();
      }
      if (lineWidth > 0) context.stroke();
    }
  };
  if (overlays.has('Trees and rocks')) drawCircles(preview.features, 1.3, '', 0, '#10240fcc');
  if (overlays.has('Start boxes')) {
    drawStartBoxes(context, scene, scaleX, scaleY);
    TEAM_COLORS.forEach((color, team) =>
      drawCircles(scene.starts.filter((start) => start.team === team), 7, '#000a', 1, color));
    drawCircles(scene.starts.filter(({ isOwn }) => isOwn), 10.5, OWN_RING_COLOR, 3);
  }
  if (overlays.has('Metal')) {
    drawCircles(preview.metalSpots, 4, '#000a', 1, METAL_COLOR);
    drawCircles(scene.ownMetalSpots, 5.5, OWN_RING_COLOR, 3, METAL_COLOR);
  }
  if (overlays.has('Vents')) {
    drawCircles(preview.vents, 5, '#000a', 1, VENT_COLOR);
    drawCircles(scene.ownVents, 6, OWN_RING_COLOR, 3, VENT_COLOR);
  }
  drawCircles(preview.findings.flatMap(({ at }) => (at ? [at] : [])), 13, TROUBLE_COLOR, 2.5);
  if (scene.brushRadius > 0) drawCircles(scene.brushes, scene.brushRadius * scaleX, '#fff', 1.5);
}

function drawStartBoxes(
  context: CanvasRenderingContext2D, { startBoxes, hasBoxHandles }: PreviewScene, scaleX: number, scaleY: number,
): void {
  startBoxes.forEach(({ left, top, right, bottom, isOwn }, team) => {
    const [x, y, width, height] = [left * scaleX, top * scaleY, (right - left) * scaleX, (bottom - top) * scaleY];
    context.fillStyle = `${TEAM_COLORS[team]}22`;
    context.fillRect(x, y, width, height);
    if (isOwn) {
      context.strokeStyle = OWN_RING_COLOR;
      context.lineWidth = 6;
      context.strokeRect(x, y, width, height);
    }
    context.strokeStyle = TEAM_COLORS[team];
    context.lineWidth = 2;
    context.strokeRect(x, y, width, height);
    if (hasBoxHandles) drawHandles(context, x, y, width, height);
  });
}

/** Small squares on the corners and sides, inside the picture where a side lies on the map edge. */
function drawHandles(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  context.fillStyle = '#fff';
  const inset = (value: number, size: number): number => Math.min(Math.max(value - HANDLE_SIZE / 2, 0), size - HANDLE_SIZE);
  for (const alongX of [0, 0.5, 1]) {
    for (const alongY of [0, 0.5, 1]) {
      if (alongX === 0.5 && alongY === 0.5) continue;
      const { canvas } = context;
      context.fillRect(inset(x + width * alongX, canvas.width), inset(y + height * alongY, canvas.height), HANDLE_SIZE, HANDLE_SIZE);
    }
  }
}
