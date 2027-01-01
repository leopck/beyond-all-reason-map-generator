/**
 * Tries out a running private server (see server/) the way players use it:
 *
 *   node test/check-server.ts <settings.conf> <map.sd7> <map name>
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { basename } from 'node:path';

const LOBBY_PORT = 8200;
const WEB = 'http://127.0.0.1:8201';
const START_TIMEOUT_MS = 15 * 60_000;
const ANSWER_TIMEOUT_MS = 180_000;

const [settingsPath, mapPath, mapName] = process.argv.slice(2);
if (!mapName) throw new Error('usage: check-server.ts <settings.conf> <map.sd7> <map name>');

const settings = Object.fromEntries(
  [...(await readFile(settingsPath, 'utf8')).matchAll(/^(\w+) = (.*)$/gm)].map((match) => [match[1], match[2].trim()]),
);

function report(message: string): void {
  console.log(`ok - ${message}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/** A lobby connection that speaks as much of the Spring lobby protocol as the check needs. */
class LobbyClient {
  private readonly socket: Socket;
  private readonly lines: string[] = [];

  private constructor(socket: Socket) {
    this.socket = socket;
    let rest = '';
    socket.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      this.lines.push(...lines.map((line) => line.trimEnd()));
    });
    socket.on('error', () => {});
    // The server disconnects players who stay silent.
    setInterval(() => socket.writable && this.send('PING'), 15_000).unref();
  }

  static async connect(): Promise<LobbyClient> {
    const socket = connect(LOBBY_PORT, '127.0.0.1');
    const client = new LobbyClient(socket);
    await once(socket, 'connect');
    return client;
  }

  send(line: string): void {
    this.socket.write(`${line}\n`);
  }

  /** The first line since the connection began that matches. */
  async waitFor(pattern: RegExp, timeoutMs = ANSWER_TIMEOUT_MS): Promise<RegExpExecArray> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      for (const line of this.lines) {
        const match = pattern.exec(line);
        if (match) return match;
      }
      await delay(100);
    }
    throw new Error(`the lobby never sent ${pattern}; its last lines:\n${this.lines.slice(-25).join('\n')}`);
  }

  async login(name: string, key: string): Promise<string> {
    const password = createHash('md5').update(key).digest('base64');
    this.send(`LOGIN ${name} ${password} 0 * Server check\t0\tu sp cl p b`);
    return (await this.waitFor(/^(ACCEPTED|DENIED)\b/))[1];
  }

  close(): void {
    this.socket.destroy();
  }
}

async function waitForServer(): Promise<void> {
  const end = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    try {
      await (await fetch(`${WEB}/`)).text();
      (await LobbyClient.connect()).close();
      return;
    } catch (error) {
      if (Date.now() > end) throw new Error('the server did not start', { cause: error });
      await delay(2000);
    }
  }
}

async function checkLauncherSettings(): Promise<void> {
  const response = await fetch(`${WEB}/launcher.json`);
  assert.equal(response.status, 200);
  const launcher = await response.json() as {
    title: string;
    setups: { package: { platform: string }; auto_start: boolean; env_variables: Record<string, string>; launch: { engine: string } }[];
    json_files: Record<string, { server: { address: string; port: number } }>;
  };
  assert.equal(launcher.title, 'Beyond All Reason');
  assert.deepEqual(launcher.setups.map((setup) => setup.package.platform).sort(), ['linux', 'win32']);
  for (const setup of launcher.setups) {
    assert.equal(setup.env_variables.PRD_HTTP_SEARCH_URL, `${WEB}/find`);
    assert.equal(setup.auto_start, true);
    assert.match(setup.launch.engine, /^recoil_/);
  }
  const { server } = launcher.json_files['chobby_config.json'];
  assert.deepEqual([server.address, server.port], ['127.0.0.1', LOBBY_PORT]);
  report('the launcher settings point to this server');
}

