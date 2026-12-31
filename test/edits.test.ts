import assert from 'node:assert/strict';
import { test } from 'node:test';
import SevenZip from '7z-wasm';
import { EditSession } from '../src/edit-session.ts';
import { type MapEdits, NO_EDITS } from '../src/edits.ts';
import { decodePng, encodePng, PngError } from '../src/format/png.ts';
import { distanceBetween, Frame, type Point } from '../src/frame.ts';
import { buildMap, planMap, reviewEdits } from '../src/generate.ts';
import { Grid } from '../src/grid.ts';
import { applyLayer, createEmptyLayer, createLayerFromImage, type Dab, type HeightLayer, resizeLayer } from '../src/height-layer.ts';
import { decodeProject, encodeProject, ProjectError } from '../src/project.ts';
import { DEFAULT_SETTINGS, LAYOUTS, type MapSettings } from '../src/settings.ts';
import { heightAt } from '../src/terrain/terrain.ts';

const SETTINGS: MapSettings = { ...DEFAULT_SETTINGS, width: 8, length: 8, playersPerTeam: 1 };
const FRAME = new Frame(SETTINGS);
const VERTICES = FRAME.squaresX + 1;

function includesPoint(points: readonly Point[], point: Point): boolean {
  return points.some((other) => distanceBetween(point, other) < 1);
}

/** A layer that decides the west half of the map and nothing else. */
function createWestLayer(height: number): HeightLayer {
  const layer = createEmptyLayer(VERTICES, VERTICES);
  for (let i = 0; i < layer.heights.length; i++) {
    if (i % VERTICES >= VERTICES / 2) continue;
    layer.heights[i] = height;
    layer.weights[i] = 1;
  }
  return layer;
}

test('own metal spots and vents stay put and usable in every layout, and other spots keep their distance', () => {
  // One-sided on purpose: nothing may assume that teams see the same map any more.
  const edits: MapEdits = { ...NO_EDITS, metalSpots: [{ u: 0.5, v: 0.375 }, { u: 0.625, v: 0.75 }], vents: [{ u: 0.4375, v: 0.625 }] };
  for (const layout of LAYOUTS) {
    for (const seed of ['a', 'b']) {
      const plan = planMap({ ...SETTINGS, layout, seed }, edits);
      const { metalSpots, vents } = plan.resources;
      const [first, second] = [{ x: 2048, z: 1536 }, { x: 2560, z: 3072 }];
      assert.ok(includesPoint(metalSpots, first) && includesPoint(metalSpots, second), `${layout}: a metal spot is gone`);
      assert.ok(includesPoint(vents, { x: 1792, z: 2560 }), `${layout}: the vent is gone`);
      assert.deepEqual(reviewEdits(plan).filter(({ message }) => /too steep|under water/.test(message)), [], layout);
      assert.ok(metalSpots.length > 2, `${layout}: nothing was generated around them`);
      metalSpots.forEach((spot, i) => metalSpots.slice(i + 1).forEach((other) =>
        assert.ok(distanceBetween(spot, other) >= 180, `${layout}: two spots share an extractor area`)));
      for (const { name, x, z } of plan.features.filter((feature) => feature.name !== 'geovent')) {
        assert.ok(metalSpots.every((spot) => distanceBetween(spot, { x, z }) > 100), `${layout}: ${name} blocks a metal spot`);
      }
    }
  }
});

test('turning generated resources off leaves only the own ones', () => {
  const { resources } = planMap(SETTINGS, { metalSpots: [{ u: 0.5, v: 0.5 }], vents: [], fillResources: false });
  assert.deepEqual(resources.metalSpots, [{ x: 2048, z: 2048 }]);
  assert.deepEqual(resources.vents, []);
});

test('own ground keeps its heights while the seed changes the rest', () => {
  const edits: MapEdits = { ...NO_EDITS, heights: createWestLayer(77) };
  const [first, second] = ['a', 'b'].map((seed) => planMap({ ...SETTINGS, seed }, edits).terrain);
  for (const terrain of [first, second]) {
    for (const x of [100, 1000, 1900]) assert.equal(heightAt(terrain, x, 2000), 77);
  }
  const isEast = (_: number, i: number): boolean => i % VERTICES > VERTICES / 2;
  assert.notDeepEqual(first.heights.data.filter(isEast), second.heights.data.filter(isEast));
});

