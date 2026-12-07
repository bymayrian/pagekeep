import { vault } from './vault.js';

export const BASE = 'http://127.0.0.1:38477';

// Track which storage backend a given itemID was created in during the active session
const helperItems = new Set();
let syncingPromise = null;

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

// Automatically merge any items temporarily captured into browser IndexedDB back into the local folder helper once online!
export async function syncVaultToHelper() {
  if (syncingPromise) return syncingPromise;
  syncingPromise = (async () => {
    try {
      const status = await tryHelperFetch('/api/status', { timeout: 900 });
      if (!status) return 0;
      const staged = await vault.list().catch(() => []);
      if (!staged.length) return 0;
      let migrated = 0;
      for (const item of staged) {
        const helperItem = await tryHelperFetch('/api/items', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: item.url,
            title: item.title,
            titleEdited: true,
            ...(item.note ? { note: item.note } : {}),
            ...(item.tags?.length ? { tags: item.tags } : {})
          }),
          timeout: 5000
        });
        if (!helperItem) break;
        let allAssetsOk = true;
        for (const asset of item.assets || []) {
          const blob = await vault.getAssetBlob(asset.id).catch(() => null);
          if (!blob) continue;
          const qs = new URLSearchParams({
            name: asset.name,
            kind: asset.kind,
            details: JSON.stringify(asset.details || {})
          });
          const uploaded = await tryHelperFetch(`/api/items/${helperItem.id}/assets?${qs}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: blob,
            timeout: 60000
          });
          if (!uploaded) { allAssetsOk = false; break; }
        }
        if (allAssetsOk) {
          await vault.remove(item.id).catch(() => {});
          migrated++;
        }
      }
      return migrated;
    } finally {
      syncingPromise = null;
    }
  })();
  return syncingPromise;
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
    const { token } = await chrome.storage.local.get('token');
    const helper = await tryHelperFetch('/api/status', { timeout: options.timeout || 900 });
    if (helper) {
      syncVaultToHelper().catch(() => {});
      return { ...helper, mode: 'helper', pairedButOffline: false };
    }
    return {
      mode: 'builtin',
      pairedButOffline: Boolean(token),
      version: '0.2.9',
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
    await syncVaultToHelper().catch(() => {});
    const { token } = await chrome.storage.local.get('token');
    return chrome.tabs.create({ url: `${BASE}/#token=${encodeURIComponent(token || '')}` });
  }
  return chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
}

export function report(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = error ? 'true' : 'false';
}
