/** Project files hold the settings and the user's own edits, so that a map can be continued or rebuilt later. */

import { type MapEdits, type MapFraction, type OwnStart, type OwnStartBox, withoutEmptyLayer } from './edits.ts';
import { decodeBase64, encodeBase64 } from './format/base64.ts';
import { decodePng, encodePng } from './format/png.ts';
import { createLayerFromImage, type HeightLayer } from './height-layer.ts';
import { DEFAULT_SETTINGS, type MapSettings, MAX_PLAYERS_PER_TEAM, TEAM_COUNTS, validateSettings } from './settings.ts';

const FORMAT_NAME = 'bar-map-generator project';
const FORMAT_VERSION = 1;

export interface Project {
  readonly settings: MapSettings;
  readonly edits: MapEdits;
}

export class ProjectError extends Error {
  override readonly name = 'ProjectError';
}

interface StoredHeights {
  readonly lowest: number;
  readonly highest: number;
  /** 16-bit grayscale PNG in base64; its opacity is the weight of the layer. */
  readonly png: string;
}

export async function encodeProject({ settings, edits }: Project): Promise<string> {
  const { heights, ...others } = withoutEmptyLayer(edits);
  return JSON.stringify({
    format: FORMAT_NAME, version: FORMAT_VERSION, settings,
    edits: { ...others, ...(heights && { heights: await storeHeights(heights) }) },
  });
}

async function storeHeights({ width, height, heights, weights }: HeightLayer): Promise<StoredHeights> {
  const { lowest, highest } = findHeightRange(heights, weights);
  const values = heights.map((value, i) => (weights[i] > 0 ? (value - lowest) / (highest - lowest) : 0));
  return { lowest, highest, png: encodeBase64(await encodePng({ width, height, values, opacity: weights })) };
}

/** The range of the heights that count, in whole elmos and never empty. */
export function findHeightRange(heights: Float32Array, weights?: Float32Array): { lowest: number; highest: number } {
  let lowest = Infinity;
  let highest = -Infinity;
  heights.forEach((height, i) => {
    if (weights && weights[i] === 0) return;
    lowest = Math.min(lowest, height);
    highest = Math.max(highest, height);
  });
  if (lowest > highest) return { lowest: 0, highest: 1 };
  return { lowest: Math.floor(lowest), highest: Math.max(Math.ceil(highest), Math.floor(lowest) + 1) };
}

type Fields = Readonly<Record<string, unknown>>;

function requireFields(value: unknown, name: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ProjectError(`the project's ${name} are missing`);
  return value as Fields;
}

export async function decodeProject(text: string): Promise<Project> {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch (cause) {
    throw new ProjectError('this is not a project file', { cause });
  }
  const project = requireFields(content, 'contents');
  if (project.format !== FORMAT_NAME) throw new ProjectError('this is not a project file');
  if (project.version !== FORMAT_VERSION) throw new ProjectError('this project comes from a different version of the generator');
  const settings = readSettings(requireFields(project.settings, 'settings'));
  const edits = requireFields(project.edits, 'edits');
  return {
    settings,
    edits: {
      metalSpots: readMarkers(edits.metalSpots, 'metal spots'),
      vents: readMarkers(edits.vents, 'vents'),
      // Files from before these could be edited do not have them.
      starts: readStarts(edits.starts ?? []),
      startBoxes: readStartBoxes(edits.startBoxes ?? []),
      fillResources: edits.fillResources !== false,
      ...(edits.heights !== undefined && { heights: await readHeights(requireFields(edits.heights, 'heights')) }),
    },
  };
}

function readSettings(fields: Fields): MapSettings {
  const entries = Object.entries(DEFAULT_SETTINGS).map(([key, standard]) => {
    const value = fields[key] ?? standard;
    if (typeof value !== typeof standard) throw new ProjectError(`the project's ${key} is not a ${typeof standard}`);
    return [key, value];
  });
  const settings = Object.fromEntries(entries) as MapSettings;
  validateSettings(settings);
  return settings;
}

function requireList(value: unknown, name: string): Fields[] {
  if (!Array.isArray(value)) throw new ProjectError(`the project's ${name} are missing`);
  return value.map((entry: unknown) => requireFields(entry, name));
}

function isFraction(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function readMarker({ u, v }: Fields, name: string): MapFraction {
  if (!isFraction(u) || !isFraction(v)) throw new ProjectError(`one of the project's ${name} is not on the map`);
  return { u, v };
}

function readMarkers(value: unknown, name: string): MapFraction[] {
  return requireList(value, name).map((entry) => readMarker(entry, name));
}

/** A whole number from 0 up to but not including the limit. */
function readIndex(value: unknown, limit: number, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= limit) {
    throw new ProjectError(`one of the project's ${name} belongs to nobody`);
  }
  return value;
}

function requireDistinct(keys: readonly string[], name: string): void {
  if (new Set(keys).size < keys.length) throw new ProjectError(`two of the project's ${name} belong to the same player or team`);
}

const TEAM_LIMIT = Math.max(...TEAM_COUNTS);

function readStarts(value: unknown): OwnStart[] {
  const name = 'start positions';
  const starts = requireList(value, name).map((entry) => ({
    team: readIndex(entry.team, TEAM_LIMIT, name), player: readIndex(entry.player, MAX_PLAYERS_PER_TEAM, name), ...readMarker(entry, name),
  }));
  requireDistinct(starts.map(({ team, player }) => `${team}/${player}`), name);
  return starts;
}

function readStartBoxes(value: unknown): OwnStartBox[] {
  const name = 'start boxes';
  const boxes = requireList(value, name).map((entry) => {
    const { left, top, right, bottom } = entry;
    if (!isFraction(left) || !isFraction(top) || !isFraction(right) || !isFraction(bottom) || left >= right || top >= bottom) {
      throw new ProjectError(`one of the project's ${name} is not on the map`);
    }
    return { team: readIndex(entry.team, TEAM_LIMIT, name), left, top, right, bottom };
  });
  requireDistinct(boxes.map(({ team }) => String(team)), name);
  return boxes;
}

async function readHeights({ lowest, highest, png }: Fields): Promise<HeightLayer> {
  if (typeof lowest !== 'number' || typeof highest !== 'number' || !(highest > lowest) || typeof png !== 'string') {
    throw new ProjectError("the project's heights are damaged");
  }
  try {
    const image = await decodePng(decodeBase64(png));
    return createLayerFromImage(image, image.width, image.height, lowest, highest);
  } catch (cause) {
    throw new ProjectError("the project's heights are damaged", { cause });
  }
}
