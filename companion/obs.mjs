import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { readJSON, writeJSON } from './store.mjs';

export function authentication(password, salt, challenge) {
  const hash = s => createHash('sha256').update(s).digest('base64');
  return hash(hash(password + salt) + challenge);
}
export function obsError(code, message, status = 503) { return Object.assign(new Error(message), { code, status }); }
export class OBSClient {
  constructor(config) { this.config = config; this.pending = new Map(); }
  async connect({ timeoutMs = 7000 } = {}) {
    if (this.ready && this.socket?.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.config.obsPort || 4455}`);
      this.socket = ws;
      let failed = false;
      const fail = error => { failed = true; clearTimeout(timer); reject(error); if (this.socket !== ws) return; this.ready = false; for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(new Error(error.message), { code: error.code, status: error.status, requestType: p.type })); } this.pending.clear(); };
      const timer = setTimeout(() => { fail(obsError('OBS_UNAVAILABLE', '连接 OBS 超时，请检查“工具 → WebSocket 服务器设置”。')); ws.close(); }, timeoutMs);
      ws.addEventListener('message', e => {
        if (failed || this.socket !== ws) return;
        let message; try { message = JSON.parse(e.data); } catch { return; }
        const { op, d } = message;
        if (op === 0) {
          const identify = { rpcVersion: 1, eventSubscriptions: 64 };
          if (d.authentication) {
            if (!this.config.obsPassword) { fail(obsError('OBS_AUTH_REQUIRED', 'OBS 需要服务器密码，请在留页设置中填写 OBS WebSocket 密码。', 409)); ws.close(); return; }
            identify.authentication = authentication(this.config.obsPassword, d.authentication.salt, d.authentication.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d: identify }));
        } else if (op === 2) { clearTimeout(timer); this.ready = true; resolve(); }
        else if (op === 7) {
          const p = this.pending.get(d.requestId); if (!p) return;
          clearTimeout(p.timer); this.pending.delete(d.requestId);
          if (d.requestStatus.result) p.resolve(d.responseData || {});
          else p.reject(Object.assign(obsError('OBS_REQUEST_FAILED', `OBS ${p.type}：${d.requestStatus.comment || d.requestStatus.code}`, 400), { requestType: p.type, requestStatusCode: d.requestStatus.code }));
        } else if (op === 5) this.onEvent?.(d);
      });
      ws.addEventListener('error', () => fail(obsError('OBS_UNAVAILABLE', this.ready ? 'OBS 连接已断开，请检查 OBS 后重新连接。' : '无法连接 OBS，请检查 WebSocket 服务器是否启用。')));
      ws.addEventListener('close', e => fail(e.code === 4009 ? obsError('OBS_AUTH_FAILED', 'OBS 密码不正确，请在留页设置中重新填写。', 409) : obsError('OBS_UNAVAILABLE', 'OBS 连接已断开，请重新连接。')));
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }
  async call(type, data = {}) {
    await this.connect();
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(Object.assign(obsError('OBS_REQUEST_TIMEOUT', `OBS ${type} 超时。请检查 OBS 后重试。`), { requestType: type })); }, 12000);
      this.pending.set(requestId, { resolve, reject, timer, type });
      this.socket.send(JSON.stringify({ op: 6, d: { requestType: type, requestId, requestData: data } }));
    });
  }
  close() { this.ready = false; this.socket?.close(); }
}

export class Recorder {
  constructor(client, library, stateDir) {
    this.client = client; this.library = library; this.stateDir = stateDir; this.queue = Promise.resolve();
    this.client.onEvent = d => {
      if (d.eventType === 'RecordStateChanged' && d.eventData.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED') {
        this.stoppedPath = d.eventData.outputPath;
        this.serial(() => this.finish(d.eventData.outputPath)).catch(e => { this.lastError = e.message; });
      }
    };
  }
  serial(fn) { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }
  async init() { this.session = await readJSON(path.join(this.stateDir, 'recording.json'), null); }
  async persist() { await writeJSON(path.join(this.stateDir, 'recording.json'), this.session); }
  async waitForRecord(active, timeout) {
    const deadline = Date.now() + timeout;
    do {
      const status = await this.client.call('GetRecordStatus');
      if (status.outputActive === active) return status;
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    throw new Error(active ? 'OBS 尚未开始录制，请检查 OBS 的提示后重试。' : 'OBS 尚未完成停止，录制会话已保留，请稍后再点击停止并保存。');
  }
  async restoreDirectory(session) {
    const profile = (await this.client.call('GetProfileList')).currentProfileName;
    const current = (await this.client.call('GetRecordDirectory')).recordDirectory;
    if ((session.profile && profile !== session.profile) || path.resolve(current) !== path.resolve(session.directory)) {
      this.lastError = 'OBS 配置或录制目录已另行修改，已保留新设置。'; return;
    }
    // SetRecordDirectory writes BOTH SimpleOutput and AdvOut. Restore each original value.
    if (session.directoryParameters) {
      for (const parameter of session.directoryParameters) await this.client.call('SetProfileParameter', parameter);
    } else await this.client.call('SetRecordDirectory', { recordDirectory: session.oldDirectory });
  }
  async status(preview = false) {
    let [version, video, record, scene, profile] = await Promise.all([
      this.client.call('GetVersion'), this.client.call('GetVideoSettings'), this.client.call('GetRecordStatus'), this.client.call('GetCurrentProgramScene'), this.client.call('GetProfileList')
    ]);
    if (this.session && !record.outputActive) {
      record = await this.serial(async () => {
        // A queued start may have activated the output since the initial snapshot.
        const current = await this.client.call('GetRecordStatus');
        if (this.session && !current.outputActive) await this.recover();
        return current;
      });
    }
    let image;
    if (preview) image = (await this.client.call('GetSourceScreenshot', { sourceName: scene.currentProgramSceneName, imageFormat: 'jpeg', imageWidth: 640, imageCompressionQuality: 75 })).imageData;
    const quality = await this.client.call('GetProfileParameter', { parameterCategory: 'SimpleOutput', parameterName: 'RecQuality' });
    return { connected: true, version: version.obsVersion, video, record, scene: scene.currentProgramSceneName, profile: profile.currentProfileName, quality: quality.parameterValue || quality.defaultParameterValue, image, session: this.session, lastError: this.lastError, canRecord: version.availableRequests.includes('SetRecordDirectory') };
  }
  async idle() {
    const state = await this.client.call('GetRecordStatus');
    if (state.outputActive || this.session) throw new Error('请先结束当前录制。');
    for (const name of ['GetStreamStatus', 'GetReplayBufferStatus', 'GetVirtualCamStatus']) {
      let s;
      try { s = await this.client.call(name); }
      catch (error) {
        // OBS returns InvalidResourceState (604) when either optional output is absent.
        // Restrict this exception to those exact status requests; transport errors still fail.
        if (['GetReplayBufferStatus', 'GetVirtualCamStatus'].includes(name) && error.requestType === name && error.requestStatusCode === 604) continue;
        throw error;
      }
      if (s.outputActive) throw new Error('OBS 正在直播、缓存回放或输出虚拟摄像头，请先结束输出。');
    }
  }
  async quality(restore = false) {
    return this.serial(async () => {
      await this.idle();
      const backupFile = path.join(this.stateDir, 'quality-backup.json');
      const profile = (await this.client.call('GetProfileList')).currentProfileName;
      if (restore) {
        const backup = await readJSON(backupFile, null);
        if (!backup) throw new Error('没有可恢复的画质设置。');
        if (backup.profile !== profile) throw new Error(`请先在 OBS 切回“${backup.profile}”配置再恢复。`);
        for (const p of backup.parameters) await this.client.call('SetProfileParameter', p);
        await this.client.call('SetVideoSettings', backup.video);
        await unlink(backupFile); return { restored: true, restartRequired: true };
      }
      const old = await readJSON(backupFile, null);
      if (old) throw new Error('已保存一份原配置，请先恢复后再应用预设。');
      const video = await this.client.call('GetVideoSettings');
      const spec = [['Output', 'Mode', 'Simple'], ['SimpleOutput', 'RecQuality', 'HQ'], ['SimpleOutput', 'RecFormat2', 'hybrid_mp4']];
      const parameters = [];
      for (const [parameterCategory, parameterName] of spec) {
        const v = await this.client.call('GetProfileParameter', { parameterCategory, parameterName });
        parameters.push({ parameterCategory, parameterName, parameterValue: v.parameterValue ?? v.defaultParameterValue });
      }
      const settings = (({ baseWidth, baseHeight, outputWidth, outputHeight, fpsNumerator, fpsDenominator }) => ({ baseWidth, baseHeight, outputWidth, outputHeight, fpsNumerator, fpsDenominator }))(video);
      await writeJSON(backupFile, { profile, parameters, video: settings });
      try {
        for (const [parameterCategory, parameterName, parameterValue] of spec) await this.client.call('SetProfileParameter', { parameterCategory, parameterName, parameterValue });
        await this.client.call('SetVideoSettings', { outputWidth: video.baseWidth, outputHeight: video.baseHeight, fpsNumerator: 60, fpsDenominator: 1 });
      } catch (error) {
        for (const p of parameters) await this.client.call('SetProfileParameter', p).catch(() => {});
        await this.client.call('SetVideoSettings', settings).catch(() => {});
        throw error;
      }
      // OBS stores profile parameters without rebuilding its output encoders/muxer.
      // Restart OBS before recording so quality, format and output mode take effect.
      return { applied: true, width: video.baseWidth, height: video.baseHeight, fps: 60, restartRequired: true };
    });
  }
  async start(itemID, previewConfirmed) {
    return this.serial(async () => {
      if (!previewConfirmed) throw new Error('请先查看 OBS 画面预览，确认捕获的是目标网站。');
      await this.idle();
      await this.library.get(itemID);
      const video = await this.client.call('GetVideoSettings');
      const oldDirectory = (await this.client.call('GetRecordDirectory')).recordDirectory;
      const profile = (await this.client.call('GetProfileList')).currentProfileName;
      const mode = (await this.client.call('GetProfileParameter', { parameterCategory: 'Output', parameterName: 'Mode' })).parameterValue;
      if (mode === 'Advanced') {
        const type = await this.client.call('GetProfileParameter', { parameterCategory: 'AdvOut', parameterName: 'RecType' });
        if ((type.parameterValue || type.defaultParameterValue) !== 'Standard') throw new Error('OBS 当前为自定义 FFmpeg 输出，请先切换为标准录制。');
      }
      const directoryParameters = [];
      for (const [parameterCategory, parameterName] of [['SimpleOutput', 'FilePath'], ['AdvOut', 'RecFilePath']]) {
        const value = await this.client.call('GetProfileParameter', { parameterCategory, parameterName });
        directoryParameters.push({ parameterCategory, parameterName, parameterValue: value.parameterValue ?? value.defaultParameterValue ?? null });
      }
      const directory = path.join(this.library.dir(itemID), `录像-${Date.now()}`);
      await mkdir(directory, { recursive: true });
      this.stoppedPath = null; this.lastError = null;
      this.session = { itemID, directory, oldDirectory, directoryParameters, profile, video, startedAt: Date.now(), phase: 'starting' };
      await this.persist();
      try {
        await this.client.call('SetRecordDirectory', { recordDirectory: directory });
        await this.client.call('StartRecord');
        await this.waitForRecord(true, 10000);
        this.session.phase = 'recording'; await this.persist(); return this.session;
      } catch (error) {
        // A lost StartRecord response can still mean recording started. Preserve ownership until checked.
        const status = await this.client.call('GetRecordStatus').catch(() => null);
        if (status && !status.outputActive) { await this.restoreDirectory(this.session); this.session = null; await this.persist(); }
        throw error;
      }
    });
  }
  async stop() {
    return this.serial(async () => {
      if (!this.session) throw new Error('当前没有由留页启动的录制。');
      const state = await this.client.call('GetRecordStatus');
      if (!state.outputActive) return this.recover();
      const current = (await this.client.call('GetRecordDirectory')).recordDirectory;
      if (path.resolve(current) !== path.resolve(this.session.directory)) throw new Error('OBS 录制目录已改变，请在 OBS 内结束录制后再整理。');
      const elapsed = Date.now() - this.session.startedAt;
      if (state.outputDuration > 0 && Math.abs(elapsed - state.outputDuration) > 15000) throw new Error('当前录像时长与本次会话不一致，请在 OBS 内结束录制后再整理。');
      const result = await this.client.call('StopRecord');
      await this.waitForRecord(false, 30000);
      return this.finish(this.stoppedPath || result.outputPath);
    });
  }
  async recover() {
    if (!this.session) return null;
    const entries = await readdir(this.session.directory);
    const videos = entries.filter(f => /\.(mp4|mov|mkv|webm|flv)$/i.test(f));
    if (!videos.length) {
      if (this.session.phase === 'starting') { await this.restoreDirectory(this.session); this.session = null; await this.persist(); return null; }
      throw new Error('尚未找到录像文件，请检查 OBS；收藏会话已保留。');
    }
    return this.finish(path.join(this.session.directory, videos[videos.length - 1]));
  }
  async finish(outputPath) {
    if (!this.session || !outputPath) return null;
    const session = this.session;
    if (path.dirname(path.resolve(outputPath)) !== path.resolve(session.directory)) throw new Error('录像来源与本次录制不一致，未自动归档。');
    // Register every split file, not just the final segment.
    let asset;
    for (const name of await readdir(session.directory)) if (/\.(mp4|mov|mkv|webm|flv)$/i.test(name)) {
      const file = path.join(session.directory, name); if (!(await stat(file)).size) continue;
      asset = await this.library.registerVideo(session.itemID, file, { ...session.video, durationEstimate: Math.round((Date.now() - session.startedAt) / 1000), verification: '文件已存在；尺寸和帧率来自录制设置，实际解码信息可在播放时检查' });
    }
    if (!asset) throw new Error('录像文件为空，请在 OBS 中检查。');
    await this.restoreDirectory(session);
    this.session = null; await this.persist(); return asset;
  }
}
