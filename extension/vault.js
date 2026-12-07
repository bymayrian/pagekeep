const DB_NAME = 'pagekeep_vault';
const DB_VERSION = 1;

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) {
        const store = db.createObjectStore('blobs', { keyPath: 'id' });
        store.createIndex('byItem', 'itemID', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function validURL(value) {
  const u = new URL(value);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) {
    throw new Error('请在普通 HTTP / HTTPS 网页使用收藏。');
  }
  return u.href;
}

function safeName(value) {
  return String(value || '未命名').normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').slice(0, 120) || '未命名';
}

export async function computeItemID(url) {
  const clean = validURL(url);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clean));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

function inferMime(name, kind, fallback) {
  if (fallback && fallback !== 'application/octet-stream') return fallback;
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mhtml')) return 'multipart/related';
  if (lower.endsWith('.json') || kind === 'manifest') return 'application/json; charset=utf-8';
  if (lower.endsWith('.html')) return 'text/html; charset=utf-8';
  return 'application/octet-stream';
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('本地存储写入中断'));
  });
}

function reqVal(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const vault = {
  async list() {
    const db = await openDB();
    const tx = db.transaction('items', 'readonly');
    const items = await reqVal(tx.objectStore('items').getAll());
    return (items || []).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  },

  async get(id) {
    const db = await openDB();
    const tx = db.transaction('items', 'readonly');
    const item = await reqVal(tx.objectStore('items').get(id));
    if (!item) throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
    return item;
  },

  async lookup(url) {
    if (!url) return null;
    try {
      const id = await computeItemID(url);
      const db = await openDB();
      const tx = db.transaction('items', 'readonly');
      return (await reqVal(tx.objectStore('items').get(id))) || null;
    } catch {
      return null;
    }
  },

  async upsert(input) {
    const url = validURL(input.url);
    const id = await computeItemID(url);
    const db = await openDB();
    const tx = db.transaction('items', 'readwrite');
    const store = tx.objectStore('items');
    const old = await reqVal(store.get(id));
    const now = new Date().toISOString();
    const title = String(input.title ?? '').trim().slice(0, 300);
    const item = old || { id, url, title: title || new URL(url).hostname, note: '', tags: [], assets: [], createdAt: now };
    if (old && input.titleEdited === true && title) item.title = title;
    item.updatedAt = now;
    if (input.note !== undefined && String(input.note).trim()) item.note = String(input.note).slice(0, 4000);
    else if (!old && input.note !== undefined) item.note = String(input.note).slice(0, 4000);
    if (input.tags !== undefined) {
      const parsed = [...new Set((Array.isArray(input.tags) ? input.tags : String(input.tags).split(/[,，]/)).map(x => String(x).trim()).filter(Boolean))].slice(0, 20);
      if (parsed.length || !old) item.tags = parsed;
    }
    store.put(item);
    await txDone(tx);
    return item;
  },

  async edit(id, input) {
    const db = await openDB();
    const tx = db.transaction('items', 'readwrite');
    const store = tx.objectStore('items');
    const item = await reqVal(store.get(id));
    if (!item) throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
    if (input.title !== undefined) item.title = String(input.title).trim().slice(0, 300) || item.title;
    if (input.note !== undefined) item.note = String(input.note).slice(0, 4000);
    if (input.tags !== undefined) {
      item.tags = [...new Set(String(input.tags).split(/[,，]/).map(x => x.trim()).filter(Boolean))].slice(0, 20);
    }
    item.updatedAt = new Date().toISOString();
    store.put(item);
    await txDone(tx);
    return item;
  },

  async addAsset(id, data, input = {}) {
    let bytes;
    let rawMime = '';
    if (data instanceof Blob) {
      rawMime = data.type;
      bytes = await data.arrayBuffer();
    } else if (data instanceof ArrayBuffer) {
      bytes = data;
    } else if (ArrayBuffer.isView(data)) {
      bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    } else {
      const b = new Blob([data]);
      bytes = await b.arrayBuffer();
    }
    if (!bytes.byteLength) throw new Error('采集结果为空。');

    const assetID = crypto.randomUUID();
    const name = safeName(input.name);
    const file = `${assetID.slice(0, 8)}-${name}`;
    const kind = ['screenshot', 'cover', 'archive', 'resource', 'manifest', 'video'].includes(input.kind) ? input.kind : 'resource';
    const mime = inferMime(name, kind, rawMime);
    const createdAt = new Date().toISOString();
    const asset = { id: assetID, kind, name, file, size: bytes.byteLength, mime, createdAt, details: input.details || {} };

    const db = await openDB();
    const tx = db.transaction(['items', 'blobs'], 'readwrite');
    const itemStore = tx.objectStore('items');
    const blobStore = tx.objectStore('blobs');
    const item = await reqVal(itemStore.get(id));
    if (!item) throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
    item.assets.push(asset);
    item.updatedAt = createdAt;
    itemStore.put(item);
    blobStore.put({ id: assetID, itemID: id, bytes, mime, name });
    await txDone(tx);
    return asset;
  },

  async getAssetBlob(assetID) {
    const db = await openDB();
    const tx = db.transaction('blobs', 'readonly');
    const record = await reqVal(tx.objectStore('blobs').get(assetID));
    if (!record) return null;
    return new Blob([record.bytes], { type: record.mime || 'application/octet-stream' });
  },

  async removeAsset(id, assetID) {
    const db = await openDB();
    const tx = db.transaction(['items', 'blobs'], 'readwrite');
    const itemStore = tx.objectStore('items');
    const blobStore = tx.objectStore('blobs');
    const item = await reqVal(itemStore.get(id));
    if (!item) throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
    const idx = item.assets.findIndex(a => a.id === assetID);
    if (idx === -1) throw Object.assign(new Error('找不到这份素材。'), { status: 404 });
    item.assets.splice(idx, 1);
    item.updatedAt = new Date().toISOString();
    itemStore.put(item);
    blobStore.delete(assetID);
    await txDone(tx);
    return item;
  },

  async remove(id) {
    const db = await openDB();
    const tx = db.transaction(['items', 'blobs'], 'readwrite');
    const itemStore = tx.objectStore('items');
    const blobStore = tx.objectStore('blobs');
    const existing = await reqVal(itemStore.get(id));
    if (!existing) throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
    itemStore.delete(id);
    const idx = blobStore.index('byItem');
    const keys = await reqVal(idx.getAllKeys(id));
    for (const key of keys) blobStore.delete(key);
    await txDone(tx);
    return { ok: true };
  }
};
