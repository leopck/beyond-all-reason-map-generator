import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import SevenZip from '7z-wasm';
import { encodeStartBoxOption } from './format/startboxes.ts';
import { buildMap, planMap } from './generate.ts';
import {
  BIOMES, DEFAULT_SETTINGS, InvalidSettingsError, LAYOUTS, type MapSettings, SYMMETRIES,
} from './settings.ts';

const USAGE = `Usage: npm run generate -- [options]

  --out <folder>   where to write the .sd7 (default: current folder)
  --<setting> <value>, for any of:
${Object.entries(DEFAULT_SETTINGS).map(([key, value]) => `    --${key} (default: ${value})`).join('\n')}

  layout: ${LAYOUTS.join(', ')}
  biome: ${BIOMES.join(', ')}
  symmetry: ${SYMMETRIES.join(', ')}`;

const settingKeys = Object.keys(DEFAULT_SETTINGS) as (keyof MapSettings)[];

/** Converts option strings to the type of each default; validateSettings checks the values later. */
function parseSettings(values: Record<string, string | boolean | undefined>): MapSettings {
  const entries = settingKeys.map((key) => {
    const text = values[key];
    if (text === undefined) return [key, DEFAULT_SETTINGS[key]];
    if (typeof DEFAULT_SETTINGS[key] !== 'number') return [key, text];
    const number = Number(text);
    if (text === '' || !Number.isFinite(number)) throw new InvalidSettingsError(`${key} must be a number, got "${text}"`);
    return [key, number];
  });
  return Object.fromEntries(entries) as MapSettings;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(settingKeys.map((key) => [key, { type: 'string' as const }])),
      out: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const settings = parseSettings(values);
  const folder = typeof values.out === 'string' ? values.out : '.';
  const plan = planMap(settings);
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
    startBoxes: await encodeStartBoxOption(plan.terrain.frame, settings.playersPerTeam),
  }, null, 2));
}

try {
  await main();
} catch (error) {
  if (!(error instanceof Error)) throw error;
  console.error(`${error.name}: ${error.message}`);
  process.exitCode = 1;
}
