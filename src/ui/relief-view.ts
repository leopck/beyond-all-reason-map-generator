import type { Grid } from '../grid.ts';
import type { VertexRect } from '../height-layer.ts';
import { clamp, lerp } from '../math.ts';

/** Colors by height in elmos, blended between entries. */
const HEIGHT_COLORS: readonly (readonly [height: number, red: number, green: number, blue: number])[] = [
  [-160, 14, 34, 66], [-20, 48, 98, 150], [-0.01, 92, 146, 184], [0, 178, 168, 126], [25, 98, 124, 82],
  [130, 142, 150, 100], [240, 188, 172, 128], [420, 236, 230, 218],
];
const CONTOUR_SPACING = 50;

function colorAt(height: number): readonly [number, number, number] {
  const last = HEIGHT_COLORS.length - 1;
  const above = HEIGHT_COLORS.findIndex(([limit]) => height < limit);
  const upper = above === -1 ? last : above;
  const [low, ...from] = HEIGHT_COLORS[Math.max(0, upper - 1)];
  const [high, ...to] = HEIGHT_COLORS[upper];
  const t = high === low ? 0 : clamp((height - low) / (high - low), 0, 1);
  return [lerp(from[0], to[0], t), lerp(from[1], to[1], t), lerp(from[2], to[2], t)];
}

/** Draws heights with shading and contour lines, fast enough to follow a brush. */
export class ReliefView {
  readonly image: ImageData;

  constructor(width: number, height: number) {
    this.image = new ImageData(width, height);
  }

  /** Redraws the part of the picture that shows the given vertices. */
  update(heights: Grid, rect: VertexRect): void {
    const { width, height, data } = this.image;
    const scaleX = (heights.width - 1) / width;
    const scaleY = (heights.height - 1) / height;
    const left = Math.max(0, Math.floor(rect.left / scaleX) - 2);
    const right = Math.min(width - 1, Math.ceil(rect.right / scaleX) + 2);
    const top = Math.max(0, Math.floor(rect.top / scaleY) - 2);
    const bottom = Math.min(height - 1, Math.ceil(rect.bottom / scaleY) + 2);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const column = (x + 0.5) * scaleX;
        const row = (y + 0.5) * scaleY;
        const level = heights.sample(column, row);
        const east = heights.sample(column + 1, row);
        const south = heights.sample(column, row + 1);
        // Light from the north-west: ground that rises toward the south-east faces away from it.
        const light = clamp(1 + ((east - level) + (south - level)) * 0.055, 0.35, 1.5);
        const line = Math.floor(level / CONTOUR_SPACING);
        const isContour = line !== Math.floor(east / CONTOUR_SPACING) || line !== Math.floor(south / CONTOUR_SPACING);
        const shade = isContour ? light * 0.78 : light;
        const [red, green, blue] = colorAt(level);
        const out = (y * width + x) * 4;
        data[out] = red * shade;
        data[out + 1] = green * shade;
        data[out + 2] = blue * shade;
        data[out + 3] = 255;
      }
    }
  }
}
