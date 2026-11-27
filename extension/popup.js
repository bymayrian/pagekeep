import { api, post, report, libraryTab } from './api.js';
const $ = id => document.getElementById(id); const status = $('status'); let tab; let page; let previewReady = false; let connectingOBS = false; let titleEdited = false; let noteEdited = false; let tagsEdited = false; let defaultTitle = '';
let jobBusy = false; let startPending = false; let checkingRecording = false; let connectionKnown = false; let recordingSession = null; let connectionRequest = 0;
function syncRecordControls() {
  const busy = jobBusy || startPending || checkingRecording || connectingOBS;
  const canConfirm = !busy && connectionKnown && !recordingSession && previewReady;
  $('confirmPreview').disabled = !canConfirm;
  $('start').disabled = !canConfirm || !$('confirmPreview').checked;
  $('refreshPreview').disabled = busy;
  $('openOBS').disabled = busy;
}
$('pageTitle').oninput = () => { titleEdited = true; };
$('note').oninput = () => { noteEdited = true; };
$('tags').oninput = () => { tagsEdited = true; };
$('settings').onclick = () => chrome.runtime.openOptionsPage();
for (const id of ['library','openLibrary']) $(id).onclick = e => { e.preventDefault(); libraryTab(); };
function renderJob(job) {
  if (!job) return;
  jobBusy = Boolean(job.busy);
  report(status, job.message, job.error);
  document.querySelectorAll('[data-mode],#record').forEach(b => b.disabled = jobBusy || !tab);
  $('pageTitle').disabled = jobBusy || !tab;
  syncRecordControls();
  if (!jobBusy) updateConnection();
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'session' && changes.job) renderJob(changes.job.newValue); });
async function startMode(mode, extra = {}) {
  if (!tab) return report(status, '请在普通网页使用留页。', true);
  try {
    if (mode === 'resources') {
      if (!page) throw new Error('资源信息还未就绪，请稍后重试。');
      const origins = [...new Set(page.resources.map(u => new URL(u).origin + '/*'))];
      if (origins.length && !(await chrome.permissions.request({ origins }))) throw new Error('未授权资源域名。可以选择网页存档，或再次点击授权。');
    }
    const title = $('pageTitle').value.trim() || defaultTitle;
    const r = await chrome.runtime.sendMessage({ type: 'run', mode, tabID: tab.id, title, titleEdited: titleEdited && Boolean($('pageTitle').value.trim()), note: $('note').value.trim(), tags: $('tags').value.trim(), ...extra });
    if (r.error) throw new Error(r.error);
    if (mode === 'region' || mode === 'full') window.close();
    else renderJob((await chrome.storage.session.get('job')).job);
  } catch (e) { report(status, e.message, true); }
}
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => startMode(b.dataset.mode));
async function preview() {
  if (connectingOBS || jobBusy || startPending || checkingRecording) return;
  connectingOBS = true;
  $('recordPanel').hidden = false; $('confirmPreview').checked = false; $('confirmPreview').disabled = true; $('start').disabled = true; previewReady = false;
  $('refreshPreview').disabled = true; $('openOBS').disabled = true; $('obsSettings').hidden = true;
  $('recordPanel').scrollIntoView({ block: 'start', behavior: 'instant' });
  report($('obsInfo'), '正在连接 OBS；未运行时会自动启动，请稍等…'); $('preview').hidden = true;
  try {
    await post('/api/obs/connect');
    const s = await api('/api/obs/status?preview=1');
    const v = s.video; const fps = Math.round(v.fpsNumerator / v.fpsDenominator);
    $('obsInfo').textContent = `${s.scene} · ${v.outputWidth} × ${v.outputHeight} · ${fps}fps${s.quality === 'Stream' ? ' · 画质跟随直播，可到设置调整' : ''}`;
    if (!s.canRecord) throw new Error('当前 OBS 控制接口缺少自动归档能力，请升级 OBS。');
    $('preview').src = s.image; $('preview').hidden = false;
    connectionKnown = true; recordingSession = s.session;
    previewReady = true;
    if (s.record.outputActive || s.session) { previewReady = false; $('obsInfo').textContent += s.session ? '。本次录制正在进行或等待收尾，请使用“停止并保存”。' : '。OBS 有其他录制正在进行，请在 OBS 中结束后重试。'; }
    $('recording').hidden = !s.session;
    $('confirmPreview').disabled = !previewReady;
    $('refreshPreview').textContent = '刷新预览';
    if (s.lastError) $('obsInfo').textContent += `。${s.lastError}`;
  } catch (e) {
    report($('obsInfo'), e.message, true);
    $('obsSettings').hidden = !['OBS_AUTH_REQUIRED', 'OBS_AUTH_FAILED', 'OBS_UNAVAILABLE'].includes(e.code);
    $('refreshPreview').textContent = '重新连接';
  } finally {
    connectingOBS = false; syncRecordControls();
  }
}
$('record').onclick = preview; $('refreshPreview').onclick = preview;
$('obsSettings').onclick = () => chrome.runtime.openOptionsPage();
$('openOBS').onclick = async () => {
  $('openOBS').disabled = true;
  try { await post('/api/obs/open'); report($('obsInfo'), 'OBS 已打开。调整完成后，点击“重新连接”查看画面。'); $('refreshPreview').textContent = '重新连接'; }
  catch (e) { report($('obsInfo'), e.message, true); }
  finally { $('openOBS').disabled = false; }
};
$('confirmPreview').onchange = syncRecordControls;
$('start').onclick = async () => {
  if ($('start').disabled) return;
  startPending = true; syncRecordControls();
  try { await startMode('record', { previewConfirmed: previewReady && $('confirmPreview').checked }); }
  finally { startPending = false; await updateConnection(); }
};
$('stop').onclick = async () => {
  $('stop').disabled = true;
  try { const r = await chrome.runtime.sendMessage({ type: 'stop' }); if (r.error) throw new Error(r.error); $('recording').hidden = true; }
  catch (e) { report(status, e.message, true); }
  finally { $('stop').disabled = false; previewReady = false; $('confirmPreview').checked = false; await updateConnection(); }
};
async function updateConnection() {
  const request = ++connectionRequest;
  checkingRecording = true; syncRecordControls();
  try {
    const s = await api('/api/status', { timeout: 4000 });
    if (request !== connectionRequest) return;
    connectionKnown = true; recordingSession = s.recording;
    $('connection').textContent = '● 本地助手已连接'; $('recording').hidden = !s.recording;
    $('recordingLabel').textContent = s.recording?.phase === 'starting' ? '录制状态待确认' : 'OBS 正在录制';
    if (s.recording?.phase === 'recording') $('recordPanel').hidden = true;
  } catch (e) {
    if (request !== connectionRequest) return;
    connectionKnown = false; $('connection').textContent = '○ 尚未连接'; report(status, e.message, true);
  } finally {
    if (request === connectionRequest) { checkingRecording = false; syncRecordControls(); }
  }
}
(async () => {
  tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab || !/^https?:\/\//.test(tab.url || '') || tab.url.startsWith('http://127.0.0.1:38477')) {
    tab = null; $('pageTitle').value = '去打开一个喜欢的网站'; $('pageDomain').textContent = '此页面暂不支持采集'; $('titleHint').hidden = true;
    document.querySelectorAll('[data-mode],#record').forEach(b => b.disabled = true);
  } else {
    defaultTitle = (tab.title || new URL(tab.url).hostname).trim().slice(0, 300);
    $('pageTitle').value = defaultTitle; $('pageTitle').disabled = false; $('pageDomain').textContent = new URL(tab.url).hostname;
    api(`/api/items/lookup?url=${encodeURIComponent(tab.url)}`, { timeout: 4000 }).then(item => {
      if (!item) return;
      defaultTitle = item.title;
      if (!titleEdited) $('pageTitle').value = item.title;
      if (!noteEdited) $('note').value = item.note || '';
      if (!tagsEdited) $('tags').value = (item.tags || []).join('，');
      $('titleHint').textContent = '已收藏过；留空沿用原名称。';
    }).catch(() => {});
    chrome.runtime.sendMessage({ type: 'inspect', tabID: tab.id }).then(r => { page = r.result; }).catch(() => {});
    const { job } = await chrome.storage.session.get('job'); if (job && Date.now() - job.at < 120000) renderJob(job);
  }
  await updateConnection();
})();
