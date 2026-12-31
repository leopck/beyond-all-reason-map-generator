import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import SevenZip from '7z-wasm';
import { dragBox, drawBox, findBoxGrip } from '../src/box-editing.ts';
import { EditSession } from '../src/edit-session.ts';
import { type MapEdits, NO_EDITS } from '../src/edits.ts';
import { decodePng, encodePng, PngError } from '../src/format/png.ts';
import { encodeStartBoxOption, type StartBoxArrangement } from '../src/format/startboxes.ts';
import { distanceBetween, Frame, type Point } from '../src/frame.ts';
import { buildMap, planMap, reviewEdits } from '../src/generate.ts';
import { Grid } from '../src/grid.ts';
import { applyLayer, createEmptyLayer, createLayerFromImage, type Dab, type HeightLayer, resizeLayer } from '../src/height-layer.ts';
import { decodeProject, encodeProject, ProjectError } from '../src/project.ts';
import { DEFAULT_SETTINGS, LAYOUTS, type MapSettings } from '../src/settings.ts';
import { computeStartBoxes, isInBox, type StartBox } from '../src/terrain/start-boxes.ts';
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
  const { resources } = planMap(SETTINGS, { ...NO_EDITS, metalSpots: [{ u: 0.5, v: 0.5 }], fillResources: false });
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
  const edits: MapEdits = {
    metalSpots: [{ u: 0.25, v: 0.5 }], vents: [{ u: 0.1, v: 0.9 }], fillResources: false, heights: createWestLayer(-42),
    starts: [{ team: 1, player: 0, u: 0.75, v: 0.25 }], startBoxes: [{ team: 0, left: 0.1, top: 0.2, right: 0.4, bottom: 0.5 }],
  };
  const project = await decodeProject(await encodeProject({ settings: { ...SETTINGS, seed: 'kept' }, edits }));
  assert.equal(project.settings.seed, 'kept');
  assert.deepEqual([project.edits.metalSpots, project.edits.vents, project.edits.fillResources], [edits.metalSpots, edits.vents, false]);
  assert.deepEqual([project.edits.starts, project.edits.startBoxes], [edits.starts, edits.startBoxes]);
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
  const markers = { metalSpots: [], vents: [] };
  await refuse({ edits: { ...markers, starts: [{ team: 4, player: 0, u: 0, v: 0 }] } }, /belongs to nobody/);
  await refuse({ edits: { ...markers, starts: [{ team: 0, player: 0, u: 0, v: 0 }, { team: 0, player: 0, u: 1, v: 0 }] } }, /same player/);
  await refuse({ edits: { ...markers, startBoxes: [{ team: 0, left: 0.5, top: 0, right: 0.5, bottom: 1 }] } }, /start boxes is not on the map/);
  // Projects saved before bases could be edited.
  assert.deepEqual((await decodeProject(JSON.stringify({ ...good, edits: markers }))).edits, NO_EDITS);
  await refuse({ edits: { metalSpots: [], vents: [], heights: { lowest: 0, highest: 10, png: '!!' } } }, /heights are damaged/);
});

test('own start positions stay put with usable ground and metal in every layout, one-sided or not', () => {
  for (const layout of LAYOUTS) {
    for (const isMirrored of [true, false]) {
      const settings: MapSettings = { ...SETTINGS, layout, playersPerTeam: 2, seed: 'own-starts' };
      const session = new EditSession(FRAME);
      session.setStart({ team: 0, player: 1 }, { x: 1600, z: 1500 }, isMirrored);
      const plan = planMap(settings, session.edits);
      const { starts } = plan.terrain;
      assert.equal(starts.length, 4);
      assert.deepEqual(starts.filter(({ isOwn }) => isOwn).map(({ team, player }) => [team, player]), isMirrored ? [[0, 1], [1, 1]] : [[0, 1]]);
      assert.deepEqual([starts[1].x, starts[1].z], [1600, 1504]);
      const faults = reviewEdits(plan).filter(({ message }) => !/outside its start box/.test(message));
      assert.deepEqual(faults, [], `${layout}, ${isMirrored ? 'mirrored' : 'one-sided'}`);
    }
  }
});

