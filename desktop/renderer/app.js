/* NextBrowser 桌面端 — 渲染进程 */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const state = {
  sites: [],
  view: 'dashboard',
  category: '全部分类',
  search: '',
  windows: {},       // winId -> { id, siteId, site, el, wv, w, h }
  openOrder: [],     // array of winId in order (left -> right)
  focusedId: null,   // currently focused card (winId)
  trackZoom: 1,
  winSeq: 0,         // counter for unique window ids
  editingId: null,
};

// Every window (including duplicates of the same site) gets a unique id.
function newWinId(siteId) { return siteId + '.' + (++state.winSeq); }

/* ---------------- data ---------------- */
async function load() {
  state.sites = await window.nextbrowser.list();
  const lay = await window.nextbrowser.getLayout();
  renderCategoryFilter();
  renderDashboard();
  if (lay) {
    if (lay.zoom) state.trackZoom = Math.min(2.5, Math.max(0.2, lay.zoom));
    (lay.windows || []).forEach(w => {
      const site = state.sites.find(s => s.id === (w.siteId || w));
      if (site) addWindow(site, w.w || 0, w.h || 0, true, w.id || null);
    });
    // seed the winId counter so new windows never collide with restored ones
    const seqs = (lay.windows || [])
      .map(w => w.id && +String(w.id).split('.').pop())
      .filter(n => !isNaN(n));
    if (seqs.length) state.winSeq = Math.max(...seqs);
  }
  updateCanvasEmpty();
  renderCanvasHint();
}

