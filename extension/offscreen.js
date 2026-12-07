import { vault } from './vault.js';

const BASE = 'http://127.0.0.1:38477';
let recorder = null;
let stream = null;
let audioCtx = null;
let chunks = [];
let startedAt = 0;
let savePromise = null;
let currentMeta = null;

function pickMimeType() {
  // Prefer VP9/VP8 WebM: handles dynamic Chrome tab height changes (such as the sharing infobar
  // appearing/disappearing) without crashing macOS VideoToolbox H.264 decoder (-12909).
  const candidates = [
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm;codecs=vp8,opus', 'webm'],
    ['video/webm', 'webm'],
    ['video/mp4', 'mp4']
  ];
  for (const [mime, ext] of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return { mime: '', ext: 'webm' };
}

async function saveBlob(meta, blob, ext, width, height, durationSec) {
  const name = `网页录屏.${ext}`;
  const details = {
    outputWidth: width,
    outputHeight: height,
    fpsNumerator: 60,
    fpsDenominator: 1,
    durationEstimate: durationSec,
    mode: 'tabCapture'
  };
  if (meta.useHelper && meta.token) {
    try {
      const qs = new URLSearchParams({ name, kind: 'video', details: JSON.stringify(details) });
      const r = await fetch(`${BASE}/api/items/${meta.itemID}/assets?${qs}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${meta.token}`, 'Content-Type': 'application/octet-stream' },
        body: blob,
        signal: AbortSignal.timeout(60000)
      });
      if (r.ok) return await r.json();
    } catch {}
  }
  return vault.addAsset(meta.itemID, blob, { name, kind: 'video', details });
}

async function cleanupMedia() {
  try { stream?.getTracks().forEach(t => t.stop()); } catch {}
  try { await audioCtx?.close(); } catch {}
  stream = null;
  audioCtx = null;
}

async function startCapture(msg) {
  if (recorder && recorder.state !== 'inactive') throw new Error('已有录制正在进行。');
  await cleanupMedia();
  chunks = [];
  currentMeta = msg;

  const w = Math.max(640, Math.min(3840, msg.width || 1920)) & ~1;
  const h = Math.max(360, Math.min(2160, msg.height || 1080)) & ~1;

  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: msg.streamId
      }
    },
    video: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: msg.streamId,
        minWidth: w,
        maxWidth: w,
        minHeight: h,
        maxHeight: h,
        maxFrameRate: 60
      }
    }
  });

  // Play captured tab audio back to speakers so the webpage does not go silent during recording
  if (stream.getAudioTracks().length > 0) {
    audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    source.connect(audioCtx.destination);
  }

  const videoTrack = stream.getVideoTracks()[0];
  const actual = videoTrack.getSettings?.() || {};
  const actualW = actual.width || w;
  const actualH = actual.height || h;
  const bitrate = actualW * actualH > 2_200_000 ? 16_000_000 : 10_000_000;
  const { mime, ext } = pickMimeType();

  recorder = new MediaRecorder(stream, {
    ...(mime ? { mimeType: mime } : {}),
    videoBitsPerSecond: bitrate
  });
  recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };

  let resolveSaved, rejectSaved;
  savePromise = new Promise((res, rej) => { resolveSaved = res; rejectSaved = rej; });

  recorder.onstop = async () => {
    try {
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const blob = new Blob(chunks, { type: recorder?.mimeType || `video/${ext}` });
      await cleanupMedia();
      if (!blob.size) throw new Error('未采集到有效视频画面。');
      const asset = await saveBlob(currentMeta, blob, ext, actualW, actualH, durationSec);
      resolveSaved(asset);
      chrome.runtime.sendMessage({ type: 'offscreenFinished', ok: true, itemID: currentMeta.itemID }).catch(() => {});
    } catch (err) {
      rejectSaved(err);
      chrome.runtime.sendMessage({ type: 'offscreenFinished', ok: false, error: err.message }).catch(() => {});
    } finally {
      recorder = null;
      chunks = [];
    }
  };

  videoTrack.addEventListener('ended', () => {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  });

  recorder.start(1000);
  startedAt = Date.now();
  return { ok: true, width: actualW, height: actualH };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.type === 'startOffscreenRecord') {
    startCapture(msg).then(res => reply(res), err => reply({ error: err.message || '启动录屏失败' }));
    return true;
  }
  if (msg.type === 'stopBrowserRecord' && recorder) {
    (async () => {
      if (recorder.state !== 'inactive') recorder.stop();
      await savePromise;
      reply({ ok: true });
    })().catch(err => reply({ error: err.message || '保存录像失败' }));
    return true;
  }
});