test('a start position on a plateau stays up there and tanks can drive down', () => {
  const settings: MapSettings = { ...SETTINGS, width: 16, length: 16, layout: 'canyons' };
  const frame = new Frame(settings);
  const { terrain: before } = planMap(settings);
  const isHigh = (point: Point): boolean => heightAt(before, point.x, point.z) > before.layout.ground + 120;
  const summit = Array.from({ length: 900 }, (_, i) => ({ x: 2400 + (i % 30) * 80, z: 1200 + Math.floor(i / 30) * 80 })).find((point) =>
    [0, 1, 2, 3, 4, 5, 6, 7].every((turn) => isHigh({ x: point.x + Math.cos(turn) * 500, z: point.z + Math.sin(turn) * 500 })));
  assert.ok(summit, 'this seed has no large plateau');
  const session = new EditSession(frame);
  session.setStart({ team: 0, player: 0 }, summit, true);
  const { terrain } = planMap(settings, session.edits);
  const home = terrain.starts.map(({ x, z }) => terrain.tankRegions.regionAt(x, z));
  assert.ok(heightAt(terrain, summit.x, summit.z) > terrain.layout.ground + 100, 'the plateau is gone');
  assert.ok(home[0] !== 0 && home[0] === home[1], 'the bases are not connected');
});

test('generated start positions follow own boxes and keep away from own positions', () => {
  const settings: MapSettings = { ...SETTINGS, width: 12, length: 12, playersPerTeam: 4 };
  const frame = new Frame(settings);
  const session = new EditSession(frame);
  session.setStartBox(1, { left: 3072, top: 3072, right: 5120, bottom: 5530 }, true);
  const [first, second] = session.startBoxes;
  assert.deepEqual([first.left, first.right], [1024, 3072]);
  const planned = planMap(settings, session.edits).terrain.starts;
  for (const start of planned) assert.ok(isInBox(start.team === 0 ? first : second, start), 'a start position is outside its box');
  // On top of where the generator would put another player.
  session.setStart({ team: 1, player: 0 }, planned[5], true);
  const { starts } = planMap(settings, session.edits).terrain;
  starts.forEach((start, i) => starts.slice(i + 1).forEach((other) => assert.ok(distanceBetween(start, other) >= 390, 'two bases are on top of each other')));
});

test('bases crowded around the centre do not get metal spots on top of each other', () => {
  const settings: MapSettings = { ...SETTINGS, width: 12, length: 12, playersPerTeam: 3 };
  const session = new EditSession(new Frame(settings));
  session.setStartBox(0, { left: 1536, top: 1536, right: 4608, bottom: 4608 }, true);
  for (const seed of ['a', 'b', 'c', 'd']) {
    const plan = planMap({ ...settings, seed }, session.edits);
    assert.deepEqual(reviewEdits(plan).filter(({ message, isOwn }) => !isOwn || /extractor area/.test(message)), [], seed);
  }
});

test('own bases that cannot work are reported with their place and do not stop the map', async () => {
  const session = new EditSession(FRAME);
  session.setStart({ team: 0, player: 0 }, { x: 2000, z: 2000 }, true);
  session.setStartBox(0, { left: 0, top: 0, right: 2458, bottom: 1024 }, false);
  session.setStartBox(1, { left: 1639, top: 0, right: 4096, bottom: 1024 }, false);
  const plan = planMap(SETTINGS, session.edits);
  const messages = reviewEdits(plan).map(({ message }) => message);
  for (const expected of [
    'team 1 has start positions outside its start box', 'start positions 1 and 2 are too close together', 'the start boxes of teams 1 and 2 overlap',
  ]) assert.ok(messages.includes(expected), `missing: ${expected}`);
  assert.ok(reviewEdits(plan).every(({ isOwn, at }) => isOwn && at));
  const { report } = await buildMap(plan, SevenZip);
  assert.deepEqual(report.problems, []);
  assert.ok(report.warnings.includes('the start boxes of teams 1 and 2 overlap'));
});

test('the start box command carries own boxes exactly as drawn', async () => {
  const session = new EditSession(FRAME);
  session.setStartBox(0, drawBox(FRAME, { x: 410, z: 205 }, { x: 1433, z: 1024 }), true);
  const { terrain } = planMap(SETTINGS, session.edits);
  const option = await encodeStartBoxOption(terrain.frame, terrain.startBoxes, 1);
  const { startboxes } = JSON.parse(inflateSync(Buffer.from(option, 'base64url')).toString()) as StartBoxArrangement;
  assert.deepEqual(startboxes.map(({ poly }) => poly), [[{ x: 20, y: 10 }, { x: 70, y: 50 }], [{ x: 130, y: 150 }, { x: 180, y: 190 }]]);
});

