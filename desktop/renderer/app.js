/* NextBrowser 桌面端 — 渲染进程 */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const state = {
  sites: [],
  flows: [],          // [{ id, name }] custom groups
  view: 'dashboard',
  activeFlow: '全部', // dashboard filter or the currently selected custom canvas Flow
  category: '全部分类',
  search: '',
  windows: {},       // winId -> { id, siteId, site, el, wv, w, h }
  openOrder: [],     // array of winId in order (left -> right)
  focusedId: null,   // currently focused card (winId)
  trackZoom: 1,
  lastCanvasFlow: null,   // persisted custom Flow selection for the canvas
  canvasPreferredSiteIds: [],
  canvasDefaultSiteId: null,
  winSeq: 0,         // counter for unique window ids
  editingId: null,
  openingFlow: false,
};

// Which flow a site belongs to (empty string is stored as 默认).
function flowNameOf(site) { return (site && site.flow) || '默认'; }

// Ordered list of flow names shown in the sidebar / switcher: 全部, 默认, then
// each custom flow.
function flowNames() {
  const custom = state.flows.map(f => f.name).filter(n => n && n !== '默认');
  return ['全部', '画布首选项', ...custom];
}

// Every window (including duplicates of the same site) gets a unique id.
function newWinId(siteId) { return siteId + '.' + (++state.winSeq); }

/* ---------------- data ---------------- */
async function load() {
  state.sites = await window.nextbrowser.list();
  state.flows = await window.nextbrowser.listFlows();
  const lay = await window.nextbrowser.getLayout();
  if (lay) {
    if (lay.zoom) {
      state.trackZoom = Math.min(2.5, Math.max(0.01, lay.zoom));
      // Never restore a pathologically tiny zoom (left over from manual "infinite
      // shrink") — otherwise every window loads as a ~9px spec and the resize
      // handle is hypersensitive. Normalize it so the track opens at a sane size.
      if (state.trackZoom < 0.3) state.trackZoom = 1;
    }
    if (lay.lastCanvasFlow && state.flows.some(f => f.name === lay.lastCanvasFlow)) {
      state.lastCanvasFlow = lay.lastCanvasFlow;
    }
    // Canvas membership is the ordinary Flow. Keep the old list only as a
    // compatibility field; it must never decide which sites belong here.
    state.canvasPreferredSiteIds = state.sites
      .filter(s => flowNameOf(s) === '画布首选项')
      .map(s => Number(s.id));
    state.canvasDefaultSiteId = lay.canvasDefaultSiteId && state.canvasPreferredSiteIds.includes(Number(lay.canvasDefaultSiteId))
      ? Number(lay.canvasDefaultSiteId) : (state.canvasPreferredSiteIds[0] || null);
    const seenWin = new Set();
    (lay.windows || []).forEach(w => {
      // guard against corrupted/legacy layouts that list the same window id twice
      if (w.id) { if (seenWin.has(w.id)) return; seenWin.add(w.id); }
      const site = state.sites.find(s => s.id === (w.siteId || w));
      if (site) addWindow(site, w.w || 0, w.h || 0, true, w.id || null);
    });
    // seed the winId counter so new windows never collide with restored ones
    const seqs = (lay.windows || [])
      .map(w => w.id && +String(w.id).split('.').pop())
      .filter(n => !isNaN(n));
    if (seqs.length) state.winSeq = Math.max(...seqs);
  }
  // Preferences are loaded above before the first render, so the sidebar count
  // is correct on its initial paint instead of showing a transient zero.
  renderCategoryFilter();
  renderFlowsSidebar();
  renderFlowSelect();
  renderDashboard();
  updateCanvasEmpty();
  renderCanvasHint();
  // Do NOT auto-restore the last Flow or any window on startup — the canvas is
  // driven purely by 画布首选项 when the user clicks it, so nothing unexpected
  // (like the previous Flow's sites) silently appears.
}

function saveLayoutSoon() {
  clearTimeout(saveLayoutSoon._t);
  saveLayoutSoon._t = setTimeout(() => {
    window.nextbrowser.saveLayout({
      zoom: state.trackZoom,
      lastCanvasFlow: state.lastCanvasFlow,
      canvasPreferredSiteIds: state.canvasPreferredSiteIds,
      canvasDefaultSiteId: state.canvasDefaultSiteId,
      windows: (() => {
        const saved = [], seen = new Set();
        state.openOrder.forEach(winId => {
          const win = state.windows[winId];
          if (!win || seen.has(winId)) return;
          if (String(win.siteId).startsWith('adhoc-')) return; // never persist temporary canvas pages
          seen.add(winId);
          const o = { id: winId, siteId: win.siteId };
          if (win.w) o.w = Math.round(win.w);
          if (win.h) o.h = Math.round(win.h);
          saved.push(o);
        });
        return saved;
      })()
    });
  }, 400);
}

/* ---------------- dashboard ---------------- */
function avatarChar(name) { return (name || '?').trim().charAt(0).toUpperCase(); }

function refreshIcons() { if (window.lucide) lucide.createIcons(); }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderCategoryFilter() {
  const cats = [...new Set(state.sites.map(s => s.category).filter(Boolean))];
  const sel = $('#category-filter');
  sel.innerHTML = '<option value="全部分类">全部分类</option>' +
    cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  sel.value = state.category;
}

function filteredSites() {
  const q = state.search.trim().toLowerCase();
  return state.sites.filter(s => {
    if (state.category !== '全部分类' && s.category !== state.category) return false;
    if (q && !(s.name.toLowerCase().includes(q) || s.url.toLowerCase().includes(q))) return false;
    return true;
  });
}

function cardHTML(s) {
  const fav = s.is_favorite ? 'filled' : '';
  const isCanvasPref = state.activeFlow === '画布首选项';
  return `
    <div class="card" data-id="${s.id}" draggable="true">
      <div class="card-head">
        <div class="avatar">
          <span class="avatar-letter">${esc(avatarChar(s.name))}</span>
          <img src="${esc(faviconUrl(s.url))}" alt="" loading="lazy" onerror="this.remove()">
        </div>
        <div class="card-name" title="${esc(s.name)}">${esc(s.name)}</div>
        <button class="icon-btn card-fav ${fav}" data-act="fav" title="${s.is_favorite ? '取消收藏' : '收藏'}" aria-label="${s.is_favorite ? '取消收藏' : '收藏'}"><i data-lucide="star"></i></button>
      </div>
      <div class="card-url" title="${esc(s.url)}">${esc(s.url)}</div>
      <div class="card-badges">
        <span class="badge cat">${esc(s.category || '未分类')}</span>
        ${isCanvasPref ? `<button class="badge pref-default-badge ${Number(state.canvasDefaultSiteId) === Number(s.id) ? 'selected' : ''}" data-act="canvas-default" title="${Number(state.canvasDefaultSiteId) === Number(s.id) ? '当前默认启动项' : '设为默认启动项'}">${Number(state.canvasDefaultSiteId) === Number(s.id) ? '默认启动' : '设为默认'}</button>` : ''}
        ${(s.tags || []).map(t => t ? `<span class="badge">${esc(t)}</span>` : '').join('')}
      </div>
      <div class="card-actions">
        <button class="btn" data-act="open">打开</button>
        <button class="btn" data-act="cred">凭据</button>
        <button class="btn" data-act="edit">编辑</button>
        <button class="btn" data-act="del">删除</button>
      </div>
    </div>`;
}

function renderDashboard() {
  const grid = $('#card-grid');
  const list = filteredSites();
  $('#flow-title').textContent = state.activeFlow === '全部' ? '全部分组' : state.activeFlow;
  const empty = $('#empty-state');

  if (state.activeFlow === '画布首选项') {
    const sites = state.sites.filter(s => flowNameOf(s) === '画布首选项');
    const prefMarkup = `<div class="card-grid-inner" data-canvas-pref-drop="true">${sites.map(cardHTML).join('')}</div>`;
    grid.innerHTML = prefMarkup;
    empty.classList.toggle('hidden', sites.length > 0);
    empty.textContent = '暂无画布首选项，请从“全部”中拖入站点';
  } else if (state.activeFlow === '全部') {
    // Show every flow as a section so cards can be dragged between groups.
    const names = flowNames().filter(n => n !== '全部' && n !== '画布首选项');
    let html = '';
    names.forEach(n => {
      const sites = list.filter(s => flowNameOf(s) === n);
      if (!sites.length) return;
      html += `
        <div class="flow-section" data-drop-flow="${esc(n)}">
          <div class="flow-sec-head">
            <span class="flow-sec-name">${esc(n)} <span class="flow-count">${sites.length}</span></span>
            <button class="btn btn-ghost" data-flow-open="${esc(n)}"><i data-lucide="play"></i>展开到画布</button>
          </div>
          <div class="card-grid-inner">${sites.map(cardHTML).join('')}</div>
        </div>`;
    });
    grid.innerHTML = html || '';
    empty.classList.toggle('hidden', list.length > 0);
    empty.textContent = '暂无站点，点击右上角添加';
  } else {
    const sites = list.filter(s => flowNameOf(s) === state.activeFlow);
    grid.innerHTML = sites.length
      ? `<div class="card-grid-inner">${sites.map(cardHTML).join('')}</div>`
      : '';
    empty.classList.toggle('hidden', sites.length > 0);
    empty.textContent = '此分组暂无站点，可从其他分组拖拽卡片到此';
  }
  refreshIcons();
}

