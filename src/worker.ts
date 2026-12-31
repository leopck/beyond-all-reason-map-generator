/** Plans, previews and builds maps off the main thread. */

import SevenZip from '7z-wasm';
import sevenZipWasmUrl from '7z-wasm/7zz.wasm?url';
import type { MapEdits } from './edits.ts';
import { encodeStartBoxOption } from './format/startboxes.ts';
import type { Point } from './frame.ts';
import { buildMap, identifyMap, type MapIdentity, type MapPlan, planMap, reviewEdits } from './generate.ts';
import type { MapSettings } from './settings.ts';
import { overviewSize, renderOverview } from './surface/textures.ts';
import type { StartPosition } from './terrain/starts.ts';
import type { Finding, MapReport } from './validate.ts';

const PREVIEW_PIXELS = 1024;

export type WorkerRequest = 
  | { readonly type: 'plan'; readonly settings: MapSettings; readonly edits: MapEdits }
  | { readonly type: 'build' };

export interface MapPreview extends Pick<MapIdentity, 'mapName' | 'baseName'> {
  readonly width: number;
  readonly height: number;
  /** Row-major RGBA. */
  readonly pixels: Uint8ClampedArray<ArrayBuffer>;
  readonly widthElmos: number;
  readonly lengthElmos: number;
  readonly starts: readonly StartPosition[];
  readonly startBoxOption: string;
  /** Only what the generator placed; the page knows the user's own spots and vents. */
  readonly metalSpots: readonly Point[];
  readonly vents: readonly Point[];
  readonly features: readonly Point[];
  /** Height per heightmap vertex without the user's height layer. */
  readonly generatedHeights: Float32Array<ArrayBuffer>;
  readonly findings: readonly Finding[];
  readonly milliseconds: number;
}

export type WorkerResponse =
  | { readonly type: 'planned'; readonly preview: MapPreview }
  | { readonly type: 'progress'; readonly stage: string; readonly fraction: number }
  | { readonly type: 'built'; readonly fileName: string; readonly archive: Uint8Array<ArrayBuffer>; readonly report: MapReport }
  | { readonly type: 'failed'; readonly message: string };

let plan: MapPlan | undefined;

function respond(response: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(response, { transfer });
}

async function createPreview(settings: MapSettings, edits: MapEdits): Promise<MapPreview> {
  const started = performance.now();
  plan = undefined;
  plan = planMap(settings, edits);
  const { terrain, resources, features, painter } = plan;
  const { width, height } = overviewSize(settings.width, settings.length, PREVIEW_PIXELS);
  const { data } = renderOverview(painter, width, height);
  const { mapName, baseName } = identifyMap(plan);
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++) pixels.set(data.subarray(i * 3, i * 3 + 3), i * 4);
  return {
    mapName, baseName, width, height, pixels,
    widthElmos: terrain.frame.widthElmos,
    lengthElmos: terrain.frame.lengthElmos,
    starts: terrain.starts,
    startBoxOption: await encodeStartBoxOption(terrain.frame, terrain.startBoxes, settings.playersPerTeam),
    metalSpots: resources.metalSpots.slice(resources.ownMetalSpots.length),
    vents: resources.vents.slice(resources.ownVents.length),
    features: features.slice(resources.vents.length).map(({ x, z }) => ({ x, z })),
    generatedHeights: new Float32Array(terrain.generatedHeights.data),
    findings: reviewEdits(plan),
    milliseconds: performance.now() - started,
  };
}

async function handle(request: WorkerRequest): Promise<void> {
  if (request.type === 'plan') {
    const preview = await createPreview(request.settings, request.edits);
    respond({ type: 'planned', preview }, [preview.pixels.buffer, preview.generatedHeights.buffer]);
    return;
  }
  if (!plan) throw new Error('there is no map to build yet');
  const map = await buildMap(
    plan,
    (options) => SevenZip({ ...options, locateFile: () => sevenZipWasmUrl }),
    (stage, fraction) => respond({ type: 'progress', stage, fraction }),
  );
  const archive = new Uint8Array(map.archive);
  respond({ type: 'built', fileName: map.fileName, archive, report: map.report }, [archive.buffer]);
}

self.onmessage = ({ data }: MessageEvent<WorkerRequest>): void => {
  handle(data).catch((error: unknown) => {
    respond({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  });
};
