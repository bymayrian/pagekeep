#!/bin/zsh
cd -- "${0:A:h}"
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  print '需要 Node.js 22 或更新版本。请安装后重新打开。'
  read -r '?按回车关闭'
  exit 1
fi

node --input-type=module <<'EOF'
import { readJSON, writeJSON } from './companion/store.mjs';
import { setAutostart } from './companion/autostart.mjs';
import { randomBytes } from 'node:crypto';
import { mkdir, open as openFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const stateDir = path.resolve('.local');
await mkdir(stateDir, { recursive: true, mode: 0o700 });
const configFile = path.join(stateDir, 'config.json');
const config = await readJSON(configFile, { token: randomBytes(32).toString('hex'), obsPort: 4455, obsPassword: '' });
await writeJSON(configFile, config);

async function isAlive() {
  try {
    const r = await fetch('http://127.0.0.1:38477/api/status', {
      headers: { Authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(600)
    });
    return r.ok;
  } catch {
    return false;
  }
}

let alive = await isAlive();
let autostartOk = false;

if (!alive) {
  try {
    await setAutostart(true);
    for (let i = 0; i < 10; i++) {
      if (await isAlive()) { alive = true; autostartOk = true; break; }
      await new Promise(r => setTimeout(r, 250));
    }
    // If project sits inside macOS TCC-protected ~/Desktop, launchd cannot read it; clean up plist and spawn detached from Terminal instead!
    if (!alive) await setAutostart(false).catch(() => {});
  } catch {}
}

if (!alive) {
  const logHandle = await openFile(path.join(stateDir, 'companion.log'), 'a');
  const child = spawn(process.execPath, ['companion/server.mjs'], {
    detached: true,
    stdio: ['ignore', logHandle.fd, logHandle.fd],
    env: { ...process.env, PAGEKEEP_NO_OPEN: '1' }
  });
  child.unref();
  await logHandle.close();
  for (let i = 0; i < 20; i++) {
    if (await isAlive()) { alive = true; break; }
    await new Promise(r => setTimeout(r, 250));
  }
}

const openBrowser = spawn('/usr/bin/open', ['-a', 'Google Chrome', `http://127.0.0.1:38477/#token=${config.token}`], { detached: true, stdio: 'ignore' });
openBrowser.unref();

console.log(autostartOk
  ? '\n✅ 留页本地目录助手已在后台启动，并已开启开机自启！\n👉 已在 Chrome 打开收藏库，现在可以直接关闭此终端窗口。\n'
  : '\n✅ 留页本地目录助手已在后台启动（关闭此终端窗口后仍会继续运行）！\n👉 已在 Chrome 打开收藏库，现在可以直接关闭此窗口。\n'
);
EOF
sleep 2
exit 0
