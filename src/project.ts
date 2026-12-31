/** Project files hold the settings and the user's own edits, so that a map can be continued or rebuilt later. */

import { type MapEdits, type MapFraction, withoutEmptyLayer } from './edits.ts';
import { decodeBase64, encodeBase64 } from './format/base64.ts';
import { decodePng, encodePng } from './format/png.ts';
import { createLayerFromImage, type HeightLayer } from './height-layer.ts';
import { DEFAULT_SETTINGS, type MapSettings, validateSettings } from './settings.ts';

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
  const { metalSpots, vents, fillResources, heights } = withoutEmptyLayer(edits);
  return JSON.stringify({
    format: FORMAT_NAME, version: FORMAT_VERSION, settings,
    edits: { metalSpots, vents, fillResources, ...(heights && { heights: await storeHeights(heights) }) },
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

function readMarkers(value: unknown, name: string): MapFraction[] {
  if (!Array.isArray(value)) throw new ProjectError(`the project's ${name} are missing`);
  return value.map((entry: unknown) => {
    const { u, v } = requireFields(entry, name);
    if (typeof u !== 'number' || typeof v !== 'number' || !(u >= 0 && u <= 1 && v >= 0 && v <= 1)) {
      throw new ProjectError(`one of the project's ${name} is not on the map`);
    }
    return { u, v };
  });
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
