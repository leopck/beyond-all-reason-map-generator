import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { encodeStartBoxOption, type StartBoxArrangement } from '../src/format/startboxes.ts';
import { distanceBetween, ELMOS_PER_SQUARE, Frame } from '../src/frame.ts';
import { Grid, signedDistance } from '../src/grid.ts';
import { BASE_SPOT_COUNT, BASE_SPOT_REACH, placeResources } from '../src/placement/resources.ts';
import { DEFAULT_SETTINGS, InvalidSettingsError, LAYOUTS, type MapSettings, validateSettings } from '../src/settings.ts';
import { TankRegions } from '../src/terrain/passability.ts';
import { computeStartBoxes } from '../src/terrain/start-boxes.ts';
import { createTerrain, heightAt } from '../src/terrain/terrain.ts';

const SHAPES: readonly Partial<MapSettings>[] = [
  { width: 8, length: 8, playersPerTeam: 1 },
  { width: 12, length: 8, playersPerTeam: 2, symmetry: 'mirror' },
  { width: 8, length: 12, playersPerTeam: 3 },
  { width: 10, length: 10, teams: 4, playersPerTeam: 1 },
  { width: 12, length: 10, teams: 4, playersPerTeam: 2, symmetry: 'mirror' },
];

for (const layout of LAYOUTS) {
  test(`${layout}: every team gets the same usable terrain and reachable metal`, () => {
    SHAPES.forEach((shape, i) => {
      const settings: MapSettings = { ...DEFAULT_SETTINGS, ...shape, layout, seed: `test-${i}` };
      const terrain = createTerrain(settings);
      const { frame, starts, tankRegions } = terrain;
      const { metalSpots } = placeResources(terrain, settings);

      const home = new Set(starts.map((start) => tankRegions.regionAt(start.x, start.z)));
      assert.ok(!home.has(0), 'a start position is unusable for vehicles');
      if (terrain.layout.isLandConnected) {
        assert.equal(home.size, 1, 'start positions are not connected by land');
        for (const spot of metalSpots) assert.ok(home.has(tankRegions.regionAt(spot.x, spot.z)), 'a metal spot is cut off');
      }
      for (const start of starts) {
        const near = metalSpots.filter((spot) => distanceBetween(spot, start) <= BASE_SPOT_REACH);
        assert.ok(near.length >= BASE_SPOT_COUNT);
        const box = computeStartBoxes(frame)[start.team];
        assert.ok(start.x > box.left && start.x < box.right && start.z > box.top && start.z < box.bottom, 'a start is outside its box');
      }
      for (const spot of metalSpots.slice(0, 20)) {
        const heights = frame.orbit(spot).map((image) => heightAt(terrain, image.x, image.z));
        assert.ok(Math.max(...heights) - Math.min(...heights) < 0.01, 'teams see different heights');
        for (const image of frame.orbit(spot)) {
          assert.ok(metalSpots.some((other) => distanceBetween(other, image) < 1), 'teams see different metal');
        }
      }
    });
  });
}

test('the same settings give the same terrain and another seed gives a different one', () => {
  const settings: MapSettings = { ...DEFAULT_SETTINGS, width: 8, length: 8, playersPerTeam: 1 };
  const first = createTerrain(settings).heights.data;
  assert.deepEqual(createTerrain(settings).heights.data, first);
  assert.notDeepEqual(createTerrain({ ...settings, seed: 'other' }).heights.data, first);
});

test('tanks climb 40 degrees but not 42, as the engine computes it from maxslope 27', () => {
  const createSlope = (degrees: number): Grid => {
    const rise = Math.tan((degrees * Math.PI) / 180) * ELMOS_PER_SQUARE;
    return Grid.fill(65, 65, (column) => 10 + column * rise);
  };
  assert.notEqual(new TankRegions(createSlope(40)).regionAt(256, 256), 0);
  assert.equal(new TankRegions(createSlope(42)).regionAt(256, 256), 0);
});

test('signed distance is exact for a straight edge', () => {
  const data = Uint8Array.from({ length: 100 }, (_, i) => (i % 10 >= 4 ? 1 : 0));
  const distance = signedDistance({ width: 10, height: 10, data });
  assert.deepEqual([...distance.data.slice(50, 60)], [-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5, 4.5, 5.5]);
});

test('default boxes match the 20 % strips the game falls back to', () => {
  assert.deepEqual(computeStartBoxes(new Frame({ width: 10, length: 10, teams: 2, symmetry: 'rotate' })), [
    { left: 0, top: 0, right: 1024, bottom: 5120 },
    { left: 4096, top: 0, right: 5120, bottom: 5120 },
  ]);
  const [north] = computeStartBoxes(new Frame({ width: 10, length: 12, teams: 2, symmetry: 'mirror' }));
  assert.deepEqual([north.right, Math.round(north.bottom)], [5120, 1229]);
});

test('the start box option decodes to one box per team on the 0 to 200 scale', async () => {
  const frame = new Frame({ width: 10, length: 10, teams: 4, symmetry: 'rotate' });
  const option = await encodeStartBoxOption(frame, computeStartBoxes(frame), 2);
  assert.match(option, /^[A-Za-z0-9_-]+$/);
  const { startboxes } = JSON.parse(inflateSync(Buffer.from(option, 'base64url')).toString()) as StartBoxArrangement;
  assert.equal(startboxes.length, 4);
  assert.deepEqual(startboxes[2].poly, [{ x: 148, y: 148 }, { x: 200, y: 200 }]);
});

test('settings that cannot produce a map are rejected with a reason', () => {
  const reject = (change: Partial<MapSettings>, reason: RegExp): void => {
    assert.throws(() => validateSettings({ ...DEFAULT_SETTINGS, ...change }), (error) =>
      error instanceof InvalidSettingsError && reason.test(error.message));
  };
  reject({ width: 9 }, /width must be an even number/);
  reject({ length: 34 }, /from 8 to 32/);
  reject({ teams: 4, width: 12, length: 16, symmetry: 'rotate' }, /square map/);
  reject({ playersPerTeam: 0 }, /playersPerTeam/);
  reject({ minWind: 20, maxWind: 10 }, /wind range/);
  reject({ relief: Number.NaN }, /relief must be 0 to 1/);
  reject({ name: '  ' }, /name/);
});
