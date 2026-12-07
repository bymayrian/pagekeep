import { vault } from './vault.js';

export const BASE = 'http://127.0.0.1:38477';

// Track which storage backend a given itemID was created in during the active session
const helperItems = new Set();

async function tryHelperFetch(route, options = {}) {
  const { token } = await chrome.storage.local.get('token');
  if (!token) return null;
  let response;
  try {
    response = await fetch(BASE + route, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, ...options.headers },
      signal: AbortSignal.timeout(options.timeout || 1500)
    });
  } catch {
    return null;
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) return null;
    throw Object.assign(new Error(result.error || '操作失败。'), { code: result.code, status: response.status });
  }
  return result;
}

export async function api(route, options = {}) {
  // Explicit helper-only routes (OBS WebSocket, autostart, or explicit pairing verification)
  if (options.requireHelper || route.startsWith('/api/obs/') || route.startsWith('/api/autostart')) {
    const { token } = await chrome.storage.local.get('token');
    if (!token) throw new Error('此进阶功能需要先在「设置」中连接本地目录助手；日常截图与免安装录屏无需设置，可直接点击使用！');
    let response;
    try {
      response = await fetch(BASE + route, {
        ...options,
        headers: { Authorization: `Bearer ${token}`, ...options.headers },
        signal: AbortSignal.timeout(options.timeout || 45000)
      });
    } catch {
      throw new Error('本地目录助手未启动。日常截图和「免安装网页录屏」可直接用；如需 OBS 联动请双击运行一次“启动留页.command”。');
    }
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || '操作失败。'), { code: result.code });
    return result;
  }

  // Adaptive dual-mode routes: use local folder helper if paired & online, otherwise seamlessly use built-in Vault!
  if (route === '/api/status') {
    const helper = await tryHelperFetch('/api/status', { timeout: options.timeout || 900 });
    if (helper) return { ...helper, mode: 'helper' };
    return {
      mode: 'builtin',
      version: '0.2.0',
      root: '浏览器本机收藏库（免开后台，即点即存）',
      recording: null,
      obsInstalled: false,
      obsConfigured: false
    };
  }

  if (route.startsWith('/api/items/lookup')) {
    const helper = await tryHelperFetch(route, { timeout: 900 });
    if (helper) return helper;
    const url = new URL(BASE + route).searchParams.get('url');
    return vault.lookup(url);
  }

  if (route === '/api/items' && (!options.method || options.method === 'GET')) {
    const helper = await tryHelperFetch(route, { timeout: 1200 });
    if (helper) return helper;
    return vault.list();
  }

  if (route === '/api/items' && options.method === 'POST') {
    const helper = await tryHelperFetch(route, { ...options, timeout: 1500 });
    const payload = JSON.parse(options.body || '{}');
    if (helper) {
      helperItems.add(helper.id);
      return helper;
    }
    return vault.upsert(payload);
  }

  throw new Error('未知接口：' + route);
}

export const post = (route, value = {}, extraOptions = {}) => api(route, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(value),
  ...extraOptions
});

export async function upload(id, blob, name, kind, details = {}) {
  const qs = new URLSearchParams({ name, kind, details: JSON.stringify(details) });
  if (helperItems.has(id)) {
    const helper = await tryHelperFetch(`/api/items/${id}/assets?${qs}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob,
      timeout: 60000
    });
    if (helper) return helper;
  } else {
    // Also check if helper happens to own this item (e.g. from recorder.html window)
    const helper = await tryHelperFetch(`/api/items/${id}/assets?${qs}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob,
      timeout: 60000
    }).catch(e => (e.status === 404 ? null : Promise.reject(e)));
    if (helper) return helper;
  }
  return vault.addAsset(id, blob, { name, kind, details });
}

export async function libraryTab() {
  const helper = await tryHelperFetch('/api/status', { timeout: 800 });
  if (helper) {
    const { token } = await chrome.storage.local.get('token');
    return chrome.tabs.create({ url: `${BASE}/#token=${encodeURIComponent(token || '')}` });
  }
  return chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
}

export function report(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = error ? 'true' : 'false';
}