function renderFlowsSidebar() {
  const box = $('#flow-list');
  box.innerHTML = flowNames().map(n => {
    const count = n === '全部'
      ? state.sites.length
      : n === '画布首选项'
      ? state.sites.filter(s => flowNameOf(s) === '画布首选项').length
      : state.sites.filter(s => flowNameOf(s) === n).length;
    const active = state.activeFlow === n;
    const flow = n === '默认' || n === '画布首选项' ? null : state.flows.find(f => f.name === n);
    return `
      <div class="flow-item ${active ? 'active' : ''} ${n === '画布首选项' ? 'canvas-pref-flow' : ''}" data-drop-flow="${esc(n)}" ${n === '画布首选项' ? 'data-canvas-pref-drop="true"' : ''}>
        <button class="flow-name" data-flow-select="${esc(n)}">${esc(n)}<span class="flow-count">${count}</span></button>
        <div class="flow-actions">
          <button class="icon-btn flow-open" data-flow-open="${esc(n)}" title="展开到画布" aria-label="展开到画布"><i data-lucide="play"></i></button>
          ${flow ? `
            <button class="icon-btn flow-edit" data-flow-edit="${flow.id}" title="重命名" aria-label="重命名"><i data-lucide="pencil"></i></button>
            <button class="icon-btn flow-del" data-flow-del="${flow.id}" title="删除" aria-label="删除"><i data-lucide="trash-2"></i></button>` : ''}
        </div>
      </div>`;
  }).join('') || '<div class="fs-empty">暂无分组</div>';
  refreshIcons();
}

function renderFlowSelect() {
  // Canvas switcher only contains user-created flows. System buckets are
  // dashboard filters, not persistent canvas groups.
  const names = state.flows.map(f => f.name).filter(Boolean);
  const box = $('#flow-wheel-items');
  box.innerHTML = names.map(name => {
    const count = state.sites.filter(s => flowNameOf(s) === name).length;
    return `<button class="flow-wheel-item ${name === state.activeFlow ? 'active' : ''}" data-wheel-flow="${esc(name)}" title="切换到 ${esc(name)}" aria-label="切换到 ${esc(name)}"><span>${esc(name)}</span><small>${count}</small></button>`;
  }).join('') || '<div class="flow-wheel-empty">暂无自定义 Flow</div>';
  // edit-modal flow dropdown
  const ff = $('#f-flow');
  ff.innerHTML = '<option value="画布首选项">画布首选项</option>' +
    state.flows.filter(f => f.name && f.name !== '画布首选项').map(f => `<option value="${esc(f.name)}">${esc(f.name)}</option>`).join('');
}

/* ---------------- canvas windows ---------------- */
// forceNew=true always creates a new window (used for duplicates + restoring
// layout); forceNew=false (dashboard "打开") brings an existing window forward.
function addWindow(site, w, h, forceNew, restoreId) {
  if (!forceNew) {
    const existing = Object.values(state.windows).find(win => win.siteId === site.id);
    if (existing) { bringFront(existing.id); return; }
  }
  // if a restoreId collides with an already-open window (corrupted layout), fall
  // back to a fresh id rather than overwriting the existing card's state
  const id = (restoreId && !state.windows[restoreId]) ? restoreId : newWinId(site.id);
  const partition = `persist:site-${site.id}`;
  const def = defaultTrackSize($('#track-viewport'));

  const el = document.createElement('div');
  el.className = 'bwindow';
  el.dataset.site = site.id;
  el.innerHTML = `
    <div class="bar">
      <span class="bw-name">${esc(site.name)}</span>
      <span class="bw-url" title="${esc(site.url)}">${esc(site.url)}</span>
      <span class="bw-zoom hidden" title="页面缩放"></span>
      <button class="icon-btn" data-act="copy" title="复制窗口" aria-label="复制窗口"><i data-lucide="copy"></i></button>
      <button class="icon-btn" data-act="reload" title="重新加载" aria-label="重新加载"><i data-lucide="refresh-cw"></i></button>
      <button class="icon-btn" data-act="external" title="在系统浏览器打开" aria-label="在系统浏览器打开"><i data-lucide="external-link"></i></button>
      <button class="icon-btn" data-act="clear" title="清除该站点登录" aria-label="清除该站点登录"><i data-lucide="eraser"></i></button>
      <button class="icon-btn" data-act="fullscreen" title="全屏显示此网页" aria-label="全屏显示此网页"><i data-lucide="maximize-2"></i></button>
      <button class="icon-btn" data-act="close" title="关闭" aria-label="关闭"><i data-lucide="x"></i></button>
    </div>
    <div class="bw-body">
      <div class="loading-tint hidden">加载中…</div>
    </div>
    <div class="resize" title="拖动调整大小"></div>`;

  // Stable per-site partition (persist:site-<id>) so cookies survive webview
  // recreation and app restarts — login state is kept indefinitely. Copies of
  // the same site share one session.
  const wv = document.createElement('webview');
  wv.setAttribute('src', site.url);
  wv.setAttribute('partition', partition);
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('preload', new URL('../webview-preload.js', window.location.href).href);
  el.querySelector('.bw-body').appendChild(wv);

  state.windows[id] = { id, siteId: site.id, site, flowName: flowNameOf(site), partition, el, wv, w: w || def.w, h: h || def.h, zoom: 1 };
  if (!state.openOrder.includes(id)) state.openOrder.push(id);
  $('#track-scale').appendChild(el);
  refreshIcons();
  bindWindowEvents(id);
  bindWebview(id);
  bringFront(id);
  layoutTrack();
  saveLayoutSoon();
  return id;
}

function startBlankCanvas() {
  state.openingFlow = true;
  state.activeFlow = null;
  Object.values(state.windows).forEach(w => closeWindow(w.id));
  const id = addAdhocWindow('https://www.jyshare.com/');
  toggleWindowFullscreen(id);
  switchView('canvas');
  state.openingFlow = false;
}

// Open a temporary canvas page without creating a dashboard site.
function addAdhocWindow(url) {
  const parsed = new URL(url);
  const site = {
    id: `adhoc-${++state.winSeq}`, name: parsed.hostname, url,
    flow: '__临时画布__', category: '临时', tags: [], notes: '', accounts: [], is_favorite: false
  };
  state.activeFlow = null;
  addWindow(site, 0, 0, true);
  updateCanvasEmpty();
  renderCanvasHint();
  return Object.keys(state.windows).find(id => state.windows[id].siteId === site.id);
}
// Toggle a single window to fill the canvas.
function toggleWindowFullscreen(id) {
  const w = state.windows[id];
  if (!w) return;
  const active = w.el.classList.toggle('canvas-window-fullscreen');
  w.el.style.width = active ? '100%' : `${w.w || ''}px`;
  w.el.style.height = active ? '100%' : `${w.h || ''}px`;
  w.el.querySelector('[data-act="fullscreen"] i')?.setAttribute('data-lucide', active ? 'minimize-2' : 'maximize-2');
  w.el.querySelector('[data-act="fullscreen"]')?.setAttribute('title', active ? '退出全屏' : '全屏显示此网页');
  w.el.querySelector('[data-act="fullscreen"]')?.setAttribute('aria-label', active ? '退出全屏' : '全屏显示此网页');
  refreshIcons();
  layoutTrack();
}