async function checkMapDownloads(): Promise<void> {
  const map = await readFile(mapPath);
  const upload = (key: string): Promise<Response> => fetch(`${WEB}/maps?name=${encodeURIComponent(basename(mapPath))}`, {
    method: 'POST', headers: { 'X-Upload-Key': key }, body: map,
  });
  assert.equal((await upload('wrong')).status, 403);
  const added = await upload(settings.upload_key);
  assert.deepEqual([added.status, (await added.text()).trim()], [200, mapName]);
  assert.equal((await upload(settings.upload_key)).status, 409);
  const response = await fetch(`${WEB}/maps`, { headers: { 'X-Upload-Key': settings.upload_key } });
  const maps = await response.json() as { name: string; chosen: boolean }[];
  assert.deepEqual(maps.filter(({ chosen }) => chosen).map(({ name }) => name), [mapName]);
  assert.equal((await fetch(`${WEB}/maps`)).status, 403);
  report('only the owner can add maps, and each map once');

  const search = async (name: string): Promise<{ md5: string; size: number; mirrors: string[] }[]> =>
    await (await fetch(`${WEB}/find?category=map&springname=${encodeURIComponent(name)}`)).json() as never;
  const [found] = await search(mapName);
  const downloaded = Buffer.from(await (await fetch(found.mirrors[0])).arrayBuffer());
  assert.ok(downloaded.equals(map), 'the downloaded map differs');
  assert.deepEqual([found.size, found.md5], [map.length, createHash('md5').update(map).digest('hex')]);
  for (const { name } of maps) assert.ok((await search(name))[0].mirrors[0].startsWith(WEB), `${name} cannot be downloaded`);
  const [official] = await search('Supreme Isthmus v2.1');
  assert.match(official.mirrors[0], /beyondallreason\.dev/);
  assert.equal((await fetch(`${WEB}/maps/..%2fsettings.conf`)).status, 404);
  report('players can download this map and the official ones');
}

async function checkRoom(): Promise<void> {
  const stranger = await LobbyClient.connect();
  assert.equal(await stranger.login('Stranger', 'wrong'), 'DENIED');
  stranger.close();
  report('players without the key stay out');

  const owner = await LobbyClient.connect();
  assert.equal(await owner.login(settings.owner, settings.friends_key), 'ACCEPTED');
  const battle = (await owner.waitFor(/^BATTLEOPENED (\d+) .*Beyond All Reason/, START_TIMEOUT_MS))[1];
  owner.send(`JOINBATTLE ${battle} empty 12345`);
  await owner.waitFor(/^JOINBATTLE /);
  owner.send('MYBATTLESTATUS 4195330 255');
  report('the owner can join the room');

  // SPADS looks for new maps about once a minute.
  const escapedName = mapName.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await owner.waitFor(new RegExp(`^UPDATEBATTLEINFO ${battle} .*\\b${escapedName}(\\t|$)`), 240_000);
  report('the room switches to the new map by itself');

  // Without a box per team, the lobby does not let players start.
  for (const box of ['0 0 0 40 200', '1 160 0 200 200']) await owner.waitFor(new RegExp(`^ADDSTARTRECT ${box}$`));
  report('each team has a start box');

  // What BAR's Change Map button sends, from a player without special rights.
  const friend = await LobbyClient.connect();
  assert.equal(await friend.login('Friend', settings.friends_key), 'ACCEPTED');
  await friend.waitFor(new RegExp(`^BATTLEOPENED ${battle} `));
  friend.send(`JOINBATTLE ${battle} empty 12345`);
  await friend.waitFor(/^JOINBATTLE /);
  friend.send('MYBATTLESTATUS 4195394 255');
  friend.send('SAYBATTLE !cv set nbTeams 3');
  await friend.waitFor(/^ADDSTARTRECT 2 /);
  report('friends can change the game without a vote');
  friend.send('SAYBATTLE !cv set nbTeams 2');
  await friend.waitFor(/setting changed by Friend \(nbTeams=2\)/);
  friend.close();
  await owner.waitFor(/^REMOVEUSER Friend$/);

  owner.send('SAYBATTLE !forceStart');
  // Bit 0 of the status says that someone is in a game; the host gets it once the game server runs.
  await owner.waitFor(/^CLIENTSTATUS SPADS \d*[13579]$/);
  await assert.rejects(owner.waitFor(/crashed/, 30_000), /never sent/, 'the game server stopped');
  report('the game server starts and keeps running');
  owner.send('SAYBATTLE !stop');
  owner.close();
}

await waitForServer();
report('the server answers');
await checkLauncherSettings();
await checkMapDownloads();
await checkRoom();
process.exit(0);
