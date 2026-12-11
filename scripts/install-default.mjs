import { chmodSync, cpSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const marker = 'bap-managed-default-wrapper-v1';
const shQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const cmdQuote = value => `"${String(value).replaceAll('%', '%%')}"`;
const shellPath = value => String(value).replaceAll('\\', '/');
const present = path => {
  try { lstatSync(path); return true; } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
};

function managed(path) {
  // Only our header counts; an unrelated file mentioning the marker is not ours.
  if (lstatSync(path).isSymbolicLink()) return false;
  const header = readFileSync(path, 'utf8').split(/\r?\n/).slice(0, 2);
  return header.includes(`# ${marker}`) || header.includes(`rem ${marker}`);
}

/** Prepare the Edge extension and optionally install the browser launcher. */
export function installDefault({
  root = packageRoot,
  platform = process.platform,
  binDir,
  homeDir = homedir(),
  nodePath = process.execPath,
  env = process.env,
  prepare = true,
  prepareOnly = false,
} = {}) {
  if (!['win32', 'linux', 'darwin'].includes(platform)) throw new Error(`Unsupported platform: ${platform}`);
  root = resolve(root);
  binDir = resolve(binDir || join(homeDir, platform === 'win32' ? '.pi/agent/bin' : '.local/bin'));
  const port = Number(env.BAP_DISCOVERY_PORT || 18790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid BAP_DISCOVERY_PORT');
  const extensionDir = join(root, 'runtime/package-browser-extension');
  if (prepare) {
    const sourceDir = join(root, 'source/pi-browser-taker/extension');
    const sourceHub = 'http://127.0.0.1:8790';
    const background = readFileSync(join(sourceDir, 'background.js'), 'utf8');
    if (!background.includes(sourceHub)) throw new Error('Cannot locate BAP discovery URL in background.js');
    // Mirror the source: a leftover file from an older version must not ship.
    rmSync(extensionDir, { recursive: true, force: true });
    cpSync(sourceDir, extensionDir, { recursive: true });
    writeFileSync(join(extensionDir, 'background.js'), background.replaceAll(sourceHub, `http://127.0.0.1:${port}`));
  }
  const paths = { root, binDir, extensionDir, entries: {}, backups: {} };
  if (prepareOnly) return paths;
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const shell = command => `#!/usr/bin/env bash\n# ${marker}\nexport BAP_DISCOVERY_PORT="\${BAP_DISCOVERY_PORT:-${port}}"\n${command}\n`;
  const cmd = command => `@echo off\r\nrem ${marker}\r\nsetlocal DisableDelayedExpansion\r\nif not defined BAP_DISCOVERY_PORT set "BAP_DISCOVERY_PORT=${port}"\r\n${command}\r\n`;
  const nodeShell = shQuote(shellPath(nodePath));
  const browserShell = platform === 'win32'
    ? shell(`exec ${nodeShell} ${shQuote(shellPath(join(root, 'scripts/open-windows-browser.mjs')))} "$@"`)
    : platform === 'darwin'
      ? shell('exec open -a "Microsoft Edge" "$@"')
      : shell(`if command -v microsoft-edge >/dev/null 2>&1; then\n  exec microsoft-edge "$@"\nelif command -v microsoft-edge-stable >/dev/null 2>&1; then\n  exec microsoft-edge-stable "$@"\nelse\n  if [ "$#" -eq 0 ]; then set -- about:blank; fi\n  exec xdg-open "$@"\nfi`);
  const wrappers = { 'bap-browser': browserShell };
  if (platform === 'win32') {
    wrappers['bap-browser.cmd'] = cmd(`${cmdQuote(nodePath)} ${cmdQuote(join(root, 'scripts/open-windows-browser.mjs'))} %*`);
  }
  function install(name, content) {
    const destination = join(binDir, name);
    const backupName = name.endsWith('.cmd') ? `${name.slice(0, -4)}-before-bap.cmd` : `${name}-before-bap`;
    const backup = join(binDir, backupName);
    if (present(destination) && !managed(destination)) {
      if (!present(backup)) {
        renameSync(destination, backup);
        if (!lstatSync(backup).isSymbolicLink()) chmodSync(backup, 0o700);
      }
      // A previous backup is authoritative; never replace it on subsequent installs.
    }
    if (present(backup)) paths.backups[name] = backup;
    // Unlink symlinks instead of writing through them to unrelated commands.
    if (present(destination) && lstatSync(destination).isSymbolicLink()) {
      unlinkSync(destination);
    }
    writeFileSync(destination, content, { mode: 0o700 });
    chmodSync(destination, 0o700);
    paths.entries[name] = destination;
  }
  for (const [name, content] of Object.entries(wrappers)) install(name, content);
  return paths;
}

export function main(args = process.argv.slice(2)) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--bin-dir' && args[index + 1] && !args[index + 1].startsWith('--')) options.binDir = args[++index];
    else if (args[index] === '--prepare-only') options.prepareOnly = true;
    else throw new Error('Usage: node scripts/install-default.mjs [--bin-dir PATH] [--prepare-only]');
  }
  const paths = installDefault(options);
  if (!options.prepareOnly) console.log(`Installed bap-browser in ${paths.binDir}.`);
  console.log(`In your everyday Edge profile, open edge://extensions, enable Developer mode, and Load unpacked: ${paths.extensionDir}`);
  console.log(`Discovery port: ${process.env.BAP_DISCOVERY_PORT || 18790}. Dependencies are not installed by this script; see README for setup.`);
  return paths;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
