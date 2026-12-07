export const REPO_URL = 'https://github.com/bymayrian/PageKeep';
export const ISSUES_NEW_URL = `${REPO_URL}/issues/new`;
export const AUTHOR_HOME_URL = 'https://mayrian.top';
export const AUTHOR_GITHUB_URL = 'https://github.com/bymayrian';

const MODE_LABELS = {
  viewport: '截图 · 当前画面',
  full: '截图 · 整页长图',
  region: '截图 · 选区域',
  windowRecord: '免安装录屏 · 整个浏览器窗口',
  browserRecord: '免安装录屏 · 当前单页',
  record: 'OBS 专业录屏',
  archive: '网页存档 (MHTML)',
  resources: '前端资源收集',
  playback: '收藏库预览 / 视频回放',
  connect: '本地目录连接 / 配对',
  general: '日常使用反馈'
};

export function sanitizeText(raw = '') {
  return String(raw || '')
    .replace(/\b[a-f0-9]{64}\b/gi, '[已脱敏配对码]')
    .replace(/\/Users\/[^/\s]+/g, '~')
    .replace(/C:\\Users\\[^\\\s]+/gi, '~')
    .trim()
    .slice(0, 600);
}

export function extractSafeDomain(rawUrl = '') {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.endsWith('.pagekeep.local')) {
      return '本机页面';
    }
    return u.hostname;
  } catch {
    return '';
  }
}

export function detectEnvironment() {
  const ua = navigator.userAgent || '';
  const chromeMatch = /Edg\/([\d.]+)/.exec(ua)
    ? `Edge ${/Edg\/([\d.]+)/.exec(ua)[1]}`
    : (/Chrome\/([\d.]+)/.exec(ua) ? `Chrome ${/Chrome\/([\d.]+)/.exec(ua)[1]}` : ua.slice(0, 60));
  const platform = navigator.userAgentData?.platform || navigator.platform || '未知系统';
  const dpr = typeof devicePixelRatio === 'number' ? `${devicePixelRatio}x` : '未知';
  const version = globalThis.chrome?.runtime?.getManifest?.()?.version || '0.2.8';
  return { version, browser: chromeMatch, platform, dpr };
}

export async function recordLastError({ message, mode = 'general', url = '', storageMode = '' } = {}) {
  const clean = sanitizeText(message);
  if (!clean) return;
  const entry = {
    message: clean,
    mode,
    feature: MODE_LABELS[mode] || mode,
    domain: extractSafeDomain(url),
    storageMode,
    at: new Date().toISOString()
  };
  try {
    await globalThis.chrome?.storage?.local?.set({ lastErrorReport: entry });
  } catch {}
}

export async function getLastError() {
  try {
    const res = await globalThis.chrome?.storage?.local?.get('lastErrorReport');
    return res?.lastErrorReport || null;
  } catch {
    return null;
  }
}

export function buildDiagnosticsMarkdown({
  kind = 'bug',
  mode = 'general',
  errorMessage = '',
  url = '',
  domain = '',
  storageMode = '',
  userNote = '',
  lastError = null
} = {}) {
  const env = detectEnvironment();
  const safeDomain = domain || extractSafeDomain(url) || lastError?.domain || '未指定';
  const featureLabel = MODE_LABELS[mode] || mode || lastError?.feature || '未指定';
  const errText = sanitizeText(errorMessage || lastError?.message || '');
  const noteText = sanitizeText(userNote);

  const lines = [
    '### 问题描述',
    noteText || (kind === 'feature' ? '（请写下你希望增加或改进的功能…）' : '（请简单补充刚才点了哪个按钮、遇到了什么现象，方便作者复现修复）'),
    ''
  ];

  if (errText) {
    lines.push('### 捕获到的报错信息', '```text', errText, '```', '');
  }

  lines.push(
    '### 环境与诊断信息（自动生成 · 已脱敏）',
    `- **插件版本**：留页 PageKeep v${env.version}`,
    `- **触发功能**：${featureLabel}`,
    `- **目标网站域名**：${safeDomain}`,
    `- **存储模式**：${storageMode || lastError?.storageMode || '自动'}`,
    `- **浏览器与系统**：${env.browser} · ${env.platform}（屏幕缩放 ${env.dpr}）`,
    `- **记录时间**：${new Date().toLocaleString('zh-CN')}`
  );

  return lines.join('\n');
}

export function buildGitHubIssueUrl(opts = {}) {
  const kind = opts.kind === 'feature' ? 'feature' : 'bug';
  const featureLabel = MODE_LABELS[opts.mode] || opts.mode || opts.lastError?.feature || '';
  const safeDomain = opts.domain || extractSafeDomain(opts.url) || opts.lastError?.domain || '';
  const errSnippet = sanitizeText(opts.errorMessage || opts.userNote || opts.lastError?.message || '').slice(0, 44);

  let title;
  if (kind === 'feature') {
    title = `[建议] ${errSnippet || '功能与体验优化建议'}`;
  } else {
    const scope = [featureLabel, safeDomain && safeDomain !== '本机页面' ? safeDomain : ''].filter(Boolean).join(' @ ');
    title = `[问题反馈]${scope ? ` ${scope}：` : ' '}${errSnippet || '使用异常反馈'}`;
  }

  const body = buildDiagnosticsMarkdown(opts).slice(0, 4500);
  const params = new URLSearchParams({
    labels: kind === 'feature' ? 'enhancement' : 'bug',
    title,
    body
  });
  return `${ISSUES_NEW_URL}?${params.toString()}`;
}

export async function openGitHubIssue(opts = {}) {
  const targetUrl = buildGitHubIssueUrl(opts);
  if (globalThis.chrome?.tabs?.create) {
    await chrome.tabs.create({ url: targetUrl, active: true });
  } else {
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }
  return targetUrl;
}
