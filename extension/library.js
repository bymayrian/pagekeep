import { vault } from './vault.js';
import { BASE, syncVaultToHelper } from './api.js';
import { getLastError, buildDiagnosticsMarkdown, openGitHubIssue } from './feedback.js';

const $ = id => document.getElementById(id);
let items = [];
let filter = 'all';
let assetFilter = 'all';
let selected = null;
let deleting = null;
let deletePending = false;
const cardObjectURLs = new Set();
const detailObjectURLs = new Set();

function revokeSet(set) {
  for (const url of set) URL.revokeObjectURL(url);
  set.clear();
}

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

chrome.storage.local.get('theme').then(({ theme }) => applyTheme(theme));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) applyTheme(changes.theme.newValue);
  if (area === 'session' && changes.job && changes.job.newValue && !changes.job.newValue.busy) {
    refresh();
  }
});

$('themeToggle').onclick = async () => {
  const current = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  await chrome.storage.local.set({ theme: next });
};

$('openSettings').onclick = () => chrome.runtime.openOptionsPage();

document.addEventListener('keydown', e => {
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const active = document.activeElement;
    if (active && ['INPUT', 'TEXTAREA'].includes(active.tagName)) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    $('search').focus();
    $('search').select();
  }
});

const el = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (className) n.className = className;
  return n;
};

function summarizeItemKinds(item) {
  const parts = [];
  const shots = item.assets.filter(a => a.kind === 'screenshot').length;
  const vids = item.assets.filter(a => a.kind === 'video').length;
  const arcs = item.assets.filter(a => a.kind === 'archive').length;
  const res = item.assets.filter(a => a.kind === 'resource').length;
  if (shots) parts.push(shots > 1 ? `${shots} 张截图` : '截图');
  if (vids) parts.push(vids > 1 ? `${vids} 段录屏` : '录屏');
  if (arcs) parts.push('离线网页');
  if (res) parts.push(`${res} 份资源`);
  return parts;
}
const size = bytes => bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function say(message, bad = true) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', bad);
}

async function downloadAsset(item, asset) {
  const blob = await vault.getAssetBlob(asset.id);
  if (!blob) throw new Error('未找到本地文件数据。');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${item.title.slice(0, 40).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')}-${asset.name}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function refresh() {
  items = await vault.list();
  $('count').textContent = String(items.length);
  render();
  if (selected) {
    const latest = items.find(i => i.id === selected.id);
    if (latest) {
      selected = latest;
      renderDetailAssets(latest);
      showDates(latest);
    }
  }
}

document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $(b.dataset.close).close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
  if (d.id === 'deleteDialog' && deletePending) return;
  if (e.target === d) {
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
  }
}));

