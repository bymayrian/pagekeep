import { api, post, report, libraryTab } from './api.js';
import { getLastError, recordLastError, buildDiagnosticsMarkdown, openGitHubIssue } from './feedback.js';
const $ = id => document.getElementById(id);
let portEdited = false;
let autostartEnabled = false;
let currentModeLabel = '本机浏览器直存';
let feedbackKind = 'bug';
let cachedLastError = null;

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

chrome.storage.local.get('theme').then(({ theme }) => applyTheme(theme));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) applyTheme(changes.theme.newValue);
});

$('themeToggle').onclick = async () => {
  const current = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  await chrome.storage.local.set({ theme: next });
};

$('port').oninput = () => { portEdited = true; };
$('library').onclick = libraryTab;
chrome.storage.local.get('token').then(v => { $('token').value = v.token || ''; });

function syncBadges(s) {
  if (!s || s.mode !== 'helper') {
    currentModeLabel = '本机浏览器直存 (IndexedDB)';
    $('helperBadge').textContent = '本机直存已就绪';
    $('helperBadge').dataset.ok = 'true';
    $('helperSummary').textContent = '无需启动后台，截图与网页录屏可直接保存';
    $('autostartBtn').hidden = true;
    $('obsBadge').textContent = '免安装录屏可用';
    $('obsBadge').dataset.ok = 'true';
    $('obsSummary').textContent = '自带浏览器原画录屏；如需 OBS 请先连接下方目录助手';
    return;
  }
  const auto = s.autostart?.enabled;
  autostartEnabled = Boolean(auto);
  currentModeLabel = auto ? '本地目录助手 · 开机自启' : '本地目录助手 (127.0.0.1:38477)';
  $('helperBadge').textContent = auto ? '本地目录 · 开机自启' : '本地目录已连接';
  $('helperBadge').dataset.ok = 'true';
  $('helperSummary').textContent = s.root;

  if (s.autostart?.supported) {
    $('autostartBtn').hidden = false;
    $('autostartBtn').textContent = auto ? '关闭开机自动运行' : '开启开机静默自启（推荐）';
  }

  $('obsDownloadBanner').hidden = s.obsInstalled !== false;
  if (s.obsInstalled === false) {
    $('obsBadge').textContent = '免安装录屏可用 · 未装 OBS';
    $('obsBadge').dataset.ok = 'true';
    $('obsSummary').textContent = '可直接用内置录屏；如需 OBS 可在下方下载';
  } else if (s.obsConfigured) {
    $('obsBadge').textContent = `内置 + OBS（端口 ${s.obsPort}）`;
    $('obsBadge').dataset.ok = 'true';
    $('obsSummary').textContent = '两种录屏方式均已就绪';
  } else {
    $('obsBadge').textContent = '免安装录屏可用';
    $('obsBadge').dataset.ok = 'true';
    $('obsSummary').textContent = '检测到已安装 OBS，如需联动可在下方填密码';
  }
}

api('/api/status', { timeout: 2000 }).then(s => {
  if (s.mode === 'helper' && !portEdited) $('port').value = s.obsPort;
  syncBadges(s);
}).catch(() => syncBadges(null));

async function action(button, status, fn) {
  $(button).disabled = true;
  report($(status), '正在处理…');
  try { await fn(); }
  catch (e) {
    report($(status), e.message, true);
    await recordLastError({ message: e.message, mode: 'connect', storageMode: currentModeLabel });
    await refreshRecentErrorBanner();
  }
  finally { $(button).disabled = false; }
}

$('connect').onclick = () => action('connect', 'helperStatus', async () => {
  const token = $('token').value.trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('请粘贴本地收藏页提供的完整 64 位配对码。');
  await chrome.storage.local.set({ token });
  const s = await api('/api/status', { requireHelper: true, timeout: 4000 });
  const { syncVaultToHelper } = await import('./api.js');
  const migrated = await syncVaultToHelper().catch(() => 0);
  report($('helperStatus'), `✓ 已连接本地文件夹！保存位置：${s.root}${migrated ? `（已自动将 ${migrated} 条浏览器暂存收藏合并到本地文件夹）` : ''}`);
  $('port').value = s.obsPort;
  syncBadges({ ...s, mode: 'helper' });
});

