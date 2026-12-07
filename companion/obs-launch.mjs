import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { obsError } from './obs.mjs';

export async function isOBSInstalled() {
  if (process.platform !== 'darwin') return true;
  for (const candidate of ['/Applications/OBS.app', path.join(os.homedir(), 'Applications/OBS.app')]) {
    try { await access(candidate); return true; } catch {}
  }
  return false;
}

export async function launchOBS({ background = false, timeoutMs = 5000 } = {}) {
  if (process.platform !== 'darwin') throw obsError('OBS_LAUNCH_FAILED', '自动打开 OBS 目前仅支持 macOS，请手动打开 OBS。');
  if (!(await isOBSInstalled())) {
    throw obsError('OBS_LAUNCH_FAILED', '未检测到 OBS Studio。你可以直接使用免安装的「网页直接录屏」，或先前往 obsproject.com 下载安装 OBS。');
  }
  const args = [...(background ? ['-g'] : []), '-a', 'OBS'];
  try {
    await new Promise((resolve, reject) => execFile('/usr/bin/open', args, { timeout: Math.max(1, Math.min(timeoutMs, 5000)), maxBuffer: 32768 }, error => error ? reject(error) : resolve()));
  } catch {
    throw obsError('OBS_LAUNCH_FAILED', '未能打开 OBS，请确认已经安装 OBS，并尝试手动打开后重试。');
  }
}

export class OBSConnector {
  constructor(client, { launcher = launchOBS, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, timeoutMs = 20000, retryDelayMs = 500, attemptTimeoutMs = 2500 } = {}) {
    this.client = client; this.launcher = launcher; this.sleep = sleep; this.now = now;
    this.timeoutMs = timeoutMs; this.retryDelayMs = retryDelayMs; this.attemptTimeoutMs = attemptTimeoutMs;
  }
  connect() {
    if (this.pending) return this.pending;
    this.pending = this.ensureConnected().finally(() => { this.pending = null; });
    return this.pending;
  }
  async ensureConnected() {
    const deadline = this.now() + this.timeoutMs;
    const unavailable = () => obsError('OBS_UNAVAILABLE', 'OBS 已尝试打开，但控制连接仍未就绪。请切到 OBS 窗口（若弹出安全模式提示请先确认），并在「工具 → WebSocket 服务器设置」中开启服务器。');
    const attempt = async () => {
      const remaining = deadline - this.now();
      if (remaining <= 0) throw unavailable();
      await this.client.connect({ timeoutMs: Math.min(this.attemptTimeoutMs, remaining) });
      return { connected: true };
    };
    try { return await attempt(); }
    catch (error) { if (error.code !== 'OBS_UNAVAILABLE') throw error; }
    try { await this.launcher({ background: true, timeoutMs: Math.max(1, deadline - this.now()) }); }
    catch (error) { if (error.code === 'OBS_LAUNCH_FAILED') throw error; throw obsError('OBS_LAUNCH_FAILED', '未能在后台打开 OBS，请手动打开后重试。'); }
    while (this.now() < deadline) {
      try { return await attempt(); }
      catch (error) { if (error.code !== 'OBS_UNAVAILABLE') throw error; }
      const remaining = deadline - this.now();
      if (remaining > 0) await this.sleep(Math.min(this.retryDelayMs, remaining));
    }
    throw unavailable();
  }
}