// Duplicate a window into an identical new one.
function copyWindow(id) {
  const w = state.windows[id]; if (!w) return;
  const newId = addWindow(w.site, w.w, w.h, true);
  const srcIdx = state.openOrder.indexOf(id);
  state.openOrder.splice(state.openOrder.indexOf(newId), 1);
  state.openOrder.splice(srcIdx + 1, 0, newId);
  bringFront(newId);
  positionCards(true);
  saveLayoutSoon();
}

function bringFront(id) {
  const w = state.windows[id]; if (!w) return;
  // In the track view, clicking only focuses/highlights a card — it must NOT
  // reorder openOrder (that would make the card jump to another slot).
  state.focusedId = id;
  updateFocus();
}

function updateFocus() {
  $$('.bwindow').forEach(b => b.classList.remove('focus'));
  const w = state.focusedId && state.windows[state.focusedId];
  if (w) w.el.classList.add('focus');
}

function closeWindow(id) {
  const w = state.windows[id]; if (!w) return;
  w.el.remove();
  delete state.windows[id];
  state.openOrder = state.openOrder.filter(i => i !== id);
  layoutTrack();
  updateCanvasEmpty();
  saveLayoutSoon();
}

function defaultTrackSize(viewport) {
  // When the canvas view is hidden (app loads on the dashboard), clientWidth is
  // 0, which would collapse every restored window to the tiny minimum. Fall back
  // to the window size so restored windows get their real full size from the
  // start — no "small now, big after I click" jump.
  const vw = viewport.clientWidth || window.innerWidth;
  const vh = viewport.clientHeight || window.innerHeight;
  const availableW = Math.max(360, vw - 48);
  const availableH = Math.max(300, vh - 48);
  return {
    w: Math.max(420, Math.min(760, availableW * 0.72)),
    h: Math.max(300, Math.min(760, availableH - 20))
  };
}

function layoutTrack() {
  positionCards(false);
  updateFocus();
}

function bindWebview(id) {
  const w = state.windows[id]; if (!w) return;
  w.wv.addEventListener('did-start-loading', () => {
    const t = w.el.querySelector('.loading-tint'); if (t) t.classList.remove('hidden');
  });
  w.wv.addEventListener('did-stop-loading', () => {
    const t = w.el.querySelector('.loading-tint'); if (t) t.classList.add('hidden');
  });
  w.wv.addEventListener('dom-ready', () => {
    installAutofill(id);
    // re-apply this window's content zoom after a navigation reloads the page
    try { w.wv.setZoomFactor(w.zoom || 1); } catch (_) {}
    refreshZoomBadge(id);
  });

  // Browser-like features per window:
  //  - Ctrl + wheel  → zoom the page content of THIS window only
  //  - F12          → open DevTools in a separate (detached) window
  // The actual input interception happens in the MAIN process (before-input-event
  // never fires on a guest webContents from the renderer, and even the raw
  // input-event must be captured on the guest); it forwards (webContentsId,
  // factor) here so we can apply zoom + update the badge.
  try { w.wvId = w.wv.getWebContentsId(); } catch (_) { w.wvId = null; }
  w.wv.addEventListener('dom-ready', () => {
    try { w.wvId = w.wv.getWebContentsId(); } catch (_) {}
  });
}

// Zoom the content of a single window (browser-style page zoom, independent of
// the canvas "photo" zoom).
function zoomWindow(id, factor) {
  const w = state.windows[id]; if (!w || !w.wv) return;
  let next = (w.zoom || 1) * factor;
  next = Math.max(0.25, Math.min(5, next));
  w.zoom = next;
  try { w.wv.setZoomFactor(next); } catch (_) {}
  refreshZoomBadge(id);
}

// Show / update the zoom percentage in the window's top-right corner (only when
// it differs from 100%).
function refreshZoomBadge(id) {
  const w = state.windows[id]; if (!w) return;
  const badge = w.el && w.el.querySelector('.bw-zoom');
  if (!badge) return;
  const z = w.zoom || 1;
  badge.textContent = Math.round(z * 100) + '%';
  badge.classList.toggle('hidden', Math.abs(z - 1) < 0.005);
}

// Install an in-page "click the login field → pick an account" dropdown.
// Injected into the webview on every dom-ready (page context is reset on
// navigation). The dropdown lists the station's stored accounts; picking one
// fills the username + password fields (Vue/React friendly via input/change).
function installAutofill(id) {
  const w = state.windows[id]; if (!w || !w.wv) return;
  const site = w.site;
  const accounts = ((site && site.accounts) || [])
    .filter(a => a.username && a.password)
    .map(a => ({ label: a.label || '', username: a.username, password: a.password }));
  if (!accounts.length) return;

  const script = `(() => {
    if (window.__nbAutofillInstalled) return;
    window.__nbAutofillInstalled = true;
    const ACCOUNTS = ${JSON.stringify(accounts)};
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    const st = document.createElement('style');
    st.textContent = '.nb-dd{position:fixed;min-width:200px;max-width:280px;background:#1e2430;border:1px solid #3a4157;border-radius:10px;box-shadow:0 12px 34px rgba(0,0,0,.55);font:13px/1.4 system-ui,sans-serif;color:#e6e9f0;overflow:hidden;display:none;padding:4px;box-sizing:border-box}.nb-title{padding:6px 8px;color:#8b93a7;font-size:11px;letter-spacing:.4px;text-transform:uppercase;border-bottom:1px solid #2c3244;margin-bottom:4px}.nb-item{padding:8px 10px;border-radius:6px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nb-item:hover{background:#2c3244}.nb-u{font-weight:600}.nb-l{color:#8b93a7;font-size:11px;margin-left:6px}.nb-empty{padding:8px 10px;color:#8b93a7}';
    shadow.appendChild(st);
    const dd = document.createElement('div');
    dd.className = 'nb-dd';
    shadow.appendChild(dd);
    document.documentElement.appendChild(host);
    let target = null;
    function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
    function render(){
      if(!ACCOUNTS.length){ dd.innerHTML = '<div class="nb-empty">没有可用账号</div>'; return; }
      var html = '<div class="nb-title">填入账号</div>';
      for(var i=0;i<ACCOUNTS.length;i++){ var a=ACCOUNTS[i]; html += '<div class="nb-item" data-i="'+i+'"><span class="nb-u">'+esc(a.username)+'</span>'+(a.label?'<span class="nb-l">'+esc(a.label)+'</span>':'')+'</div>'; }
      dd.innerHTML = html;
    }
    render();
    function isField(el){ return el && el.tagName === 'INPUT' && ['text','email','tel','password',''].indexOf((el.type||'').toLowerCase()) >= 0; }
    function showNear(el){
      var r = el.getBoundingClientRect();
      var w = Math.min(280, Math.max(200, window.innerWidth - r.left - 14));
      dd.style.width = w + 'px';
      var left = Math.max(8, r.left);
      var top = r.bottom + 6;
      dd.style.display = 'block';
      if (top + dd.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - dd.offsetHeight - 6);
      dd.style.left = left + 'px';
      dd.style.top = top + 'px';
    }
    document.addEventListener('focusin', function(e){
      var el = e.target;
      if (!isField(el) || !document.querySelector('input[type=password]')) { dd.style.display='none'; return; }
      target = el;
      showNear(el);
    }, true);
    document.addEventListener('mousedown', function(e){ if(!host.contains(e.target)) dd.style.display='none'; }, true);
    window.addEventListener('scroll', function(){ dd.style.display='none'; }, true);
    window.addEventListener('resize', function(){ dd.style.display='none'; }, true);
    dd.addEventListener('mousedown', function(e){
      e.preventDefault(); e.stopPropagation();
      var item = e.target.closest ? e.target.closest('.nb-item') : null;
      if(!item) return;
      var acct = ACCOUNTS[+item.getAttribute('data-i')];
      if(!acct) return;
      fill(acct);
      dd.style.display='none';
    });
    function setVal(el, v){ var s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; s.call(el, v); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); }
    function fill(acct){
      var pw = (target && target.type==='password') ? target : null;
      if(!pw) pw = (target && target.closest('form')) ? target.closest('form').querySelector('input[type=password]') : null;
      if(!pw) pw = document.querySelector('input[type=password]');
      if(!pw) return;
      var user = (target && target.type!=='password') ? target : null;
      if(!user){
        var form = pw.closest('form');
        user = form ? form.querySelector('input[type=text],input[type=email],input[type=tel],input:not([type])') : null;
        if(!user){ var all = Array.prototype.slice.call(document.querySelectorAll('input')); var idx = all.indexOf(pw); user = all.slice(0,idx).reverse().find(function(i){ return /(user|name|email|account|login|phone)/i.test((i.name||'')+(i.id||'')); }); }
        if(!user) user = document.querySelector('input[type=text],input[type=email],input:not([type])');
      }
      setVal(pw, acct.password);
      if(user) setVal(user, acct.username);
    }
  })()`;
  w.wv.executeJavaScript(script).catch(() => {});
}

