import { mkdir, readFile, writeFile, rename, readdir, stat, lstat, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export async function writeJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(temp, file);
}
export async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
export function validURL(value) {
  const u = new URL(value);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('请在普通 HTTP / HTTPS 网页使用收藏。');
  return u.href;
}
export function safeName(value) {
  return String(value || '未命名').normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').slice(0, 120) || '未命名';
}
export function itemID(url) { return createHash('sha256').update(validURL(url)).digest('hex').slice(0, 20); }
export class Library {
  constructor(root) { this.root = path.resolve(root); this.queue = Promise.resolve(); }
  serial(fn) { const result = this.queue.then(fn); this.queue = result.catch(() => {}); return result; }
  dir(id) { if (!/^[a-f0-9]{20}$/.test(id)) throw new Error('收藏编号无效。'); return path.join(this.root, id); }
  async get(id) {
    const item = await readJSON(path.join(this.dir(id), '收藏信息.json'), null);
    if (!item) throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
    return item;
  }
  async lookup(url) {
    const id = itemID(url);
    try { return await this.get(id); }
    catch (error) { if (error.status === 404) return null; throw error; }
  }
  async list() {
    await mkdir(this.root, { recursive: true });
    const entries = await readdir(this.root, { withFileTypes: true });
    const items = [];
    for (const e of entries) if (e.isDirectory() && /^[a-f0-9]{20}$/.test(e.name)) {
      try { items.push(await this.get(e.name)); } catch { /* A damaged item must not hide other collections. */ }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async upsert(input) {
    return this.serial(async () => {
      const url = validURL(input.url); const id = itemID(url);
      const old = await readJSON(path.join(this.dir(id), '收藏信息.json'), null);
      const now = new Date().toISOString();
      const title = String(input.title ?? '').trim().slice(0, 300);
      const item = old || { id, url, title: title || new URL(url).hostname, note: '', tags: [], assets: [], createdAt: now };
      if (old && input.titleEdited === true && title) item.title = title;
      item.updatedAt = now;
      if (input.note !== undefined) item.note = String(input.note).slice(0, 4000);
      if (input.tags !== undefined) item.tags = [...new Set((Array.isArray(input.tags) ? input.tags : String(input.tags).split(/[,，]/)).map(x => String(x).trim()).filter(Boolean))].slice(0, 20);
      await writeJSON(path.join(this.dir(id), '收藏信息.json'), item);
      return item;
    });
  }
  async edit(id, input) {
    return this.serial(async () => {
      const item = await this.get(id);
      if (input.title !== undefined) item.title = String(input.title).trim().slice(0, 300) || item.title;
      if (input.note !== undefined) item.note = String(input.note).slice(0, 4000);
      if (input.tags !== undefined) item.tags = [...new Set(String(input.tags).split(/[,，]/).map(x => x.trim()).filter(Boolean))].slice(0, 20);
      item.updatedAt = new Date().toISOString();
      await writeJSON(path.join(this.dir(id), '收藏信息.json'), item); return item;
    });
  }
  async remove(id) {
    return this.serial(async () => {
      this.dir(id); // Validate before constructing any deletion path.
      try {
        const rootInfo = await lstat(this.root);
        if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw Object.assign(new Error('收藏库路径无效，未执行删除。'), { status: 409 });
        const root = await realpath(this.root); const directory = path.join(root, id);
        const info = await lstat(directory);
        if (!info.isDirectory() || info.isSymbolicLink()) throw Object.assign(new Error('收藏目录无效，未执行删除。'), { status: 409 });
        const actual = await realpath(directory);
        if (path.dirname(actual) !== root || path.basename(actual) !== id) throw Object.assign(new Error('收藏路径超出收藏库，未执行删除。'), { status: 409 });
        const metadata = await lstat(path.join(directory, '收藏信息.json'));
        if (!metadata.isFile() || metadata.isSymbolicLink()) throw Object.assign(new Error('收藏信息文件无效，未执行删除。'), { status: 409 });
        // rm removes symlinks inside the directory as links; it never traverses them.
        await rm(directory, { recursive: true, force: false });
        return { ok: true };
      } catch (error) {
        if (error.code === 'ENOENT') throw Object.assign(new Error('找不到这条收藏。'), { status: 404 });
        throw error;
      }
    });
  }
  async addBuffer(id, data, input = {}) {
    return this.serial(async () => {
      const item = await this.get(id); const assetID = randomUUID();
      const name = safeName(input.name); const file = `${assetID.slice(0, 8)}-${name}`;
      const kind = ['screenshot', 'cover', 'archive', 'resource', 'manifest', 'video'].includes(input.kind) ? input.kind : 'resource';
      await writeFile(path.join(this.dir(id), file), data, { flag: 'wx' });
      const asset = { id: assetID, kind, name, file, size: data.length, createdAt: new Date().toISOString(), details: input.details || {} };
      item.assets.push(asset); item.updatedAt = asset.createdAt;
      await writeJSON(path.join(this.dir(id), '收藏信息.json'), item); return asset;
    });
  }
  async registerVideo(id, outputPath, details) {
    return this.serial(async () => {
      const item = await this.get(id);
      const absolute = await realpath(outputPath); const dir = await realpath(this.dir(id));
      if (!absolute.startsWith(dir + path.sep)) throw new Error('OBS 返回的文件不在本次收藏目录内。');
      const file = path.relative(dir, absolute);
      const exists = item.assets.find(a => a.file === file); if (exists) return exists;
      const info = await stat(absolute);
      if (!info.isFile() || !info.size) throw new Error('录像为空，原文件保留在收藏目录，请检查 OBS。');
      const asset = { id: randomUUID(), kind: 'video', name: path.basename(absolute), file, size: info.size, createdAt: new Date().toISOString(), details };
      item.assets.push(asset); item.updatedAt = asset.createdAt;
      await writeJSON(path.join(this.dir(id), '收藏信息.json'), item); return asset;
    });
  }
  async asset(id, assetID) {
    const item = await this.get(id); const asset = item.assets.find(a => a.id === assetID);
    if (!asset) throw Object.assign(new Error('素材不存在。'), { status: 404 });
    const dir = await realpath(this.dir(id)); const file = await realpath(path.join(dir, asset.file));
    if (!file.startsWith(dir + path.sep)) throw new Error('素材路径无效。');
    return { asset, file, info: await stat(file) };
  }
  async removeAsset(id, assetID) {
    return this.serial(async () => {
      const item = await this.get(id);
      const index = item.assets.findIndex(a => a.id === assetID);
      if (index === -1) throw Object.assign(new Error('找不到这份素材。'), { status: 404 });
      const [asset] = item.assets.splice(index, 1);
      const dir = await realpath(this.dir(id));
      try {
        const target = await realpath(path.join(dir, asset.file));
        if (target.startsWith(dir + path.sep)) {
          await rm(target, { force: true });
          const parent = path.dirname(target);
          if (parent !== dir && parent.startsWith(dir + path.sep)) {
            const rest = await readdir(parent).catch(() => ['keep']);
            if (!rest.length) await rm(parent, { recursive: true, force: true }).catch(() => {});
          }
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      item.updatedAt = new Date().toISOString();
      await writeJSON(path.join(this.dir(id), '收藏信息.json'), item);
      return item;
    });
  }
}
