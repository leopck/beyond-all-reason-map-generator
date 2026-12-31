import type { Frame } from '../frame.ts';
import { computeStartBoxes } from '../terrain/starts.ts';

/** Start boxes use a 0 to 200 scale along both axes, as in BAR's maps-metadata repository. */
const BOX_SCALE = 200;

/** One entry of maps-metadata's startboxesSet; two points span a rectangle. */
export interface StartBoxArrangement {
  readonly startboxes: { readonly poly: { readonly x: number; readonly y: number }[] }[];
  readonly maxPlayersPerStartbox: number;
}

function createStartBoxArrangement(frame: Frame, playersPerTeam: number): StartBoxArrangement {
  const toX = (elmos: number): number => Math.round((elmos / frame.widthElmos) * BOX_SCALE);
  const toY = (elmos: number): number => Math.round((elmos / frame.lengthElmos) * BOX_SCALE);
  return {
    startboxes: computeStartBoxes(frame).map(({ left, top, right, bottom }) => ({
      poly: [{ x: toX(left), y: toY(top) }, { x: toX(right), y: toY(bottom) }],
    })),
    maxPlayersPerStartbox: playersPerTeam,
  };
}

/**
 * Value for BAR's mapmetadata_startboxes_set game option: base64url(zlib(json)), keyed by team count.
 * A map archive cannot carry start boxes itself; the lobby has to send them.
 */
export async function encodeStartBoxOption(frame: Frame, playersPerTeam: number): Promise<string> {
  const set = { [frame.teamCount]: createStartBoxArrangement(frame, playersPerTeam) };
  const stream = new Blob([JSON.stringify(set)]).stream().pipeThrough(new CompressionStream('deflate'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
