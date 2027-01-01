import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { createJoinFile, JOIN_SYSTEMS, JoinLinkError, parseServerLink } from '../src/format/join-file.ts';

const LINK = { server: 'bar.example.org', key: 'abcdef1234567890abcd' };

test('join links give the address and key of the server', () => {
  assert.deepEqual(parseServerLink(`#server=${LINK.server}&key=${LINK.key}`), LINK);
  assert.equal(parseServerLink(`#server=192.168.1.20&key=${LINK.key}`).server, '192.168.1.20');
});

test('links and names that could smuggle commands into the setup file are refused', () => {
  const badServers = ['', 'a b', "a';calc;'", 'a$(id)', 'a`id`', 'a/b', 'a:8201', 'a"b', '%PATH%', 'a\nb', '-a', 'a&b'];
  for (const server of badServers) {
    assert.throws(() => parseServerLink(`#${new URLSearchParams({ server, key: LINK.key })}`), JoinLinkError, server);
  }
  for (const key of ['', 'short', "abcdefgh'; id", 'abcdefgh ijkl', 'abcdefgh\n']) {
    assert.throws(() => parseServerLink(`#${new URLSearchParams({ server: LINK.server, key })}`), JoinLinkError, key);
  }
  for (const name of ['', 'x', 'two words', "O'Brien", 'a"b', '$(id)', 'x'.repeat(21)]) {
    assert.throws(() => createJoinFile('linux', LINK, name), JoinLinkError, name);
  }
});

test('setup files hold the server, the key and the name', () => {
  for (const system of JOIN_SYSTEMS) {
    const { content } = createJoinFile(system, LINK, ' Bob_2 ');
    assert.ok(content.includes(`'${LINK.server}'`));
    assert.ok(content.includes(`userName = "Bob_2", password = "${LINK.key}"`));
  }
});

test('the Linux file is a valid script and the Windows file uses Windows line ends', () => {
  execFileSync('bash', ['-n'], { input: createJoinFile('linux', LINK, 'Bob').content });
  const { content } = createJoinFile('windows', LINK, 'Bob');
  assert.equal(content.replaceAll('\r\n', '').includes('\n'), false);
  // Batch files are read in the system's code page.
  assert.match(content, /^[\x09\x0a\x0d\x20-\x7e]*$/);
});
