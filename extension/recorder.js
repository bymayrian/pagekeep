import { post, upload, report, libraryTab } from './api.js';
import { recordLastError, openGitHubIssue } from './feedback.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
let itemID = params.get('itemId') || '';
const targetTabId = Number(params.get('tabId') || 0);
const targetWindowId = Number(params.get('windowId') || 0);
const pageTitle = params.get('title') || '浏览器操作录屏';
const captureMode = params.get('mode') || 'window';
const needCover = params.get('needCover') === '1';

$('recTitle').textContent = pageTitle;

chrome.storage.local.get('theme').then(({ theme }) => {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
});

let recorder = null;
let stream = null;
let chunks = [];
let startedAt = 0;
let timerId = null;
let coverTimerId = null;
let liveVideo = null;
let latestCoverBlob = null;
let saving = false;
let lastRecError = '';

async function grabCoverFrame() {
  if (!liveVideo || !liveVideo.videoWidth || !liveVideo.videoHeight) return;
  try {
    const w = Math.min(720, liveVideo.videoWidth);
    const h = Math.max(1, Math.round(w * liveVideo.videoHeight / liveVideo.videoWidth));
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(liveVideo, 0, 0, w, h);
    latestCoverBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.84 });
  } catch {}
}

function formatClock(seconds) {
  const m = String(Math.floor(seconds / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `REC ${m}:${s}`;
}

function pickMimeType() {
  // Prefer VP9/VP8 WebM: handles dynamic window/tab resizing without macOS VideoToolbox -12909 decode errors,
  // and plays back inline in Chrome with crisp Retina clarity.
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

async function setSessionState(active, message) {
  if (active) {
    await chrome.storage.session.set({
      browserRec: { active: true, mode: 'window', itemID, startedAt: Date.now() },
      job: { busy: false, message: '正在录制浏览器操作… 完成后点击停止。', at: Date.now() }
    });
    await chrome.action.setBadgeText({ text: 'REC' });
    await chrome.action.setBadgeBackgroundColor({ color: '#d93829' });
  } else {
    await chrome.storage.session.remove('browserRec');
    await chrome.action.setBadgeText({ text: '' });
    if (message) {
      await chrome.storage.session.set({ job: { busy: false, message, itemID, at: Date.now() } });
    }
  }
}

async function showError(msg, reportable = true) {
  const el = $('recStatus');
  el.hidden = false;
  report(el, msg, true);
  lastRecError = reportable ? msg : '';
  $('recFeedbackBar').hidden = !reportable;
  if (reportable) {
    recordLastError({ message: msg, mode: 'windowRecord' });
  }
}

$('recReportBtn').onclick = () => openGitHubIssue({
  kind: 'bug',
  mode: 'windowRecord',
  errorMessage: lastRecError
});

async function finalizeRecording(ext, settings) {
  if (saving) return;
  saving = true;
  clearInterval(timerId);
  clearInterval(coverTimerId);
  $('recTimer').textContent = '正在保存…';
  $('finishBtn').disabled = true;
  try {
    if (needCover && !latestCoverBlob) await grabCoverFrame();
    if (liveVideo) { liveVideo.pause(); liveVideo.srcObject = null; liveVideo = null; }
    stream?.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: recorder?.mimeType || `video/${ext}` });
    if (!blob.size) throw new Error('未采集到有效画面，请重试。');
    const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    await upload(itemID, blob, `浏览器录屏.${ext}`, 'video', {
      outputWidth: settings.width || 0,
      outputHeight: settings.height || 0,
      fpsNumerator: Math.round(settings.frameRate || 60),
      fpsDenominator: 1,
      durationEstimate: durationSec,
      mode: 'window'
    });
    if (needCover && latestCoverBlob) {
      await upload(itemID, latestCoverBlob, '封面.jpg', 'cover').catch(() => {});
    }
    await setSessionState(false, '✓ 浏览器录屏已保存到收藏库！');
    $('activeStage').hidden = true;
    $('doneStage').hidden = false;
    $('recTimer').textContent = '已保存';
    $('recTimer').dataset.ok = 'true';
    setTimeout(() => window.close(), 2200);
  } catch (e) {
    saving = false;
    $('finishBtn').disabled = false;
    await setSessionState(false);
    await showError(e.message);
  }
}

$('pickBtn').onclick = async () => {
  $('recStatus').hidden = true;
  $('recFeedbackBar').hidden = true;
  $('pickBtn').disabled = true;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: captureMode === 'tab' ? 'browser' : 'window',
        cursor: 'always',
        width: { ideal: 3840 },
        height: { ideal: 2160 },
        frameRate: { ideal: 60, max: 60 }
      },
      audio: true,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include'
    });

    // Only create the collection record AFTER the user actually confirms sharing (never leave ghost empty items on cancel!)
    if (!itemID) {
      const { pendingRec } = await chrome.storage.session.get('pendingRec');
      const payload = pendingRec?.itemPayload || { url: `https://recording.pagekeep.local/${Date.now()}`, title: pageTitle };
      const created = await post('/api/items', payload);
      itemID = created.id;
      if (pendingRec?.coverDataUrl && !created.assets?.some(a => a.kind === 'cover')) {
        try {
          const bin = atob(pendingRec.coverDataUrl.slice(pendingRec.coverDataUrl.indexOf(',') + 1));
          const coverBlob = new Blob([Uint8Array.from(bin, c => c.charCodeAt(0))], { type: 'image/jpeg' });
          await upload(itemID, coverBlob, '封面.jpg', 'cover');
        } catch {}
      }
      await chrome.storage.session.remove('pendingRec').catch(() => {});
    }
    const videoTrack = stream.getVideoTracks()[0];
    const settings = videoTrack.getSettings?.() || {};
    const pixels = (settings.width || 1920) * (settings.height || 1080);
    const bitrate = pixels > 2_200_000 ? 16_000_000 : 10_000_000;
    const { mime, ext } = pickMimeType();
    chunks = [];
    recorder = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: bitrate
    });
    recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => finalizeRecording(ext, settings);
    videoTrack.addEventListener('ended', () => {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    });

    recorder.start(500);
    startedAt = Date.now();
    await setSessionState(true);

    if (needCover) {
      liveVideo = document.createElement('video');
      liveVideo.muted = true;
      liveVideo.playsInline = true;
      liveVideo.srcObject = stream;
      liveVideo.play().catch(() => {});
      setTimeout(grabCoverFrame, 1200);
      coverTimerId = setInterval(grabCoverFrame, 2500);
    }

    $('setupStage').hidden = true;
    $('activeStage').hidden = false;
    if (settings.width && settings.height) {
      const fps = Math.round(settings.frameRate || 60);
      $('activeSpec').textContent = `正在录制 · ${settings.width} × ${settings.height} · ${fps}fps`;
    }
    $('recTimer').textContent = 'REC 00:00';
    $('recTimer').dataset.ok = 'false';
    timerId = setInterval(() => {
      $('recTimer').textContent = formatClock(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);

    // Jump right back to the user's target webpage tab so they can immediately scroll, click, and open new tabs!
    if (targetWindowId) await chrome.windows.update(targetWindowId, { focused: true }).catch(() => {});
    if (targetTabId) await chrome.tabs.update(targetTabId, { active: true }).catch(() => {});
  } catch (e) {
    $('pickBtn').disabled = false;
    if (e.name === 'NotAllowedError') {
      await showError('已取消选择画面。准备好后可再次点击上方按钮。', false);
    } else {
      await showError(e.message || '无法启动录屏（请检查系统「屏幕录制」权限是否已对 Google Chrome 开启）。', true);
    }
  }
};

$('finishBtn').onclick = () => {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
};

$('viewLibBtn').onclick = async () => {
  await libraryTab();
  window.close();
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.type === 'stopBrowserRecord') {
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
      reply({ ok: true });
    } else {
      reply({ error: '当前没有进行中的网页录屏。' });
    }
    return true;
  }
});

window.addEventListener('beforeunload', () => {
  if (recorder && recorder.state !== 'inactive' && !saving) {
    stream?.getTracks().forEach(t => t.stop());
    chrome.storage.session.remove('browserRec');
    chrome.action.setBadgeText({ text: '' });
  }
});