$('filters').onclick = e => {
  const b = e.target.closest('[data-kind]');
  if (!b) return;
  filter = b.dataset.kind;
  document.querySelectorAll('[data-kind]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  render();
};

$('search').oninput = render;

function render() {
  revokeSet(cardObjectURLs);
  const query = $('search').value.trim().toLowerCase();
  $('grid').replaceChildren();
  const matches = items.filter(item =>
    (filter === 'all' || item.assets.some(a => a.kind === filter)) &&
    [item.title, item.url, item.note, ...item.tags].join(' ').toLowerCase().includes(query)
  );
  $('empty').hidden = matches.length > 0;
  if (items.length && !matches.length) {
    $('empty').querySelector('h2').textContent = '这里还没有匹配的收藏';
    $('empty').querySelector('p').textContent = '换个关键词，或切换上方分类看看。';
  } else {
    $('empty').querySelector('h2').textContent = '第一份灵感，从这里开始。';
    $('empty').querySelector('p').textContent = '打开喜欢的网站，点击右上角的留页书签，画面就会静静留在这里。';
  }

  for (const item of matches) {
    const article = el('article', undefined, 'item');
    const u = new URL(item.url);
    const host = u.hostname.replace(/^www\./, '');
    const isLocalRec = ['recording.pagekeep.local', 'pagekeep.local', 'localfile.pagekeep.local'].includes(host);
    const displayHost = host === 'recording.pagekeep.local'
      ? '录屏笔记'
      : (host === 'pagekeep.local' || u.host === '127.0.0.1:38477'
        ? '留页画廊'
        : (host === 'localfile.pagekeep.local' ? '本地图片' : host));

    const mediaWrap = el('div', undefined, 'media-wrap');
    const thumb = el('button', undefined, 'thumbnail');
    thumb.type = 'button';
    thumb.setAttribute('aria-label', `查看 ${item.title}`);
    thumb.onclick = () => detail(item);

    const image = item.assets.find(a => a.kind === 'screenshot') || item.assets.find(a => a.kind === 'cover');
    const hasVideo = item.assets.some(a => a.kind === 'video');
    const videoThumb = !image && item.assets.find(a => a.kind === 'video');

    const buildEditorialNote = () => {
      const card = el('div', undefined, 'editorial-card');
      const kindParts = summarizeItemKinds(item);
      card.append(
        el('span', `${displayHost} · ${kindParts.length ? kindParts.join(' / ') : '仅存网址'}`, 'editorial-domain'),
        el('span', item.note || item.title, 'editorial-quote')
      );
      return card;
    };

    if (image) {
      const img = el('img');
      img.alt = '';
      thumb.append(img);
      vault.getAssetBlob(image.id).then(blob => {
        if (!blob) return;
        const u = URL.createObjectURL(blob);
        cardObjectURLs.add(u);
        img.src = u;
      });
    } else if (videoThumb) {
      const vid = el('video', undefined, 'thumb-video');
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'metadata';
      vid.onerror = () => vid.replaceWith(buildEditorialNote());
      article.addEventListener('mouseenter', () => vid.play().catch(() => {}));
      article.addEventListener('mouseleave', () => { vid.pause(); try { vid.currentTime = 0.6; } catch {} });
      thumb.append(vid);
      vault.getAssetBlob(videoThumb.id).then(blob => {
        if (!blob) return;
        const u = URL.createObjectURL(blob);
        cardObjectURLs.add(u);
        vid.src = u + '#t=0.6';
      });
    } else {
      thumb.append(buildEditorialNote());
    }

    if (hasVideo) {
      thumb.append(el('span', '▶', 'motion-dot'));
    }

    const hoverActions = el('div', undefined, 'hover-actions');
    if (!isLocalRec) {
      const ext = el('a', '↗', 'glass-circle');
      ext.href = item.url;
      ext.target = '_blank';
      ext.rel = 'noopener noreferrer';
      ext.dataset.tip = '打开原网页';
      ext.dataset.tipAlign = 'end';
      hoverActions.append(ext);
    }
    const remove = el('button', '×', 'glass-circle delete-link');
    remove.type = 'button';
    remove.setAttribute('aria-label', `删除收藏 ${item.title}`);
    remove.dataset.tip = '删除整条收藏（仅删单个文件可点进详情）';
    remove.dataset.tipAlign = 'end';
    remove.onclick = () => askDelete(item);
    hoverActions.append(remove);

    mediaWrap.append(thumb, hoverActions);

    const isEditorialOnly = !image && !videoThumb;
    const caption = el('div', undefined, isEditorialOnly ? 'caption sr-only' : 'caption');
    const h2 = el('h2');
    const title = el('button', item.title);
    title.type = 'button';
    title.onclick = () => detail(item);
    h2.append(title);

    const sub = el('div', undefined, 'caption-sub');
    sub.append(el('span', displayHost));
    const kindParts = summarizeItemKinds(item);
    sub.append(el('span', '·'), el('span', kindParts.length ? kindParts.join(' · ') : '仅存网址'));
    if (item.tags.length) {
      sub.append(el('span', '·'), el('span', item.tags.map(t => `#${t}`).join(' '), 'caption-tags'));
    }

    caption.append(h2, sub);
    article.append(mediaWrap, caption);
    $('grid').append(article);
  }
}

function fileRow(item, asset, extraText = '') {
  const row = el('div', undefined, 'asset-file');
  const description = el('div');
  description.append(el('span', `${asset.name} · ${size(asset.size)}${extraText ? ` · ${extraText}` : ''}`));
  if (asset.createdAt) {
    const saved = el('time', new Date(asset.createdAt).toLocaleString('zh-CN'), 'asset-info');
    saved.dateTime = asset.createdAt;
    description.append(saved);
  }
  row.append(description);

  const actions = el('div', undefined, 'asset-actions');
  const btnLabel = asset.kind === 'archive' ? '下载离线网页 ↓' : '下载文件 ↓';
  const open = el('button', btnLabel, 'pill-btn');
  open.type = 'button';
  open.onclick = async () => {
    try { await downloadAsset(item, asset); }
    catch (e) { open.textContent = e.message; }
  };

  const del = el('button', '删除', 'asset-del-btn');
  del.type = 'button';
  del.dataset.tip = '仅删除这一个本地文件，保留网页卡片和其他素材';
  del.dataset.tipAlign = 'end';
  let confirmTimer = null;
  del.onclick = async () => {
    if (del.dataset.confirm !== 'true') {
      del.dataset.confirm = 'true';
      del.textContent = '确认？';
      confirmTimer = setTimeout(() => {
        delete del.dataset.confirm;
        del.textContent = '删除';
      }, 3500);
      return;
    }
    clearTimeout(confirmTimer);
    del.disabled = true;
    del.textContent = '…';
    try {
      const updated = await vault.removeAsset(item.id, asset.id);
      items = items.map(i => i.id === updated.id ? updated : i);
      selected = updated;
      render();
      renderDetailAssets(updated);
      showDates(updated);
      $('metaStatus').textContent = `已移除「${asset.name}」。`;
    } catch (e) {
      delete del.dataset.confirm;
      del.disabled = false;
      del.textContent = '删除';
      $('metaStatus').textContent = e.message;
    }
  };

  actions.append(open, del);
  row.append(actions);
  return row;
}

function renderDetailAssets(item) {
  revokeSet(detailObjectURLs);
  $('assets').replaceChildren();
  const mainAssets = item.assets.filter(a => ['screenshot', 'video', 'archive'].includes(a.kind));
  const resourceAssets = item.assets.filter(a => ['resource', 'manifest'].includes(a.kind));

  const groups = [
    { key: 'all', label: '全部', count: mainAssets.length + (resourceAssets.length ? 1 : 0) },
    { key: 'screenshot', label: '截图', count: mainAssets.filter(a => a.kind === 'screenshot').length },
    { key: 'video', label: '录屏', count: mainAssets.filter(a => a.kind === 'video').length },
    { key: 'archive', label: '网页存档', count: mainAssets.filter(a => a.kind === 'archive').length },
    { key: 'resource', label: '前端资源', count: resourceAssets.length }
  ].filter(g => g.key === 'all' || g.count > 0);

  if (groups.length > 2) {
    $('assetTabs').hidden = false;
    $('assetTabs').replaceChildren();
    for (const g of groups) {
      const btn = el('button', g.key === 'all' ? g.label : `${g.label} ${g.count}`);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(assetFilter === g.key));
      btn.onclick = () => { assetFilter = g.key; renderDetailAssets(item); };
      $('assetTabs').append(btn);
    }
  } else {
    $('assetTabs').hidden = true;
  }

  const summaryParts = summarizeItemKinds(item);
  if (summaryParts.length) {
    const inv = el('div', undefined, 'inventory-bar');
    const pills = el('div', undefined, 'inventory-pills');
    pills.append(el('span', '已保存内容：'));
    for (const p of summaryParts) pills.append(el('span', p, 'inv-tag'));
    inv.append(pills);
    $('assets').append(inv);
  }

  for (const asset of mainAssets) {
    if (assetFilter !== 'all' && asset.kind !== assetFilter) continue;
    const section = el('section', undefined, 'asset');
    if (asset.kind === 'screenshot') {
      const stage = el('div', undefined, 'asset-media');
      const isTall = asset.details?.mode === 'full' || (asset.details?.height > (asset.details?.width || 1) * 1.35);
      const img = el('img', undefined, isTall ? 'tall-shot' : '');
      img.alt = asset.name;
      stage.append(img);
      section.append(stage);
      vault.getAssetBlob(asset.id).then(blob => {
        if (!blob) return;
        const u = URL.createObjectURL(blob);
        detailObjectURLs.add(u);
        img.src = u;
      });
    }
    let videoInfoNode = null;
    if (asset.kind === 'video') {
      const stage = el('div', undefined, 'asset-media');
      const video = el('video');
      video.controls = true;
      video.preload = 'metadata';
      stage.append(video);
      section.append(stage);
      videoInfoNode = el('p', '载入录像信息…', 'asset-info');
      vault.getAssetBlob(asset.id).then(blob => {
        if (!blob) return;
        const u = URL.createObjectURL(blob);
        detailObjectURLs.add(u);
        video.src = u;
      });
      video.onloadedmetadata = () => {
        const updateSpec = () => {
          const dur = Number.isFinite(video.duration) && video.duration > 0
            ? Math.round(video.duration)
            : (asset.details?.durationEstimate || 0);
          const fps = asset.details?.fpsNumerator
            ? ` · ${Math.round(asset.details.fpsNumerator / (asset.details.fpsDenominator || 1))}fps`
            : '';
          videoInfoNode.textContent = `${video.videoWidth} × ${video.videoHeight}${dur ? ` · ${dur}s` : ''}${fps}`;
        };
        if (video.duration === Infinity) {
          video.currentTime = 1e101;
          video.addEventListener('timeupdate', function resolveDur() {
            video.removeEventListener('timeupdate', resolveDur);
            video.currentTime = 0;
            updateSpec();
          });
        } else {
          updateSpec();
        }
      };
      video.onerror = () => {
        videoInfoNode.textContent = '';
        videoInfoNode.append(el('span', '浏览器无法在线解码此编码，请点击右侧下载用系统播放器打开。 '));
        const reportLink = el('button', '反馈此问题 ↗', 'inline-report-link');
        reportLink.type = 'button';
        reportLink.onclick = () => openFeedbackModal({
          kind: 'bug',
          note: `内置收藏库视频在线预览解码失败（文件名：${asset.name}）`
        });
        videoInfoNode.append(reportLink);
      };
    }

    if (asset.kind === 'archive') {
      const card = el('div', undefined, 'archive-stage');
      const info = el('div');
      info.append(
        el('strong', '离线网页快照（MHTML）'),
        el('p', `${asset.name} · ${size(asset.size)} · 下载后拖入 Chrome 即可离线还原浏览`)
      );
      card.append(info);
      section.append(card);
    }

    const metaWrap = el('div', undefined, 'asset-meta-wrap');
    const dims = asset.details?.width ? `${asset.details.width} × ${asset.details.height}` : '';
    metaWrap.append(fileRow(item, asset, dims));
    if (videoInfoNode) metaWrap.append(videoInfoNode);
    section.append(metaWrap);
    $('assets').append(section);
  }

  if (resourceAssets.length && (assetFilter === 'all' || assetFilter === 'resource')) {
    const group = el('details', undefined, 'resource-list');
    if (assetFilter === 'resource' || !mainAssets.length) group.open = true;
    group.append(el('summary', `前端代码与图片资源包 · 共 ${resourceAssets.length} 个文件`));
    for (const asset of resourceAssets) group.append(fileRow(item, asset));
    $('assets').append(group);
  }

  if (!mainAssets.length && !resourceAssets.length) {
    const emptyBox = el('div', undefined, 'empty-asset-card');
    emptyBox.append(
      el('h3', '这条收藏目前只记录了网址，还没有保存画面文件'),
      el('p', '可能是之前点击采集时中途取消或未完成，因此还没有生成截图、录屏或离线网页。'),
      el('span', item.url, 'empty-asset-url')
    );
    const acts = el('div', undefined, 'empty-asset-actions');
    const goSite = el('a', '打开原网页重新截图 / 录屏 ↗', 'primary');
    goSite.href = item.url;
    goSite.target = '_blank';
    goSite.rel = 'noopener noreferrer';
    const addLocal = el('button', '+ 拖入或选择本地视频 / 图片', 'secondary');
    addLocal.type = 'button';
    addLocal.onclick = () => $('importFile').click();
    const delEmpty = el('button', '删除这条空记录', 'asset-del-btn');
    delEmpty.type = 'button';
    delEmpty.onclick = () => askDelete(item);
    acts.append(goSite, addLocal, delEmpty);
    emptyBox.append(acts);
    $('assets').append(emptyBox);
  }
}

