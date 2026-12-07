import { post, upload } from './api.js';
import { inspectPage, prepareFull, scrollFull, restoreFull } from './page.js';

export const CAPTURE_ENGINE = '0.2.9';

export const wait = ms => new Promise(r => setTimeout(r, ms));
let lastCaptureAt = 0;

export function cleanCaptureUrl(rawUrl = '') {
  return String(rawUrl || '').replace(/#token=[a-f0-9]+/gi, '');
}

export function describeTabTarget(tab) {
  if (!tab) {
    return { canScreenshot: false, canFull: false, canRegion: false, canArchive: false, canResources: false, isSystemPage: true, itemUrl: '', domain: '未找到标签页', defaultTitle: '' };
  }
  const rawUrl = cleanCaptureUrl(tab.url || tab.pendingUrl || '');
  const ownBase = chrome.runtime.getURL('');

  // 1. Standard HTTP / HTTPS pages (including 127.0.0.1:38477 gallery, localhost dev servers, and direct image URLs!)
  if (/^https?:\/\//i.test(rawUrl)) {
    const u = new URL(rawUrl);
    const isOwnGallery = u.host === '127.0.0.1:38477';
    const isDirectImg = /\.(png|jpe?g|webp|gif|svg|avif|bmp)(\?|#|$)/i.test(u.pathname);
    const domain = isOwnGallery ? '留页收藏画廊 · 127.0.0.1' : (isDirectImg ? `${u.hostname} · 图片直存` : u.hostname);
    const fallbackTitle = isOwnGallery ? '留页 · 灵感收藏画廊' : (tab.title || decodeURIComponent(u.pathname.split('/').pop() || '') || u.hostname);
    return {
      canScreenshot: true,
      canFull: true,
      canRegion: true,
      canArchive: true,
      canResources: true,
      isSystemPage: false,
      isOwnExt: false,
      isDirectImg,
      rawUrl,
      itemUrl: rawUrl,
      domain,
      defaultTitle: (isOwnGallery && (!tab.title || tab.title === '留页') ? '留页 · 灵感收藏画廊' : fallbackTitle).trim().slice(0, 300)
    };
  }

  // 2. PageKeep's own built-in extension pages (library.html, options.html, etc.)
  if (rawUrl.startsWith(ownBase)) {
    const u = new URL(rawUrl);
    const slug = u.pathname.replace(/^\//, '') || 'extension';
    return {
      canScreenshot: true,
      canFull: true,
      canRegion: true,
      canArchive: false,
      canResources: false,
      isSystemPage: false,
      isOwnExt: true,
      rawUrl,
      itemUrl: `https://pagekeep.local/${slug}`,
      domain: '留页内置页面',
      defaultTitle: (tab.title && tab.title !== '留页' ? tab.title : '留页 · 灵感收藏画廊').trim().slice(0, 300)
    };
  }

  // 3. Local files (file://), inline data:image/*, or blob:* opened in browser
  if (/^(file:|data:|blob:)/i.test(rawUrl)) {
    let fname = '浏览器图片';
    if (/^file:/i.test(rawUrl)) {
      try { fname = decodeURIComponent(new URL(rawUrl).pathname.split('/').pop() || '本地文件'); } catch {}
    } else if (/^data:image\/([a-z0-9+]+)/i.test(rawUrl)) {
      fname = `内联图片.${/^data:image\/([a-z0-9+]+)/i.exec(rawUrl)[1].replace('jpeg', 'jpg')}`;
    }
    const isFile = /^file:/i.test(rawUrl);
    return {
      canScreenshot: true,
      canFull: isFile,
      canRegion: isFile,
      canArchive: false,
      canResources: false,
      isSystemPage: false,
      isOwnExt: false,
      isLocalFile: isFile,
      rawUrl,
      itemUrl: `https://localfile.pagekeep.local/${encodeURIComponent(fname)}`,
      domain: isFile ? '本地文件 / 图片' : '浏览器内联图片',
      defaultTitle: (tab.title || fname).trim().slice(0, 300)
    };
  }

  // 4. Chrome internal pages (chrome://newtab, chrome://extensions, etc.)
  const stamp = new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return {
    canScreenshot: false,
    canFull: false,
    canRegion: false,
    canArchive: false,
    canResources: false,
    isSystemPage: true,
    rawUrl,
    itemUrl: `https://recording.pagekeep.local/${Date.now()}`,
    domain: '新窗口起始页 · 支持直接录屏',
    defaultTitle: `网页探索录屏 · ${stamp}`
  };
}

function translateChromeError(err) {
  const msg = String(err?.message || err || '');
  if (/file:\/\//i.test(msg) || /allow access to file URLs/i.test(msg)) {
    return new Error('首次截取本地文件，请在 chrome://extensions 点开留页「详情」，开启「允许访问文件网址」后再点一次即可！');
  }
  if (/Cannot access a chrome:\/\/|Cannot access contents of url "chrome:/i.test(msg)) {
    return new Error('浏览器内置系统页（chrome://）受内核保护不支持直接截图，请使用「录屏」捕获窗口。');
  }
  return err instanceof Error ? err : new Error(msg);
}

export async function inject(id, func, args = []) {
  try {
    const view = globalThis.chrome?.extension?.getViews?.({ tabId: id })?.[0];
    if (view) {
      return args.length ? func(...args, view) : func(view);
    }
    return (await chrome.scripting.executeScript({ target: { tabId: id }, func, args, injectImmediately: true }))[0].result;
  } catch (e) {
    throw translateChromeError(e);
  }
}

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
      throw translateChromeError(e);
    }
  }
}