function updateCanvasEmpty() {
  const visibleCount = Object.values(state.windows).filter(w => !w.el.classList.contains('flow-hidden')).length;
  $('#canvas-empty').classList.toggle('hidden', visibleCount > 0);
}

function renderCanvasHint() {
  $('#canvas-hint').classList.toggle('hidden', Object.keys(state.windows).length === 0);
}

// Close every open canvas window at once (used when switching flows).
function clearAllWindows() {
  Object.values(state.windows).forEach(w => w.el.remove());
  state.windows = {};
  state.openOrder = [];
  state.focusedId = null;
  layoutTrack();
  updateCanvasEmpty();
  renderCanvasHint();
}

// Open every site in a flow on the canvas (replacing whatever is there).
function openFlowOnCanvas(flowName) {
  if (flowName === '画布首选项') {
    // Explicitly requested: rebuild the canvas to the preference group's
    // default startup site (other preference candidates stay in the group but
    // are not opened).
    state.openingFlow = true;
    Object.values(state.windows).forEach(w => closeWindow(w.id));
    const candidates = state.sites.filter(s => flowNameOf(s) === '画布首选项');
    const defaultSite = candidates.find(s => Number(s.id) === Number(state.canvasDefaultSiteId)) || candidates[0];
    if (defaultSite) {
      addWindow(defaultSite, 0, 0, false);
      const defaultWin = Object.values(state.windows).find(w => Number(w.siteId) === Number(defaultSite.id));
      if (defaultWin) toggleWindowFullscreen(defaultWin.id);
    }
    state.openingFlow = false;
    updateCanvasEmpty();
    renderCanvasHint();
    switchView('canvas');
    return;
  }
  state.openingFlow = true;  // Keep every webview alive. Switching flows only changes which cards are
  // visible; destroying/recreating webviews would reload sites and lose their
  // in-memory page state.
    const targets = flowName === '全部'
    ? state.sites
    : state.sites.filter(s => flowNameOf(s) === flowName);
  // Lazily create each site's webview only once. Existing windows stay alive.
  targets.forEach(site => {
    const alreadyOpen = Object.values(state.windows).some(w => w.siteId === site.id);
    if (!alreadyOpen) addWindow(site, 0, 0, false);
  });
  // Remove windows belonging to system buckets when entering a custom Flow.
  if (flowName !== '全部' && flowName !== '默认') {
    Object.values(state.windows).filter(w => w.flowName === '默认').forEach(w => closeWindow(w.id));
    Object.values(state.windows).filter(w => w.flowName === '全部').forEach(w => closeWindow(w.id));
  }
  Object.values(state.windows).forEach(w => {
    const show = flowName === '全部' || w.flowName === flowName;
    w.el.classList.toggle('flow-hidden', !show);
  });
  state.activeFlow = flowName;
  if (flowName !== '全部' && flowName !== '默认') state.lastCanvasFlow = flowName;
  renderFlowSelect();
  renderFlowsSidebar();
  layoutTrack();
  updateCanvasEmpty();
  renderCanvasHint();
  switchView('canvas');
  state.openingFlow = false;
}
function bindWindowEvents(id) {
  const w = state.windows[id]; if (!w) return;
  const bar = w.el.querySelector('.bar');
  bar.addEventListener('pointerdown', e => {
    if (e.target.closest('.icon-btn')) return;
    if (state.draggingId) return;
    bringFront(id);
    startBarDrag(id, e);
  });
  w.el.addEventListener('pointerdown', () => { if (!state.draggingId) bringFront(id); });
  w.el.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'close') closeWindow(id);
    else if (act === 'copy') copyWindow(id);
    else if (act === 'reload') w.wv.reload();
    else if (act === 'external') window.nextbrowser.openExternal(w.site.url);
    else if (act === 'fullscreen') toggleWindowFullscreen(id);
    else if (act === 'clear') window.nextbrowser.clearSession(w.partition);
  });

  // per-card free resize (drag the bottom-right handle)
  const resize = w.el.querySelector('.resize');
  const viewport = $('#track-viewport');
  let dragging = false, growing = false;
  let curX = 0, lastX = 0, lastY = 0;
  resize.addEventListener('pointerdown', e => {
    e.stopPropagation();
    bringFront(id);
    const z = state.trackZoom;
    lastX = curX = e.clientX; lastY = e.clientY;
    dragging = true; growing = false;
    resize.setPointerCapture && resize.setPointerCapture(e.pointerId);
    // Continuous auto-scroll driven by requestAnimationFrame, NOT by pointermove.
    // pointermove stops firing the moment the cursor holds still, so a
    // pointermove-driven scroll stalls at the screen edge. With rAF, holding the
    // cursor at the right edge keeps scrolling AND growing the card forever.
    const step = () => {
      if (!dragging) return;
      const vp = viewport.getBoundingClientRect();
      const EDGE = 48;
      const rate = (curX - (vp.right - EDGE)) / EDGE;
      if (growing && rate > 0) {
        const before = viewport.scrollLeft;
        viewport.scrollLeft += rate * 22;
        const actual = viewport.scrollLeft - before;
        if (actual > 0) w.w += actual / z;
        layoutTrack();
        saveLayoutSoon();
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    const move = ev => {
      curX = ev.clientX;
      const dx = curX - lastX;
      if (dx > 0) growing = true; else if (dx < 0) growing = false;
      if (dx !== 0) { w.w = Math.max(320, w.w + dx / z); lastX = curX; }
      const dy = ev.clientY - lastY;
      if (dy !== 0) { w.h = Math.max(220, w.h + dy / z); lastY = ev.clientY; }
      layoutTrack();
      saveLayoutSoon();
    };
    const up = () => {
      dragging = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    e.preventDefault();
  });
}

/* ---------- drag to reorder (with gap animation) ---------- */
let ghostEl = null;

function startBarDrag(id, e) {
  const w = state.windows[id];
  const bar = w.el.querySelector('.bar');
  const rect = w.el.getBoundingClientRect();
  const grabX = e.clientX - rect.left;
  const grabY = e.clientY - rect.top;

  // Capture the OTHER cards' static center-lines once, at drag start. We compare
  // the pointer against these FIXED references so that the make-room animation
  // can't feed back into the insertion-index calculation and cause the jerk
  // between slots (the original bug).
  const refs = state.openOrder.filter(i => i !== id).map(i => {
    const el = state.windows[i].el;
    return el.getBoundingClientRect().left + el.offsetWidth / 2;
  });

  let started = false;

  const move = ev => {
    if (!started) {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
      started = true;
      state.draggingId = id;
      createGhost(id, rect);
      w.el.classList.add('dragging');
    }
    moveGhost(ev.clientX - grabX, ev.clientY - grabY);

    // live reorder against static refs — pure CSS transforms, never moving DOM
    // (moving a <webview> node would reload its page).
    const insertAt = targetIndexFromRefs(ev.clientX, refs);
    const rest = state.openOrder.filter(i => i !== id);
    rest.splice(insertAt, 0, id);
    if (rest.join(',') !== state.openOrder.join(',')) {
      state.openOrder = rest;
      positionCards(true);
    }
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
    try { if (bar.hasPointerCapture && bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId); } catch (_) {}
    if (!started) return;
    state.draggingId = null;
    if (ghostEl) { ghostEl.remove(); ghostEl = null; }
    w.el.classList.remove('dragging');
    positionCards(false);
    saveLayoutSoon();
  };
  const up = () => cleanup();

  // Pointer capture + capture-phase listeners guarantee the drag ends even when
  // the mouse is released over a <webview> (which would otherwise swallow the
  // pointerup event).
  try { bar.setPointerCapture(e.pointerId); } catch (_) {}
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  e.preventDefault();
}

function createGhost(id, rect) {
  const w = state.windows[id];
  ghostEl = document.createElement('div');
  ghostEl.className = 'drag-ghost';
  ghostEl.style.width = rect.width + 'px';
  ghostEl.style.height = rect.height + 'px';
  ghostEl.textContent = w.el.querySelector('.bw-name').textContent;
  document.body.appendChild(ghostEl);
}
function moveGhost(x, y) {
  if (!ghostEl) return;
  ghostEl.style.left = x + 'px';
  ghostEl.style.top = y + 'px';
}

function targetIndexFromRefs(mouseX, refs) {
  for (let i = 0; i < refs.length; i++) {
    if (mouseX < refs[i]) return i;
  }
  return refs.length;
}

// Position cards purely via CSS transforms (absolute-positioned, so transform
// IS the layout). We never move DOM nodes — moving a <webview> element causes
// Electron to reload the page.
function positionCards(animate) {
  const viewport = $('#track-viewport');
  const z = state.trackZoom;
  const gap = 22;
  const def = defaultTrackSize(viewport);
  // Card sizes and positions are computed at their REAL (unscaled) values — the
  // zoom is applied to the whole board via transform: scale() on #track-scale,
  // like zooming a photo. No card property changes and nothing reflows.
  const items = state.openOrder.map(id => state.windows[id]).filter(Boolean).filter(win => !win.el.classList.contains('flow-hidden')).map(win => ({
    win,
    w: win.w || def.w,
    h: win.h || def.h
  }));
  let x = 0;
  items.forEach(it => { it.x = x; x += it.w + gap; });
  items.forEach(it => {
    it.win.el.style.width = `${it.w}px`;
    it.win.el.style.height = `${it.h}px`;
    it.win.el.style.transition = animate
      ? 'transform 260ms cubic-bezier(.22,.61,.36,1)'
      : 'none';
    it.win.el.style.transform = `translateX(${it.x}px)`;
  });
  const totalW = items.length ? x - gap : 0;
  // Uniform "photo" zoom of the entire board.
  const scaleEl = $('#track-scale');
  scaleEl.style.transformOrigin = '0 0';
  scaleEl.style.transform = `scale(${z})`;
  // Size the scroll container to the SCALED content so the scrollbar matches
  // what's visually visible after the transform.
  const scaledW = (totalW + 48) * z;
  const minW = viewport.clientWidth + viewport.scrollLeft;
  $('#windows').style.width = `${Math.max(minW, scaledW)}px`;
  placeDividers(items, gap);
}

// Vertical splitters between adjacent cards. Dragging one re-balances the width
// of the two neighbouring cards (their total width stays constant, so the rest
// of the track doesn't move).
function placeDividers(items, gap) {
  const track = $('#track-scale');
  $$('.track-divider', track).forEach(d => d.remove());
  for (let i = 0; i < items.length - 1; i++) {
    // Center the handle on the boundary between window i and i+1. Uses the same
    // layout math as positionCards (it.x = left edge, it.w = width), so it is
    // correct even when the canvas is hidden. The CSS margin-left:-11px already
    // centers the 22px-wide bar on the `left` value, so left is set to the
    // boundary itself — do NOT subtract here or the handle lands on the left
    // window's edge.
    const boundary = items[i].x + items[i].w + gap / 2;
    const div = document.createElement('div');
    div.className = 'track-divider';
    div.innerHTML = '<span class="td-grip"><i data-lucide="grip-vertical"></i></span>';
    div.style.left = `${boundary}px`;
    // Vertically center the grip on the two neighbouring windows, not on the
    // full canvas height. Windows start at top:20px and are shorter than the
    // board, so centering within the whole track would sit too low. Span only
    // the window band and let flex center the grip inside it.
    const hA = items[i].h, hB = items[i + 1].h;
    const top = 20;
    const bandH = Math.max(hA, hB);
    div.style.top = `${top}px`;
    div.style.bottom = 'auto';
    div.style.height = `${bandH}px`;
    track.appendChild(div);
    // Bind to the ACTUAL window objects, not array indices. Hidden windows from
    // other flows would otherwise shift the mapping and make dragging resize the
    // wrong card (or feel reversed).
    bindDivider(div, items[i].win, items[i + 1].win);
  }
  refreshIcons();
}

function bindDivider(div, wA, wB) {
  div.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    const z = state.trackZoom;
    const def = defaultTrackSize($('#track-viewport'));
    const startX = e.clientX;
    const startAw = wA.w || def.w;
    const sumW = (wA.w || def.w) + (wB.w || def.w);
    div.classList.add('dragging');
    div.setPointerCapture && div.setPointerCapture(e.pointerId);

    const move = ev => {
      let a = startAw + (ev.clientX - startX) / z;
      a = Math.max(180, Math.min(sumW - 180, a));
      wA.w = Math.round(a);
      wB.w = Math.round(sumW - a);
      layoutTrack();
      saveLayoutSoon();
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      div.classList.remove('dragging');
    };
    const up = () => cleanup();
    // capture-phase + pointer capture so release over a <webview> still ends the drag
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  });
}