function detail(item) {
  selected = item;
  assetFilter = 'all';
  const u = new URL(item.url);
  const host = u.hostname.replace(/^www\./, '');
  const isLocalRec = ['recording.pagekeep.local', 'pagekeep.local', 'localfile.pagekeep.local'].includes(host);
  const displayHost = host === 'recording.pagekeep.local'
    ? '录屏笔记'
    : (host === 'pagekeep.local' || u.host === '127.0.0.1:38477'
      ? '留页画廊'
      : (host === 'localfile.pagekeep.local' ? '本地图片' : host));
  $('detailTitle').textContent = item.title;
  $('detailDomain').textContent = displayHost;
  $('editTitle').value = item.title;
  $('editTags').value = item.tags.join('，');
  $('editNote').value = item.note;
  $('original').href = item.url;
  $('original').hidden = isLocalRec;
  showDates(item);
  $('metaStatus').textContent = '';
  renderDetailAssets(item);
  if (!$('detailDialog').open) $('detailDialog').showModal();
}

$('detailDialog').addEventListener('close', () => {
  $('assets').querySelectorAll('video').forEach(v => {
    v.pause();
    v.removeAttribute('src');
    v.load();
  });
  revokeSet(detailObjectURLs);
});

$('saveMeta').onclick = async () => {
  $('saveMeta').disabled = true;
  try {
    const updated = await vault.edit(selected.id, {
      title: $('editTitle').value,
      tags: $('editTags').value,
      note: $('editNote').value
    });
    selected = updated;
    items = items.map(i => i.id === updated.id ? updated : i);
    $('detailTitle').textContent = updated.title;
    showDates(updated);
    $('metaStatus').textContent = '已保存。';
    render();
  } catch (e) {
    $('metaStatus').textContent = e.message;
  } finally {
    $('saveMeta').disabled = false;
  }
};

