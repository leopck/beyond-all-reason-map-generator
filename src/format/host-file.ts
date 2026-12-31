/**
 * Start scripts that let one player host a map straight from the engine, without a lobby server. The
 * others join with "spring://name@address". rts/Game/GameSetup.cpp in the engine reads these files.
 */

/** The engine's own default (HostPortDefault). */
const HOST_PORT = 8452;
/** Start position type 2: players choose a place in their start box. */
const CHOOSE_IN_GAME = 2;
/** Every installation resolves this to its own copy of the game, which the launcher keeps up to date. */
const GAME = 'rapid://byar:test';

export class HostFileError extends Error {
  override readonly name = 'HostFileError';
}

export interface HostedGame {
  /** Name and version of the map, as in the lobby's map list. */
  readonly mapName: string;
  /** Player names by team. The first player hosts. */
  readonly teams: readonly (readonly string[])[];
  readonly maxTeams: number;
  /** Value of the mapmetadata_startbox_override option. */
  readonly startBoxOption: string;
}

/** Reads one team per line, with commas between the players. */
export function parseTeams(text: string): string[][] {
  return text.split('\n')
    .map((line) => line.split(',').map((name) => name.trim()).filter((name) => name !== ''))
    .filter((names) => names.length > 0);
}

function requireValidGame({ mapName, teams, maxTeams }: HostedGame): void {
  if (teams.length < 2) throw new HostFileError('a game needs at least two teams, one per line');
  if (teams.length > maxTeams) throw new HostFileError(`this map has start boxes for ${maxTeams} teams, not for ${teams.length}`);
  const names = teams.flat();
  // Players type their name into a link, where other characters have a meaning or get replaced.
  const unusable = names.find((name) => !/^[A-Za-z0-9_]+$/.test(name));
  if (unusable !== undefined) throw new HostFileError(`"${unusable}" cannot be a player name; use letters, digits and _`);
  const repeated = names.find((name, i) => names.slice(0, i).some((other) => other.toLowerCase() === name.toLowerCase()));
  if (repeated !== undefined) throw new HostFileError(`two players are called "${repeated}"`);
  // Values end at a semicolon and the format has no way to escape one.
  if (/;|\/\/|\/\*/.test(mapName)) throw new HostFileError('host files cannot hold a map name with ; or //');
}

export function createHostFile(game: HostedGame): string {
  requireValidGame(game);
  const { mapName, teams, startBoxOption } = game;
  const players = teams.flatMap((names, side) => names.map((name) => ({ name, side })));
  return [
    '[GAME]',
    '{',
    `\tMapName=${mapName};`,
    `\tGameType=${GAME};`,
    '\tIsHost=1;',
    // Listens on every network interface; the engine's default would only accept this computer.
    '\tHostIP=0.0.0.0;',
    `\tHostPort=${HOST_PORT};`,
    `\tMyPlayerName=${players[0].name};`,
    `\tStartPosType=${CHOOSE_IN_GAME};`,
    `\tNumPlayers=${players.length};`,
    // The engine's teams are BAR's players, and its ally teams are BAR's teams.
    ...players.map(({ name }, i) => `\t[PLAYER${i}] { Name=${name}; Team=${i}; }`),
    ...players.map(({ side }, i) => `\t[TEAM${i}] { TeamLeader=${i}; AllyTeam=${side}; }`),
    ...teams.map((_, side) => `\t[ALLYTEAM${side}] { NumAllies=0; }`),
    `\t[MODOPTIONS] { mapmetadata_startbox_override=${startBoxOption}; }`,
    '}',
    '',
  ].join('\n');
}