/* ---------------- horizontal track ---------------- */
function bindCanvas() {
  const viewport = $('#track-viewport');
  viewport.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey) {
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      state.trackZoom = Math.min(2.5, Math.max(0.01, state.trackZoom * factor));
      layoutTrack();
      saveLayoutSoon();
      return;
    }
    viewport.scrollLeft += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  }, { passive: false });
  window.addEventListener('resize', layoutTrack);
}

/* ---------------- view switching ---------------- */
function switchView(v) {
  state.view = v;
  if (v === 'canvas' && !state.openingFlow && Object.keys(state.windows).length === 0) {
    // First entry into an empty canvas: open the configured default startup
    // site. If windows already exist (e.g. an API flow), toggling back to the
    // canvas must NOT tear them down — just show the view.
    const candidates = state.sites
      .filter(s => flowNameOf(s) === '画布首选项');
    const defaultSite = candidates.find(s => Number(s.id) === Number(state.canvasDefaultSiteId)) || candidates[0];
    if (defaultSite) {
      state.openingFlow = true;
      addWindow(defaultSite, 0, 0, false);
      const defaultWin = Object.values(state.windows).find(w => Number(w.siteId) === Number(defaultSite.id));
      if (defaultWin) toggleWindowFullscreen(defaultWin.id);
      state.openingFlow = false;
      updateCanvasEmpty();
    }
  }
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  $('#dashboard-view').classList.toggle('hidden', v !== 'dashboard');
  $('#canvas-view').classList.toggle('hidden', v !== 'canvas');
}

/* ---------------- modals ---------------- */
function openEdit(site) {
  state.editingId = site ? site.id : null;
  $('#edit-title').textContent = site ? '编辑站点' : '添加站点';
  $('#f-name').value = site ? site.name : '';
  $('#f-url').value = site ? site.url : '';
  $('#f-category').value = site ? (site.category === '未分类' ? '' : site.category) : '';
  $('#f-flow').value = site ? (site.flow || '') : (state.activeFlow === '全部' ? '' : state.activeFlow);
  $('#f-tags').value = site ? (site.tags || []).join(', ') : '';
  $('#f-notes').value = site ? (site.notes || '') : '';
  const accts = site ? (site.accounts || []) : [];
  renderAccountRows(accts.length ? accts : [{}]);
  $('#modal-mask').classList.remove('hidden');
  refreshIcons();
  $('#f-name').focus();
}

function renderAccountRows(accts) {
  const box = $('#accounts-list');
  box.innerHTML = accts.map((a, i) => `
    <div class="acct" data-i="${i}">
      <input class="a-label" placeholder="标签" value="${esc(a.label || '')}" />
      <input class="a-user" placeholder="账号" value="${esc(a.username || '')}" />
      <input class="a-pass" placeholder="密码" value="${esc(a.password || '')}" />
      <button class="icon-btn del" title="删除账号">✕</button>
    </div>`).join('');
}

function collectAccounts() {
  return $$('#accounts-list .acct').map(r => ({
    label: r.querySelector('.a-label').value.trim() || '账户',
    username: r.querySelector('.a-user').value,
    password: r.querySelector('.a-pass').value,
  })).filter(a => a.username || a.password || a.label !== '账户');
}

function openCreds(site) {
  $('#cred-title').textContent = site.name + ' — 凭据';
  const body = $('#cred-body');
  const accts = site.accounts || [];
  if (!accts.length) {
    body.innerHTML = '<div class="cred-empty">该站点未保存账号</div>';
  } else {
    body.innerHTML = accts.map((a, i) => `
      <div class="cred-item">
        <div class="ci-label">${esc(a.label || '账户 ' + (i + 1))}</div>
        <div class="cred-row"><span class="k">账号</span><span class="v">${esc(a.username || '')}</span><button class="icon-btn" data-copy="${esc(a.username || '')}" title="复制">⧉</button></div>
        <div class="cred-row"><span class="k">密码</span><span class="v">${esc(a.password || '')}</span><button class="icon-btn" data-copy="${esc(a.password || '')}" title="复制">⧉</button></div>
      </div>`).join('');
  }
  $('#cred-mask').classList.remove('hidden');
}