$('downloadAll').onclick = async () => {
  if (!selected) return;
  const targets = selected.assets.filter(a => ['screenshot', 'video', 'archive', 'manifest'].includes(a.kind));
  for (const asset of targets) {
    await downloadAsset(selected, asset);
  }
  $('metaStatus').textContent = `✓ 已触发 ${targets.length} 个文件下载。`;
};

async function importLocalFiles(fileList) {
  if (!selected || !fileList?.length) return;
  const targetId = selected.id;
  $('importBtn').disabled = true;
  $('importBtn').textContent = '导入中…';
  try {
    let added = 0;
    for (const file of fileList) {
      const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(file.name);
      const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name);
      if (!isVideo && !isImage) continue;
      const kind = isVideo ? 'video' : 'screenshot';
      await vault.addAsset(targetId, file, { name: file.name, kind, details: { mode: 'imported' } });
      added++;
    }
    if (!added) throw new Error('请选择 MP4 / MOV / WebM 视频或 PNG / JPG 图片文件。');
    await refresh();
    $('metaStatus').textContent = `✓ 已添加 ${added} 个文件。`;
  } catch (e) {
    $('metaStatus').textContent = e.message;
  } finally {
    $('importBtn').disabled = false;
    $('importBtn').textContent = '+ 添加文件';
    $('importFile').value = '';
  }
}

