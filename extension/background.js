import { api, post, upload } from './api.js';
import { inspectPage, prepareFull, scrollFull, restoreFull, selectRegion } from './page.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
let lastCaptureAt = 0;
const inject = async (id, func, args = []) => (await chrome.scripting.executeScript({ target: { tabId: id }, func, args }))[0].result;
async function state(value) { await chrome.storage.session.set({ job: { ...value, at: Date.now() } }); }
async function active(tabID) {
  const tab = await chrome.tabs.get(tabID);
  const current = (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0];
  if (!current || current.id !== tabID) throw new Error('截图时请保持目标标签页在前台，再重试。');
  return tab;
}
async function visible(tabID) {
  // Chrome limits captureVisibleTab to two calls per second, including different modes.
  await wait(Math.max(0, 600 - (Date.now() - lastCaptureAt)));
  const tab = await active(tabID);
  lastCaptureAt = Date.now();
  const data = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const binary = atob(data.slice(data.indexOf(',') + 1));
  return new Blob([Uint8Array.from(binary, c => c.charCodeAt(0))], { type: 'image/png' });
}
async function cover(item, blob) {
  if (item.assets.some(a => a.kind === 'cover')) return;
  const image = await createImageBitmap(blob); const w = Math.min(720, image.width); const canvas = new OffscreenCanvas(w, Math.round(w * image.height / image.width));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height); image.close();
  await upload(item.id, await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 }), '封面.jpg', 'cover');
}
async function fullPage(tabID, item) {
  let info;
  try {
    info = await inject(tabID, prepareFull);
    await wait(700); let canvas; let ctx; let scale; let first;
    for (let target = 0; target < info.height; target += info.viewportHeight) {
      await active(tabID);
      const position = await inject(tabID, scrollFull, [target]); await wait(650);
      if (position.width !== info.width || position.height !== info.viewportHeight) throw new Error('窗口尺寸发生变化，请重新截图。');
      const blob = await visible(tabID); const bitmap = await createImageBitmap(blob);
      if (!canvas) {
        first = blob; scale = bitmap.width / info.width;
        const height = Math.round(info.height * scale);
        if (height > 32760 || height * bitmap.width > 64000000) { bitmap.close(); throw new Error('这张长图超过原画质拼接上限，请分段截图或使用网页存档。'); }
        canvas = new OffscreenCanvas(bitmap.width, height); ctx = canvas.getContext('2d');
      }
      if (bitmap.width !== canvas.width) { bitmap.close(); throw new Error('页面缩放发生变化，请重新截图。'); }
      ctx.drawImage(bitmap, 0, Math.round(position.y * scale)); bitmap.close();
      await state({ busy: true, message: `整页截图 ${Math.min(100, Math.round((position.y + info.viewportHeight) / info.height * 100))}%` });
      if (position.y + info.viewportHeight >= info.height) break;
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    await upload(item.id, blob, '整页截图.png', 'screenshot', { width: canvas.width, height: canvas.height, mode: 'full', scope: '开始截图时已加载的页面高度；固定栏只保留一次' });
    await cover(item, first);
  } finally { if (info) await inject(tabID, restoreFull).catch(() => {}); }
}
async function resources(tabID, item) {
  const page = await inject(tabID, inspectPage);
  await upload(item.id, new Blob([page.html], { type: 'text/html' }), '页面DOM.html', 'resource', { source: page.url });
  const results = []; let bytes = 0; const deadline = Date.now() + 150000;
  for (let i = 0; i < page.resources.length; i++) {
    const url = page.resources[i];
    if (Date.now() > deadline) { results.push({ url, status: 'skipped', reason: '本次资源采集达到 150 秒上限' }); continue; }
    if (bytes > 100 * 1024 * 1024) { results.push({ url, status: 'skipped', reason: '资源包达到 100MB 上限' }); continue; }
    try {
      const target = new URL(url);
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.origin === 'http://127.0.0.1:38477') throw new Error('跳过本地助手或无效地址');
      const permitted = await chrome.permissions.contains({ origins: [`${target.origin}/*`] });
      if (!permitted) throw new Error('未获得该资源域名的读取权限');
      const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(12000), referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (Number(response.headers.get('content-length')) > 15 * 1024 * 1024) throw new Error('单个资源超过 15MB');
      const reader = response.body.getReader(); const chunks = []; let size = 0;
      try { while (true) { const r = await reader.read(); if (r.done) break; size += r.value.byteLength; if (size > 15 * 1024 * 1024) throw new Error('单个资源超过 15MB'); chunks.push(r.value); } }
      finally { await reader.cancel().catch(() => {}); }
      const blob = new Blob(chunks); bytes += blob.size;
      const name = `${String(i + 1).padStart(3, '0')}-${decodeURIComponent(target.pathname.split('/').pop() || 'resource')}`;
      const asset = await upload(item.id, blob, name, 'resource', { source: url, mime: response.headers.get('content-type') });
      results.push({ url, file: asset.file, bytes: blob.size, status: 'saved' });
    } catch (e) { results.push({ url, status: 'failed', reason: e.message }); }
    await state({ busy: true, message: `前端资源 ${i + 1} / ${page.resources.length}` });
  }
  const saved = results.filter(r => r.status === 'saved').length;
  await upload(item.id, new Blob([JSON.stringify({ url: page.url, createdAt: new Date().toISOString(), saved, attempted: results.length, totalDiscovered: page.totalResources, note: '发布后的前端资源，供研究使用；不包含服务端源码。DOM 未重写依赖路径，不承诺独立运行。未下载 API 响应、Cookie 或存储数据。', results }, null, 2)]), '资源清单.json', 'manifest');
  return `已保存 DOM 和 ${saved} 个资源，${results.length - saved} 个未保存；详情见资源清单。`;
}
async function run(input) {
  const tab = await active(input.tabID);
  if (!/^https?:\/\//.test(tab.url || '')) throw new Error('请在普通网页使用留页。');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const item = await post('/api/items', { url: tab.url, title: title || tab.title, ...(input.titleEdited === true && title ? { titleEdited: true } : {}), ...(input.note ? { note: input.note } : {}), ...(input.tags ? { tags: input.tags } : {}) });
  if (input.mode === 'region') {
    const token = crypto.randomUUID();
    await chrome.storage.session.set({ selection: { token, item, tabID: tab.id, url: tab.url, startedAt: Date.now() } });
    await inject(tab.id, selectRegion, [token]);
    await state({ busy: true, selecting: true, message: '在网页上拖动选择区域，Esc 取消。' }); return;
  }
  let message = '已保存到本地收藏库。';
  if (input.mode === 'viewport') {
    const blob = await visible(tab.id); const bitmap = await createImageBitmap(blob);
    const details = { width: bitmap.width, height: bitmap.height, mode: 'viewport' }; bitmap.close();
    await upload(item.id, blob, '当前画面.png', 'screenshot', details); await cover(item, blob);
  } else if (input.mode === 'full') await fullPage(tab.id, item);
  else if (input.mode === 'archive') {
    const screenshot = await visible(tab.id); await cover(item, screenshot);
    // Start reading inside the API callback, before Chrome releases its temporary file reference.
    const bytes = await new Promise((resolve, reject) => {
      chrome.pageCapture.saveAsMHTML({ tabId: tab.id }, blob => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!blob?.size) return reject(new Error('Chrome 未生成网页存档，请刷新网页后重试。'));
        blob.arrayBuffer().then(resolve, reject);
      });
    });
    await upload(item.id, bytes, '网页存档.mhtml', 'archive', { replay: '未验证；保存当前已加载页面，复杂交互和视频可能无法离线使用' });
    message = '网页存档已保存，可在收藏页打开检查。';
  } else if (input.mode === 'resources') {
    await cover(item, await visible(tab.id)); message = await resources(tab.id, item);
  } else if (input.mode === 'record') {
    await cover(item, await visible(tab.id)); await post('/api/obs/start', { itemID: item.id, previewConfirmed: input.previewConfirmed });
    await chrome.action.setBadgeText({ text: 'REC' }); await chrome.action.setBadgeBackgroundColor({ color: '#b6382d' });
    message = '正在录制。可以关闭面板并操作网站，完成后点击停止。';
  } else throw new Error('不支持的保存方式。');
  await state({ busy: false, message, itemID: item.id });
}
async function finishRegion(message, sender) {
  const { selection } = await chrome.storage.session.get('selection');
  if (!selection || selection.token !== message.token || sender.tab?.id !== selection.tabID) throw new Error('选区已过期。');
  await chrome.storage.session.remove('selection');
  if (!message.selection) return state({ busy: false, message: '已取消局部截图。' });
  const tab = await active(selection.tabID); if (tab.url !== selection.url) throw new Error('网页已经改变，请重新选择区域。');
  await wait(250); const blob = await visible(tab.id); const image = await createImageBitmap(blob); const r = message.selection;
  const scale = image.width / r.viewportWidth;
  const x = Math.max(0, Math.round(r.x * scale)); const y = Math.max(0, Math.round(r.y * scale));
  const w = Math.min(image.width - x, Math.round(r.width * scale)); const h = Math.min(image.height - y, Math.round(r.height * scale));
  if (w < 1 || h < 1 || !Number.isFinite(w * h)) throw new Error('选区无效，请重新截图。');
  const canvas = new OffscreenCanvas(w, h); canvas.getContext('2d').drawImage(image, x, y, w, h, 0, 0, w, h); image.close();
  const cropped = await canvas.convertToBlob({ type: 'image/png' });
  await upload(selection.item.id, cropped, '局部截图.png', 'screenshot', { width: w, height: h, mode: 'region' }); await cover(selection.item, cropped);
  await state({ busy: false, message: '局部截图已保存。', itemID: selection.item.id });
}
const failure = e => state({ busy: false, error: true, message: e.message });
let accepting = false;
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'regionDone') { finishRegion(message, sender).then(() => reply({ ok: true }), e => { failure(e); reply({ error: e.message }); }); return true; }
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (message.type === 'inspect') { inject(message.tabID, inspectPage).then(result => reply({ result }), e => reply({ error: e.message })); return true; }
  if (message.type === 'run') {
    if (accepting) { reply({ error: '当前采集还未结束。' }); return; }
    accepting = true;
    (async () => {
      const { job } = await chrome.storage.session.get('job');
      if (job?.busy && Date.now() - job.at < 120000) throw new Error('当前采集还未结束。');
      await state({ busy: true, message: '正在准备保存…' });
      reply({ ok: true }); await run(message);
    })().catch(e => { failure(e); reply({ error: e.message }); }).finally(() => { accepting = false; }); return true;
  }
  if (message.type === 'stop') {
    post('/api/obs/stop').then(async () => { await chrome.action.setBadgeText({ text: '' }); await state({ busy: false, message: '录像已保存到本地收藏库。' }); reply({ ok: true }); }, e => reply({ error: e.message })); return true;
  }
});
chrome.alarms.create('recordBadge', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async () => {
  try { const s = await api('/api/status'); await chrome.action.setBadgeText({ text: s.recording ? 'REC' : '' }); }
  catch { /* Disconnected helper does not change OBS recording. */ }
  const { job } = await chrome.storage.session.get('job');
  if (job?.busy && Date.now() - job.at > 120000) await failure(new Error('采集已中断，请重新打开网页后重试；已保存的文件仍在收藏库。'));
});