async function saveEdit() {
  const data = {
    name: $('#f-name').value.trim() || '未命名',
    url: $('#f-url').value.trim(),
    category: $('#f-category').value.trim() || '未分类',
    flow: $('#f-flow').value.trim(),
    tags: $('#f-tags').value.split(/[,，]/).map(t => t.trim()).filter(Boolean),
    notes: $('#f-notes').value.trim(),
    accounts: collectAccounts(),
    is_favorite: state.editingId ? (state.sites.find(s => s.id === state.editingId)?.is_favorite || false) : false,
  };
  if (!data.url) { await askDialog({ title: '提示', msg: '请填写站点地址', okText: '知道了' }); return; }
  if (state.editingId) {
    data.id = state.editingId;
    await window.nextbrowser.update(data);
  } else {
    await window.nextbrowser.create(data);
  }
  closeModal();
  await load();
}

function openCanvasPreferences() {
  const available = state.sites;
  const selected = new Set(state.canvasPreferredSiteIds);
  const body = available.length ? available.map(site => `
    <label class="canvas-pref-row">
      <input type="checkbox" data-canvas-pref-site="${site.id}" ${selected.has(site.id) ? 'checked' : ''}>
      <input type="radio" name="canvas-pref-default" data-canvas-default="${site.id}" ${state.canvasDefaultSiteId === site.id ? 'checked' : ''} title="设为默认进入网站" aria-label="将 ${esc(site.name)} 设为默认进入网站">
      <span class="canvas-pref-name">${esc(site.name)}</span><span class="canvas-pref-url">${esc(site.url)}</span>
    </label>`).join('') : '<div class="empty">暂无站点</div>';
  const dlg = document.createElement('div');
  dlg.className = 'modal-mask';
  dlg.innerHTML = `<div class="modal canvas-pref-modal"><div class="modal-head"><span>画布首选项</span><button class="icon-btn pref-close" title="关闭" aria-label="关闭"><i data-lucide="x"></i></button></div><div class="modal-body"><div class="pref-note">点击“画布”时打开下方已选网页。可选择多个，并指定其中一个为默认网站。</div><div class="canvas-pref-list">${body}</div></div><div class="modal-foot"><button class="btn pref-cancel">取消</button><button class="btn primary pref-save">保存</button></div></div>`;
  document.body.appendChild(dlg); refreshIcons();
  const close = () => dlg.remove();
  dlg.querySelector('.pref-close').onclick = close;
  dlg.querySelector('.pref-cancel').onclick = close;
  dlg.querySelector('.pref-save').onclick = () => {
    const ids = [...dlg.querySelectorAll('[data-canvas-pref-site]:checked')].map(x => +x.dataset.canvasPrefSite);
    const pickedDefault = dlg.querySelector('[data-canvas-default]:checked');
    const defaultId = pickedDefault && ids.includes(+pickedDefault.dataset.canvasDefault) ? +pickedDefault.dataset.canvasDefault : (ids[0] || null);
    state.canvasPreferredSiteIds = ids; state.canvasDefaultSiteId = defaultId;
    saveLayoutSoon(); close();
  };
  dlg.querySelectorAll('[data-canvas-pref-site]').forEach(input => input.addEventListener('change', () => {
    const ids = [...dlg.querySelectorAll('[data-canvas-pref-site]:checked')].map(x => +x.dataset.canvasPrefSite);
    if (ids.length && (!state.canvasDefaultSiteId || !ids.includes(state.canvasDefaultSiteId))) state.canvasDefaultSiteId = ids[0];
  }));
}

