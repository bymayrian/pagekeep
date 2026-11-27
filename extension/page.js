export function inspectPage() {
  const urls = new Set();
  const add = value => { try { const u = new URL(value, document.baseURI); if (['http:', 'https:'].includes(u.protocol)) urls.add(u.href); } catch {} };
  for (const e of document.querySelectorAll('script[src],link[rel="stylesheet"][href],img[src],source[src],video[poster]')) add(e.currentSrc || e.src || e.href || e.poster);
  for (const e of performance.getEntriesByType('resource')) if (['script', 'css', 'img', 'link'].includes(e.initiatorType) || /\.(woff2?|ttf|otf)(\?|$)/i.test(e.name)) add(e.name);
  const clone = document.documentElement.cloneNode(true);
  clone.querySelectorAll('input').forEach(e => { e.removeAttribute('value'); e.removeAttribute('checked'); });
  clone.querySelectorAll('textarea').forEach(e => { e.textContent = ''; });
  clone.querySelectorAll('[data-pagekeep-overlay]').forEach(e => e.remove());
  return { title: document.title, url: location.href, html: '<!DOCTYPE html>\n' + clone.outerHTML, resources: [...urls].slice(0, 120), totalResources: urls.size, viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio } };
}
export function prepareFull() {
  if (window.__pagekeepFull) throw new Error('整页截图正在进行。');
  const width = innerWidth; const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
  if (height > 24000) throw new Error('页面超过 24000 像素，请分段截图或保存网页存档。');
  if (document.documentElement.scrollWidth > width + 8) throw new Error('页面存在横向滚动，请使用当前画面或局部截图。');
  const style = document.createElement('style');
  style.textContent = 'html{scroll-behavior:auto!important;scroll-snap-type:none!important}*,*::before,*::after{animation-play-state:paused!important;transition:none!important;caret-color:transparent!important}';
  const state = { x: scrollX, y: scrollY, style, fixed: [], sticky: [] };
  for (const e of document.querySelectorAll('body *')) {
    const position = getComputedStyle(e).position;
    if (position === 'fixed') state.fixed.push([e, e.style.getPropertyValue('visibility'), e.style.getPropertyPriority('visibility')]);
    if (position === 'sticky') { state.sticky.push([e, e.style.getPropertyValue('position'), e.style.getPropertyPriority('position')]); e.style.setProperty('position', 'relative', 'important'); }
  }
  document.documentElement.append(style); window.__pagekeepFull = state; scrollTo({ left: 0, top: 0, behavior: 'instant' });
  return { width, height, viewportHeight: innerHeight };
}
export function scrollFull(y) {
  const state = window.__pagekeepFull; if (!state) throw new Error('截图会话已结束。');
  if (y > 0) state.fixed.forEach(([e]) => e.style.setProperty('visibility', 'hidden', 'important'));
  scrollTo({ left: 0, top: y, behavior: 'instant' }); return { y: scrollY, width: innerWidth, height: innerHeight };
}
export function restoreFull() {
  const s = window.__pagekeepFull; if (!s) return;
  for (const [e, value, priority] of s.fixed) { if (value) e.style.setProperty('visibility', value, priority); else e.style.removeProperty('visibility'); }
  for (const [e, value, priority] of s.sticky) { if (value) e.style.setProperty('position', value, priority); else e.style.removeProperty('position'); }
  s.style.remove(); scrollTo({ left: s.x, top: s.y, behavior: 'instant' }); delete window.__pagekeepFull;
}
export function selectRegion(token) {
  document.querySelector('[data-pagekeep-overlay]')?.remove();
  const host = document.createElement('div'); host.dataset.pagekeepOverlay = 'true';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none';
  const shadow = host.attachShadow({ mode: 'closed' });
  const layer = document.createElement('div'); layer.style.cssText = 'position:absolute;inset:0;background:#10191644';
  const label = document.createElement('div'); label.textContent = '拖动选择区域 · Esc 取消';
  label.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);background:#153c32;color:white;padding:10px 18px;border-radius:30px;font:14px system-ui;pointer-events:none';
  const box = document.createElement('div'); box.style.cssText = 'position:absolute;border:2px solid #9ef0b5;background:#ffffff22;pointer-events:none;box-sizing:border-box';
  shadow.append(layer, box, label); document.documentElement.append(host);
  let start;
  const rect = e => ({ x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY), width: Math.abs(e.clientX - start.x), height: Math.abs(e.clientY - start.y), viewportWidth: innerWidth, viewportHeight: innerHeight });
  const finish = selection => { clearTimeout(timeout); host.remove(); document.removeEventListener('keydown', key, true); chrome.runtime.sendMessage({ type: 'regionDone', token, selection }).catch(() => {}); };
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(null); } };
  const timeout = setTimeout(() => finish(null), 90000);
  document.addEventListener('keydown', key, true);
  host.addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); start = { x: e.clientX, y: e.clientY }; host.setPointerCapture(e.pointerId); });
  host.addEventListener('pointermove', e => { if (!start) return; const r = rect(e); Object.assign(box.style, { left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' }); });
  host.addEventListener('pointerup', e => { if (!start) return; const r = rect(e); finish(r.width >= 4 && r.height >= 4 ? r : null); });
}
