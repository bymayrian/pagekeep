export const BASE = 'http://127.0.0.1:38477';
export async function api(route, options = {}) {
  const { token } = await chrome.storage.local.get('token');
  if (!token) throw new Error('先打开设置，填入本地助手的配对码。');
  let response;
  try { response = await fetch(BASE + route, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers }, signal: AbortSignal.timeout(options.timeout || 45000) }); }
  catch { throw new Error('本地助手没有响应，请先双击“启动留页.command”。'); }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '保存失败。'), { code: result.code });
  return result;
}
export const post = (route, value = {}) => api(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
export const upload = (id, blob, name, kind, details = {}) => api(`/api/items/${id}/assets?${new URLSearchParams({ name, kind, details: JSON.stringify(details) })}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
export async function libraryTab() { const { token } = await chrome.storage.local.get('token'); return chrome.tabs.create({ url: `${BASE}/#token=${encodeURIComponent(token || '')}` }); }
export function report(element, message, error = false) { element.textContent = message; element.dataset.error = error ? 'true' : 'false'; }