function bindGlobal() {
  $$('.tab').forEach(t => t.addEventListener('click', () => switchView(t.dataset.view)));

  $('#add-site-btn').addEventListener('click', () => openEdit(null));
  $('#edit-close').addEventListener('click', closeModal);
  $('#edit-cancel').addEventListener('click', closeModal);
  $('#edit-save').addEventListener('click', saveEdit);
  $('#add-account-btn').addEventListener('click', () => {
    const accts = $$('#accounts-list .acct').map(r => ({
      label: r.querySelector('.a-label').value, username: r.querySelector('.a-user').value, password: r.querySelector('.a-pass').value,
    }));
    accts.push({ label: '', username: '', password: '' });
    renderAccountRows(accts);
  });
  $('#accounts-list').addEventListener('click', e => {
    if (e.target.classList.contains('del')) {
      e.target.closest('.acct').remove();
    }
  });

  $('#cred-close').addEventListener('click', () => $('#cred-mask').classList.add('hidden'));
  $('#cred-body').addEventListener('click', async e => {
    const btn = e.target.closest('[data-copy]');
    if (btn) { try { await navigator.clipboard.writeText(btn.dataset.copy); btn.textContent = '✓'; setTimeout(() => btn.textContent = '⧉', 800); } catch (_) {} }
  });
  $('#modal-mask').addEventListener('click', e => { if (e.target.id === 'modal-mask') closeModal(); });
  // Auto-fill the site name from the URL host when the name is still empty.
  $('#f-url').addEventListener('input', e => {
    const nameBox = $('#f-name');
    if (nameBox && !nameBox.value.trim()) {
      const host = hostnameOf(e.target.value.trim());
      if (host && host !== e.target.value.trim()) nameBox.value = host;
    }
  });
  $('#cred-mask').addEventListener('click', e => { if (e.target.id === 'cred-mask') $('#cred-mask').classList.add('hidden'); });

  $('#search').addEventListener('input', e => { state.search = e.target.value; renderDashboard(); });
  $('#category-filter').addEventListener('change', e => { state.category = e.target.value; renderDashboard(); });

  $('#card-grid').addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const card = e.target.closest('.card');
    const id = +card.dataset.id;
    const site = state.sites.find(s => s.id === id);
    if (!site) return;
    const act = btn.dataset.act;
    if (act === 'canvas-default') {
      state.canvasDefaultSiteId = id;
      state.canvasPreferredSiteIds = state.sites.filter(s => flowNameOf(s) === '画布首选项').map(s => Number(s.id));
      saveLayoutSoon(); renderDashboard(); renderFlowsSidebar(); return;
    }
    if (act === 'canvas-remove') {
      state.canvasPreferredSiteIds = state.canvasPreferredSiteIds.filter(x => x !== id);
      if (state.canvasDefaultSiteId === id) state.canvasDefaultSiteId = state.canvasPreferredSiteIds[0] || null;
      saveLayoutSoon(); renderDashboard(); renderFlowsSidebar(); return;
    }
    if (act === 'open') {
      // Open the card in the context of its own flow: switch to the canvas and
      // show only this group's windows, keeping other groups' webviews alive but
      // hidden so they don't reload.
      const f = flowNameOf(site);
      state.openingFlow = true;
      switchView('canvas');
      Object.values(state.windows).forEach(w => {
        const show = f === '全部' || f === '默认' || w.flowName === f;
        w.el.classList.toggle('flow-hidden', !show);
      });
      addWindow(site, 0, 0, false);
      state.activeFlow = f;
      state.openingFlow = false;
      renderFlowSelect(); renderFlowsSidebar();
      layoutTrack(); updateCanvasEmpty(); renderCanvasHint();
    }
    else if (act === 'edit') openEdit(site);
    else if (act === 'del') {
      const ok = await askDialog({ title: '删除站点', msg: `确定删除「${site.name}」？`, okText: '删除' });
      if (ok) { await window.nextbrowser.remove(id); await load(); }
    }
    else if (act === 'cred') openCreds(site);
    else if (act === 'fav') { site.is_favorite = !site.is_favorite; await window.nextbrowser.update(site); await load(); }
  });

  bindCanvas();
  bindDialog();

  // ---- flows: sidebar actions ----
  $('#flow-add').addEventListener('click', async () => {
    const name = await askDialog({ title: '新建分组', input: true, placeholder: '分组名称', okText: '创建' });
    if (!name) return;
    await window.nextbrowser.createFlow(name);
    await load();
  });
  $('#flow-list').addEventListener('click', async e => {
    const sel = e.target.closest('[data-flow-select]');
    if (sel) { state.activeFlow = sel.dataset.flowSelect; renderFlowsSidebar(); renderFlowSelect(); renderDashboard(); return; }
    const open = e.target.closest('[data-flow-open]');
    if (open) { openFlowOnCanvas(open.dataset.flowOpen); return; }
    const edit = e.target.closest('[data-flow-edit]');
    if (edit) {
      const flow = state.flows.find(f => f.id === +edit.dataset.flowEdit);
      const name = await askDialog({ title: '重命名分组', input: true, placeholder: '分组名称', value: flow ? flow.name : '', okText: '保存' });
      if (!name) return;
      await window.nextbrowser.renameFlow(flow.id, name);
      if (state.activeFlow === flow.name) state.activeFlow = name;
      await load();
      return;
    }
    const del = e.target.closest('[data-flow-del]');
    if (del) {
      const flow = state.flows.find(f => f.id === +del.dataset.flowDel);
      if (!flow) return;
      const ok = await askDialog({ title: '删除分组', msg: `确定删除「${flow.name}」？其下站点将移回「默认」。`, okText: '删除' });
      if (!ok) return;
      await window.nextbrowser.deleteFlow(flow.id);
      if (state.activeFlow === flow.name) state.activeFlow = '全部';
      await load();
      return;
    }
  });
  // "展开到画布" inside grouped dashboard sections
  $('#card-grid').addEventListener('click', e => {
    const open = e.target.closest('[data-flow-open]');
    if (open) openFlowOnCanvas(open.dataset.flowOpen);
  });
  // Corner flow wheel: click an item or use the wheel while hovering the sector.
  $('#flow-wheel-items').addEventListener('click', e => {
    const item = e.target.closest('[data-wheel-flow]');
    if (!item) return;
    state.activeFlow = item.dataset.wheelFlow;
    openFlowOnCanvas(state.activeFlow);
  });
  $('#canvas-flow-wheel').addEventListener('wheel', e => {
    const names = state.flows.map(f => f.name).filter(Boolean);
    if (names.length < 2) return;
    e.preventDefault();
    const current = Math.max(0, names.indexOf(state.activeFlow));
    const next = (current + (e.deltaY > 0 ? 1 : -1) + names.length) % names.length;
    state.activeFlow = names[next];
    renderFlowSelect();
    openFlowOnCanvas(state.activeFlow);
  }, { passive: false });
  const wheel = $('#canvas-flow-wheel');
  wheel.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const names = flowNames();
    const current = Math.max(0, names.indexOf(state.activeFlow));
    const next = (current + (e.key === 'ArrowDown' ? 1 : -1) + names.length) % names.length;
    state.activeFlow = names[next];
    renderFlowSelect();
    openFlowOnCanvas(state.activeFlow);
  });

  // ---- drag a card onto a flow to move it ----
  $('#card-grid').addEventListener('dragstart', e => {
    const card = e.target.closest('.card');
    if (!card) return;
    e.dataTransfer.setData('text/plain', card.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });
  $('#card-grid').addEventListener('dragend', e => {
    const c = e.target.closest('.card');
    if (c) c.classList.remove('dragging');
  });
  document.addEventListener('dragover', e => {
    const prefBox = e.target.closest('[data-canvas-pref-drop]');
    if (prefBox) { e.preventDefault(); prefBox.classList.add('drag-over'); e.dataTransfer.dropEffect = 'move'; return; }
    const t = e.target.closest('[data-drop-flow]');
    if (t) { e.preventDefault(); t.classList.add('drag-over'); e.dataTransfer.dropEffect = 'move'; }
  });
  document.addEventListener('dragleave', e => {
    const prefBox = e.target.closest('[data-canvas-pref-drop]');
    if (prefBox) prefBox.classList.remove('drag-over');
    const t = e.target.closest('[data-drop-flow]');
    if (t) t.classList.remove('drag-over');
  });
  document.addEventListener('drop', async e => {
    const t = e.target.closest('[data-drop-flow]');
    if (t) t.classList.remove('drag-over');
    if (!t) return;
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain');
    const site = state.sites.find(s => s.id === +id);
    if (!site) return;
    if (t.dataset.canvasPrefDrop) {
      if (flowNameOf(site) === '画布首选项') return;
      site.flow = '画布首选项';
      await window.nextbrowser.update(site);
      await load();
      state.activeFlow = '画布首选项';
      renderFlowsSidebar(); renderDashboard();
      return;
    }
    const flow = t.dataset.dropFlow;
    if (flowNameOf(site) === flow) return;
    site.flow = flow === '默认' ? '' : flow;
    await window.nextbrowser.update(site);
    await load();
  });

  $('#settings-btn').addEventListener('click', openSettings);
  $('#settings-close').addEventListener('click', closeSettings);
  $('#settings-mask').addEventListener('click', e => { if (e.target.id === 'settings-mask') closeSettings(); });
  $('#hist-scan').addEventListener('click', scanHistory);
  $('#hist-search').addEventListener('input', e => renderHistList(e.target.value));
  $('#hist-import').addEventListener('click', importSelected);
  $('#hist-all').addEventListener('change', selectAllHist);
  $('#hist-clear').addEventListener('click', clearHistSelection);
  $('#hist-list').addEventListener('change', updateHistCount);
}

function closeModal() {
  $('#modal-mask').classList.add('hidden');
  $('#cred-mask').classList.add('hidden');
}

/* ---- custom dialog (Electron lacks prompt/confirm/alert) ---- */
let dlgResolve = null;
function askDialog({ title = '提示', msg = '', input = false, placeholder = '', value = '', okText = '确定' }) {
  return new Promise(res => {
    dlgResolve = res;
    $('#dlg-title').textContent = title;
    $('#dlg-msg').textContent = msg;
    $('#dlg-msg').style.display = msg ? '' : 'none';
    $('#dlg-input').style.display = input ? '' : 'none';
    $('#dlg-input').placeholder = placeholder;
    $('#dlg-input').value = value || '';
    $('#dlg-ok').textContent = okText;
    $('#dlg-mask').classList.remove('hidden');
    refreshIcons();
    if (input) setTimeout(() => $('#dlg-input').focus(), 30);
  });
}
function settleDlg(v) {
  $('#dlg-mask').classList.add('hidden');
  const r = dlgResolve; dlgResolve = null;
  if (r) r(v);
}
function bindDialog() {
  $('#dlg-ok').addEventListener('click', () => {
    const inputVisible = $('#dlg-input').style.display !== 'none';
    settleDlg(inputVisible ? ($('#dlg-input').value.trim() || null) : true);
  });
  $('#dlg-cancel').addEventListener('click', () => settleDlg(null));
  $('#dlg-close').addEventListener('click', () => settleDlg(null));
  $('#dlg-mask').addEventListener('click', e => { if (e.target.id === 'dlg-mask') settleDlg(null); });
  $('#dlg-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const inputVisible = $('#dlg-input').style.display !== 'none';
      settleDlg(inputVisible ? ($('#dlg-input').value.trim() || null) : true);
    } else if (e.key === 'Escape') settleDlg(null);
  });
}

/* ---------------- settings / history import ---------------- */
let histData = [];
let histGrouped = [];
let histFiltered = [];

function hostnameOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }
function normalizeUrl(u) { try { const x = new URL(u); return x.hostname; } catch (e) { return u; } }
function faviconUrl(u) { try { return 'https://' + new URL(u).hostname + '/favicon.ico'; } catch (e) { return ''; } }

function relTime(ms) {
  if (!ms) return '';
  const diff = Date.now() - ms;
  const m = 60000, h = 3600000, d = 86400000;
  if (diff < m) return '刚刚';
  if (diff < h) return Math.floor(diff / m) + ' 分钟前';
  if (diff < d) return Math.floor(diff / h) + ' 小时前';
  if (diff < 7 * d) return Math.floor(diff / d) + ' 天前';
  const dt = new Date(ms);
  return `${dt.getMonth() + 1}月${dt.getDate()}日`;
}

// Collapse raw URL history into one entry per domain (site-level), so the list
// shows the sites you visit instead of every single page (kills the noise).
function groupByHost(data) {
  const map = new Map();
  for (const h of data) {
    const host = hostnameOf(h.url);
    if (!host) continue;
    const prev = map.get(host);
    if (!prev) {
      map.set(host, { host, title: h.title, url: h.url, lastVisit: h.lastVisit, visits: h.visits });
    } else {
      prev.visits += h.visits;
      if (h.lastVisit > prev.lastVisit) {
        prev.lastVisit = h.lastVisit;
        if (h.title) prev.title = h.title;
        prev.url = h.url;
      }
    }
  }
  return [...map.values()].sort((a, b) => b.lastVisit - a.lastVisit);
}

