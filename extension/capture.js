import { post, upload } from './api.js';
import { inspectPage, prepareFull, scrollFull, restoreFull } from './page.js';

export const CAPTURE_ENGINE = '0.2.8';

export const wait = ms => new Promise(r => setTimeout(r, ms));
let lastCaptureAt = 0;

export const inject = async (id, func, args = []) =>
  (await chrome.scripting.executeScript({ target: { tabId: id }, func, args, injectImmediately: true }))[0].result;

export async function setJobState(value) {
  await chrome.storage.session.set({ job: { ...value, at: Date.now() } });
}

export async function activeTab(tabID) {
  const tab = await chrome.tabs.get(tabID);
  const current = (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0];
  if (!current || current.id !== tabID) throw new Error('截图时请保持目标标签页在前台，再重试。');
  return tab;
}

export async function captureVisibleBlob(tabID) {
  // Chrome limits captureVisibleTab to 2 calls/sec; record timestamp AFTER capture finishes and auto-retry on quota!
  for (let attempt = 0; attempt < 4; attempt++) {
    await wait(Math.max(0, 560 - (Date.now() - lastCaptureAt)));
    const tab = await activeTab(tabID);
    try {
      const data = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastCaptureAt = Date.now();
      const binary = atob(data.slice(data.indexOf(',') + 1));
      return new Blob([Uint8Array.from(binary, c => c.charCodeAt(0))], { type: 'image/png' });
    } catch (e) {
      lastCaptureAt = Date.now();
      if (attempt < 3 && /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(e.message || '')) {
        await wait(600);
        continue;
      }
      throw e;
    }
  }
}

export async function ensureCover(item, blob) {
  if (item.assets?.some(a => a.kind === 'cover')) return;
  const image = await createImageBitmap(blob);
  const w = Math.min(720, image.width);
  const canvas = new OffscreenCanvas(w, Math.round(w * image.height / image.width));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  await upload(item.id, await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 }), '封面.jpg', 'cover');
}

export async function captureFullPageBlobs(tabID, { keepPopupOpenHint = false, onCleanupChange = null } = {}) {
  let info;
  try {
    info = await inject(tabID, prepareFull);
    onCleanupChange?.(tabID);
    if (info.singleScreen) {
      const blob = await captureVisibleBlob(tabID);
      const bitmap = await createImageBitmap(blob);
      const details = { width: bitmap.width, height: bitmap.height, mode: 'viewport', scope: '此网站为单屏 3D/虚拟滚轮结构，无长网页高度，已保存当前高清画面' };
      bitmap.close();
      return {
        blob,
        first: blob,
        name: '当前画面.png',
        details,
        message: '此网站采用单屏 3D 虚拟滚轮设计（没有传统长页面高度），已为你保存当前高清画面；动态内容推荐用「录屏」！'
      };
    }
    await wait(300);
    let canvas; let ctx; let scale; let first;
    let maxDrawnBottom = 0;

    for (let target = 0; target < info.height; target += info.viewportHeight) {
      await activeTab(tabID);
      const position = await inject(tabID, scrollFull, [target]);
      await wait(220);
      const blob = await captureVisibleBlob(tabID);
      const bitmap = await createImageBitmap(blob);
      if (!canvas) {
        first = blob;
        const nativeScale = bitmap.width / info.width;
        // Adaptively scale ultra-long Retina pages (e.g. Raycast 16,000+ CSS px / 32,000+ device px) smoothly without throwing errors
        const maxDimScale = 30000 / info.height;
        const maxAreaScale = Math.sqrt(105_000_000 / (info.width * info.height));
        scale = Math.min(nativeScale, maxDimScale, maxAreaScale);
        const outW = Math.max(1, Math.round(info.width * scale));
        const outH = Math.max(1, Math.round(info.height * scale));
        canvas = new OffscreenCanvas(outW, outH);
        ctx = canvas.getContext('2d');
      }
      const drawW = canvas.width;
      const drawH = Math.round(position.height * scale);
      const drawY = Math.round(position.y * scale);
      ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, 0, drawY, drawW, drawH);
      maxDrawnBottom = Math.max(maxDrawnBottom, drawY + drawH);
      bitmap.close();

      const pct = Math.min(99, Math.round((position.y + position.height) / info.height * 100));
      const hint = keepPopupOpenHint ? '完成前请勿关闭此面板' : '请保持当前网页在前台';
      await setJobState({ busy: true, tabID, message: `正在滚动拼接整页长图 ${pct}%（${hint}）…` });
      if (position.y + position.height >= info.height - 2) break;
      if (target > 0 && position.y === 0) break;
    }

    let finalCanvas = canvas;
    if (maxDrawnBottom > 0 && maxDrawnBottom < canvas.height - 10) {
      finalCanvas = new OffscreenCanvas(canvas.width, maxDrawnBottom);
      finalCanvas.getContext('2d').drawImage(canvas, 0, 0);
    }

    await setJobState({ busy: true, tabID, message: '正在合成高清长图并写入收藏库…' });
    let blob = await finalCanvas.convertToBlob({ type: 'image/png' });
    let name = '整页截图.png';
    // Fallback to high-fidelity JPEG only if an ultra-noisy lossless PNG exceeds 140MB (server cap is 160MB)
    if (blob.size > 140 * 1024 * 1024) {
      blob = await finalCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      name = '整页截图.jpg';
    }
    return {
      blob,
      first,
      name,
      details: { width: finalCanvas.width, height: finalCanvas.height, mode: 'full', scope: '开始截图时已加载的页面高度；固定栏只保留一次' },
      message: `✓ 整页长图已保存（${finalCanvas.width} × ${finalCanvas.height} 像素）！`
    };
  } finally {
    onCleanupChange?.(null);
    if (info) await inject(tabID, restoreFull).catch(() => {});
  }
}

