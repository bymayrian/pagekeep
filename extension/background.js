import { api, post, upload } from './api.js';
import { inspectPage, selectRegion } from './page.js';
import {
  CAPTURE_ENGINE,
  wait,
  inject,
  setJobState,
  activeTab,
  captureVisibleBlob,
  ensureCover,
  runDirectCapture
} from './capture.js';

async function prepareRun(input) {
  const tab = await activeTab(input.tabID);
  if (!/^https?:\/\//.test(tab.url || '')) throw new Error('请在普通网页使用留页。');
  if (!['viewport', 'full', 'region', 'archive', 'resources', 'record', 'browserRecord'].includes(input.mode)) {
    throw new Error('不支持的保存方式。');
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const itemPayload = {
    url: tab.url,
    title: title || tab.title,
    ...(input.titleEdited === true && title ? { titleEdited: true } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.tags ? { tags: input.tags } : {})
  };
  if (input.mode === 'region') {
    const token = crypto.randomUUID();
    await chrome.storage.session.set({ selection: { token, itemPayload, tabID: tab.id, url: tab.url, startedAt: Date.now() } });
    await inject(tab.id, selectRegion, [token]);
    await setJobState({ busy: true, tabID: tab.id, selecting: true, message: '在网页上拖动选择区域，Esc 取消。' });
    return { tab, item: null, itemPayload };
  }
  if (['viewport', 'full', 'archive', 'resources'].includes(input.mode)) {
    return { tab, item: null, itemPayload };
  }
  const item = await post('/api/items', itemPayload);
  if (input.mode === 'browserRecord') {
    await ensureCover(item, await captureVisibleBlob(tab.id)).catch(() => {});
    const url = chrome.runtime.getURL(`recorder.html?itemId=${encodeURIComponent(item.id)}&tabId=${tab.id}&windowId=${tab.windowId}&title=${encodeURIComponent(item.title)}`);
    await chrome.tabs.create({ url, active: true });
    await setJobState({ busy: false, tabID: tab.id, message: '已在录屏小窗准备就绪，请选择画面开始。', itemID: item.id });
  }
  return { tab, item, itemPayload };
}

async function executeRun(input, tab, item) {
  if (input.mode === 'region' || input.mode === 'browserRecord') return;
  if (['viewport', 'full', 'archive', 'resources'].includes(input.mode)) {
    await runDirectCapture(input);
    return;
  }
  if (input.mode === 'record') {
    await ensureCover(item, await captureVisibleBlob(tab.id));
    await post('/api/obs/start', { itemID: item.id, previewConfirmed: input.previewConfirmed });
    await chrome.action.setBadgeText({ text: 'REC' });
    await chrome.action.setBadgeBackgroundColor({ color: '#b6382d' });
    await setJobState({ busy: false, tabID: tab.id, message: '正在录制。可以关闭面板并操作网站，完成后点击停止。', itemID: item.id });
  }
}

async function finishRegion(message, sender) {
  const { selection } = await chrome.storage.session.get('selection');
  if (!selection || selection.token !== message.token || sender.tab?.id !== selection.tabID) throw new Error('选区已过期。');
  await chrome.storage.session.remove('selection');
  if (!message.selection) return setJobState({ busy: false, tabID: selection.tabID, message: '已取消局部截图。' });
  const tab = await activeTab(selection.tabID);
  if (tab.url !== selection.url) throw new Error('网页已经改变，请重新选择区域。');
  await wait(250);
  const blob = await captureVisibleBlob(tab.id);
  const image = await createImageBitmap(blob);
  const r = message.selection;
  const scale = image.width / r.viewportWidth;
  const x = Math.max(0, Math.round(r.x * scale));
  const y = Math.max(0, Math.round(r.y * scale));
  const w = Math.min(image.width - x, Math.round(r.width * scale));
  const h = Math.min(image.height - y, Math.round(r.height * scale));
  if (w < 1 || h < 1 || !Number.isFinite(w * h)) throw new Error('选区无效，请重新截图。');
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').drawImage(image, x, y, w, h, 0, 0, w, h);
  image.close();
  const cropped = await canvas.convertToBlob({ type: 'image/png' });
  const item = selection.item || await post('/api/items', selection.itemPayload);
  await upload(item.id, cropped, '局部截图.png', 'screenshot', { width: w, height: h, mode: 'region' });
  await ensureCover(item, cropped);
  await setJobState({ busy: false, tabID: tab.id, message: '✓ 局部截图已保存。', itemID: item.id });
}

const failure = (e, tabID) => setJobState({ busy: false, error: true, ...(tabID ? { tabID } : {}), message: e.message });
let accepting = false;
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'ping') {
    reply({ ok: true, engine: CAPTURE_ENGINE, version: chrome.runtime.getManifest().version });
    return;
  }
  if (message.type === 'regionDone') {
    finishRegion(message, sender).then(() => reply({ ok: true }), e => { failure(e, sender.tab?.id); reply({ error: e.message }); });
    return true;
  }
  if (message.type === 'offscreenFinished') {
    (async () => {
      await chrome.storage.session.remove('browserRec');
      await chrome.action.setBadgeText({ text: '' });
      if (message.ok) await setJobState({ busy: false, message: '✓ 网页录屏已保存到收藏库！', itemID: message.itemID });
      else await failure(new Error(message.error || '录屏保存失败。'));
      await chrome.offscreen.closeDocument().catch(() => {});
    })();
    return;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (message.type === 'inspect') {
    inject(message.tabID, inspectPage).then(result => reply({ result }), e => reply({ error: e.message }));
    return true;
  }
  if (message.type === 'run') {
    if (accepting) { reply({ error: '当前采集还未结束。' }); return; }
    accepting = true;
    let replied = false;
    (async () => {
      const { job } = await chrome.storage.session.get('job');
      if (job?.busy && Date.now() - job.at < 120000) throw new Error('当前采集还未结束。');
      await setJobState({ busy: true, tabID: message.tabID, message: '正在连接本地助手并准备保存…' });
      const { tab, item } = await prepareRun(message);
      accepting = false;
      replied = true;
      reply({ ok: true });
      await executeRun(message, tab, item);
    })().catch(e => {
      accepting = false;
      failure(e, message.tabID);
      if (!replied) reply({ error: e.message });
    });
    return true;
  }
  if (message.type === 'stop') {
    post('/api/obs/stop').then(async () => {
      await chrome.action.setBadgeText({ text: '' });
      await setJobState({ busy: false, message: '录像已保存到本地收藏库。' });
      reply({ ok: true });
    }, e => reply({ error: e.message }));
    return true;
  }
});

chrome.alarms.create('recordBadge', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async () => {
  const { browserRec } = await chrome.storage.session.get('browserRec');
  if (browserRec?.active) {
    await chrome.action.setBadgeText({ text: 'REC' });
  } else {
    try {
      const s = await api('/api/status');
      await chrome.action.setBadgeText({ text: s.recording ? 'REC' : '' });
    } catch { /* Disconnected helper does not change OBS recording. */ }
  }
  const { job } = await chrome.storage.session.get('job');
  if (job?.busy && Date.now() - job.at > 120000) {
    await failure(new Error('采集已中断，请重新打开网页后重试；已保存的文件仍在收藏库。'), job.tabID);
  }
});
