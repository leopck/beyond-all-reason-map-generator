import type { MapFileNames } from './format/mapinfo.ts';
import { createMapInfo } from './format/mapinfo.ts';
import { type ArchiveFile, packArchive, type SevenZipFactory } from './format/sd7.ts';
import { encodeDds } from './format/dds.ts';
import {
  createTileFile, encodeMapFile, MINIMAP_PIXELS, TILE_BYTES, TILE_FILE_HEADER_BYTES, TILE_PIXELS, writeTile,
} from './format/smf.ts';
import { hasEdits, hashEdits, type MapEdits, NO_EDITS, withoutUnusedStarts } from './edits.ts';
import { ELMOS_PER_HALF_CELL } from './frame.ts';
import { type Feature, placeFeatures } from './placement/features.ts';
import { placeResources, type Resources } from './placement/resources.ts';
import { hashString } from './random.ts';
import { type MapSettings, validateSettings } from './settings.ts';
import { BIOME_DEFINITIONS, type Biome } from './surface/biomes.ts';
import { createMaterials, type Materials } from './surface/materials.ts';
import { GroundPainter } from './surface/painter.ts';
import {
  renderDetailTexture, renderGrassMap, renderNormalMap, renderOverview, renderSpecularMap, renderSplatDistribution,
} from './surface/textures.ts';
import { LAYOUT_DEFINITIONS } from './terrain/layouts.ts';
import { createTerrain, type Terrain } from './terrain/terrain.ts';
import { type Finding, findPlayabilityIssues, inspectMap, type MapReport, type OwnParts } from './validate.ts';

/** Everything decided about a map before any texture is painted. */
export interface MapPlan {
  readonly settings: MapSettings;
  readonly edits: MapEdits;
  readonly biome: Biome;
  readonly terrain: Terrain;
  readonly resources: Resources;
  readonly features: readonly Feature[];
  readonly painter: GroundPainter;
}

export interface BuiltMap {
  readonly fileName: string;
  readonly mapName: string;
  readonly archive: Uint8Array;
  readonly report: MapReport;
}

export type ProgressListener = (stage: string, fraction: number) => void;

export class InvalidMapError extends Error {
  override readonly name = 'InvalidMapError';
  readonly report: MapReport;

  constructor(report: MapReport) {
    super(`generated map is not playable: ${report.problems.join('; ')}`);
    this.report = report;
  }
}

/** Increase this whenever the same settings start to produce a different map. */
const GENERATOR_REVISION = 1;

let sharedMaterials: Materials | undefined;

/** The material tiles are the same for every map and take a second to compute. */
function getMaterials(): Materials {
  sharedMaterials ??= createMaterials();
  return sharedMaterials;
}

export function planMap(settings: MapSettings, allEdits: MapEdits = NO_EDITS): MapPlan {
  validateSettings(settings);
  const edits = withoutUnusedStarts(allEdits, settings);
  const biome = BIOME_DEFINITIONS[settings.biome];
  const terrain = createTerrain(settings, edits);
  const resources = placeResources(terrain, settings, edits);
  const features = placeFeatures(terrain, resources, biome, settings, !hasEdits(edits));
  const painter = new GroundPainter(terrain, resources, biome, getMaterials(), settings.seed);
  return { settings, edits, biome, terrain, resources, features, painter };
}

function listOwnParts({ edits, terrain, resources }: MapPlan): OwnParts {
  return {
    metalSpots: resources.ownMetalSpots, vents: resources.ownVents,
    isSculpted: terrain.isSculpted, hasStarts: terrain.hasOwnStarts, fillResources: edits.fillResources,
  };
}

/** Whether the layout promises tanks a way between all bases. */
function needsLandRoutes({ settings }: MapPlan): boolean {
  return LAYOUT_DEFINITIONS[settings.layout].isLandConnected;
}