$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = () => importLocalFiles($('importFile').files);

$('detailDialog').addEventListener('dragover', e => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  $('detailDialog').dataset.drop = 'true';
});
$('detailDialog').addEventListener('dragleave', e => {
  if (e.target === $('detailDialog')) delete $('detailDialog').dataset.drop;
});
$('detailDialog').addEventListener('drop', e => {
  delete $('detailDialog').dataset.drop;
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  importLocalFiles(e.dataTransfer.files);
});

function showDates(item) {
  $('detailDate').textContent = `首次收藏  ${new Date(item.createdAt).toLocaleString('zh-CN')}\n最近更新  ${new Date(item.updatedAt).toLocaleString('zh-CN')}`;
}

function askDelete(item) {
  deleting = item;
  $('deleteName').textContent = item.title;
  $('deleteDescription').textContent = `这条收藏的备注和全部本地文件会一并删除${item.assets.length ? `，包括 ${item.assets.length} 份素材` : ''}。删除后无法恢复。`;
  $('deleteStatus').textContent = '';
  $('deleteDialog').showModal();
  $('cancelDelete').focus();
}

$('deleteItem').onclick = () => { if (selected) askDelete(selected); };
$('cancelDelete').onclick = () => $('deleteDialog').close();
$('deleteDialog').addEventListener('cancel', e => { if (deletePending) e.preventDefault(); });
$('deleteDialog').addEventListener('close', () => { if (!deletePending) deleting = null; });