function saveLayoutSoon() {
  clearTimeout(saveLayoutSoon._t);
  saveLayoutSoon._t = setTimeout(() => {
    window.nextbrowser.saveLayout({
      zoom: state.trackZoom,
      windows: state.openOrder.map(winId => {
        const win = state.windows[winId];
        if (!win) return null;
        const o = { id: winId, siteId: win.siteId };
        if (win.w) o.w = Math.round(win.w);
        if (win.h) o.h = Math.round(win.h);
        return o;
      }).filter(Boolean)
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

function renderDashboard() {
  const grid = $('#card-grid');
  const list = filteredSites();
  $('#empty-state').classList.toggle('hidden', list.length > 0);
  grid.innerHTML = list.map(s => {
    const fav = s.is_favorite ? 'filled' : '';
    return `
      <div class="card" data-id="${s.id}">
        <div class="card-head">
          <div class="avatar">${esc(avatarChar(s.name))}</div>
          <div class="card-name" title="${esc(s.name)}">${esc(s.name)}</div>
          <button class="icon-btn card-fav ${fav}" data-act="fav" title="${s.is_favorite ? '取消收藏' : '收藏'}" aria-label="${s.is_favorite ? '取消收藏' : '收藏'}"><i data-lucide="star"></i></button>
        </div>
        <div class="card-url" title="${esc(s.url)}">${esc(s.url)}</div>
        <div class="card-badges">
          <span class="badge cat">${esc(s.category || '未分类')}</span>
          ${(s.tags || []).map(t => t ? `<span class="badge">${esc(t)}</span>` : '').join('')}
        </div>
        <div class="card-actions">
          <button class="btn" data-act="open">打开</button>
          <button class="btn" data-act="cred">凭据</button>
          <button class="btn" data-act="edit">编辑</button>
          <button class="btn" data-act="del">删除</button>
        </div>
      </div>`;
  }).join('');
  refreshIcons();
}

/* ---------------- canvas windows ---------------- */
// forceNew=true always creates a new window (used for duplicates + restoring
// layout); forceNew=false (dashboard "打开") brings an existing window forward.
function addWindow(site, w, h, forceNew, restoreId) {
  if (!forceNew) {
    const existing = Object.values(state.windows).find(win => win.siteId === site.id);
    if (existing) { bringFront(existing.id); return; }
  }
  const id = restoreId || newWinId(site.id);
  const partition = `persist:win-${id}`;

  const el = document.createElement('div');
  el.className = 'bwindow';
  el.dataset.site = site.id;
  el.innerHTML = `
    <div class="bar">
      <span class="bw-name">${esc(site.name)}</span>
      <span class="bw-url" title="${esc(site.url)}">${esc(site.url)}</span>
      <button class="icon-btn" data-act="copy" title="复制窗口" aria-label="复制窗口"><i data-lucide="copy"></i></button>
      <button class="icon-btn" data-act="reload" title="重新加载" aria-label="重新加载"><i data-lucide="refresh-cw"></i></button>
      <button class="icon-btn" data-act="external" title="在系统浏览器打开" aria-label="在系统浏览器打开"><i data-lucide="external-link"></i></button>
      <button class="icon-btn" data-act="clear" title="清除该站点登录" aria-label="清除该站点登录"><i data-lucide="eraser"></i></button>
      <button class="icon-btn" data-act="close" title="关闭" aria-label="关闭"><i data-lucide="x"></i></button>
    </div>
    <div class="bw-body">
      <div class="loading-tint hidden">加载中…</div>
    </div>
    <div class="resize" title="拖动调整大小"></div>`;

  // create webview with its own unique partition -> each window (incl. copies)
  // keeps an independent login session, so copies can log into different accounts
  const wv = document.createElement('webview');
  wv.setAttribute('src', site.url);
  wv.setAttribute('partition', partition);
  wv.setAttribute('allowpopups', '');
  el.querySelector('.bw-body').appendChild(wv);

  state.windows[id] = { id, siteId: site.id, site, partition, el, wv, w: w || 0, h: h || 0 };
  state.openOrder.push(id);
  $('#windows').appendChild(el);
  refreshIcons();
  bindWindowEvents(id);
  bindWebview(id);
  bringFront(id);
  layoutTrack();
  saveLayoutSoon();
  return id;
}

// Duplicate a window into an identical new one (same site/session), placed
// right after the original — no "副本" label, just another window.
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
  const availableW = Math.max(360, viewport.clientWidth - 48);
  const availableH = Math.max(300, viewport.clientHeight - 48);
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
  w.wv.addEventListener('dom-ready', () => installAutofill(id));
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
  $('#canvas-empty').classList.toggle('hidden', Object.keys(state.windows).length > 0);
}

function renderCanvasHint() {
  $('#canvas-hint').classList.toggle('hidden', Object.keys(state.windows).length === 0);
}

/* ---------------- window actions ---------------- */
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
    else if (act === 'clear') window.nextbrowser.clearSession(w.partition);
  });

  // per-card free resize (drag the bottom-right handle)
  const resize = w.el.querySelector('.resize');
  const viewport = $('#track-viewport');
  resize.addEventListener('pointerdown', e => {
    e.stopPropagation();
    bringFront(id);
    const z = state.trackZoom;
    const def = defaultTrackSize(viewport);
    const baseW = w.w || def.w;
    const baseH = w.h || def.h;
    const startX = e.clientX, startY = e.clientY;
    resize.setPointerCapture && resize.setPointerCapture(e.pointerId);
    const move = ev => {
      w.w = Math.max(320, baseW + (ev.clientX - startX) / z);
      w.h = Math.max(220, baseH + (ev.clientY - startY) / z);
      layoutTrack();
      saveLayoutSoon();
    };
    const up = () => {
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
  const gap = 18 * z;
  const def = defaultTrackSize(viewport);
  const items = state.openOrder.map(id => state.windows[id]).filter(Boolean).map(win => ({
    win,
    w: (win.w || def.w) * z,
    h: (win.h || def.h) * z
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
  $('#windows').style.width = `${Math.max(viewport.clientWidth, totalW + 48)}px`;
  placeDividers(items, gap);
}

// Vertical splitters between adjacent cards. Dragging one re-balances the width
// of the two neighbouring cards (their total width stays constant, so the rest
// of the track doesn't move).
function placeDividers(items, gap) {
  const track = $('#windows');
  $$('.track-divider', track).forEach(d => d.remove());
  for (let i = 0; i < items.length - 1; i++) {
    const boundary = items[i].x + items[i].w + gap / 2;
    const div = document.createElement('div');
    div.className = 'track-divider';
    div.style.left = `${boundary - 6.5}px`;
    track.appendChild(div);
    bindDivider(div, i);
  }
}

function bindDivider(div, i) {
  div.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    const z = state.trackZoom;
    const def = defaultTrackSize($('#track-viewport'));
    const wA = state.windows[state.openOrder[i]];
    const wB = state.windows[state.openOrder[i + 1]];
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
      state.trackZoom = Math.min(2.5, Math.max(0.2, state.trackZoom * factor));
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
    tags: $('#f-tags').value.split(/[,，]/).map(t => t.trim()).filter(Boolean),
    notes: $('#f-notes').value.trim(),
    accounts: collectAccounts(),
    is_favorite: state.editingId ? (state.sites.find(s => s.id === state.editingId)?.is_favorite || false) : false,
  };
  if (!data.url) { alert('请填写站点地址'); return; }
  if (state.editingId) {
    data.id = state.editingId;
    await window.nextbrowser.update(data);
  } else {
    await window.nextbrowser.create(data);
  }
  closeModal();
  await load();
}

/* ---------------- bind events ---------------- */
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
    if (act === 'open') { switchView('canvas'); addWindow(site); }
    else if (act === 'edit') openEdit(site);
    else if (act === 'del') { if (confirm(`删除「${site.name}」？`)) { await window.nextbrowser.remove(id); await load(); } }
    else if (act === 'cred') openCreds(site);
    else if (act === 'fav') { site.is_favorite = !site.is_favorite; await window.nextbrowser.update(site); await load(); }
  });

  bindCanvas();
}

function closeModal() {
  $('#modal-mask').classList.add('hidden');
  $('#cred-mask').classList.add('hidden');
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
    return;
  }
  const dataUrl = await window.nextbrowser.capture();
  if (!dataUrl) {
    document.documentElement.dataset.theme = theme;
    updateThemeIcon();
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
  animateReveal(ov, X, Y, R, 520, () => {});
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved) document.documentElement.dataset.theme = saved;
  updateThemeIcon();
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