function openSettings() { $('#settings-mask').classList.remove('hidden'); refreshIcons(); }
function closeSettings() { $('#settings-mask').classList.add('hidden'); }

async function scanHistory() {
  const b = $('#hist-browser').value;
  $('#hist-info').textContent = '扫描中…';
  $('#hist-count').textContent = '';
  $('#hist-list').innerHTML = '<div class="hist-empty"><i data-lucide="loader-2" class="spin"></i>正在读取浏览器历史…</div>';
  refreshIcons();
  let res;
  try { res = await window.nextbrowser.historyList(b); } catch (e) { res = null; }
  histData = (res && res.items) || [];
  histGrouped = groupByHost(histData);
  $('#hist-info').textContent = res
    ? `共 ${histGrouped.length} 个站点（${histData.length} 次访问记录）`
    : '未找到该浏览器的历史记录';
  renderHistList($('#hist-search').value);
}

function renderHistList(q) {
  const listEl = $('#hist-list');
  const ql = (q || '').trim().toLowerCase();
  const existing = new Set(state.sites.map(s => normalizeUrl(s.url)));
  const rows = histGrouped.filter(g =>
    !ql || g.host.includes(ql) || g.title.toLowerCase().includes(ql) || g.url.toLowerCase().includes(ql));
  if (!rows.length) {
    listEl.innerHTML = '<div class="hist-empty">没有匹配的站点</div>';
    histFiltered = [];
    updateHistCount();
    return;
  }
  histFiltered = rows;
  listEl.innerHTML = rows.map(g => {
    const exists = existing.has(g.host);
    const time = relTime(g.lastVisit);
    return `<label class="hist-row${exists ? ' ex' : ''}" title="${esc(g.url)}">
      <input type="checkbox" data-url="${esc(g.url)}" ${exists ? 'disabled' : ''} />
      <span class="hr-fav">
        <span class="hr-letter">${esc((g.title || g.host).charAt(0).toUpperCase())}</span>
        <img src="${esc(faviconUrl(g.url))}" alt="" loading="lazy" onerror="this.remove()" />
      </span>
      <span class="hr-main">
        <span class="hr-top">
          <span class="hr-title">${esc(g.title || g.host)}</span>
          <span class="hr-host">${esc(g.host)}</span>
        </span>
        <span class="hr-url">${esc(g.url)}</span>
      </span>
      <span class="hr-meta">
        <span class="hr-time">${exists ? '已存在' : esc(time)}</span>
        <span class="hr-visits">${g.visits} 次</span>
      </span>
    </label>`;
  }).join('');
  updateHistCount();
}

function updateHistCount() {
  const total = histFiltered.length;
  const checked = $$('#hist-list input[type=checkbox]:checked').length;
  const importable = $$('#hist-list input[type=checkbox]:not(:disabled)').length;
  $('#hist-count').textContent = total ? `${total} 个站点 · 已选 ${checked}` : '';
  $('#hist-all').checked = importable > 0 && checked === importable;
}

function selectAllHist() {
  const on = $('#hist-all').checked;
  $$('#hist-list input[type=checkbox]:not(:disabled)').forEach(c => c.checked = on);
  updateHistCount();
}

function clearHistSelection() {
  $$('#hist-list input[type=checkbox]:checked').forEach(c => c.checked = false);
  updateHistCount();
}

async function importSelected() {
  const checked = [...$$('#hist-list input[type=checkbox]:checked')].map(c => c.dataset.url);
  if (!checked.length) { $('#hist-info').textContent = '请先勾选要导入的站点'; return; }
  $('#hist-import').disabled = true;
  let n = 0;
  for (const url of checked) {
    const g = histGrouped.find(x => x.url === url) || histData.find(x => x.url === url);
    if (!g) continue;
    const name = (g.title && g.title.trim()) ? g.title.trim().slice(0, 40) : hostnameOf(url);
    try { await window.nextbrowser.create({ name, url }); n++; } catch (e) {}
  }
  await load();
  $('#hist-import').disabled = false;
  $('#hist-info').textContent = `已导入 ${n} 个站点`;
  renderHistList($('#hist-search').value);
}


/* ---------------- theme ---------------- */
const THEME_KEY = 'nextbrowser-theme';
function currentTheme() { return document.documentElement.dataset.theme || 'dark'; }

function updateThemeIcon() {
  const btn = $('#theme-toggle'); if (!btn) return;
  const name = currentTheme() === 'light' ? 'sun' : 'moon';
  btn.innerHTML = `<i data-lucide="${name}"></i>`;
  if (window.lucide) lucide.createIcons();
}

// Sync Electron's native preferred color scheme with the app theme so webview
// pages see the right `prefers-color-scheme` and auto-switch their own dark
// theme when they support it (no forced color inversion).
function syncNativeTheme() {
  if (window.nextbrowser && window.nextbrowser.setNativeTheme) {
    window.nextbrowser.setNativeTheme(currentTheme());
  }
}

// Animate a growing transparent hole (mask) in the snapshot overlay, centered
// on the click point — revealing the new-themed content beneath from the click.
function animateReveal(ov, X, Y, R, dur, done) {
  const t0 = performance.now();
  const ease = t => 1 - Math.pow(1 - t, 3); // easeOutCubic
  const step = now => {
    const t = Math.min(1, (now - t0) / dur);
    const r = ease(t) * R;
    const edge = Math.max(0, r - 7);
    ov.style.webkitMaskImage =
      `radial-gradient(circle at ${X}px ${Y}px, transparent 0px, transparent ${edge}px, black ${r}px, black 100%)`;
    ov.style.maskImage = ov.style.webkitMaskImage;
    if (t < 1) requestAnimationFrame(step);
    else { ov.remove(); done && done(); }
  };
  requestAnimationFrame(step);
}

// Switch theme. With animated=true, capture the OLD screen as a snapshot on top,
// switch the real app to the NEW theme beneath, then punch a hole in the snapshot
// at the click point and grow it — so the new theme's actual content spreads
// outward from the click instead of a flat color blob covering everything.
async function applyTheme(theme, animated, cx, cy) {
  if (currentTheme() === theme) return;
  if (!animated || !window.nextbrowser.capture) {
    document.documentElement.dataset.theme = theme;
    updateThemeIcon();
    syncNativeTheme();
    return;
  }
  const dataUrl = await window.nextbrowser.capture();
  if (!dataUrl) {
    document.documentElement.dataset.theme = theme;
    updateThemeIcon();
    syncNativeTheme();
    return;
  }
  const w = window.innerWidth, h = window.innerHeight;
  const X = (cx == null) ? w / 2 : cx;
  const Y = (cy == null) ? h / 2 : cy;
  const R = Math.hypot(Math.max(X, w - X), Math.max(Y, h - Y)) + 2;
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:none;background-repeat:no-repeat;background-position:center;background-size:cover;';
  ov.style.backgroundImage = `url(${dataUrl})`;
  document.body.appendChild(ov);
  // switch the real app to the target theme underneath the snapshot
  document.documentElement.dataset.theme = theme;
  updateThemeIcon();
  syncNativeTheme();
  animateReveal(ov, X, Y, R, 520, () => {});
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved) document.documentElement.dataset.theme = saved;
  updateThemeIcon();
  syncNativeTheme();
  $('#theme-toggle').addEventListener('click', e => {
    const target = currentTheme() === 'dark' ? 'light' : 'dark';
    const r = e.currentTarget.getBoundingClientRect();
    applyTheme(target, true, r.left + r.width / 2, r.top + r.height / 2);
    localStorage.setItem(THEME_KEY, target);
  });
}

/* ---------------- init ---------------- */
bindGlobal();
initTheme();
load();

// Main process forwards Ctrl+wheel page-zoom events for webviews here (they are
// only capturable in the main process). Match the guest webContents id to the
// owning window and zoom just that one, exactly like a browser.
if (window.nextbrowser && window.nextbrowser.onZoomWheel) {
  window.nextbrowser.onZoomWheel((wcId, factor) => {
    const win = Object.values(state.windows).find(ww => ww.wvId === wcId);
    if (win) zoomWindow(win.id, factor);
  });
}
