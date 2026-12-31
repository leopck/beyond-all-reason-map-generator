import type { Point } from '../frame.ts';
import type { MapPreview } from '../worker.ts';

export const OVERLAYS = ['Start boxes', 'Metal', 'Vents', 'Trees and rocks'] as const;
export type Overlay = (typeof OVERLAYS)[number];

const TEAM_COLORS = ['#4aa3ff', '#ff5d5d', '#5ddb6a', '#ffc24a'] as const;

/** Draws the painted map and the chosen overlays. */
export function drawPreview(canvas: HTMLCanvasElement, preview: MapPreview, overlays: ReadonlySet<Overlay>): void {
  canvas.width = preview.width;
  canvas.height = preview.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('this browser cannot draw the preview');
  context.putImageData(new ImageData(preview.pixels, preview.width, preview.height), 0, 0);
  const scaleX = preview.width / preview.widthElmos;
  const scaleY = preview.height / preview.lengthElmos;
  const drawDots = (points: readonly Point[], radius: number, fill: string): void => {
    context.fillStyle = fill;
    context.strokeStyle = '#000a';
    for (const { x, z } of points) {
      context.beginPath();
      context.arc(x * scaleX, z * scaleY, radius, 0, Math.PI * 2);
      context.fill();
      if (radius > 2) context.stroke();
    }
  };
  if (overlays.has('Trees and rocks')) drawDots(preview.features, 1.3, '#10240fcc');
  if (overlays.has('Start boxes')) {
    preview.startBoxes.forEach(({ left, top, right, bottom }, team) => {
      context.strokeStyle = TEAM_COLORS[team];
      context.fillStyle = `${TEAM_COLORS[team]}22`;
      context.lineWidth = 2;
      const box = [left * scaleX, top * scaleY, (right - left) * scaleX, (bottom - top) * scaleY] as const;
      context.fillRect(...box);
      context.strokeRect(...box);
    });
    context.lineWidth = 1;
    TEAM_COLORS.forEach((color, team) => drawDots(preview.starts.filter((start) => start.team === team), 7, color));
  }
  if (overlays.has('Metal')) drawDots(preview.metalSpots, 4, '#f4f4f4');
  if (overlays.has('Vents')) drawDots(preview.vents, 5, '#ff8a1f');
}
