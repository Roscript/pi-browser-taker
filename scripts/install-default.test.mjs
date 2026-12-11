import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { installDefault } from './install-default.mjs';

const text = path => readFileSync(path, 'utf8');
function fixture(t, platform = 'linux') {
  const homeDir = mkdtempSync(join(tmpdir(), 'bap install with spaces '));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const root = join(homeDir, "repo with spaces and ' quote");
  const binDir = join(homeDir, 'priority bin');
  const extension = join(root, 'source/pi-browser-taker/extension');
  mkdirSync(extension, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(extension, 'background.js'), 'const HUB = "http://127.0.0.1:8790";');
  return { root, binDir, homeDir, platform, env: {} };
}

test('prepares the browser extension without creating a Pi profile or command', t => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const options = fixture(t, platform);
    const paths = installDefault({ ...options, prepareOnly: true, env: { BAP_DISCOVERY_PORT: '28790' } });
    assert.match(text(join(paths.extensionDir, 'background.js')), /28790/);
    assert.match(text(join(options.root, 'source/pi-browser-taker/extension/background.js')), /8790/);
    writeFileSync(join(paths.extensionDir, 'obsolete.js'), 'stale');
    installDefault({ ...options, prepareOnly: true, env: { BAP_DISCOVERY_PORT: '28790' } });
    assert.equal(existsSync(join(paths.extensionDir, 'obsolete.js')), false);
    assert.deepEqual(paths.entries, {});
    assert.equal(existsSync(join(options.root, 'runtime/package-agent')), false);
    assert.equal(existsSync(join(options.binDir, 'pi')), false);
  }
});

test('installation preserves existing Pi entries and backs up the browser launcher once', t => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const options = fixture(t, platform);
    const piEntries = ['pi', 'pi.cmd', 'pi-replica', 'pi-offcial'];
    for (const entry of [...piEntries, 'bap-browser']) writeFileSync(join(options.binDir, entry), `original ${entry}`);
    const paths = installDefault(options);
    assert.equal(text(paths.backups['bap-browser']), 'original bap-browser');
    assert.match(text(paths.entries['bap-browser']), /bap-managed-default-wrapper-v1/);
    assert.deepEqual(installDefault(options), paths);
    assert.equal(text(paths.backups['bap-browser']), 'original bap-browser');
    for (const entry of piEntries) {
      assert.equal(text(join(options.binDir, entry)), `original ${entry}`);
      assert.equal(paths.backups[entry], undefined);
    }
  }
});

test('Windows browser launchers quote Node and use everyday Edge', t => {
  const options = fixture(t, 'win32');
  const paths = installDefault({ ...options, nodePath: 'C:\\Program Files\\Node %version%\\node.exe' });
  const cmd = text(paths.entries['bap-browser.cmd']);
  assert.match(cmd, /"C:\\Program Files\\Node %%version%%\\node.exe"/);
  assert.match(cmd, /open-windows-browser\.mjs/);
  assert.match(cmd, /DisableDelayedExpansion/);
  assert.doesNotMatch(cmd, /--user-data-dir|--profile-directory|--load-extension/);
  assert.match(text(paths.entries['bap-browser']), /exec 'C:\/Program Files\/Node %version%\/node.exe'/);
});

test('invalid discovery configuration does not replace the launcher', t => {
  const options = fixture(t);
  const entry = join(options.binDir, 'bap-browser');
  writeFileSync(entry, 'original');
  for (const port of ['bad', '0', '65536', '1.5']) {
    assert.throws(() => installDefault({ ...options, env: { BAP_DISCOVERY_PORT: port } }), /BAP_DISCOVERY_PORT/);
  }
  writeFileSync(join(options.root, 'source/pi-browser-taker/extension/background.js'), 'missing hub');
  assert.throws(() => installDefault(options), /Cannot locate BAP discovery URL/);
  assert.equal(text(entry), 'original');
});

test('symlink browser launchers are backed up without changing their targets', { skip: process.platform === 'win32' }, t => {
  const options = fixture(t);
  const target = join(options.root, 'original command');
  writeFileSync(target, 'untouched');
  symlinkSync(target, join(options.binDir, 'bap-browser'));
  const paths = installDefault(options);
  assert.equal(lstatSync(paths.backups['bap-browser']).isSymbolicLink(), true);
  assert.equal(lstatSync(paths.entries['bap-browser']).isSymbolicLink(), false);
  assert.equal(text(target), 'untouched');
});

test('CLI rejects unknown flags before touching user commands', () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), 'install-default.mjs');
  for (const args of [['--unknown'], ['--bin-dir'], ['--bin-dir', '--prepare-only']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
});
