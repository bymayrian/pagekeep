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
  if (window.__pagekeepFull) {
    if (window.__pagekeepFull.startedAt && Date.now() - window.__pagekeepFull.startedAt < 45000) {
      throw new Error('整页截图正在进行，请稍候。');
    }
    try {
      const old = window.__pagekeepFull;
      for (const [e, v, p] of old.fixed || []) { if (v) e.style.setProperty('visibility', v, p); else e.style.removeProperty('visibility'); }
      for (const [e, v, p] of old.sticky || []) { if (v) e.style.setProperty('position', v, p); else e.style.removeProperty('position'); }
      old.style?.remove?.();
    } catch {}
    delete window.__pagekeepFull;
  }
  const width = innerWidth;
  const docHeight = Math.max(
    document.documentElement.scrollHeight,
    document.body?.scrollHeight || 0,
    document.documentElement.offsetHeight,
    document.body?.offsetHeight || 0
  );

  // Detect internal scroll wrapper if html/body is locked to 100vh (common in modern SPAs & Lenis/React apps)
  let scroller = null;
  let height = docHeight;
  let viewportHeight = innerHeight;

  if (height <= innerHeight + 24) {
    let best = null;
    let bestHeight = height;
    for (const el of document.querySelectorAll('main, [data-scroll-container], body > div, body > div > div, body *')) {
      if (el.clientHeight < innerHeight * 0.6 || el.clientWidth < innerWidth * 0.5) continue;
      if (el.scrollHeight <= el.clientHeight + 32) continue;
      const cs = getComputedStyle(el);
      if (/(auto|scroll|overlay)/.test(cs.overflowY)) {
        if (el.scrollHeight > bestHeight) {
          best = el;
          bestHeight = el.scrollHeight;
        }
      }
    }
    if (best) {
      scroller = best;
      height = best.scrollHeight;
      viewportHeight = best.clientHeight;
    }
  }

  // Cap extreme infinite-scroll feeds at 45,000 CSS px (~55 screens) instead of throwing an error
  height = Math.min(height, 45000);

  const singleScreen = height <= innerHeight + 24;
  const style = document.createElement('style');
  style.textContent = 'html,body{scroll-behavior:auto!important;scroll-snap-type:none!important}*,*::before,*::after{transition:none!important;caret-color:transparent!important}';

  const state = {
    startedAt: Date.now(),
    scroller,
    x: scroller ? scroller.scrollLeft : scrollX,
    y: scroller ? scroller.scrollTop : scrollY,
    style,
    fixed: [],
    sticky: []
  };

  if (!singleScreen) {
    for (const e of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(e);
      if (cs.position === 'fixed') {
        const rect = e.getBoundingClientRect();
        // Only hide fixed navbars/floating widgets (< 45% viewport height); never blank out full-screen 100vh backgrounds/canvases!
        const isFullBackdrop = rect.width >= innerWidth * 0.85 && rect.height >= innerHeight * 0.6;
        if (!isFullBackdrop) {
          state.fixed.push([e, e.style.getPropertyValue('visibility'), e.style.getPropertyPriority('visibility')]);
        }
      } else if (cs.position === 'sticky') {
        state.sticky.push([e, e.style.getPropertyValue('position'), e.style.getPropertyPriority('position')]);
        e.style.setProperty('position', 'relative', 'important');
      }
    }
  }

  document.documentElement.append(style);
  window.__pagekeepFull = state;
  if (!singleScreen) {
    if (scroller) scroller.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    else scrollTo({ left: 0, top: 0, behavior: 'instant' });
  }
  return { width, height: singleScreen ? innerHeight : height, viewportHeight: singleScreen ? innerHeight : viewportHeight, singleScreen };
}

export function scrollFull(y) {
  const state = window.__pagekeepFull;
  if (!state) throw new Error('截图会话已结束。');
  if (y > 0) state.fixed.forEach(([e]) => e.style.setProperty('visibility', 'hidden', 'important'));
  if (state.scroller) {
    state.scroller.scrollTo({ left: 0, top: y, behavior: 'instant' });
    state.scroller.dispatchEvent(new Event('scroll'));
    return { y: state.scroller.scrollTop, width: innerWidth, height: state.scroller.clientHeight };
  }
  scrollTo({ left: 0, top: y, behavior: 'instant' });
  window.dispatchEvent(new Event('scroll'));
  return { y: scrollY, width: innerWidth, height: innerHeight };
}

export function restoreFull() {
  const s = window.__pagekeepFull;
  if (!s) return;
  for (const [e, value, priority] of s.fixed) {
    if (value) e.style.setProperty('visibility', value, priority);
    else e.style.removeProperty('visibility');
  }
  for (const [e, value, priority] of s.sticky) {
    if (value) e.style.setProperty('position', value, priority);
    else e.style.removeProperty('position');
  }
  s.style.remove();
  if (s.scroller) s.scroller.scrollTo({ left: s.x, top: s.y, behavior: 'instant' });
  else scrollTo({ left: s.x, top: s.y, behavior: 'instant' });
  delete window.__pagekeepFull;
}

export function selectRegion(token) {
  document.querySelector('[data-pagekeep-overlay]')?.remove();
  const host = document.createElement('div'); host.dataset.pagekeepOverlay = 'true';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none';
  const shadow = host.attachShadow({ mode: 'closed' });
  const layer = document.createElement('div'); layer.style.cssText = 'position:absolute;inset:0;background:rgba(10,12,16,.38)';
  const label = document.createElement('div'); label.textContent = '拖动框选截图区域 · Esc 取消';
  label.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);background:rgba(17,20,25,.9);color:#f5f7fa;border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(10px);box-shadow:0 8px 24px rgba(0,0,0,.28);padding:9px 16px;border-radius:99px;font:600 13px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;letter-spacing:.2px;pointer-events:none';
  const box = document.createElement('div'); box.style.cssText = 'position:absolute;border:2px solid #2fb879;border-radius:3px;background:rgba(47,184,121,.08);box-shadow:0 0 0 1px rgba(0,0,0,.35);pointer-events:none;box-sizing:border-box';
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
