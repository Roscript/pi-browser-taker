import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const edge = [
  join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
  join(process.env.ProgramFiles || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
].find(candidate => existsSync(candidate));
if (!edge) throw new Error('Microsoft Edge is not installed');
const browser = spawn(edge, process.argv.slice(2), { detached: true, stdio: 'ignore' });
browser.on('error', error => { console.error(error.message); process.exitCode = 1; });
browser.unref();
