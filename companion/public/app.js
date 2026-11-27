const $ = id => document.getElementById(id);
let token = sessionStorage.getItem('pagekeepToken') || ''; let items = []; let filter = 'all'; let selected; let deleting; let deletePending = false;
const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.get('token')) { token = fragment.get('token'); sessionStorage.setItem('pagekeepToken', token); history.replaceState(null, '', '/'); }
const el = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (className) n.className = className; return n; };
const labels = { screenshot: '截图', video: '录屏', archive: '网页', resource: '资源', manifest: '资源清单' };
const size = bytes => bytes > 1048576 ? `${(bytes/1048576).toFixed(1)} MB` : `${Math.round(bytes/1024)} KB`;
const media = (item, asset) => `/media/${item.id}/${asset.id}`;
async function api(route, data, method = 'POST') {
  const options = { headers: { Authorization: `Bearer ${token}` } };
  if (data !== undefined) { options.method = method; options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(data); }
  const r = await fetch(route, options); const value = await r.json(); if (!r.ok) throw new Error(value.error); return value;
}
function say(message, bad = true) { $('notice').textContent = message; $('notice').classList.toggle('error', bad); }
async function refresh() {
  try { await api('/api/session', {}); const [data, state] = await Promise.all([api('/api/items'),api('/api/status')]); items = data; $('path').textContent = state.root; $('count').textContent = String(items.length).padStart(2,'0'); say(''); render(); }
  catch (e) { say(e.message); $('empty').hidden = false; }
}
function pair() { $('pairCode').value = token; $('pairDialog').showModal(); }
$('pair').onclick = pair; $('emptyPair').onclick = pair;
$('copyCode').onclick = async () => {
  try { if (!token) throw new Error('请通过“启动留页.command”打开带配对码的收藏页。'); await navigator.clipboard.writeText(token); $('pairStatus').textContent = '已复制。打开 Chrome 插件设置，粘贴并连接。'; }
  catch (e) { $('pairStatus').textContent = e.message; }
};
$('login').onclick = async () => { token = $('pairCode').value.trim(); sessionStorage.setItem('pagekeepToken', token); await refresh(); if (items.length || !$('notice').textContent) $('pairDialog').close(); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $(b.dataset.close).close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (d.id === 'deleteDialog' && deletePending) return; if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); } }));
$('filters').onclick = e => { const b = e.target.closest('[data-kind]'); if (!b) return; filter = b.dataset.kind; document.querySelectorAll('[data-kind]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); render(); };
$('search').oninput = render;
function render() {
  const query = $('search').value.trim().toLowerCase(); $('grid').replaceChildren();
  const matches = items.filter(item => (filter === 'all' || item.assets.some(a => a.kind === filter)) && [item.title,item.url,item.note,...item.tags].join(' ').toLowerCase().includes(query));
  $('empty').hidden = matches.length > 0;
  if (items.length && !matches.length) { $('empty').querySelector('h2').textContent = '这里还没有匹配的收藏'; $('empty').querySelector('p').textContent = '换个关键词，或试试其他保存类型。'; }
  else { $('empty').querySelector('h2').textContent = '第一份灵感，从这里开始。'; $('empty').querySelector('p').textContent = '打开喜欢的网站，点击 Chrome 工具栏里的「留页」，选一种保存方式。'; }
  for (const item of matches) {
    const article = el('article', undefined, 'item'); const thumb = el('button', undefined, 'thumbnail'); thumb.setAttribute('aria-label', `查看 ${item.title}`); thumb.onclick = () => detail(item);
    const image = item.assets.find(a => a.kind === 'cover') || item.assets.find(a => a.kind === 'screenshot');
    if (image) { const img = el('img'); img.src = media(item,image); img.alt = ''; img.loading = 'lazy'; thumb.append(img); }
    else thumb.append(el('span', new URL(item.url).hostname[0].toUpperCase(), 'thumb-placeholder'));
    const kinds = [...new Set(item.assets.map(a => labels[a.kind]).filter(Boolean))]; thumb.append(el('span',kinds.join(' / ') || '待采集','type-label'));
    const site = el('p',new URL(item.url).hostname,'site'); const h2 = el('h2'); const title = el('button',item.title); title.onclick = () => detail(item); h2.append(title);
    const tags = el('div',undefined,'tags'); for (const tag of item.tags) tags.append(el('span','# ' + tag));
    if (!item.tags.length) tags.append(el('span',new Date(item.updatedAt).toLocaleDateString('zh-CN')));
    const remove = el('button','删除','text-button delete-link'); remove.setAttribute('aria-label', `删除收藏 ${item.title}`); remove.onclick = () => askDelete(item);
    const foot = el('div',undefined,'item-footer'); foot.append(tags,remove);
    article.append(thumb,site,h2,foot); $('grid').append(article);
  }
}
function fileRow(item, asset) {
  const row = el('div',undefined,'asset-file'); const description = el('div'); description.append(el('span',`${asset.name} · ${size(asset.size)}`));
  if (asset.createdAt) { const saved = el('time',`保存于 ${new Date(asset.createdAt).toLocaleString('zh-CN')}`,'asset-info'); saved.dateTime = asset.createdAt; description.append(saved); }
  row.append(description);
  const open = el('button',asset.kind === 'archive' ? '用 Chrome 打开 ↗' : '查看文件 ↗','text-button');
  open.onclick = async () => { try { await api(`/api/items/${item.id}/assets/${asset.id}/open`,{}); } catch (e) { open.textContent = e.message; } }; row.append(open); return row;
}
function detail(item) {
  selected = item; $('detailTitle').textContent = item.title; $('detailDomain').textContent = new URL(item.url).hostname;
  $('editTitle').value = item.title; $('editTags').value = item.tags.join('，'); $('editNote').value = item.note; $('original').href = item.url;
  showDates(item);
  $('metaStatus').textContent = ''; $('assets').replaceChildren();
  for (const asset of item.assets.filter(a => ['screenshot','video','archive'].includes(a.kind))) {
    const section = el('section',undefined,'asset');
    if (asset.kind === 'screenshot') { const img = el('img'); img.src = media(item,asset); img.alt = asset.name; section.append(img); }
    if (asset.kind === 'video') {
      const video = el('video'); video.src = media(item,asset); video.controls = true; video.preload = 'metadata'; section.append(video);
      const info = el('p','载入录像信息…','asset-info'); section.append(info);
      video.onloadedmetadata = () => { info.textContent = `实际画面 ${video.videoWidth} × ${video.videoHeight} · 时长 ${Math.round(video.duration)} 秒${asset.details.fpsNumerator ? ` · 录制设置 ${Math.round(asset.details.fpsNumerator/asset.details.fpsDenominator)}fps` : ''}`; };
      video.onerror = () => { info.textContent = '浏览器无法解码此文件。可在 Finder 打开原文件；后续录制建议使用 MP4 / H.264。'; };
    }
    section.append(fileRow(item,asset));
    if (asset.kind === 'archive') section.append(el('p','离线效果待检查。此存档保留已加载页面，复杂交互、在线接口和视频可能缺失。','hint'));
    if (asset.details.width) section.append(el('p',`${asset.details.width} × ${asset.details.height} 像素`,'asset-info'));
    $('assets').append(section);
  }
  const resourceAssets = item.assets.filter(a => ['resource','manifest'].includes(a.kind));
  if (resourceAssets.length) { const group = el('details',undefined,'resource-list'); group.append(el('summary',`前端资源 · ${resourceAssets.length} 个文件`)); for (const asset of resourceAssets) group.append(fileRow(item,asset)); $('assets').append(group); }
  if (!$('assets').children.length) $('assets').append(el('p','这条收藏还没有采集到素材。','hint'));
  if (!$('detailDialog').open) $('detailDialog').showModal();
}
$('detailDialog').addEventListener('close', () => { $('assets').querySelectorAll('video').forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); }); });
$('saveMeta').onclick = async () => {
  $('saveMeta').disabled = true;
  try { const updated = await api(`/api/items/${selected.id}`, { title: $('editTitle').value, tags: $('editTags').value, note: $('editNote').value }, 'PATCH'); selected = updated; items = items.map(i => i.id === updated.id ? updated : i); $('detailTitle').textContent = updated.title; showDates(updated); $('metaStatus').textContent = '已保存。'; render(); }
  catch (e) { $('metaStatus').textContent = e.message; }
  finally { $('saveMeta').disabled = false; }
};
$('reveal').onclick = async () => { try { await api(`/api/items/${selected.id}/reveal`,{}); } catch (e) { $('metaStatus').textContent = e.message; } };
function showDates(item) { $('detailDate').textContent = `首次收藏：${new Date(item.createdAt).toLocaleString('zh-CN')}\n最近更新：${new Date(item.updatedAt).toLocaleString('zh-CN')}`; }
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
  const item = deleting; deletePending = true;
  $('confirmDelete').disabled = $('cancelDelete').disabled = true;
  $('confirmDelete').textContent = '正在删除…';
  $('deleteDialog').setAttribute('aria-busy', 'true');
  try {
    await api(`/api/items/${item.id}`, {}, 'DELETE');
    items = items.filter(i => i.id !== item.id);
    $('deleteDialog').close();
    if (selected?.id === item.id) { $('detailDialog').close(); selected = undefined; }
    $('count').textContent = String(items.length).padStart(2, '0');
    render(); say(`已删除「${item.title}」。`, false);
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
await refresh();
