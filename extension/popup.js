import { api, post, report, libraryTab } from './api.js';
import { inspectPage, restoreFull, selectRegion } from './page.js';
import { CAPTURE_ENGINE, describeTabTarget, inject, setJobState, runDirectCapture } from './capture.js';
import { recordLastError, buildDiagnosticsMarkdown, openGitHubIssue } from './feedback.js';
const $ = id => document.getElementById(id);
const status = $('status');
let tab; let isWebPage = false; let tabTarget = null; let page; let previewReady = false; let connectingOBS = false;
let titleEdited = false; let noteEdited = false; let tagsEdited = false; let defaultTitle = '';
let jobBusy = false; let startPending = false; let checkingRecording = false;
let connectionKnown = false; let helperMode = false; let recordingSession = null; let browserRecording = null;
let obsInstalled = true; let obsConfigured = false;
let connectionRequest = 0;
let activeButton = null;
let cleanupFullTabID = null;
let lastActiveMode = 'general';
let currentErrorMessage = '';

function storageModeLabel() {
  return helperMode ? '本地目录助手 (127.0.0.1:38477)' : '本机浏览器直存 (IndexedDB)';
}

function syncErrorFeedbackBar(errMsg = '') {
  currentErrorMessage = errMsg || '';
  const bar = $('errorFeedbackBar');
  if (bar) bar.hidden = !currentErrorMessage;
}

window.addEventListener('pagehide', () => {
  if (cleanupFullTabID) {
    const tid = cleanupFullTabID;
    cleanupFullTabID = null;
    chrome.scripting.executeScript({ target: { tabId: tid }, func: restoreFull }).catch(() => {});
    chrome.storage.session.set({
      job: { busy: false, error: true, tabID: tid, message: '整页拼接已中断（拼接完成前请保持面板开启）。', at: Date.now() }
    }).catch(() => {});
  }
});

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

chrome.storage.local.get('theme').then(({ theme }) => applyTheme(theme));
$('themeToggle').onclick = async () => {
  const current = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  await chrome.storage.local.set({ theme: next });
};

function fitTitle() {
  const input = $('pageTitle');
  input.rows = 1;
  if (input.scrollHeight > 30) input.rows = 2;
}

function updateNotesBadge() {
  const filled = Boolean($('note').value.trim() || $('tags').value.trim());
  $('notesBadge').dataset.filled = String(filled);
  $('notesBadge').textContent = filled ? '已填写 ▾' : '选填 ▾';
}

function pulseFeedback(element) {
  element.classList.remove('shake');
  void element.offsetWidth;
  element.classList.add('shake');
}

function clearButtonStates() {
  document.querySelectorAll('[data-state]').forEach(el => delete el.dataset.state);
}

function markButtonState(btn, stateName) {
  clearButtonStates();
  activeButton = btn || null;
  if (btn && stateName) btn.dataset.state = stateName;
}

function notifyError(message, mode = lastActiveMode) {
  status.dataset.busy = 'false';
  status.dataset.ok = 'false';
  report(status, message, true);
  pulseFeedback(status);
  syncErrorFeedbackBar(message);
  recordLastError({
    message,
    mode,
    url: tab?.url || '',
    storageMode: storageModeLabel()
  });
  if (activeButton) {
    activeButton.dataset.state = 'error';
    setTimeout(() => { if (activeButton?.dataset.state === 'error') delete activeButton.dataset.state; }, 900);
  }
}

function syncRecordingBanner() {
  const anyRec = Boolean(browserRecording?.active || recordingSession);
  $('recording').hidden = !anyRec;
  if (browserRecording?.active) {
    $('recordingLabel').textContent = '正在网页录屏';
  } else if (recordingSession) {
    $('recordingLabel').textContent = recordingSession.phase === 'starting' ? '录制状态待确认' : 'OBS 正在录制';
  }
}

function syncActionButtons() {
  const canShot = Boolean(tabTarget?.canScreenshot);
  document.querySelectorAll('[data-mode]').forEach(b => {
    const m = b.dataset.mode;
    if (m === 'archive') b.disabled = jobBusy || !tabTarget?.canArchive;
    else if (m === 'resources') b.disabled = jobBusy || !tabTarget?.canResources;
    else if (m === 'region') b.disabled = jobBusy || !tabTarget?.canRegion;
    else b.disabled = jobBusy || !canShot;
  });
  // Screen recording works on ALL browser tabs (including 127.0.0.1:38477, extension pages, local files, and Chrome start page)!
  $('record').disabled = jobBusy || !tab;
  $('pageTitle').disabled = jobBusy || !tab;
}