$('autostartBtn').onclick = () => action('autostartBtn', 'helperStatus', async () => {
  const next = !autostartEnabled;
  await post('/api/autostart', { enabled: next });
  const s = await api('/api/status', { requireHelper: true, timeout: 4000 });
  syncBadges({ ...s, mode: 'helper' });
  report($('helperStatus'), next ? '✓ 已开启开机后台自动运行！以后无需手动打开终端窗口。' : '已关闭开机自动运行。');
});

$('connectOBS').onclick = () => action('connectOBS', 'obsStatus', async () => {
  const value = { port: Number($('port').value) };
  if ($('password').value) value.password = $('password').value;
  await post('/api/obs/config', value);
  $('password').value = '';
  report($('obsStatus'), '正在连接 OBS；若未打开会自动唤醒，请稍等…');
  await post('/api/obs/connect');
  const [s, helper] = await Promise.all([api('/api/obs/status'), api('/api/status', { requireHelper: true })]);
  const v = s.video;
  syncBadges({ ...helper, mode: 'helper' });
  $('obsBadge').textContent = `OBS ${s.version} 在线`;
  $('obsBadge').dataset.ok = 'true';
  report($('obsStatus'), `OBS ${s.version} 已连接！输出 ${v.outputWidth} × ${v.outputHeight}，${Math.round(v.fpsNumerator / v.fpsDenominator)}fps。`);
});

$('quality').onclick = () => action('quality', 'qualityStatus', async () => {
  const result = await post('/api/obs/quality');
  report($('qualityStatus'), `已写入 ${result.width} × ${result.height} / 60fps 预设，原设置已备份。请退出并重新打开 OBS 使格式完全生效。`);
});

$('restore').onclick = () => action('restore', 'qualityStatus', async () => {
  await post('/api/obs/quality', { restore: true });
  report($('qualityStatus'), '原 OBS 设置已写回。请退出并重新打开 OBS 使设置生效。');
});

async function refreshRecentErrorBanner() {
  cachedLastError = await getLastError();
  const banner = $('recentErrorBanner');
  if (!cachedLastError || feedbackKind === 'feature') {
    banner.hidden = true;
    return;
  }
  const where = [cachedLastError.feature, cachedLastError.domain].filter(Boolean).join(' · ');
  banner.textContent = `已自动附带最近一次报错（${where || '刚刚'}）：${cachedLastError.message}`;
  banner.hidden = false;
}

document.querySelectorAll('[data-fb-kind]').forEach(btn => {
  btn.onclick = () => {
    feedbackKind = btn.dataset.fbKind;
    document.querySelectorAll('[data-fb-kind]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    refreshRecentErrorBanner();
  };
});

$('submitIssueBtn').onclick = async () => {
  await openGitHubIssue({
    kind: feedbackKind,
    mode: feedbackKind === 'feature' ? 'general' : (cachedLastError?.mode || 'general'),
    url: $('feedbackUrl').value.trim(),
    userNote: $('feedbackNote').value.trim(),
    storageMode: currentModeLabel,
    lastError: feedbackKind === 'bug' ? cachedLastError : null
  });
  report($('feedbackStatus'), '✓ 已在新标签页打开预填好的 GitHub 工单，点击页面右下角绿色按钮提交即可！');
};

$('copyFeedbackDiagBtn').onclick = async () => {
  const md = buildDiagnosticsMarkdown({
    kind: feedbackKind,
    mode: feedbackKind === 'feature' ? 'general' : (cachedLastError?.mode || 'general'),
    url: $('feedbackUrl').value.trim(),
    userNote: $('feedbackNote').value.trim(),
    storageMode: currentModeLabel,
    lastError: feedbackKind === 'bug' ? cachedLastError : null
  });
  try {
    await navigator.clipboard.writeText(md);
    report($('feedbackStatus'), '✓ 诊断与问题描述已复制！可直接粘贴发送给作者。');
  } catch (e) {
    report($('feedbackStatus'), e.message, true);
  }
};

refreshRecentErrorBanner();
