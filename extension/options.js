import { api, post, report, libraryTab } from './api.js';
const $ = id => document.getElementById(id);
let portEdited = false;
$('port').oninput = () => { portEdited = true; };
$('library').onclick = libraryTab;
chrome.storage.local.get('token').then(v => { $('token').value = v.token || ''; });
api('/api/status', { timeout: 4000 }).then(s => { if (!portEdited) $('port').value = s.obsPort; }).catch(() => {});
async function action(button, status, fn) { $(button).disabled = true; report($(status), '正在检查…'); try { await fn(); } catch (e) { report($(status), e.message, true); } finally { $(button).disabled = false; } }
$('connect').onclick = () => action('connect', 'helperStatus', async () => {
  const token = $('token').value.trim(); if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('请粘贴本地收藏页提供的完整配对码。');
  await chrome.storage.local.set({ token }); const s = await api('/api/status');
  report($('helperStatus'), `已连接。保存位置：${s.root}`); $('port').value = s.obsPort;
});
$('connectOBS').onclick = () => action('connectOBS','obsStatus', async () => {
  const value = { port: Number($('port').value) }; if ($('password').value) value.password = $('password').value;
  await post('/api/obs/config', value); $('password').value = '';
  report($('obsStatus'), '正在连接 OBS；未运行时会自动启动，请稍等…');
  await post('/api/obs/connect');
  const s = await api('/api/obs/status'); const v = s.video;
  report($('obsStatus'), `OBS ${s.version} 已连接。输出 ${v.outputWidth} × ${v.outputHeight}，${Math.round(v.fpsNumerator/v.fpsDenominator)}fps。`);
});
$('quality').onclick = () => action('quality','qualityStatus', async () => {
  const result = await post('/api/obs/quality'); report($('qualityStatus'), `已写入 ${result.width} × ${result.height} / 60fps 预设，原设置已备份。请退出并重新打开 OBS，让编码质量与格式生效，再录制。`);
});
$('restore').onclick = () => action('restore','qualityStatus', async () => { await post('/api/obs/quality', { restore: true }); report($('qualityStatus'),'原 OBS 设置已写回。请退出并重新打开 OBS，使全部设置生效。'); });