function syncRecordControls() {
  const busy = jobBusy || startPending || checkingRecording || connectingOBS;
  const anyRec = Boolean(browserRecording?.active || recordingSession);
  const canConfirm = !busy && connectionKnown && !anyRec && previewReady && isWebPage;
  $('browserRecord').disabled = jobBusy || startPending || anyRec || !tab;
  $('windowRecord').disabled = jobBusy || startPending || anyRec || !tab;
  $('confirmPreview').disabled = !canConfirm;
  $('start').disabled = !canConfirm || !$('confirmPreview').checked;
  $('refreshPreview').disabled = busy;
  $('openOBS').disabled = busy;
}

function syncOBSGuide() {
  if (!helperMode) {
    $('obsNotInstalled').hidden = true;
    $('obsControls').hidden = false;
    $('obsQuickBadge').textContent = '可选 ▾';
    $('obsInfo').textContent = '日常录网页直接点上方的「开始网页录屏」即可（免安装、免开后台）。若需外接 OBS 软件，请先运行一次“启动留页.command”并在设置页连接。';
    $('obsSettings').hidden = false;
    $('openOBS').hidden = true;
    $('refreshPreview').hidden = true;
    return;
  }
  $('openOBS').hidden = false;
  $('refreshPreview').hidden = false;
  $('obsNotInstalled').hidden = obsInstalled;
  $('obsControls').hidden = !obsInstalled;
  if (!obsInstalled) {
    $('obsQuickBadge').textContent = '未安装 ▾';
  } else if (!obsConfigured) {
    $('obsQuickBadge').textContent = '待配密码 ▾';
    $('obsInfo').textContent = '首次用 OBS：先点「打开 OBS 窗口」→ 菜单「工具 → WebSocket 服务器设置」开启并复制密码，再点下方去设置填写。';
    $('obsSettings').hidden = false;
  } else {
    $('obsQuickBadge').textContent = '已配置 ▾';
  }
}

$('pageTitle').oninput = () => { titleEdited = true; fitTitle(); };
$('note').oninput = () => { noteEdited = true; updateNotesBadge(); };
$('tags').oninput = () => { tagsEdited = true; updateNotesBadge(); };
$('settings').onclick = () => chrome.runtime.openOptionsPage();
for (const id of ['library', 'openLibrary']) $(id).onclick = e => { e.preventDefault(); libraryTab(); };

$('reportErrorBtn').onclick = () => openGitHubIssue({
  kind: 'bug',
  mode: lastActiveMode,
  errorMessage: currentErrorMessage,
  url: tab?.url || '',
  storageMode: storageModeLabel()
});

$('copyDiagBtn').onclick = async () => {
  const md = buildDiagnosticsMarkdown({
    kind: 'bug',
    mode: lastActiveMode,
    errorMessage: currentErrorMessage,
    url: tab?.url || '',
    storageMode: storageModeLabel()
  });
  try {
    await navigator.clipboard.writeText(md);
    $('copyDiagBtn').textContent = '✓ 已复制';
    setTimeout(() => { $('copyDiagBtn').textContent = '复制诊断'; }, 1800);
  } catch {}
};

$('quickFeedbackBtn').onclick = () => openGitHubIssue({
  kind: currentErrorMessage ? 'bug' : 'bug',
  mode: lastActiveMode,
  errorMessage: currentErrorMessage,
  url: tab?.url || '',
  storageMode: storageModeLabel()
});

function renderJob(job) {
  if (!job) return;
  // Ignore busy lock from a different tab so opening a new window is never greyed out
  const sameTab = !job.tabID || !tab || job.tabID === tab.id;
  jobBusy = Boolean(job.busy) && sameTab;
  if (sameTab) {
    status.dataset.busy = String(jobBusy);
    status.dataset.ok = String(!jobBusy && !job.error);
    report(status, job.message, job.error);
    syncErrorFeedbackBar(job.error ? job.message : '');
    if (job.error) {
      pulseFeedback(status);
      recordLastError({
        message: job.message,
        mode: lastActiveMode,
        url: tab?.url || '',
        storageMode: storageModeLabel()
      });
    }
  }
  if (!jobBusy) {
    if (!job.error && activeButton) {
      const doneBtn = activeButton;
      doneBtn.dataset.state = 'done';
      setTimeout(() => { if (doneBtn.dataset.state === 'done') delete doneBtn.dataset.state; }, 1600);
      activeButton = null;
    } else if (job.error) {
      clearButtonStates();
    }
  }
  syncActionButtons();
  syncRecordControls();
  if (!jobBusy) updateConnection();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.job) renderJob(changes.job.newValue);
  if (area === 'session' && changes.browserRec) {
    browserRecording = changes.browserRec.newValue || null;
    syncRecordingBanner();
    syncRecordControls();
  }
  if (area === 'local' && changes.theme) applyTheme(changes.theme.newValue);
});

