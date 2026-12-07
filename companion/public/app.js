const $ = id => document.getElementById(id);
let token = localStorage.getItem('pagekeepToken') || sessionStorage.getItem('pagekeepToken') || '';
let items = [];
let filter = 'all';
let assetFilter = 'all';
let selected;
let deleting;
let deletePending = false;

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
applyTheme(localStorage.getItem('pagekeepTheme'));

$('themeToggle').onclick = () => {
  const current = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem('pagekeepTheme', next);
  applyTheme(next);
};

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

const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.get('token')) {
  token = fragment.get('token');
  localStorage.setItem('pagekeepToken', token);
  sessionStorage.setItem('pagekeepToken', token);
  history.replaceState(null, '', '/');
}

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
const media = (item, asset) => `/media/${item.id}/${asset.id}`;

async function api(route, data, method = 'POST') {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const options = { headers };
  if (data !== undefined) {
    options.method = method;
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  const r = await fetch(route, options);
  const value = await r.json();
  if (!r.ok) throw new Error(value.error);
  return value;
}

function say(message, bad = true) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', bad);
}

async function refresh() {
  try {
    const sess = await api('/api/session', {});
    if (sess?.token) {
      token = sess.token;
      localStorage.setItem('pagekeepToken', token);
      sessionStorage.setItem('pagekeepToken', token);
    }
    const [data, state] = await Promise.all([api('/api/items'), api('/api/status')]);
    items = data;
    $('path').textContent = state.root;
    $('count').textContent = String(items.length);
    say('');
    render();
  } catch (e) {
    say(e.message);
    $('empty').hidden = false;
  }
}

function pair() {
  $('pairCode').value = token;
  $('pairDialog').showModal();
}

$('pair').onclick = pair;
$('emptyPair').onclick = pair;

$('copyCode').onclick = async () => {
  try {
    if (!token) throw new Error('请通过“启动留页.command”打开带配对码的收藏页。');
    await navigator.clipboard.writeText(token);
    $('pairStatus').textContent = '已复制。打开 Chrome 插件设置，粘贴并连接。';
  } catch (e) {
    $('pairStatus').textContent = e.message;
  }
};

$('login').onclick = async () => {
  token = $('pairCode').value.trim();
  localStorage.setItem('pagekeepToken', token);
  sessionStorage.setItem('pagekeepToken', token);
  await refresh();
  if (items.length || !$('notice').textContent) $('pairDialog').close();
};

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

    // Prefer full screenshot first if available so tall/wide proportions breathe naturally on the masonry wall!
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
      img.src = media(item, image);
      img.alt = '';
      img.loading = 'lazy';
      thumb.append(img);
    } else if (videoThumb) {
      const vid = el('video', undefined, 'thumb-video');
      vid.src = media(item, videoThumb) + '#t=0.6';
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'metadata';
      vid.onerror = () => vid.replaceWith(buildEditorialNote());
      article.addEventListener('mouseenter', () => vid.play().catch(() => {}));
      article.addEventListener('mouseleave', () => { vid.pause(); try { vid.currentTime = 0.6; } catch {} });
      thumb.append(vid);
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
  const open = el('button', asset.kind === 'archive' ? 'Chrome 打开 ↗' : '查看文件 ↗', 'pill-btn');
  open.type = 'button';
  open.onclick = async () => {
    try { await api(`/api/items/${item.id}/assets/${asset.id}/open`, {}); }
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
      const updated = await api(`/api/items/${item.id}/assets/${asset.id}`, {}, 'DELETE');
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
  $('assets').replaceChildren();
  const mainAssets = item.assets.filter(a => ['screenshot', 'video', 'archive'].includes(a.kind));
  const resourceAssets = item.assets.filter(a => ['resource', 'manifest'].includes(a.kind));
  const summaryParts = summarizeItemKinds(item);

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
      img.src = media(item, asset);
      img.alt = asset.name;
      stage.append(img);
      section.append(stage);
    }
    let videoInfoNode = null;
    if (asset.kind === 'video') {
      const stage = el('div', undefined, 'asset-media');
      const video = el('video');
      video.src = media(item, asset);
      video.controls = true;
      video.preload = 'metadata';
      stage.append(video);
      section.append(stage);
      videoInfoNode = el('p', '载入录像信息…', 'asset-info');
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
        videoInfoNode.append(
          el('span', '此旧录像编码因录制中途窗口尺寸变化无法在线解码；可点右侧删除或查看原文件。 '),
        );
        const reportLink = el('button', '反馈此问题 ↗', 'inline-report-link');
        reportLink.type = 'button';
        reportLink.onclick = () => openFeedbackModal({
          kind: 'bug',
          note: `收藏库视频在线预览解码失败（文件名：${asset.name}，网站域名：${new URL(item.url).hostname}）`
        });
        videoInfoNode.append(reportLink);
      };
    }

    if (asset.kind === 'archive') {
      const card = el('div', undefined, 'archive-stage');
      const info = el('div');
      info.append(
        el('strong', '离线网页快照（MHTML）'),
        el('p', `${asset.name} · ${size(asset.size)} · 即使原网站改版或断网也能在 Chrome 中还原浏览`)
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
      el('p', '可能是之前点击采集时中途取消或未完成，因此文件夹里还没有生成截图、录屏或离线网页。'),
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
});

