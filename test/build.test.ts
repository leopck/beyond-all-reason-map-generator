import assert from 'node:assert/strict';
import { test } from 'node:test';
import SevenZip from '7z-wasm';
import type { ArchiveFile } from '../src/format/sd7.ts';
import { buildMap, planMap } from '../src/generate.ts';
import { DEFAULT_SETTINGS, type MapSettings } from '../src/settings.ts';
import { inspectMap } from '../src/validate.ts';

const settings: MapSettings = {
  ...DEFAULT_SETTINGS, name: 'Test "Map"', width: 8, length: 8, playersPerTeam: 1, layout: 'lakes',
};
const plan = planMap(settings);
const built = await buildMap(plan, SevenZip);

async function unpack(archive: Uint8Array): Promise<ArchiveFile[]> {
  const { FS, callMain } = await SevenZip({ print: () => {} });
  FS.writeFile('/map.sd7', archive);
  callMain(['x', '/map.sd7', '-o/out']);
  const list = (folder: string): string[] => FS.readdir(folder).filter((name) => !name.startsWith('.'));
  return [
    { path: 'mapinfo.lua', data: FS.readFile('/out/mapinfo.lua') },
    ...list('/out/maps').map((name) => ({ path: `maps/${name}`, data: FS.readFile(`/out/maps/${name}`) })),
  ];
}

const files = await unpack(built.archive);

test('the archive holds every file that mapinfo.lua refers to', () => {
  const mapInfo = new TextDecoder().decode(files[0].data);
  const references = [...mapInfo.matchAll(/"(?:maps\/)?([^"\\]+\.(?:smf|smt|dds))"/g)].map((match) => match[1]);
  assert.equal(new Set(references).size, 9);
  for (const name of references) assert.ok(files.some(({ path }) => path === `maps/${name}`), `${name} is missing`);
  assert.match(mapInfo, /name = "Test \\"Map\\""/);
  assert.match(mapInfo, /startBoxes = "0 0 40 200;160 0 200 200"/);
});

test('the packed map passes inspection after unpacking', () => {
  const report = inspectMap(files, plan.terrain);
  assert.deepEqual(report.problems, []);
  assert.equal(report.metalSpotCount, plan.resources.metalSpots.length);
  assert.equal(report.landReachableSpotCount, report.metalSpotCount);
  assert.ok(Math.abs(report.metalPerSpot - 7.8) < 0.01);
});

/** Copies the unpacked files and lets a test damage the map file. */
function damageMap(change: (view: DataView, file: Uint8Array) => void): ArchiveFile[] {
  return files.map(({ path, data }) => {
    if (!path.endsWith('.smf')) return { path, data };
    const copy = new Uint8Array(data);
    change(new DataView(copy.buffer), copy);
    return { path, data: copy };
  });
}

test('inspection reports shared tiles, flooded starts and missing metal', () => {
  const inspect = (change: (view: DataView, file: Uint8Array) => void): string =>
    inspectMap(damageMap(change), plan.terrain).problems.join('\n');
  assert.match(inspect((view, file) => {
    const indexOffset = file.indexOf(0, view.getInt32(60, true) + 12) + 1;
    view.setInt32(indexOffset + 400, 7, true);
  }), /ground cell 100 does not show its own tile/);
  assert.match(inspect((view) => {
    view.setFloat32(44, view.getFloat32(44, true) - 400, true);
    view.setFloat32(48, view.getFloat32(48, true) - 400, true);
  }), /start position 1 is under water/);
  assert.match(inspect((view, file) => {
    const metalOffset = view.getInt32(68, true);
    file.fill(0, metalOffset, metalOffset + 256 * 256);
  }), /start position 1 has 0 metal spots nearby/);
});
