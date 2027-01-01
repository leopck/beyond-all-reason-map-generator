import type { Frame } from '../frame.ts';
import type { StartBox } from '../terrain/start-boxes.ts';
import { encodeBase64 } from './base64.ts';

/** Start boxes use a whole-number scale from 0 to 200 along both axes, as in BAR's maps-metadata repository. */
export const BOX_SCALE = 200;

/** The boxes for one number of teams, as in maps-metadata; two points span a rectangle. */
export interface StartBoxArrangement {
  readonly startboxes: { readonly poly: { readonly x: number; readonly y: number }[] }[];
  readonly maxPlayersPerStartbox: number;
}

/** The box on the lobby's scale. */
function scaleBox(frame: Frame, { left, top, right, bottom }: StartBox): StartBox {
  const toX = (elmos: number): number => Math.round((elmos / frame.widthElmos) * BOX_SCALE);
  const toY = (elmos: number): number => Math.round((elmos / frame.lengthElmos) * BOX_SCALE);
  return { left: toX(left), top: toY(top), right: toX(right), bottom: toY(bottom) };
}

function createStartBoxArrangement(frame: Frame, boxes: readonly StartBox[], playersPerTeam: number): StartBoxArrangement {
  return {
    startboxes: boxes.map((box) => scaleBox(frame, box)).map(({ left, top, right, bottom }) => ({
      poly: [{ x: left, y: top }, { x: right, y: bottom }],
    })),
    maxPlayersPerStartbox: playersPerTeam,
  };
}

/** All boxes in one line, for private servers: server/plugins/MapStartBoxes.pm gives them to the lobby. */
export function formatStartBoxes(frame: Frame, boxes: readonly StartBox[]): string {
  return boxes.map((box) => scaleBox(frame, box)).map(({ left, top, right, bottom }) => `${left} ${top} ${right} ${bottom}`).join(';');
}

/**
 * Value for BAR's mapmetadata_startbox_override game option: base64url(zlib(json)). BAR's servers let
 * players set this one; they fill in mapmetadata_startboxes_set themselves for published maps. A map
 * archive cannot carry start boxes.
 */
export async function encodeStartBoxOption(frame: Frame, boxes: readonly StartBox[], playersPerTeam: number): Promise<string> {
  const arrangement = JSON.stringify(createStartBoxArrangement(frame, boxes, playersPerTeam));
  const stream = new Blob([arrangement]).stream().pipeThrough(new CompressionStream('deflate'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
