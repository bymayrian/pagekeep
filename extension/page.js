export function inspectPage(win = window) {
  const doc = win.document;
  const urls = new Set();
  const add = value => {
    try {
      const u = new URL(value, doc.baseURI);
      if (['http:', 'https:'].includes(u.protocol)) urls.add(u.href);
    } catch {}
  };
  for (const e of doc.querySelectorAll('script[src],link[rel="stylesheet"][href],img[src],source[src],video[poster]')) {
    add(e.currentSrc || e.src || e.href || e.poster);
  }
  for (const e of win.performance.getEntriesByType('resource')) {
    if (['script', 'css', 'img', 'link'].includes(e.initiatorType) || /\.(woff2?|ttf|otf)(\?|$)/i.test(e.name)) add(e.name);
  }
  const clone = doc.documentElement.cloneNode(true);
  clone.querySelectorAll('input').forEach(e => { e.removeAttribute('value'); e.removeAttribute('checked'); });
  clone.querySelectorAll('textarea').forEach(e => { e.textContent = ''; });
  clone.querySelectorAll('[data-pagekeep-overlay]').forEach(e => e.remove());
  return {
    title: doc.title,
    url: win.location.href,
    contentType: doc.contentType || '',
    html: '<!DOCTYPE html>\n' + clone.outerHTML,
    resources: [...urls].slice(0, 120),
    totalResources: urls.size,
    viewport: { width: win.innerWidth, height: win.innerHeight, dpr: win.devicePixelRatio }
  };
}