/** What the user's own edits make harder to play, before the map is built. */
export function reviewEdits(plan: MapPlan): Finding[] {
  if (!hasEdits(plan.edits)) return [];
  const { terrain: { heights, tankRegions, starts, startBoxes }, resources: { metalSpots } } = plan;
  return findPlayabilityIssues(
    { heights, regions: tankRegions, starts, startBoxes, metalSpots, needsLandRoutes: needsLandRoutes(plan) }, listOwnParts(plan),
  );
}

/** Six characters that change with any setting, edit or generator revision, so the game never shows a cached map. */
function computeVersion({ settings, edits }: MapPlan): string {
  const canonical = JSON.stringify(settings, Object.keys(settings).sort());
  const edited = hasEdits(edits) ? `/${hashEdits(edits)}` : '';
  return hashString(`${GENERATOR_REVISION}${canonical}${edited}`).toString(36).padStart(7, '0').slice(-6);
}

export interface MapIdentity {
  readonly name: string;
  readonly version: string;
  /** The name lobbies and start scripts use: the map name followed by its version. */
  readonly mapName: string;
  /** Start of every file name that belongs to the map. */
  readonly baseName: string;
}

export function identifyMap(plan: MapPlan): MapIdentity {
  const name = plan.settings.name.trim();
  const version = computeVersion(plan);
  return { name, version, mapName: `${name} ${version}`, baseName: `${name}_${version}`.toLowerCase().replace(/[^a-z0-9]+/g, '_') };
}

/** Paints, encodes, checks and packs the map. Throws InvalidMapError instead of returning a broken one. */
export async function buildMap(
  plan: MapPlan, createSevenZip: SevenZipFactory, onProgress: ProgressListener = () => {},
): Promise<BuiltMap> {
  const { name, version, mapName, baseName } = identifyMap(plan);
  const files = createMapFiles(plan, name, version, baseName, onProgress);
  onProgress('checking', 0);
  const report = inspectMap(files, plan.terrain, listOwnParts(plan), needsLandRoutes(plan));
  if (report.problems.length > 0) throw new InvalidMapError(report);
  onProgress('packing', 0);
  const archive = await packArchive(files, createSevenZip);
  onProgress('done', 1);
  return { fileName: `${baseName}.sd7`, mapName, archive, report };
}

function createMapFiles(
  plan: MapPlan, name: string, version: string, baseName: string, onProgress: ProgressListener,
): ArchiveFile[] {
  const { settings, biome, terrain, painter } = plan;
  const names: MapFileNames = {
    map: `${baseName}.smf`,
    tiles: `${baseName}.smt`,
    normals: `${baseName}_normals.dds`,
    specular: `${baseName}_specular.dds`,
    splatDistribution: `${baseName}_splats.dds`,
    details: ['detail_rock.dds', 'detail_gravel.dds', 'detail_soil.dds', 'detail_sand.dds'],
  };
  const { minHeight, maxHeight } = computeHeightRange(terrain);
  const inMaps = (fileName: string, data: Uint8Array): ArchiveFile => ({ path: `maps/${fileName}`, data });
  const encoder = new TextEncoder();

  const tiles = paintTiles(painter, (fraction) => onProgress('painting ground', fraction));
  onProgress('painting relief', 0);
  const normals = encodeDds(renderNormalMap(painter, getMaterials()), 'DXT1');
  onProgress('painting highlights', 0);
  const specular = encodeDds(renderSpecularMap(painter), 'DXT5');
  const splats = encodeDds(renderSplatDistribution(painter), 'DXT5');
  onProgress('painting close-up textures', 0);
  const details = createDetailTextures();
  const map = encodeMapFile({
    mapId: hashString(baseName) >>> 1,
    squaresX: terrain.frame.squaresX,
    squaresZ: terrain.frame.squaresZ,
    minHeight,
    maxHeight,
    heights: terrain.heights.data,
    typeMap: new Uint8Array((terrain.frame.squaresX * terrain.frame.squaresZ) / 4),
    metalMap: createMetalMap(terrain, plan.resources),
    grassMap: renderGrassMap(painter, settings.grass),
    minimap: renderOverview(painter, MINIMAP_PIXELS, MINIMAP_PIXELS),
    features: plan.features,
    tileFileName: names.tiles,
  });
  const mapInfo = createMapInfo({ name, version, settings, terrain, biome, minHeight, maxHeight, files: names });
  return [
    { path: 'mapinfo.lua', data: encoder.encode(mapInfo) },
    inMaps(names.map, map),
    inMaps(names.tiles, tiles),
    inMaps(names.normals, normals),
    inMaps(names.specular, specular),
    inMaps(names.splatDistribution, splats),
    ...names.details.map((fileName, i) => inMaps(fileName, details[i])),
  ];
}

