import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url)));
if (manifest.manifest_version !== 3) throw new Error('MV3 required');
for (const dir of ['extension', 'shared', 'scripts', 'test']) {
  for (const file of readdirSync(dir).filter(f => /\.(m?js)$/.test(f))) {
    const result = spawnSync(process.execPath, ['--check', join(dir, file)], { stdio: 'inherit' });
    if (result.status) process.exit(result.status);
  }
}
const html = readFileSync('extension/popup.html', 'utf8') + readFileSync('extension/options.html', 'utf8');
if (/onclick=|<script[^>]*>\s*[^<\s]/.test(html)) throw new Error('Inline handlers/scripts violate MV3 CSP');
console.log('MV3 manifest, JS syntax, and extension CSP checks passed.');