test('positions and boxes belong to the same team whichever side they are edited from', () => {
  for (const symmetry of ['rotate', 'mirror'] as const) {
    const frame = new Frame({ width: 8, length: 8, teams: 4, symmetry });
    const session = new EditSession(frame);
    session.setStart({ team: 0, player: 0 }, { x: 640, z: 960 }, true);
    session.setStartBox(0, { left: 0, top: 512, right: 1024, bottom: 2048 }, true);
    const [starts, boxes] = [session.locateStarts(), session.startBoxes];
    for (const team of [1, 2, 3]) {
      session.setStart(starts[team], starts[team], true);
      session.setStartBox(team, boxes[team], true);
      const byTeam = session.locateStarts().sort((a, b) => a.team - b.team);
      assert.deepEqual(byTeam, starts, `${symmetry}: team ${team} moved the others`);
      session.startBoxes.forEach((box, i) => assert.ok(Math.abs(box.left - boxes[i].left) + Math.abs(box.bottom - boxes[i].bottom) < 0.01));
    }
  }
});

test('releasing and undoing give starts and boxes back to the generator', () => {
  const { session } = createSession();
  session.setStart({ team: 0, player: 0 }, { x: 1000, z: 1000 }, true);
  session.setStartBox(1, { left: 2048, top: 2048, right: 4096, bottom: 4096 }, false);
  assert.deepEqual([session.hasOwnBox(0), session.hasOwnBox(1)], [false, true]);
  session.releaseStart({ team: 1, player: 0 }, false);
  assert.deepEqual(session.locateStarts().map(({ team }) => team), [0]);
  session.releaseStartBox(1, true);
  assert.deepEqual(session.startBoxes, computeStartBoxes(FRAME));
  session.undo();
  assert.equal(session.hasOwnBox(1), true);
  session.undo();
  session.undo();
  assert.equal(session.locateStarts().length, 2);
  session.undo();
  assert.deepEqual(session.edits, NO_EDITS);
});

test('players and teams that the map does not have are ignored until they come back', () => {
  const edits: MapEdits = {
    ...NO_EDITS, starts: [{ team: 0, player: 3, u: 0.3, v: 0.3 }, { team: 2, player: 0, u: 0.3, v: 0.7 }],
    startBoxes: [{ team: 3, left: 0, top: 0, right: 0.5, bottom: 0.5 }],
  };
  assert.deepEqual(planMap(SETTINGS, edits).terrain.starts, planMap(SETTINGS).terrain.starts);
  assert.equal(planMap({ ...SETTINGS, playersPerTeam: 4 }, edits).terrain.starts.filter(({ isOwn }) => isOwn).length, 1);
});

test('boxes are dragged by sides, corners and the middle within the map', () => {
  const box: StartBox = { left: 1024, top: 1024, right: 2048, bottom: 3072 };
  const drag = (from: Point, to: Point): number[] => {
    const grip = findBoxGrip([box], from, 40);
    assert.ok(grip);
    return Object.values(dragBox(FRAME, box, grip, from, to)).map(Math.round);
  };
  assert.deepEqual(drag({ x: 1500, z: 2000 }, { x: 1500 + 1024, z: 2000 - 512 }), [2048, 512, 3072, 2560]);
  assert.deepEqual(drag({ x: 1500, z: 2000 }, { x: 9000, z: 2000 }), [3072, 1024, 4096, 3072]);
  assert.deepEqual(drag({ x: 2050, z: 2000 }, { x: 2562, z: 9000 }), [1024, 1024, 2560, 3072]);
  assert.deepEqual(drag({ x: 1020, z: 1020 }, { x: 508, z: 508 }), [512, 512, 2048, 3072]);
  // Too small and past the other side: the box keeps its shortest side.
  assert.deepEqual(drag({ x: 1020, z: 2000 }, { x: 4000, z: 2000 }), [1638, 1024, 2048, 3072]);
  assert.equal(findBoxGrip([box], { x: 3000, z: 3000 }, 40), undefined);
  assert.equal(findBoxGrip([{ left: 0, top: 0, right: 4096, bottom: 4096 }, box], { x: 1500, z: 2000 }, 40)?.team, 1);
  for (const [from, to] of [[{ x: 4090, z: 4090 }, { x: 4096, z: 4096 }], [{ x: 5, z: 5 }, { x: 0, z: 0 }], [{ x: 900, z: 900 }, { x: 200, z: 4000 }]]) {
    const drawn = drawBox(FRAME, from, to);
    assert.ok(drawn.left >= 0 && drawn.top >= 0 && drawn.right <= 4096.01 && drawn.bottom <= 4096.01, 'the box leaves the map');
    assert.ok(drawn.right - drawn.left >= 399 && drawn.bottom - drawn.top >= 399, 'the box is too small');
  }
});
