import { access, mkdir, writeFile, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LABEL = 'app.pagekeep.companion';
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverScript = path.join(project, 'companion/server.mjs');
const logDir = path.join(project, '.local');

function plistPath() {
  return path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildPlist() {
  const logOut = path.join(logDir, 'companion.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(process.execPath)}</string>
    <string>${xmlEscape(serverScript)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(project)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PAGEKEEP_NO_OPEN</key>
    <string>1</string>
    <key>PATH</key>
    <string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logOut)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logOut)}</string>
</dict>
</plist>
`;
}

function runLaunchctl(args) {
  return new Promise((resolve, reject) => {
    execFile('/bin/launchctl', args, { timeout: 6000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

export async function getAutostart() {
  if (process.platform !== 'darwin') return { supported: false, enabled: false };
  try {
    await access(plistPath());
    return { supported: true, enabled: true };
  } catch {
    return { supported: true, enabled: false };
  }
}

export async function setAutostart(enabled) {
  if (process.platform !== 'darwin') throw new Error('后台开机自启目前仅支持 macOS。');
  const file = plistPath();
  const domain = `gui/${process.getuid()}`;
  if (enabled) {
    await mkdir(path.dirname(file), { recursive: true });
    await mkdir(logDir, { recursive: true, mode: 0o700 });
    await writeFile(file, buildPlist(), 'utf8');
    await runLaunchctl(['bootout', domain, file]).catch(() => {});
    await runLaunchctl(['bootstrap', domain, file]).catch(async () => {
      await runLaunchctl(['load', '-w', file]);
    });
    return { supported: true, enabled: true };
  } else {
    await runLaunchctl(['bootout', domain, file]).catch(async () => {
      await runLaunchctl(['unload', '-w', file]).catch(() => {});
    });
    await unlink(file).catch(() => {});
    return { supported: true, enabled: false };
  }
}
