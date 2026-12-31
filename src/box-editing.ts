/** Moving, resizing and drawing start boxes with the pointer. */

import { BOX_SCALE } from './format/startboxes.ts';
import type { Frame, Point } from './frame.ts';
import { clamp } from './math.ts';
import type { StartBox } from './terrain/start-boxes.ts';

/** A smaller box would hardly hold one base, in elmos. */
const MIN_BOX_SIDE = 400;

/** What a drag changes along one axis: one side, the whole box, or nothing. */
type AxisHold = 'low' | 'high' | 'both' | 'none';

/** The part of a box under the pointer. */
export interface BoxGrip {
  readonly team: number;
  readonly x: AxisHold;
  readonly z: AxisHold;
}

interface Span {
  readonly low: number;
  readonly high: number;
}

/** The hold on a span at a value, or undefined beyond it. The inner half of a small span always moves it. */
function findHold(value: number, { low, high }: Span, reach: number): AxisHold | undefined {
  if (value < low - reach || value > high + reach) return undefined;
  const inner = Math.min(reach, (high - low) / 4);
  if (value <= low + inner) return 'low';
  return value >= high - inner ? 'high' : 'both';
}

/** The grip nearest to the top: where boxes overlap, the smallest one wins. */
export function findBoxGrip(boxes: readonly StartBox[], point: Point, reach: number): BoxGrip | undefined {
  const grips = boxes.flatMap(({ left, top, right, bottom }, team) => {
    const x = findHold(point.x, { low: left, high: right }, reach);
    const z = findHold(point.z, { low: top, high: bottom }, reach);
    if (!x || !z) return [];
    // On a side but not in a corner, only that side moves.
    const grip: BoxGrip = { team, x: x === 'both' && z !== 'both' ? 'none' : x, z: z === 'both' && x !== 'both' ? 'none' : z };
    return [{ grip, area: (right - left) * (bottom - top) }];
  });
  return grips.sort((a, b) => a.area - b.area)[0]?.grip;
}

/** The game's scale for boxes along an axis: its step and the shortest side in whole steps, in elmos. */
function getSteps(size: number): { step: number; shortest: number } {
  const step = size / BOX_SCALE;
  return { step, shortest: Math.ceil(MIN_BOX_SIDE / step) * step };
}

function dragSpan({ low, high }: Span, hold: AxisHold, offset: number, size: number): Span {
  const { step, shortest } = getSteps(size);
  const snap = (value: number): number => Math.round(value / step) * step;
  if (hold === 'low') return { low: clamp(snap(low + offset), 0, Math.max(0, high - shortest)), high };
  if (hold === 'high') return { low, high: clamp(snap(high + offset), Math.min(size, low + shortest), size) };
  if (hold === 'none') return { low, high };
  const start = clamp(snap(low + offset), 0, size - (high - low));
  return { low: start, high: start + high - low };
}

function toBox(x: Span, z: Span): StartBox {
  return { left: x.low, top: z.low, right: x.high, bottom: z.high };
}

/** The box after its grip was dragged from one point to another. */
export function dragBox(frame: Frame, box: StartBox, grip: BoxGrip, from: Point, to: Point): StartBox {
  return toBox(
    dragSpan({ low: box.left, high: box.right }, grip.x, to.x - from.x, frame.widthElmos),
    dragSpan({ low: box.top, high: box.bottom }, grip.z, to.z - from.z, frame.lengthElmos),
  );
}

function drawSpan(from: number, to: number, size: number): Span {
  const { step, shortest } = getSteps(size);
  const anchor = clamp(Math.round(from / step) * step, 0, size);
  const isForward = to >= from ? anchor + shortest <= size : anchor < shortest;
  return dragSpan({ low: anchor, high: anchor }, isForward ? 'high' : 'low', to - anchor, size);
}

/** A new box between two points, as small as is allowed when they are close together. */
export function drawBox(frame: Frame, from: Point, to: Point): StartBox {
  return toBox(drawSpan(from.x, to.x, frame.widthElmos), drawSpan(from.z, to.z, frame.lengthElmos));
}

export function distanceToBox({ left, top, right, bottom }: StartBox, { x, z }: Point): number {
  return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - z, 0, z - bottom));
}
