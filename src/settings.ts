/** Everything a user can choose about a map. The same settings always produce the same map. */

export const LAYOUTS = ['plains', 'mesas', 'canyons', 'lakes', 'islands', 'craters'] as const;
export const BIOMES = ['temperate', 'desert', 'arctic', 'volcanic', 'alien', 'lunar'] as const;
export const SYMMETRIES = ['rotate', 'mirror'] as const;
export const TEAM_COUNTS = [2, 4] as const;

export type LayoutName = (typeof LAYOUTS)[number];
export type BiomeName = (typeof BIOMES)[number];
export type SymmetryName = (typeof SYMMETRIES)[number];
export type TeamCount = (typeof TEAM_COUNTS)[number];

/** One map size unit is 512 elmos. The engine needs multiples of 128 squares, so sizes are even. */
export const ELMOS_PER_SIZE_UNIT = 512;
export const MIN_SIZE = 8;
export const MAX_SIZE = 32;
export const MAX_PLAYERS_PER_TEAM = 8;

export interface MapSettings {
  seed: string;
  name: string;
  /** West-east size in map units. */
  width: number;
  /** North-south size in map units. */
  length: number;
  layout: LayoutName;
  biome: BiomeName;
  teams: TeamCount;
  playersPerTeam: number;
  /** How one team's side maps onto the others. */
  symmetry: SymmetryName;
  /** The 0..1 knobs scale the layout's own value; 0.5 keeps it. */
  relief: number;
  plateaus: number;
  water: number;
  ramps: number;
  metal: number;
  ventsPerTeam: number;
  trees: number;
  rocks: number;
  grass: number;
  /** Wind generator output range, in energy per second. */
  minWind: number;
  maxWind: number;
  /** Tidal generator output, in energy per second. */
  tidal: number;
}

export const DEFAULT_SETTINGS: Readonly<MapSettings> = {
  seed: 'bar-001',
  name: 'Procedural',
  width: 16,
  length: 16,
  layout: 'mesas',
  biome: 'temperate',
  teams: 2,
  playersPerTeam: 4,
  symmetry: 'rotate',
  relief: 0.5,
  plateaus: 0.5,
  water: 0.5,
  ramps: 0.5,
  metal: 0.5,
  ventsPerTeam: 2,
  trees: 0.5,
  rocks: 0.5,
  grass: 0.5,
  minWind: 2,
  maxWind: 16,
  tidal: 18,
};

/** Heights of black and white in a loaded height map until the user chooses others, in elmos; water is at 0. */
export const DEFAULT_HEIGHT_RANGE = { lowest: 20, highest: 300 } as const;

const UNIT_KNOBS = ['relief', 'plateaus', 'water', 'ramps', 'metal', 'trees', 'rocks', 'grass'] as const;

export class InvalidSettingsError extends Error {
  override readonly name = 'InvalidSettingsError';
}

/** Throws InvalidSettingsError when the settings cannot produce a loadable map. */
export function validateSettings(settings: MapSettings): void {
  const require = (condition: boolean, message: string): void => {
    if (!condition) throw new InvalidSettingsError(message);
  };
  const { width, length, teams, playersPerTeam, symmetry, name, ventsPerTeam } = settings;
  for (const [label, size] of [['width', width], ['length', length]] as const) {
    require(
      Number.isInteger(size) && size % 2 === 0 && size >= MIN_SIZE && size <= MAX_SIZE,
      `${label} must be an even number from ${MIN_SIZE} to ${MAX_SIZE}, got ${size}`,
    );
  }
  require(LAYOUTS.includes(settings.layout), `unknown layout "${settings.layout}"`);
  require(BIOMES.includes(settings.biome), `unknown biome "${settings.biome}"`);
  require(SYMMETRIES.includes(symmetry), `unknown symmetry "${symmetry}"`);
  require(TEAM_COUNTS.includes(teams), `teams must be 2 or 4, got ${teams}`);
  require(
    Number.isInteger(playersPerTeam) && playersPerTeam >= 1 && playersPerTeam <= MAX_PLAYERS_PER_TEAM,
    `playersPerTeam must be 1 to ${MAX_PLAYERS_PER_TEAM}, got ${playersPerTeam}`,
  );
  require(
    !(teams === 4 && symmetry === 'rotate' && width !== length),
    'four teams with rotational symmetry need a square map; use mirror symmetry instead',
  );
  require(name.trim().length > 0, 'name must not be empty');
  require(Number.isInteger(ventsPerTeam) && ventsPerTeam >= 0 && ventsPerTeam <= 8, 'ventsPerTeam must be 0 to 8');
  for (const knob of UNIT_KNOBS) {
    require(settings[knob] >= 0 && settings[knob] <= 1, `${knob} must be 0 to 1, got ${settings[knob]}`);
  }
  require(settings.minWind >= 0 && settings.maxWind >= settings.minWind, 'wind range must satisfy 0 <= min <= max');
  require(settings.tidal >= 0, 'tidal must not be negative');
}

/** Maps a 0..1 knob onto a multiplier: 0 gives low, 0.5 gives 1, 1 gives high. */
export function knobScale(knob: number, low: number, high: number): number {
  return knob < 0.5 ? low + (1 - low) * knob * 2 : 1 + (high - 1) * (knob - 0.5) * 2;
}