// 1-click instant tabCapture for regular webpages (zero picker dialog!), or full-size tab picker for cross-tab/newtab
async function launchBrowserRecorder(forcePicker = false) {
  lastActiveMode = forcePicker ? 'windowRecord' : 'browserRecord';
  syncErrorFeedbackBar('');
  if (!tab) return notifyError('未找到可录制的浏览器标签页。');
  const triggerBtn = forcePicker ? $('windowRecord') : $('browserRecord');
  markButtonState(triggerBtn, 'loading');
  status.dataset.busy = 'true';
  status.dataset.ok = 'false';
  report(status, '正在启动网页录屏…', false);
  try {
    const targetUrl = tabTarget?.itemUrl || `https://recording.pagekeep.local/${Date.now()}`;
    const title = $('pageTitle').value.trim() || defaultTitle || '网页录屏';
    const note = $('note').value.trim();
    const tags = $('tags').value.trim();
    const itemPayload = {
      url: targetUrl,
      title,
      ...(titleEdited && Boolean($('pageTitle').value.trim()) ? { titleEdited: true } : {}),
      ...(note ? { note } : {}),
      ...(tags ? { tags } : {})
    };

    // Fast path: 1-click direct current-tab recording via tabCapture + offscreen (NO picker box needed!)
    if (!forcePicker && /^https?:\/\//i.test(tab.url || '') && chrome.tabCapture?.getMediaStreamId && chrome.offscreen?.createDocument) {
      try {
        const streamId = await new Promise((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, id => {
            if (chrome.runtime.lastError || !id) reject(new Error(chrome.runtime.lastError?.message || '无法捕获当前标签页'));
            else resolve(id);
          });
        });
        const existing = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] }).catch(() => []) || [];
        if (!existing.length) {
          await chrome.offscreen.createDocument({
            url: 'offscreen.html',
            reasons: ['USER_MEDIA'],
            justification: '录制当前网页交互画面与音频'
          });
        }
        const item = await post('/api/items', itemPayload);
        try {
          const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 82 });
          const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
          const coverBlob = new Blob([Uint8Array.from(bin, c => c.charCodeAt(0))], { type: 'image/jpeg' });
          const { upload } = await import('./api.js');
          if (!item.assets?.some(a => a.kind === 'cover')) {
            await upload(item.id, coverBlob, '封面.jpg', 'cover');
          }
        } catch {}
        const dpr = Math.min(2, window.devicePixelRatio || 2);
        const width = Math.round((tab.width || 1440) * dpr);
        const height = Math.round((tab.height || 900) * dpr);
        const { token } = await chrome.storage.local.get('token');
        const res = await chrome.runtime.sendMessage({
          type: 'startOffscreenRecord',
          streamId,
          itemID: item.id,
          width,
          height,
          useHelper: helperMode,
          token: token || ''
        });
        if (res?.error) throw new Error(res.error);
        await chrome.storage.session.set({
          browserRec: { active: true, mode: 'offscreen', itemID: item.id, startedAt: Date.now() },
          job: { busy: false, message: '正在录制当前网页… 完成后再点插件图标保存。', itemID: item.id, at: Date.now() }
        });
        await chrome.action.setBadgeText({ text: 'REC' });
        await chrome.action.setBadgeBackgroundColor({ color: '#d93829' });
        window.close();
        return;
      } catch {
        // Fall back seamlessly to full-size tab picker if Chrome restricts tabCapture on this page
      }
    }

    // Full-size tab picker path: defer creating item in 收藏库 until user actually confirms window sharing!
    let coverDataUrl = '';
    if (tabTarget?.canScreenshot) {
      coverDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 82 }).catch(() => '');
    }
    await chrome.storage.session.set({ pendingRec: { itemPayload, coverDataUrl } });
    const needCover = coverDataUrl ? '0' : '1';
    const recUrl = chrome.runtime.getURL(`recorder.html?tabId=${tab.id}&windowId=${tab.windowId}&needCover=${needCover}&title=${encodeURIComponent(title)}`);
    await chrome.tabs.create({ url: recUrl, active: true });
    window.close();
  } catch (e) {
    notifyError(e.message);
  }
}