export function prepareFull(win = window) {
  const doc = win.document;
  if (win.__pagekeepFull) {
    if (win.__pagekeepFull.startedAt && Date.now() - win.__pagekeepFull.startedAt < 45000) {
      throw new Error('整页截图正在进行，请稍候。');
    }
    try {
      const old = win.__pagekeepFull;
      for (const [e, v, p] of old.fixed || []) { if (v) e.style.setProperty('visibility', v, p); else e.style.removeProperty('visibility'); }
      for (const [e, v, p] of old.sticky || []) { if (v) e.style.setProperty('position', v, p); else e.style.removeProperty('position'); }
      old.style?.remove?.();
    } catch {}
    delete win.__pagekeepFull;
  }

  const width = win.innerWidth;
  const docHeight = Math.max(
    doc.documentElement.scrollHeight,
    doc.body?.scrollHeight || 0,
    doc.documentElement.offsetHeight,
    doc.body?.offsetHeight || 0
  );

  let scroller = null;
  let height = docHeight;
  let viewportHeight = win.innerHeight;

  if (height <= win.innerHeight + 24) {
    let best = null;
    let bestHeight = height;
    for (const el of doc.querySelectorAll('main, [data-scroll-container], body > div, body > div > div, body *')) {
      if (el.clientHeight < win.innerHeight * 0.6 || el.clientWidth < win.innerWidth * 0.5) continue;
      if (el.scrollHeight <= el.clientHeight + 32) continue;
      const cs = win.getComputedStyle(el);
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

  height = Math.min(height, 45000);

  const singleScreen = height <= win.innerHeight + 24;
  const style = doc.createElement('style');
  style.textContent = 'html,body{scroll-behavior:auto!important;scroll-snap-type:none!important}*,*::before,*::after{transition:none!important;caret-color:transparent!important}';

  const state = {
    startedAt: Date.now(),
    scroller,
    x: scroller ? scroller.scrollLeft : win.scrollX,
    y: scroller ? scroller.scrollTop : win.scrollY,
    style,
    fixed: [],
    sticky: []
  };

  if (!singleScreen && doc.body) {
    for (const e of doc.querySelectorAll('body *')) {
      const cs = win.getComputedStyle(e);
      if (cs.position === 'fixed') {
        const rect = e.getBoundingClientRect();
        const isFullBackdrop = rect.width >= win.innerWidth * 0.85 && rect.height >= win.innerHeight * 0.6;
        if (!isFullBackdrop) {
          state.fixed.push([e, e.style.getPropertyValue('visibility'), e.style.getPropertyPriority('visibility')]);
        }
      } else if (cs.position === 'sticky') {
        state.sticky.push([e, e.style.getPropertyValue('position'), e.style.getPropertyPriority('position')]);
        e.style.setProperty('position', 'relative', 'important');
      }
    }
  }

  doc.documentElement.append(style);
  win.__pagekeepFull = state;
  if (!singleScreen) {
    if (scroller) scroller.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    else win.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  }
  return { width, height: singleScreen ? win.innerHeight : height, viewportHeight: singleScreen ? win.innerHeight : viewportHeight, singleScreen };
}

export function scrollFull(y, win = window) {
  const state = win.__pagekeepFull;
  if (!state) throw new Error('截图会话已结束。');
  if (y > 0) state.fixed.forEach(([e]) => e.style.setProperty('visibility', 'hidden', 'important'));
  if (state.scroller) {
    state.scroller.scrollTo({ left: 0, top: y, behavior: 'instant' });
    state.scroller.dispatchEvent(new win.Event('scroll'));
    return { y: state.scroller.scrollTop, width: win.innerWidth, height: state.scroller.clientHeight };
  }
  win.scrollTo({ left: 0, top: y, behavior: 'instant' });
  win.dispatchEvent(new win.Event('scroll'));
  return { y: win.scrollY, width: win.innerWidth, height: win.innerHeight };
}

export function restoreFull(win = window) {
  const s = win.__pagekeepFull;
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
  else win.scrollTo({ left: s.x, top: s.y, behavior: 'instant' });
  delete win.__pagekeepFull;
}

export function selectRegion(token, win = window) {
  const doc = win.document;
  doc.querySelector('[data-pagekeep-overlay]')?.remove();
  const host = doc.createElement('div');
  host.dataset.pagekeepOverlay = 'true';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none';
  const shadow = host.attachShadow({ mode: 'closed' });
  const layer = doc.createElement('div');
  layer.style.cssText = 'position:absolute;inset:0;background:rgba(10,12,16,.38)';
  const label = doc.createElement('div');
  label.textContent = '拖动框选截图区域 · Esc 取消';
  label.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);background:rgba(17,20,25,.9);color:#f5f7fa;border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(10px);box-shadow:0 8px 24px rgba(0,0,0,.28);padding:9px 16px;border-radius:99px;font:600 13px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;letter-spacing:.2px;pointer-events:none';
  const box = doc.createElement('div');
  box.style.cssText = 'position:absolute;border:2px solid #2fb879;border-radius:3px;background:rgba(47,184,121,.08);box-shadow:0 0 0 1px rgba(0,0,0,.35);pointer-events:none;box-sizing:border-box';
  shadow.append(layer, box, label);
  doc.documentElement.append(host);
  let start;
  const rect = e => ({
    x: Math.min(start.x, e.clientX),
    y: Math.min(start.y, e.clientY),
    width: Math.abs(e.clientX - start.x),
    height: Math.abs(e.clientY - start.y),
    viewportWidth: win.innerWidth,
    viewportHeight: win.innerHeight
  });
  const finish = selection => {
    clearTimeout(timeout);
    host.remove();
    doc.removeEventListener('keydown', key, true);
    chrome.runtime.sendMessage({ type: 'regionDone', token, selection }).catch(() => {});
  };
  const key = e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(null);
    }
  };
  const timeout = setTimeout(() => finish(null), 90000);
  doc.addEventListener('keydown', key, true);
  host.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    start = { x: e.clientX, y: e.clientY };
    host.setPointerCapture(e.pointerId);
  });
  host.addEventListener('pointermove', e => {
    if (!start) return;
    const r = rect(e);
    Object.assign(box.style, { left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' });
  });
  host.addEventListener('pointerup', e => {
    if (!start) return;
    const r = rect(e);
    finish(r.width >= 4 && r.height >= 4 ? r : null);
  });
}
