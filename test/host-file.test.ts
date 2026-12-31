import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHostFile, type HostedGame, HostFileError, parseTeams } from '../src/format/host-file.ts';

const GAME: HostedGame = { mapName: 'My map abc123', teams: parseTeams('Alice, Carol\n\n Bob ,Dave_2,\n'), maxTeams: 2, startBoxOption: 'eJy-_1' };

test('host files put every player into the team of their line', () => {
  const file = createHostFile(GAME);
  const read = (pattern: RegExp): string[][] => [...file.matchAll(pattern)].map((match) => match.slice(1));
  assert.deepEqual(read(/\[PLAYER(\d)\] \{ Name=(\w+); Team=(\d); \}/g), [['0', 'Alice', '0'], ['1', 'Carol', '1'], ['2', 'Bob', '2'], ['3', 'Dave_2', '3']]);
  assert.deepEqual(read(/\[TEAM(\d)\] \{ TeamLeader=(\d); AllyTeam=(\d); \}/g), [['0', '0', '0'], ['1', '1', '0'], ['2', '2', '1'], ['3', '3', '1']]);
  assert.equal(read(/\[ALLYTEAM(\d)\]/g).length, 2);
  for (const line of ['MapName=My map abc123;', 'MyPlayerName=Alice;', 'NumPlayers=4;', 'mapmetadata_startbox_override=eJy-_1;']) assert.ok(file.includes(line), line);
});

test('games that the engine could not host are refused with a reason', () => {
  const refuse = (change: Partial<HostedGame>, reason: RegExp): void =>
    assert.throws(() => createHostFile({ ...GAME, ...change }), (error) => error instanceof HostFileError && reason.test(error.message));
  refuse({ teams: parseTeams('Alice, Bob') }, /at least two teams/);
  refuse({ teams: parseTeams('A\nB\nC') }, /start boxes for 2 teams, not for 3/);
  refuse({ teams: parseTeams('Alice\nBob Smith') }, /"Bob Smith" cannot be a player name/);
  refuse({ teams: parseTeams('Alice\nalice') }, /two players are called "alice"/);
  refuse({ mapName: 'a;b abc123' }, /map name with ;/);
});