async function startMode(mode, extra = {}, triggerBtn = null) {
  lastActiveMode = mode;
  syncErrorFeedbackBar('');
  if (mode === 'browserRecord') return launchBrowserRecorder();
  if (!tab || !tabTarget?.canScreenshot) {
    return notifyError('当前是浏览器系统起始页（chrome://）：受浏览器内核保护不支持直接截图，请点击「录屏」捕获画面，或打开任意网页/图片。');
  }
  markButtonState(triggerBtn, 'loading');
  status.dataset.busy = 'true';
  status.dataset.ok = 'false';
  report(status, '正在准备采集…', false);
  try {
    if (mode === 'resources') {
      if (!page) page = await inject(tab.id, inspectPage).catch(() => null);
      if (!page) throw new Error('资源信息还未就绪，请稍后重试。');
      const origins = [...new Set(page.resources.map(u => new URL(u).origin + '/*'))];
      if (origins.length && !(await chrome.permissions.request({ origins }))) throw new Error('未授权资源域名。可以选择网页存档，或再次点击授权。');
    }
    const title = $('pageTitle').value.trim() || defaultTitle;
    const payload = {
      type: 'run',
      mode,
      tabID: tab.id,
      title,
      titleEdited: titleEdited && Boolean($('pageTitle').value.trim()),
      note: $('note').value.trim(),
      tags: $('tags').value.trim(),
      ...extra
    };

    const sw = await Promise.race([
      chrome.runtime.sendMessage({ type: 'ping' }).catch(() => null),
      new Promise(r => setTimeout(() => r(null), 400))
    ]);

    if (['viewport', 'full', 'archive', 'resources'].includes(mode) && sw?.engine !== CAPTURE_ENGINE) {
      await runDirectCapture(payload, {
        keepPopupOpenHint: true,
        onCleanupChange: id => { cleanupFullTabID = id; }
      });
      renderJob((await chrome.storage.session.get('job')).job);
      return;
    }

    if (mode === 'region' && (sw?.engine !== CAPTURE_ENGINE || tabTarget.isOwnExt)) {
      const token = crypto.randomUUID();
      const itemPayload = {
        url: tabTarget.itemUrl,
        title: title || tabTarget.defaultTitle,
        ...(payload.titleEdited ? { titleEdited: true } : {}),
        ...(payload.note ? { note: payload.note } : {}),
        ...(payload.tags ? { tags: payload.tags } : {})
      };
      await chrome.storage.session.set({ selection: { token, itemPayload, tabID: tab.id, url: tab.url, startedAt: Date.now() } });
      await inject(tab.id, selectRegion, [token]);
      await setJobState({ busy: true, tabID: tab.id, selecting: true, message: '在页面上拖动选择区域，Esc 取消。' });
      window.close();
      return;
    }

    const r = await chrome.runtime.sendMessage(payload);
    if (r?.error) throw new Error(r.error);
    if (mode === 'region') window.close();
    else renderJob((await chrome.storage.session.get('job')).job);
  } catch (e) {
    cleanupFullTabID = null;
    await setJobState({ busy: false, error: true, tabID: tab?.id, message: e.message }).catch(() => {});
    notifyError(e.message);
  }
}

document.querySelectorAll('[data-mode]').forEach(b => {
  b.onclick = () => startMode(b.dataset.mode, {}, b);
});