$('saveMeta').onclick = async () => {
  $('saveMeta').disabled = true;
  try {
    const updated = await api(`/api/items/${selected.id}`, {
      title: $('editTitle').value,
      tags: $('editTags').value,
      note: $('editNote').value
    }, 'PATCH');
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

$('reveal').onclick = async () => {
  try { await api(`/api/items/${selected.id}/reveal`, {}); }
  catch (e) { $('metaStatus').textContent = e.message; }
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
      const url = `/api/items/${targetId}/assets?${new URLSearchParams({ name: file.name, kind, details: JSON.stringify({ mode: 'imported' }) })}`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
        body: file
      });
      const val = await r.json();
      if (!r.ok) throw new Error(val.error || '导入失败');
      added++;
    }
    if (!added) throw new Error('请选择 MP4 / MOV / WebM 视频或 PNG / JPG 图片文件。');
    items = await api('/api/items');
    render();
    const refreshed = items.find(i => i.id === targetId);
    if (refreshed && selected?.id === targetId) {
      selected = refreshed;
      renderDetailAssets(refreshed);
      showDates(refreshed);
      $('metaStatus').textContent = `✓ 已添加 ${added} 个文件。`;
    }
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
$('deleteDialog').addEventListener('close', () => { if (!deletePending) deleting = undefined; });

$('confirmDelete').onclick = async () => {
  if (!deleting || deletePending) return;
  const item = deleting;
  deletePending = true;
  $('confirmDelete').disabled = $('cancelDelete').disabled = true;
  $('confirmDelete').textContent = '正在删除…';
  $('deleteDialog').setAttribute('aria-busy', 'true');
  try {
    await api(`/api/items/${item.id}`, {}, 'DELETE');
    items = items.filter(i => i.id !== item.id);
    $('deleteDialog').close();
    if (selected?.id === item.id) { $('detailDialog').close(); selected = undefined; }
    $('count').textContent = String(items.length);
    render();
    say(`已删除「${item.title}」。`, false);
    ($('grid').querySelector('.thumbnail') || $('search')).focus();
    deleting = undefined;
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

function buildGalleryDiagnostics(noteText = '') {
  const ua = navigator.userAgent || '';
  const browser = /Chrome\/([\d.]+)/.exec(ua) ? `Chrome ${/Chrome\/([\d.]+)/.exec(ua)[1]}` : ua.slice(0, 60);
  const platform = navigator.userAgentData?.platform || navigator.platform || '未知系统';
  const cleanNote = String(noteText || '').replace(/\b[a-f0-9]{64}\b/gi, '[已脱敏]').trim();
  return [
    '### 问题描述',
    cleanNote || (fbKind === 'feature' ? '（请写下你希望增加或改进的功能…）' : '（请简单补充遇到了什么现象，方便作者复现修复）'),
    '',
    '### 环境与诊断信息（自动生成 · 已脱敏）',
    '- **页面来源**：本地收藏画廊 (127.0.0.1:38477)',
    `- **当前收藏总数**：${items.length} 条`,
    `- **浏览器与系统**：${browser} · ${platform}（缩放 ${devicePixelRatio || 1}x）`,
    `- **记录时间**：${new Date().toLocaleString('zh-CN')}`
  ].join('\n');
}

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

$('fbSubmitIssue').onclick = () => {
  const note = $('fbNote').value.trim();
  const snippet = note.replace(/\s+/g, ' ').slice(0, 42);
  const title = fbKind === 'feature'
    ? `[建议] ${snippet || '收藏库体验与功能优化建议'}`
    : `[问题反馈] 收藏库：${snippet || '使用异常反馈'}`;
  const params = new URLSearchParams({
    labels: fbKind === 'feature' ? 'enhancement' : 'bug',
    title,
    body: buildGalleryDiagnostics(note)
  });
  window.open(`https://github.com/bymayrian/PageKeep/issues/new?${params.toString()}`, '_blank', 'noopener,noreferrer');
  $('fbStatus').textContent = '✓ 已在新标签页打开预填工单，点击提交即可发给作者！';
};

$('fbCopyDiag').onclick = async () => {
  try {
    await navigator.clipboard.writeText(buildGalleryDiagnostics($('fbNote').value.trim()));
    $('fbStatus').textContent = '✓ 已复制诊断与问题描述！';
  } catch (e) {
    $('fbStatus').textContent = e.message;
  }
};

await refresh();