function createDetailTextures(): Uint8Array[] {
  const { rock, gravel, soil, sand } = getMaterials();
  return [
    renderDetailTexture(rock, 5, 0.55),
    renderDetailTexture(gravel, 4, 0.6),
    renderDetailTexture(soil, 3, 0.5),
    renderDetailTexture(sand, 3, 0.4),
  ].map((image) => encodeDds(image, 'DXT5'));
}

function computeHeightRange({ heights }: Terrain): { minHeight: number; maxHeight: number } {
  let low = Infinity;
  let high = -Infinity;
  for (const height of heights.data) {
    low = Math.min(low, height);
    high = Math.max(high, height);
  }
  return { minHeight: Math.floor(low) - 1, maxHeight: Math.ceil(high) + 1 };
}

/** Full metal on a 4x4 block without its corners around every spot. */
function createMetalMap({ frame }: Terrain, { metalSpots }: Resources): Uint8Array {
  const width = frame.squaresX / 2;
  const metal = new Uint8Array(width * (frame.squaresZ / 2));
  for (const spot of metalSpots) {
    const column = spot.x / ELMOS_PER_HALF_CELL;
    const row = spot.z / ELMOS_PER_HALF_CELL;
    for (let dz = -2; dz < 2; dz++) {
      for (let dx = -2; dx < 2; dx++) {
        const isCorner = (dx === -2 || dx === 1) && (dz === -2 || dz === 1);
        if (!isCorner) metal[(row + dz) * width + column + dx] = 255;
      }
    }
  }
  return metal;
}

/** Paints the ground texture at one pixel per elmo and compresses it, one row of tiles at a time. */
function paintTiles(painter: GroundPainter, onProgress: (fraction: number) => void): Uint8Array {
  const { widthElmos, lengthElmos } = painter.terrain.frame;
  const columns = widthElmos / TILE_PIXELS;
  const rows = lengthElmos / TILE_PIXELS;
  const file = createTileFile(columns * rows);
  const strip = new Uint8Array(widthElmos * TILE_PIXELS * 3);
  const pixels = new Uint8Array(TILE_PIXELS * TILE_PIXELS * 3);
  const tile = { width: TILE_PIXELS, height: TILE_PIXELS, channels: 3, data: pixels } as const;
  const tileStride = TILE_PIXELS * 3;
  for (let row = 0; row < rows; row++) {
    for (let y = 0; y < TILE_PIXELS; y++) {
      painter.paintRow(row * TILE_PIXELS + y, 0, 1, widthElmos, strip, y * widthElmos * 3);
    }
    for (let column = 0; column < columns; column++) {
      for (let y = 0; y < TILE_PIXELS; y++) {
        const start = y * widthElmos * 3 + column * tileStride;
        pixels.set(strip.subarray(start, start + tileStride), y * tileStride);
      }
      writeTile(tile, file, TILE_FILE_HEADER_BYTES + (row * columns + column) * TILE_BYTES);
    }
    if (row % 8 === 0) onProgress(row / rows);
  }
  return file;
}