$('record').onclick = () => {
  $('recordPanel').hidden = !$('recordPanel').hidden;
  if (!$('recordPanel').hidden) {
    syncOBSGuide();
    $('recordPanel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
};

$('closeRecordPanel').onclick = () => { $('recordPanel').hidden = true; };

$('browserRecord').onclick = () => launchBrowserRecorder(false);
$('windowRecord').onclick = () => launchBrowserRecorder(true);

async function previewOBS() {
  if (connectingOBS || jobBusy || startPending || checkingRecording) return;
  if (!obsInstalled) { syncOBSGuide(); return; }
  connectingOBS = true;
  $('confirmPreview').checked = false; $('confirmPreview').disabled = true; $('start').disabled = true; previewReady = false;
  $('refreshPreview').disabled = true; $('openOBS').disabled = true; $('obsSettings').hidden = true;
  report($('obsInfo'), '正在连接 OBS；若未打开会自动唤醒，请稍等…'); $('preview').hidden = true;
  try {
    await post('/api/obs/connect');
    const s = await api('/api/obs/status?preview=1');
    const v = s.video; const fps = Math.round(v.fpsNumerator / v.fpsDenominator);
    $('obsInfo').textContent = `${s.scene} · ${v.outputWidth} × ${v.outputHeight} · ${fps}fps${s.quality === 'Stream' ? ' · 画质跟随直播，可到设置调整' : ''}`;
    delete $('obsInfo').dataset.error;
    if (!s.canRecord) throw new Error('当前 OBS 控制接口缺少自动归档能力，请升级 OBS。');
    $('preview').src = s.image; $('preview').hidden = false;
    connectionKnown = true; recordingSession = s.session;
    previewReady = true;
    if (s.record.outputActive || s.session) {
      previewReady = false;
      $('obsInfo').textContent += s.session ? '。本次录制正在进行或等待收尾，请使用“停止并保存”。' : '。OBS 有其他录制正在进行，请在 OBS 中结束后重试。';
    }
    syncRecordingBanner();
    $('confirmPreview').disabled = !previewReady;
    $('refreshPreview').textContent = '刷新预览';
    if (s.lastError) $('obsInfo').textContent += `。${s.lastError}`;
  } catch (e) {
    report($('obsInfo'), e.message, true);
    pulseFeedback($('obsDetails'));
    $('obsSettings').hidden = !['OBS_AUTH_REQUIRED', 'OBS_AUTH_FAILED', 'OBS_UNAVAILABLE'].includes(e.code);
    $('refreshPreview').textContent = '重试连接';
  } finally {
    connectingOBS = false; syncRecordControls();
  }
}

$('obsDetails').addEventListener('toggle', () => {
  if ($('obsDetails').open && helperMode && obsInstalled && obsConfigured && !previewReady && !connectingOBS) {
    previewOBS();
  }
});

$('refreshPreview').onclick = previewOBS;
$('obsSettings').onclick = () => chrome.runtime.openOptionsPage();
$('openOBS').onclick = async () => {
  $('openOBS').disabled = true;
  try {
    await post('/api/obs/open');
    report($('obsInfo'), 'OBS 窗口已在前台打开。确认没有弹窗遮挡后，点击「重试连接」查看画面。');
    $('refreshPreview').textContent = '重试连接';
  } catch (e) {
    report($('obsInfo'), e.message, true);
  } finally {
    $('openOBS').disabled = false;
  }
};
$('confirmPreview').onchange = syncRecordControls;
$('start').onclick = async () => {
  if ($('start').disabled) return;
  startPending = true; syncRecordControls();
  try { await startMode('record', { previewConfirmed: previewReady && $('confirmPreview').checked }, $('start')); }
  finally { startPending = false; await updateConnection(); }
};
$('stop').onclick = async () => {
  $('stop').disabled = true;
  report(status, '正在生成并保存录像文件…', false);
  status.dataset.busy = 'true';
  try {
    if (browserRecording?.active) {
      const r = await chrome.runtime.sendMessage({ type: 'stopBrowserRecord' });
      if (r?.error) throw new Error(r.error);
      await chrome.storage.session.remove('browserRec');
      await chrome.action.setBadgeText({ text: '' });
      await chrome.offscreen?.closeDocument?.().catch(() => {});
      browserRecording = null;
      status.dataset.busy = 'false';
      status.dataset.ok = 'true';
      report(status, '✓ 网页录屏已保存到收藏库！', false);
    } else {
      const r = await chrome.runtime.sendMessage({ type: 'stop' });
      if (r?.error) throw new Error(r.error);
      status.dataset.busy = 'false';
      status.dataset.ok = 'true';
      report(status, '✓ OBS 录像已保存到收藏库！', false);
    }
    syncRecordingBanner();
  } catch (e) {
    notifyError(e.message);
  } finally {
    $('stop').disabled = false; previewReady = false; $('confirmPreview').checked = false; await updateConnection();
  }
};

async function updateConnection(initial = false) {
  const request = ++connectionRequest;
  checkingRecording = true; syncRecordControls();
  try {
    const s = await api('/api/status', { timeout: 4000 });
    if (request !== connectionRequest) return;
    connectionKnown = true;
    helperMode = s.mode === 'helper';
    recordingSession = s.recording;
    obsInstalled = s.obsInstalled !== false;
    obsConfigured = Boolean(s.obsConfigured);
    syncOBSGuide();
    if (helperMode) {
      $('connection').textContent = '● 本地目录已连接';
      $('connection').dataset.connected = 'true';
      $('connection').dataset.tip = '所有图片、录像和网页文件正实时写入你的本地“收藏库”文件夹';
    } else if (s.pairedButOffline) {
      $('connection').textContent = '● 离线暂存中（免后台可用）';
      $('connection').dataset.connected = 'true';
      $('connection').dataset.tip = '本地目录服务当前未开启，截图与录屏照常可用并暂存在浏览器中；下次双击“启动留页.command”后将自动合并回本地文件夹';
    } else {
      $('connection').textContent = '● 本机直存已就绪';
      $('connection').dataset.connected = 'true';
      $('connection').dataset.tip = '无需启动任何后台服务，所有内容直接保存在本机浏览器收藏库';
    }
    syncRecordingBanner();
    if (s.recording?.phase === 'recording') $('recordPanel').hidden = true;
  } catch (e) {
    if (request !== connectionRequest) return;
    connectionKnown = false;
    helperMode = false;
    $('connection').textContent = '○ 存储初始化中';
    $('connection').dataset.connected = 'false';
    if (initial) report(status, e.message, true);
  } finally {
    if (request === connectionRequest) { checkingRecording = false; syncRecordControls(); }
  }
}

(async () => {
  const sessionState = await chrome.storage.session.get(['job', 'browserRec']);
  browserRecording = sessionState.browserRec || null;
  syncRecordingBanner();

  tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0] || null;
  tabTarget = describeTabTarget(tab);
  isWebPage = Boolean(tabTarget?.canScreenshot);

  if (!tab) {
    $('pageTitle').value = '未找到当前标签页';
    $('pageDomain').textContent = '请激活一个浏览器窗口';
    $('titleHint').hidden = true;
    syncActionButtons();
  } else if (!tabTarget.canScreenshot) {
    // Chrome New Tab / internal chrome:// page: allow screen recording immediately!
    defaultTitle = tabTarget.defaultTitle;
    $('pageTitle').value = defaultTitle;
    $('pageTitle').disabled = false;
    $('pageDomain').textContent = tabTarget.domain;
    $('titleHint').textContent = '可改名';
    fitTitle();
    syncActionButtons();
    $('recordPanel').hidden = false;
    report(status, '浏览器内置起始页可直接点击「开始录屏」录制搜索与操作全过程；任意网页、图片或收藏库页均可直接截图。', false);
  } else {
    defaultTitle = tabTarget.defaultTitle;
    $('pageTitle').value = defaultTitle;
    $('pageTitle').disabled = false;
    $('pageDomain').textContent = tabTarget.domain;
    fitTitle();
    syncActionButtons();
    api(`/api/items/lookup?url=${encodeURIComponent(tabTarget.itemUrl)}`, { timeout: 4000 }).then(item => {
      if (!item) return;
      defaultTitle = item.title;
      if (!titleEdited) { $('pageTitle').value = item.title; fitTitle(); }
      if (!noteEdited) $('note').value = item.note || '';
      if (!tagsEdited) $('tags').value = (item.tags || []).join('，');
      updateNotesBadge();
      $('titleHint').textContent = '已收藏 · 追加素材';
      $('titleHint').dataset.saved = 'true';
    }).catch(() => {});
    if (tabTarget.canResources) {
      chrome.runtime.sendMessage({ type: 'inspect', tabID: tab.id }).then(r => {
        if (r?.result) page = r.result;
        else inject(tab.id, inspectPage).then(res => { if (res) page = res; }).catch(() => {});
      }).catch(() => {
        inject(tab.id, inspectPage).then(res => { if (res) page = res; }).catch(() => {});
      });
    }
    const job = sessionState.job;
    if (job && Date.now() - job.at < 15000 && !String(job.message || '').includes('超过原画质拼接上限')) renderJob(job);
  }
  await updateConnection(true);
})();
