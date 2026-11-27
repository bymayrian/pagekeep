import { readdir, readFile, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
async function check(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await check(p);
    else if (/\.(js|mjs)$/.test(p)) {
      const r = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
      if (r.status) throw new Error(`${p}\n${r.stderr}`);
    }
  }
}
for (const dir of ['extension','companion','scripts','tests']) await check(dir);
const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8'));
for (const f of [manifest.action.default_popup, manifest.options_page, manifest.background.service_worker, ...Object.values(manifest.icons)]) await access(path.join('extension',f));
if (manifest.manifest_version !== 3) throw new Error('Manifest 必须为 V3');
console.log('JavaScript 语法、Manifest 入口与图标检查通过。');