test('start positions leave own water and own cliffs, and stay in their box', () => {
  const layer = createEmptyLayer(VERTICES, VERTICES);
  for (let i = 0; i < layer.heights.length; i++) {
    layer.heights[i] = Math.floor(i / VERTICES) < VERTICES * 0.6 ? -80 : 60;
    layer.weights[i] = 1;
  }
  const { terrain } = planMap(SETTINGS, { ...NO_EDITS, heights: layer });
  for (const start of terrain.starts) {
    assert.ok(heightAt(terrain, start.x, start.z) > 0, 'a start position is under water');
    assert.ok(start.team === 0 ? start.x <= 820 : start.x >= 3276, 'a start position left its box');
  }
});

test('a map with an unusable own metal spot is saved with a warning', async () => {
  const cliff = createEmptyLayer(VERTICES, VERTICES);
  for (let i = 0; i < cliff.heights.length; i++) {
    const column = i % VERTICES;
    const row = Math.floor(i / VERTICES);
    if (Math.abs(column - 256) > 24 || Math.abs(row - 256) > 24) continue;
    cliff.weights[i] = 1;
    cliff.heights[i] = column < 256 ? 60 : 200;
  }
  const plan = planMap(SETTINGS, { ...NO_EDITS, metalSpots: [{ u: 0.5, v: 0.5 }], heights: cliff });
  const { report } = await buildMap(plan, SevenZip);
  assert.deepEqual(report.problems, []);
  assert.ok(report.warnings.includes('metal spot at 2048, 2048 is too steep for an extractor'));
  assert.ok(reviewEdits(plan).some(({ message, at }) => /too steep/.test(message) && at?.x === 2048));
});

function createSession(): { session: EditSession; generated: Grid } {
  const session = new EditSession(FRAME);
  const generated = Grid.fill(VERTICES, VERTICES, (column, row) => 50 + column * 0.1 + Math.sin(row / 9) * 20);
  session.setGround(FRAME, generated);
  return { session, generated };
}

function createDab(change: Partial<Dab>): Dab {
  return { brush: 'raise', centre: { x: 1000, z: 1200 }, radius: 400, amount: 10, level: 0, ...change };
}

test('brushes show exactly the ground that the generator will build', () => {
  const { session, generated } = createSession();
  session.beginStroke();
  for (let i = 0; i < 30; i++) session.dab(createDab({ centre: { x: 1000 + i * 20, z: 1200 } }), true);
  for (let i = 0; i < 20; i++) session.dab(createDab({ brush: 'flatten', centre: { x: 1500, z: 1100 }, amount: 0.3, level: 90 }), true);
  for (let i = 0; i < 20; i++) session.dab(createDab({ brush: 'smooth', centre: { x: 1300, z: 1200 }, amount: 0.5 }), true);
  for (let i = 0; i < 5; i++) session.dab(createDab({ brush: 'restore', centre: { x: 800, z: 1200 }, radius: 200, amount: 0.5 }), true);
  session.endStroke();
  const { heights } = session.edits;
  assert.ok(heights && session.shown);
  const built = applyLayer(generated, heights);
  for (let i = 0; i < built.data.length; i++) assert.ok(Math.abs(built.data[i] - session.shown.data[i]) < 0.01);
  assert.ok(Math.abs(session.shown.sample(1500 / 8, 1100 / 8) - 90) < 2, 'flatten did not reach its level');
  // Half a turn around the centre lies the other team's copy.
  assert.ok(session.shown.sample((4096 - 1500) / 8, (4096 - 1100) / 8) > 80);
});

test('undo takes back strokes, markers and clearing one step at a time', () => {
  const { session, generated } = createSession();
  const stroke = (x: number): void => {
    session.beginStroke();
    session.dab(createDab({ centre: { x, z: 1200 } }), false);
    session.dab(createDab({ centre: { x: x + 90, z: 1200 } }), false);
    session.endStroke();
  };
  const read = (): number[] => [...(session.shown?.data ?? [])];
  stroke(1000);
  const afterFirst = read();
  stroke(1100);
  session.addMarker('metalSpots', { x: 1003, z: 1003 }, true);
  assert.deepEqual(session.locate('metalSpots'), [{ x: 1008, z: 1008 }, { x: 3088, z: 3088 }]);
  session.clear();
  assert.deepEqual(session.edits, NO_EDITS);
  session.undo();
  assert.equal(session.locate('metalSpots').length, 2);
  session.undo();
  assert.equal(session.locate('metalSpots').length, 0);
  session.undo();
  assert.deepEqual(read(), afterFirst);
  session.undo();
  assert.deepEqual(read(), [...generated.data]);
  assert.equal(session.canUndo, false);
});