export async function captureResources(tabID, item) {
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
    await setJobState({ busy: true, tabID, message: `前端资源 ${i + 1} / ${page.resources.length}` });
  }
  const saved = results.filter(r => r.status === 'saved').length;
  await upload(item.id, new Blob([JSON.stringify({ url: page.url, createdAt: new Date().toISOString(), saved, attempted: results.length, totalDiscovered: page.totalResources, note: '发布后的前端资源，供研究使用；不包含服务端源码。DOM 未重写依赖路径，不承诺独立运行。未下载 API 响应、Cookie 或存储数据。', results }, null, 2)]), '资源清单.json', 'manifest');
  return `已保存 DOM 和 ${saved} 个资源，${results.length - saved} 个未保存；详情见资源清单。`;
}

export async function runDirectCapture(input, { keepPopupOpenHint = false, onCleanupChange = null } = {}) {
  const tab = await activeTab(input.tabID);
  if (!/^https?:\/\//.test(tab.url || '')) throw new Error('请在普通网页使用留页。');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const itemPayload = {
    url: tab.url,
    title: title || tab.title,
    ...(input.titleEdited === true && title ? { titleEdited: true } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.tags ? { tags: input.tags } : {})
  };

  await setJobState({ busy: true, tabID: tab.id, message: input.mode === 'full' ? '正在测量网页总高度并准备长图拼接…' : '正在保存内容到收藏库…' });

  let item;
  let message = '✓ 已保存到本地收藏库。';

  if (input.mode === 'viewport') {
    const blob = await captureVisibleBlob(tab.id);
    const bitmap = await createImageBitmap(blob);
    const details = { width: bitmap.width, height: bitmap.height, mode: 'viewport' };
    bitmap.close();
    item = await post('/api/items', itemPayload);
    await upload(item.id, blob, '当前画面.png', 'screenshot', details);
    await ensureCover(item, blob);
    message = '✓ 当前画面截图已保存！';
  } else if (input.mode === 'full') {
    const captured = await captureFullPageBlobs(tab.id, { keepPopupOpenHint, onCleanupChange });
    item = await post('/api/items', itemPayload);
    await upload(item.id, captured.blob, captured.name, 'screenshot', captured.details);
    await ensureCover(item, captured.first);
    message = captured.message;
  } else if (input.mode === 'archive') {
    const screenshot = await captureVisibleBlob(tab.id);
    const bytes = await new Promise((resolve, reject) => {
      chrome.pageCapture.saveAsMHTML({ tabId: tab.id }, blob => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!blob?.size) return reject(new Error('Chrome 未生成网页存档，请刷新网页后重试。'));
        blob.arrayBuffer().then(resolve, reject);
      });
    });
    item = await post('/api/items', itemPayload);
    await ensureCover(item, screenshot);
    await upload(item.id, bytes, '网页存档.mhtml', 'archive', { replay: '未验证；保存当前已加载页面，复杂交互和视频可能无法离线使用' });
    message = '✓ 网页存档已保存，可在收藏页打开检查。';
  } else if (input.mode === 'resources') {
    const screenshot = await captureVisibleBlob(tab.id);
    item = await post('/api/items', itemPayload);
    await ensureCover(item, screenshot);
    message = await captureResources(tab.id, item);
  } else {
    throw new Error('不支持的保存方式。');
  }

  await setJobState({ busy: false, tabID: tab.id, message, itemID: item.id });
  return item;
}