$('confirmDelete').onclick = async () => {
  if (!deleting || deletePending) return;
  const item = deleting;
  deletePending = true;
  $('confirmDelete').disabled = $('cancelDelete').disabled = true;
  $('confirmDelete').textContent = '正在删除…';
  $('deleteDialog').setAttribute('aria-busy', 'true');
  try {
    await vault.remove(item.id);
    items = items.filter(i => i.id !== item.id);
    $('deleteDialog').close();
    if (selected?.id === item.id) { $('detailDialog').close(); selected = null; }
    $('count').textContent = String(items.length);
    render();
    say(`已删除「${item.title}」。`, false);
    ($('grid').querySelector('.thumbnail') || $('search')).focus();
    deleting = null;
  } catch (e) {
    $('deleteStatus').textContent = e.message;
  } finally {
    deletePending = false;
    $('confirmDelete').disabled = $('cancelDelete').disabled = false;
    $('confirmDelete').textContent = '删除收藏';
    $('deleteDialog').removeAttribute('aria-busy');
  }
};

let fbKind = 'bug';

function openFeedbackModal({ kind = 'bug', note = '' } = {}) {
  fbKind = kind;
  document.querySelectorAll('[data-fb-kind]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.fbKind === fbKind)));
  $('fbNote').value = note;
  $('fbStatus').textContent = '';
  $('feedbackDialog').showModal();
}

$('openFeedback').onclick = () => openFeedbackModal();

document.querySelectorAll('[data-fb-kind]').forEach(btn => {
  btn.onclick = () => {
    fbKind = btn.dataset.fbKind;
    document.querySelectorAll('[data-fb-kind]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
  };
});

$('fbSubmitIssue').onclick = async () => {
  const lastError = fbKind === 'bug' ? await getLastError() : null;
  await openGitHubIssue({
    kind: fbKind,
    mode: 'playback',
    userNote: $('fbNote').value.trim(),
    storageMode: '本机浏览器直存 (IndexedDB)',
    lastError
  });
  $('fbStatus').textContent = '✓ 已在新标签页打开预填工单，点击提交即可发给作者！';
};

$('fbCopyDiag').onclick = async () => {
  const lastError = fbKind === 'bug' ? await getLastError() : null;
  const md = buildDiagnosticsMarkdown({
    kind: fbKind,
    mode: 'playback',
    userNote: $('fbNote').value.trim(),
    storageMode: '本机浏览器直存 (IndexedDB)',
    lastError
  });
  try {
    await navigator.clipboard.writeText(md);
    $('fbStatus').textContent = '✓ 已复制诊断与问题描述！';
  } catch (e) {
    $('fbStatus').textContent = e.message;
  }
};

await refresh();

// If the user previously paired a local folder (token exists in chrome.storage.local)
// but 127.0.0.1:38477 wasn't running when they opened library.html:
// 1. Show a reassuring banner explaining their local folder items are safe on disk & new captures stage here.
// 2. Auto-detect when 127.0.0.1:38477 comes online, merge any staged captures, and switch smoothly!
(async () => {
  const { token } = await chrome.storage.local.get('token');
  if (!token) return;
  const checkHelper = async () => {
    try {
      const r = await fetch(`${BASE}/api/status`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(900)
      });
      if (r.ok) {
        await syncVaultToHelper().catch(() => {});
        location.replace(`${BASE}/#token=${encodeURIComponent(token)}`);
        return true;
      }
    } catch {}
    return false;
  };
  if (await checkHelper()) return;
  const banner = $('helperOfflineBanner');
  if (banner) banner.hidden = false;
  if (!items.length) {
    $('empty').querySelector('h2').textContent = '当前为浏览器离线暂存区';
    $('empty').querySelector('p').textContent = '你保存在电脑本地「收藏库」文件夹里的收藏都在硬盘中；双击“启动留页.command”即可打开完整收藏墙，或现在直接去任意网页截图暂存。';
  }
  setInterval(checkHelper, 2500);
})();
