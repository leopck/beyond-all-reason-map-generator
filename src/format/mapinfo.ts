import { EXTRACTOR_RADIUS, MAX_METAL } from '../placement/resources.ts';
import type { MapSettings } from '../settings.ts';
import type { Biome } from '../surface/biomes.ts';
import type { Terrain } from '../terrain/terrain.ts';
import { type LuaValue, toLua, zeroBased } from './lua.ts';
import { formatStartBoxes } from './startboxes.ts';

/** File names inside the archive's maps/ folder. */
export interface MapFileNames {
  readonly map: string;
  readonly tiles: string;
  readonly normals: string;
  readonly specular: string;
  readonly splatDistribution: string;
  /** Close-up textures for the red, green, blue and alpha channel of the splat distribution. */
  readonly details: readonly [string, string, string, string];
}

export interface MapInfoSource {
  readonly name: string;
  /** The engine appends this to the name; it changes with every setting, so cached maps never collide. */
  readonly version: string;
  readonly settings: MapSettings;
  readonly terrain: Terrain;
  readonly biome: Biome;
  readonly minHeight: number;
  readonly maxHeight: number;
  readonly files: MapFileNames;
}

/** Repeats of each close-up texture per elmo, and its strength: rock, gravel, soil, sand. */
const DETAIL_SCALES = [0.0061, 0.0083, 0.0071, 0.0052] as const;
const DETAIL_STRENGTHS = [0.6, 0.32, 0.28, 0.3] as const;

/**
 * BAR widgets include mapinfo.lua directly and look keys up in lower case, as published maps do with
 * this same function; the engine itself ignores case.
 */
const LOWER_KEYS = `local function lowerkeys(t)
	local renamed = {}
	for key, value in pairs(t) do
		if type(key) == "string" and key ~= key:lower() then
			renamed[#renamed + 1] = key
		end
		if type(value) == "table" then
			lowerkeys(value)
		end
	end
	for _, key in ipairs(renamed) do
		t[key:lower()] = t[key]
		t[key] = nil
	end
end

lowerkeys(mapinfo)`;

export function createMapInfo(source: MapInfoSource): string {
  return `local mapinfo = ${toLua(createTable(source))}\n\n${LOWER_KEYS}\n\nreturn mapinfo\n`;
}

function createTable({ name, version, settings, terrain, biome, minHeight, maxHeight, files }: MapInfoSource): LuaValue {
  const { environment } = biome;
  const { layout, frame, hasWater } = terrain;
  return {
    name,
    version,
    description: `${biome.label} ${settings.layout}, ${frame.teamCount} teams of ${settings.playersPerTeam}. Seed ${settings.seed}`,
    author: 'bar-map-generator',
    mapfile: `maps/${files.map}`,
    modtype: 3,
    depend: ['Map Helper v1'],
    maphardness: 200,
    notDeformable: false,
    gravity: environment.gravity,
    tidalStrength: hasWater ? settings.tidal : 0,
    maxMetal: MAX_METAL,
    extractorRadius: EXTRACTOR_RADIUS,
    voidWater: false,
    autoShowMetal: true,
    smf: { minHeight, maxHeight, smtFileName0: `maps/${files.tiles}` },
    resources: {
      detailNormalTex: files.normals,
      specularTex: files.specular,
      splatDistrTex: files.splatDistribution,
      // Unused next to the normal textures below, but its presence switches splatting on.
      splatDetailTex: files.details[0],
      splatDetailNormalDiffuseAlpha: true,
      splatDetailNormalTex1: files.details[0],
      splatDetailNormalTex2: files.details[1],
      splatDetailNormalTex3: files.details[2],
      splatDetailNormalTex4: files.details[3],
    },
    splats: { texScales: DETAIL_SCALES, texMults: DETAIL_STRENGTHS },
    atmosphere: {
      minWind: settings.minWind,
      maxWind: settings.maxWind,
      fogStart: 1.2,
      fogEnd: 1.6,
      fogColor: environment.fog,
      skyColor: environment.sky,
      sunColor: environment.sun,
      cloudColor: environment.cloud,
      cloudDensity: 0.4,
    },
    lighting: {
      sunDir: environment.sunDirection,
      groundAmbientColor: environment.groundAmbient,
      groundDiffuseColor: environment.groundDiffuse,
      groundSpecularColor: [0.1, 0.1, 0.1],
      groundShadowDensity: 0.8,
      unitAmbientColor: environment.unitAmbient,
      unitDiffuseColor: environment.unitDiffuse,
      unitSpecularColor: [0.8, 0.7, 0.65],
      unitShadowDensity: 0.8,
      specularExponent: 100,
    },
    water: {
      damage: 0,
      absorb: environment.waterAbsorb,
      baseColor: environment.waterBase,
      minColor: environment.waterMinimum,
      surfaceColor: environment.waterSurface,
      surfaceAlpha: 0.08,
      ambientFactor: 0.6,
      diffuseFactor: 1.2,
      specularFactor: 0.8,
      specularPower: 60,
      fresnelMin: 0.08,
      fresnelMax: 0.6,
      fresnelPower: 6,
      reflectionDistortion: 0.8,
      blurBase: 2,
      blurExponent: 1.5,
      perlinStartFreq: 9,
      perlinLacunarity: 2,
      perlinAmplitude: 0.9,
      numTiles: 4,
      shoreWaves: true,
      ...(hasWater && !layout.isLandConnected ? { planeColor: environment.waterMinimum } : {}),
    },
    teams: zeroBased(orderStartsForTeams(terrain).map(({ x, z }) => ({ startPos: { x: Math.round(x), z: Math.round(z) } }))),
    terrainTypes: zeroBased([{
      name: 'Ground',
      hardness: 1,
      receiveTracks: true,
      moveSpeeds: { tank: 1, kbot: 1, hover: 1, ship: 1 },
    }]),
    custom: {
      grassConfig: { grassMinSize: 0.5, grassMaxSize: 1.5 },
      startBoxes: formatStartBoxes(frame, terrain.startBoxes),
    },
  };
}

/** Lobbies hand out positions in order, so alternate between the sides. */
function orderStartsForTeams({ starts }: Terrain): Terrain['starts'] {
  return [...starts].sort((a, b) => a.player - b.player || a.team - b.team);
}