test('moving or removing a marker takes the copies of the other teams along', () => {
  const { session } = createSession();
  session.addMarker('vents', { x: 1024, z: 512 }, true);
  session.moveMarker('vents', { x: 1024, z: 512 }, { x: 1200, z: 800 }, true);
  assert.deepEqual(session.locate('vents'), [{ x: 1200, z: 800 }, { x: 2896, z: 3296 }]);
  session.removeMarker('vents', { x: 2896, z: 3296 }, true);
  assert.deepEqual(session.locate('vents'), []);
  // Both copies would fall on the same place in the middle.
  session.addMarker('metalSpots', { x: 2048, z: 2048 }, true);
  assert.equal(session.locate('metalSpots').length, 1);
});

test('PNG height maps keep 16 bits and opacity', async () => {
  const values = Float32Array.from({ length: 35 }, (_, i) => (i * 1873) / 65535);
  const opacity = Float32Array.from({ length: 35 }, (_, i) => i / 34);
  const image = await decodePng(await encodePng({ width: 7, height: 5, values, opacity }));
  assert.deepEqual([image.width, image.height, image.bitDepth], [7, 5, 16]);
  assert.ok(image.values.every((value, i) => Math.abs(value - values[i]) < 1e-5));
  assert.ok(image.opacity?.every((value, i) => Math.abs(value - opacity[i]) < 1e-5));
  await assert.rejects(decodePng(new Uint8Array([1, 2, 3])), PngError);
  await assert.rejects(decodePng((await encodePng({ width: 7, height: 5, values })).subarray(0, 60)), PngError);
});

test('pictures map black and white to the chosen heights and leave transparent parts alone', () => {
  const image = {
    width: 2, height: 2, bitDepth: 16,
    values: Float32Array.of(0, 1, 0, 1), opacity: Float32Array.of(1, 1, 0, 0),
  };
  const layer = createLayerFromImage(image, 5, 5, -100, 300);
  assert.deepEqual([layer.heights[0], layer.heights[2], layer.heights[4]], [-100, 100, 300]);
  // The transparent black corner must not drag the visible white one down.
  assert.equal(Math.round(layer.heights[9]), 300);
  assert.deepEqual([layer.weights[0], layer.weights[10], layer.weights[24]], [1, 0.5, 0]);
});

test('own ground stretches with the map', () => {
  const layer = resizeLayer(createWestLayer(77), 1025, 513);
  assert.equal(layer.heights[300 * 1025 + 200], 77);
  assert.equal(layer.weights[300 * 1025 + 200], 1);
  assert.equal(layer.weights[300 * 1025 + 900], 0);
});

test('projects bring back settings, markers and ground', async () => {
  const edits: MapEdits = { metalSpots: [{ u: 0.25, v: 0.5 }], vents: [{ u: 0.1, v: 0.9 }], fillResources: false, heights: createWestLayer(-42) };
  const project = await decodeProject(await encodeProject({ settings: { ...SETTINGS, seed: 'kept' }, edits }));
  assert.equal(project.settings.seed, 'kept');
  assert.deepEqual([project.edits.metalSpots, project.edits.vents, project.edits.fillResources], [edits.metalSpots, edits.vents, false]);
  const { heights } = project.edits;
  assert.ok(heights);
  assert.ok(Math.abs(heights.heights[5] + 42) < 0.01);
  assert.deepEqual([heights.weights[5], heights.weights[VERTICES - 5]], [1, 0]);
});

test('files that are not projects are refused with a reason', async () => {
  const good = JSON.parse(await encodeProject({ settings: SETTINGS, edits: NO_EDITS })) as Record<string, unknown>;
  const refuse = (change: Record<string, unknown>, reason: RegExp): Promise<void> =>
    assert.rejects(decodeProject(JSON.stringify({ ...good, ...change })), reason);
  await assert.rejects(decodeProject('not json'), ProjectError);
  await refuse({ format: 'other' }, /not a project file/);
  await refuse({ version: 99 }, /different version/);
  await refuse({ settings: { width: '16' } }, /width is not a number/);
  await refuse({ settings: { width: 9 } }, /width must be an even number/);
  await refuse({ edits: { metalSpots: [{ u: 2, v: 0 }], vents: [] } }, /not on the map/);
  await refuse({ edits: { metalSpots: [], vents: [], heights: { lowest: 0, highest: 10, png: '!!' } } }, /heights are damaged/);
});