export async function ensureCover(item, blob) {
  if (item.assets?.some(a => a.kind === 'cover')) return;
  const image = await createImageBitmap(blob);
  const w = Math.min(720, image.width);
  const canvas = new OffscreenCanvas(w, Math.max(1, Math.round(w * image.height / image.width)));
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
      const details = { width: bitmap.width, height: bitmap.height, mode: 'viewport', scope: '当前页面为一屏高度，已保存高清完整画面' };
      bitmap.close();
      return {
        blob,
        first: blob,
        name: '整页画面.png',
        details,
        message: `✓ 当前页面刚好一屏，已为你保存高清全画面（${details.width} × ${details.height} 像素）！`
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
  await upload(item.id, new Blob([page.html], { type: 'text/html' }), '页面DOM.html', 'resource', { source: cleanCaptureUrl(page.url) });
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
  await upload(item.id, new Blob([JSON.stringify({ url: cleanCaptureUrl(page.url), createdAt: new Date().toISOString(), saved, attempted: results.length, totalDiscovered: page.totalResources, note: '发布后的前端资源，供研究使用；不包含服务端源码。DOM 未重写依赖路径，不承诺独立运行。未下载 API 响应、Cookie 或存储数据。', results }, null, 2)]), '资源清单.json', 'manifest');
  return `已保存 DOM 和 ${saved} 个资源，${results.length - saved} 个未保存；详情见资源清单。`;
}

// If the tab is directly displaying a standalone image file (e.g. https://.../poster.jpg or data:image/...),
// fetch its original untouched image bytes when possible; otherwise fall back cleanly to Retina viewport capture!
async function tryFetchStandaloneImage(target) {
  if (!/^data:image\//i.test(target.rawUrl) && !target.isDirectImg) return null;
  try {
    const resp = await fetch(target.rawUrl, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ct.startsWith('image/')) return null;
    const blob = await resp.blob();
    if (!blob.size || blob.size > 140 * 1024 * 1024) return null;
    const bitmap = await createImageBitmap(blob);
    const width = bitmap.width;
    const height = bitmap.height;
    bitmap.close();
    const ext = ct.includes('jpeg') ? 'jpg' : (ct.includes('webp') ? 'webp' : (ct.includes('gif') ? 'gif' : 'png'));
    return { blob, name: `原图.${ext}`, details: { width, height, mode: 'original-image' } };
  } catch {
    return null;
  }
}

export async function runDirectCapture(input, { keepPopupOpenHint = false, onCleanupChange = null } = {}) {
  const tab = await activeTab(input.tabID);
  const target = describeTabTarget(tab);
  if (!target.canScreenshot) {
    throw new Error('当前为浏览器内置系统页（chrome://），受内核限制无法直接截图，请点击「录屏」录制窗口。');
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const itemPayload = {
    url: target.itemUrl,
    title: title || target.defaultTitle || tab.title || '浏览器收藏',
    ...(input.titleEdited === true && title ? { titleEdited: true } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.tags ? { tags: input.tags } : {})
  };

  await setJobState({ busy: true, tabID: tab.id, message: input.mode === 'full' ? '正在测量页面高度并准备拼接…' : '正在保存画面到收藏库…' });

  let item;
  let message = '✓ 已保存到本地收藏库。';

  if (input.mode === 'viewport') {
    const orig = await tryFetchStandaloneImage(target);
    if (orig) {
      item = await post('/api/items', itemPayload);
      await upload(item.id, orig.blob, orig.name, 'screenshot', orig.details);
      await ensureCover(item, orig.blob);
      message = `✓ 原尺寸高清图片已保存（${orig.details.width} × ${orig.details.height} 像素）！`;
    } else {
      const blob = await captureVisibleBlob(tab.id);
      const bitmap = await createImageBitmap(blob);
      const details = { width: bitmap.width, height: bitmap.height, mode: 'viewport' };
      bitmap.close();
      item = await post('/api/items', itemPayload);
      await upload(item.id, blob, '当前画面.png', 'screenshot', details);
      await ensureCover(item, blob);
      message = `✓ 当前画面截图已保存（${details.width} × ${details.height} 像素）！`;
    }
  } else if (input.mode === 'full') {
    if (!target.canFull) {
      const blob = await captureVisibleBlob(tab.id);
      const bitmap = await createImageBitmap(blob);
      const details = { width: bitmap.width, height: bitmap.height, mode: 'viewport' };
      bitmap.close();
      item = await post('/api/items', itemPayload);
      await upload(item.id, blob, '图片画面.png', 'screenshot', details);
      await ensureCover(item, blob);
      message = `✓ 图片已保存（${details.width} × ${details.height} 像素）！`;
    } else {
      const captured = await captureFullPageBlobs(tab.id, { keepPopupOpenHint, onCleanupChange });
      item = await post('/api/items', itemPayload);
      await upload(item.id, captured.blob, captured.name, 'screenshot', captured.details);
      await ensureCover(item, captured.first);
      message = captured.message;
    }
  } else if (input.mode === 'archive') {
    if (!target.canArchive) throw new Error('此页面类型不支持生成 MHTML 存档，请使用「截图」保存画面。');
    const screenshot = await captureVisibleBlob(tab.id);
    const bytes = await new Promise((resolve, reject) => {
      chrome.pageCapture.saveAsMHTML({ tabId: tab.id }, blob => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!blob?.size) return reject(new Error('Chrome 未生成网页存档，请刷新页面后重试。'));
        blob.arrayBuffer().then(resolve, reject);
      });
    });
    item = await post('/api/items', itemPayload);
    await ensureCover(item, screenshot);
    await upload(item.id, bytes, '网页存档.mhtml', 'archive', { replay: '未验证；保存当前已加载页面，复杂交互和视频可能无法离线使用' });
    message = '✓ 网页存档已保存，可在收藏页打开检查。';
  } else if (input.mode === 'resources') {
    if (!target.canResources) throw new Error('此页面类型无外部前端资源可收集，请使用「截图」保存画面。');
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
