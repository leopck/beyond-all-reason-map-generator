import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import SevenZip from '7z-wasm';
import { type MapEdits, NO_EDITS } from './edits.ts';
import { decodePng } from './format/png.ts';
import { encodeStartBoxOption } from './format/startboxes.ts';
import { buildMap, planMap } from './generate.ts';
import { createLayerFromImage, type HeightLayer } from './height-layer.ts';
import { decodeProject, type Project } from './project.ts';
import {
  BIOMES, DEFAULT_HEIGHT_RANGE, DEFAULT_SETTINGS, InvalidSettingsError, LAYOUTS, type MapSettings, SYMMETRIES,
} from './settings.ts';

const USAGE = `Usage: npm run generate -- [options]

  --out <folder>       where to write the .sd7 (default: current folder)
  --project <file>     start from a project saved on the website; other options override it
  --heightMap <file>   use a grayscale PNG as the terrain; transparent parts are generated
  --lowest <elmos>     height of black in the height map (default: ${DEFAULT_HEIGHT_RANGE.lowest}); water covers
                       everything below 0. Write negative numbers as --lowest=-80
  --highest <elmos>    height of white in the height map (default: ${DEFAULT_HEIGHT_RANGE.highest})
  --<setting> <value>, for any of:
${Object.entries(DEFAULT_SETTINGS).map(([key, value]) => `    --${key} (default: ${value})`).join('\n')}

  layout: ${LAYOUTS.join(', ')}
  biome: ${BIOMES.join(', ')}
  symmetry: ${SYMMETRIES.join(', ')}`;

type OptionValues = Readonly<Record<string, string | boolean | undefined>>;

const settingKeys = Object.keys(DEFAULT_SETTINGS) as (keyof MapSettings)[];

function parseNumber(name: string, text: string | boolean): number {
  const number = Number(text);
  if (text === '' || !Number.isFinite(number)) throw new InvalidSettingsError(`${name} must be a number, got "${text}"`);
  return number;
}

/** Converts option strings to the type of each default; validateSettings checks the values later. */
function parseSettings(values: OptionValues, defaults: MapSettings): MapSettings {
  const entries = settingKeys.map((key) => {
    const text = values[key];
    if (text === undefined) return [key, defaults[key]];
    return [key, typeof DEFAULT_SETTINGS[key] === 'number' ? parseNumber(key, text) : text];
  });
  return Object.fromEntries(entries) as MapSettings;
}

async function loadHeightMap(path: string, values: OptionValues): Promise<HeightLayer> {
  const lowest = parseNumber('lowest', values.lowest ?? String(DEFAULT_HEIGHT_RANGE.lowest));
  const highest = parseNumber('highest', values.highest ?? String(DEFAULT_HEIGHT_RANGE.highest));
  if (highest <= lowest) throw new InvalidSettingsError('highest must be greater than lowest');
  const image = await decodePng(await readFile(path));
  return createLayerFromImage(image, image.width, image.height, lowest, highest);
}

async function loadProject(values: OptionValues): Promise<Project> {
  const base: Project = typeof values.project === 'string'
    ? await decodeProject(await readFile(values.project, 'utf8'))
    : { settings: DEFAULT_SETTINGS, edits: NO_EDITS };
  const edits: MapEdits = typeof values.heightMap === 'string'
    ? { ...base.edits, heights: await loadHeightMap(values.heightMap, values) }
    : base.edits;
  return { settings: parseSettings(values, base.settings), edits };
}

async function main(): Promise<void> {
  const text = { type: 'string' } as const;
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(settingKeys.map((key) => [key, text])),
      out: text, project: text, heightMap: text, lowest: text, highest: text,
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const { settings, edits } = await loadProject(values);
  const folder = typeof values.out === 'string' ? values.out : '.';
  const plan = planMap(settings, edits);
  let lastStage = '';
  const map = await buildMap(plan, SevenZip, (stage) => {
    if (stage !== lastStage) console.error(stage);
    lastStage = stage;
  });
  await mkdir(folder, { recursive: true });
  const path = join(folder, map.fileName);
  await writeFile(path, map.archive);
  console.log(JSON.stringify({
    path,
    mapName: map.mapName,
    ...map.report,
    startBoxes: await encodeStartBoxOption(plan.terrain.frame, plan.terrain.startBoxes, settings.playersPerTeam),
  }, null, 2));
}

try {
  await main();
} catch (error) {
  if (!(error instanceof Error)) throw error;
  console.error(`${error.name}: ${error.message}`);
  process.exitCode = 1;
}
