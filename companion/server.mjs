import http from 'node:http';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Library, readJSON, writeJSON } from './store.mjs';
import { OBSClient, Recorder } from './obs.mjs';
import { OBSConnector, launchOBS, isOBSInstalled } from './obs-launch.mjs';
import { getAutostart, setAutostart } from './autostart.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function openNative(args) { if (process.platform !== 'darwin') throw new Error('此快捷操作目前支持 macOS。'); const child = spawn('/usr/bin/open', args, { detached: true, stdio: 'ignore' }); child.on('error', () => {}); child.unref(); }
async function body(req, max = 1024 * 1024) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > max) throw Object.assign(new Error('文件过大，本次未保存。'), { status: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const jsonBody = async req => JSON.parse((await body(req)).toString() || '{}');

export async function createApp({ root = process.env.PAGEKEEP_DATA_DIR || path.join(project, '收藏库'), stateDir = path.join(project, '.local'), token, obsClient, obsLauncher = launchOBS, obsConnectOptions } = {}) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const configFile = path.join(stateDir, 'config.json');
  const config = await readJSON(configFile, { token: token || randomBytes(32).toString('hex'), obsPort: 4455, obsPassword: '' });
  if (token) config.token = token;
  await writeJSON(configFile, config);
  const library = new Library(root); await mkdir(library.root, { recursive: true });
  const obs = obsClient || new OBSClient(config); const recorder = new Recorder(obs, library, stateDir); await recorder.init();
  const obsConnector = new OBSConnector(obs, { ...obsConnectOptions, launcher: obsLauncher });
  const sessions = new Set();
  const statelessCookie = () => createHmac('sha256', config.token).update('pagekeep-local-session-v1').digest('hex');
  const cookieHeader = val => `pagekeep_session=${val}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
  const server = http.createServer(async (req, res) => {
    const address = server.address(); const authority = `127.0.0.1:${address.port}`; const origin = `http://${authority}`;
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    if (req.headers.host !== authority) return json(403, { error: '仅接受本机地址。' });
    const requestOrigin = req.headers.origin;
    const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(requestOrigin || '');
    if (requestOrigin && requestOrigin !== origin && !extensionOrigin) return json(403, { error: '来源未授权。' });
    if (extensionOrigin) { res.setHeader('Access-Control-Allow-Origin', requestOrigin); res.setHeader('Vary', 'Origin'); }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Private-Network': 'true' }); return res.end();
    }
    const url = new URL(req.url, origin);
    try {
      const bearer = req.headers.authorization?.replace(/^Bearer /, '');
      const cookie = /(?:^|;\s*)pagekeep_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
      const expectedCookie = statelessCookie();
      const cookieValid = Boolean(cookie) && !extensionOrigin && (equal(cookie, expectedCookie) || sessions.has(cookie));
      const authorized = equal(bearer, config.token) || cookieValid;
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) {
        if (!authorized) return json(401, { error: '请先在插件设置中填入本地助手的配对码。' });
      }
      const route = `${req.method} ${url.pathname}`;
      if (route === 'POST /api/session') {
        sessions.add(expectedCookie);
        res.setHeader('Set-Cookie', cookieHeader(expectedCookie));
        return json(200, { ok: true, ...(!extensionOrigin ? { token: config.token } : {}) });
      }
      if (route === 'GET /api/status') return json(200, { version: '0.1.0', root: library.root, recording: recorder.session, obsConfigured: Boolean(config.obsPassword), obsInstalled: await isOBSInstalled(), obsPort: config.obsPort, autostart: await getAutostart() });
      if (route === 'POST /api/autostart') { const input = await jsonBody(req); return json(200, await setAutostart(Boolean(input.enabled))); }
      if (route === 'GET /api/items') return json(200, await library.list());
      if (route === 'GET /api/items/lookup') return json(200, await library.lookup(url.searchParams.get('url')));
      if (route === 'POST /api/items') return json(200, await library.upsert(await jsonBody(req)));
      let match = /^\/api\/items\/([a-f0-9]{20})$/.exec(url.pathname);
      if (match && req.method === 'PATCH') return json(200, await library.edit(match[1], await jsonBody(req)));
      if (match && req.method === 'DELETE') {
        const id = match[1];
        return json(200, await recorder.serial(async () => {
          if (recorder.session?.itemID === id) throw Object.assign(new Error('这条收藏正在录制或收尾，请先停止录制并等待保存完成。'), { status: 409 });
          return library.remove(id);
        }));
      }
      match = /^\/api\/items\/([a-f0-9]{20})\/assets$/.exec(url.pathname);
      if (match && req.method === 'POST') {
        const data = await body(req, 160 * 1024 * 1024);
        if (!data.length) throw new Error('采集结果为空。');
        return json(200, await library.addBuffer(match[1], data, { name: url.searchParams.get('name'), kind: url.searchParams.get('kind'), details: JSON.parse(url.searchParams.get('details') || '{}') }));
      }
      match = /^\/api\/items\/([a-f0-9]{20})\/reveal$/.exec(url.pathname);
      if (match && req.method === 'POST') { await library.get(match[1]); openNative([library.dir(match[1])]); return json(200, { ok: true }); }
      match = /^\/api\/items\/([a-f0-9]{20})\/assets\/([a-f0-9-]+)\/open$/.exec(url.pathname);
      if (match && req.method === 'POST') {
        const { asset, file } = await library.asset(match[1], match[2]);
        if (asset.kind === 'archive') openNative(['-a', 'Google Chrome', file]);
        else openNative(['-R', file]);
        return json(200, { ok: true });
      }
      match = /^\/api\/items\/([a-f0-9]{20})\/assets\/([a-f0-9-]+)$/.exec(url.pathname);
      if (match && req.method === 'DELETE') {
        const [, itemId, assetId] = match;
        return json(200, await recorder.serial(async () => {
          if (recorder.session?.itemID === itemId) throw Object.assign(new Error('这条收藏正在录制或收尾，请先停止录制后再删除素材。'), { status: 409 });
          return library.removeAsset(itemId, assetId);
        }));
      }
      if (route === 'POST /api/obs/config') {
        if (recorder.session) throw new Error('录制期间无法修改连接。');
        const input = await jsonBody(req); const port = Number(input.port || 4455);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('OBS 端口无效。');
        config.obsPort = port;
        if (typeof input.password === 'string') config.obsPassword = input.password;
        await writeJSON(configFile, config); obs.close();
        return json(200, { ok: true });
      }
      if (route === 'POST /api/obs/connect') return json(200, await obsConnector.connect());
      if (route === 'POST /api/obs/open') { await obsLauncher({ background: false }); return json(200, { ok: true }); }
      if (route === 'GET /api/obs/status') return json(200, await recorder.status(url.searchParams.get('preview') === '1'));
      if (route === 'POST /api/obs/quality') return json(200, await recorder.quality((await jsonBody(req)).restore));
      if (route === 'POST /api/obs/start') { const input = await jsonBody(req); return json(200, await recorder.start(input.itemID, input.previewConfirmed)); }
      if (route === 'POST /api/obs/stop') return json(200, await recorder.stop());
      match = /^\/media\/([a-f0-9]{20})\/([a-f0-9-]+)$/.exec(url.pathname);
      if (match && req.method === 'GET') {
        const { asset, file, info } = await library.asset(match[1], match[2]);
        const ext = path.extname(file).toLowerCase();
        // Never execute downloaded HTML/JS/SVG on the trusted local application's origin.
        const inline = (['screenshot', 'cover'].includes(asset.kind) && ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'].includes(ext)) || (asset.kind === 'video' && ['.mp4', '.mov', '.webm', '.mkv'].includes(ext));
        const headers = { 'Content-Type': inline ? mime[ext] : 'application/octet-stream', 'Content-Disposition': inline ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(asset.name)}`, 'Accept-Ranges': 'bytes' };
        let start = 0; let end = info.size - 1; let code = 200;
        if (req.headers.range) {
          const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          if (!range || (!range[1] && !range[2])) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); return res.end(); }
          if (!range[1]) start = Math.max(0, info.size - Number(range[2]));
          else { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
          if (start > end || start >= info.size) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); return res.end(); }
          headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`; code = 206;
        }
        headers['Content-Length'] = end - start + 1; res.writeHead(code, headers);
        const stream = createReadStream(file, { start, end }); stream.on('error', () => res.destroy()); req.on('close', () => stream.destroy()); stream.pipe(res); return;
      }
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) return json(404, { error: '接口不存在。' });
      const allowed = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/favicon.svg': 'favicon.svg' };
      if (req.method !== 'GET' || !allowed[url.pathname]) return json(404, { error: '页面不存在。' });
      const file = path.join(project, 'companion/public', allowed[url.pathname]);
      if (url.pathname === '/' && req.headers['sec-fetch-mode'] === 'navigate' && ['none', 'same-origin'].includes(req.headers['sec-fetch-site'])) {
        res.setHeader('Set-Cookie', cookieHeader(expectedCookie));
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'text/plain' }); res.end(await readFile(file));
    } catch (error) {
      if (res.headersSent) return res.destroy();
      json(error.status || 400, { error: error.message || '操作失败。', ...(typeof error.code === 'string' && error.code.startsWith('OBS_') ? { code: error.code } : {}) });
    }
  });
  server.on('close', () => obs.close());
  return { server, library, recorder, config };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PAGEKEEP_PORT || 38477);
  const app = await createApp();
  const openLibrary = () => {
    if (!process.env.PAGEKEEP_NO_OPEN) openNative(['-a', 'Google Chrome', `http://127.0.0.1:${port}/#token=${app.config.token}`]);
  };
  app.server.on('error', async e => {
    if (e.code !== 'EADDRINUSE') { console.error(e.message); process.exitCode = 1; return; }
    try {
      // Only reuse an authenticated helper serving this project's collection.
      // Never follow redirects or include credentials in diagnostics.
      const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
        headers: { Authorization: `Bearer ${app.config.token}` },
        redirect: 'error', signal: AbortSignal.timeout(4000)
      });
      if (response.status !== 200) throw new Error('助手身份验证失败。');
      const status = await response.json();
      if (status.version !== '0.1.0' || status.root !== app.library.root) throw new Error('助手收藏目录不匹配。');
      openLibrary();
      console.log(`留页本地助手已在运行${process.env.PAGEKEEP_NO_OPEN ? '。' : '，已重新打开收藏页。'}\n收藏目录：${app.library.root}\n此窗口可以关闭，原助手窗口请保持运行。`);
    } catch {
      console.error(`留页端口 ${port} 已被占用，但无法确认服务属于本项目。请检查原助手窗口或占用该端口的程序后重试。`);
      process.exitCode = 1;
    }
  });
  app.server.listen(port, '127.0.0.1', () => {
    console.log(`留页本地助手已启动：http://127.0.0.1:${port}\n收藏目录：${app.library.root}\n关闭此窗口会停止助手；OBS 正在录制时请先在插件中结束。`);
    openLibrary();
  });
}
