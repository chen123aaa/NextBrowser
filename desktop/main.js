const { app, BrowserWindow, ipcMain, shell, session, screen, nativeTheme, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const initSqlJs = require('sql.js');

// Ensure crisp rendering on high-DPI / scaled displays (Windows 150% etc.)
app.commandLine.appendSwitch('high-dpi-support', '1');

// When run as a background process (e.g. `npm start 2>&1` from a wrapper), the
// stdout pipe can be closed by the parent while we're still writing — console.log
// then throws EPIPE and kills the main process. Wrap the console writers so a
// broken pipe is swallowed instead of crashing the app.
['log', 'warn', 'error', 'info', 'debug'].forEach(m => {
  const orig = console[m].bind(console);
  console[m] = (...args) => {
    try { orig(...args); } catch (e) { /* EPIPE / broken pipe — ignore */ }
  };
});

const DB_DIR = () => path.join(app.getPath('userData'), 'data');
const DB_FILE = () => path.join(DB_DIR(), 'app.db');

let db = null;
let SQL = null;

function now() {
  return new Date().toISOString();
}

function persist() {
  try {
    if (!fs.existsSync(DB_DIR())) fs.mkdirSync(DB_DIR(), { recursive: true });
    fs.writeFileSync(DB_FILE(), Buffer.from(db.export()));
  } catch (e) {
    console.error('persist error:', e);
  }
}

function rowToSite(r) {
  return {
    id: r[0], name: r[1], url: r[2], notes: r[3],
    category: r[4], flow: r[5] || '', tags: safeJson(r[6], []), is_favorite: !!r[7],
    accounts: safeJson(r[8], []),
    created_at: r[9], updated_at: r[10],
  };
}

function safeJson(s, def) {
  try { return JSON.parse(s); } catch (e) { return def; }
}

function queryAll() {
  const r = db.exec('SELECT id,name,url,notes,category,flow,tags,is_favorite,accounts,created_at,updated_at FROM sites ORDER BY is_favorite DESC, id ASC');
  if (!r.length) return [];
  const cols = r[0].columns, rows = r[0].values;
  return rows.map(v => {
    const o = {};
    cols.forEach((c, i) => o[c] = v[i]);
    return {
      id: o.id, name: o.name, url: o.url, notes: o.notes,
      category: o.category, flow: o.flow || '', tags: safeJson(o.tags, []), is_favorite: !!o.is_favorite,
      accounts: safeJson(o.accounts, []), created_at: o.created_at, updated_at: o.updated_at,
    };
  });
}

function initDb() {
  if (fs.existsSync(DB_FILE())) {
    db = new SQL.Database(fs.readFileSync(DB_FILE()));
  } else {
    db = new SQL.Database();
  }
  db.run(`CREATE TABLE IF NOT EXISTS sites(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    notes TEXT DEFAULT '',
    category TEXT DEFAULT '未分类',
    flow TEXT DEFAULT '',
    tags TEXT DEFAULT '[]',
    is_favorite INTEGER DEFAULT 0,
    accounts TEXT DEFAULT '[]',
    created_at TEXT,
    updated_at TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS layout(id INTEGER PRIMARY KEY, data TEXT)`);
  db.run(`CREATE TABLE IF NOT EXISTS flows(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT)`);
  // migration: older DBs lack the `flow` column — add it if missing
  ensureColumn('sites', 'flow', "TEXT DEFAULT ''");
  persist();
}

// Add a column to an existing table if it doesn't already exist (sql.js supports
// ALTER TABLE ADD COLUMN; used to migrate old databases forward).
function ensureColumn(table, col, ddl) {
  try {
    const t = db.exec(`PRAGMA table_info(${table})`);
    if (t.length && t[0].values.some(v => v[1] === col)) return;
    db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  } catch (e) { console.error('ensureColumn failed:', e.message); }
}

// ---- seed existing data on first run ----
function seedIfEmpty() {
  const c = db.exec('SELECT COUNT(*) c FROM sites');
  const count = c.length ? c[0].values[0][0] : 0;
  if (count > 0) return;
  const seed = [
    ['superapi', 'https://superapi.buzz/', '未分类', '[{"label":"账户 1","username":"chang","password":"200416aa"},{"label":"账户 2","username":"cheng","password":"200416aa"}]'],
    ['new', 'https://new.ainat.qzz.io/', '未分类', '[]'],
    ['volcengine', 'https://console.volcengine.com/ark/region:cn-beijing/subscription/coding-plan', '未分类', '[{"label":"账户 1","username":"","password":""}]'],
    ['superapi 副本', 'https://superapi.buzz/', '未分类', '[{"label":"账户 1","username":"chang","password":"200416aa"},{"label":"账户 2","username":"cheng","password":"200416aa"}]'],
  ];
  const t = now();
  seed.forEach(s => {
    db.run('INSERT INTO sites(name,url,category,accounts,created_at,updated_at) VALUES(?,?,?,?,?,?)',
      [s[0], s[1], s[2], s[3], t, t]);
  });
  persist();
}

function createWindow() {
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: wa.width,
    height: wa.height,
    minWidth: 900, minHeight: 600,
    show: false,
    backgroundColor: '#0d0f14',
    title: 'NextBrowser',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  win.maximize();
  win.show();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // allow opening target=_blank etc externally
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });
  // forward renderer console/errors to stdout for debugging
  win.webContents.on('console-message', (e, level, message) => {
    console.log('[renderer:' + level + '] ' + message);
  });
  win.webContents.on('did-finish-load', () => {
    console.log('[app] renderer did-finish-load');
    try {
      const d = screen.getPrimaryDisplay();
      console.log('[app] scaleFactor=' + d.scaleFactor + ' bounds=' + JSON.stringify(d.bounds) + ' workArea=' + JSON.stringify(d.workAreaSize));
    } catch (e) { console.log('[app] diag err ' + e.message); }
    win.webContents.executeJavaScript('console.log("[app] DPR="+window.devicePixelRatio+" inner="+window.innerWidth+"x"+window.innerHeight)');
  });
}

// ---- webview browser features ----
// Right-click context menu for every <webview>: back/forward, reload, cut/copy/
// paste, view source + DevTools. Attached to all webview webContents in main,
// where we have direct access to the webContents.
app.on('web-contents-created', (e, wc) => {
  if (wc.getType() !== 'webview') return;
  const nav = () => {
    const nh = wc.navigationHistory;
    return {
      canBack: typeof nh?.canGoBack === 'function' ? nh.canGoBack() : (typeof wc.canGoBack === 'function' ? wc.canGoBack() : false),
      canFwd:  typeof nh?.canGoForward === 'function' ? nh.canGoForward() : (typeof wc.canGoForward === 'function' ? wc.canGoForward() : false),
      back:    () => (typeof nh?.goBack === 'function' ? nh.goBack() : wc.goBack?.()),
      fwd:     () => (typeof nh?.goForward === 'function' ? nh.goForward() : wc.goForward?.()),
    };
  };
  wc.on('context-menu', (event, params) => {
    const n = nav();
    const template = [
      { label: '返回', enabled: n.canBack, click: () => n.back() },
      { label: '前进', enabled: n.canFwd, click: () => n.fwd() },
      { type: 'separator' },
      { role: 'reload', label: '刷新' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { type: 'separator' },
      { label: '查看源代码', click: () => wc.openDevTools({ mode: 'detach' }) },
      { label: '开发者工具 (F12)', click: () => wc.openDevTools({ mode: 'detach' }) },
    ];
    Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(wc) });
  });

  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      event.preventDefault();
      try { wc.openDevTools({ mode: 'detach' }); } catch (_) {}
    }
  });
});

// ---- IPC ----
ipcMain.handle('nextbrowser:list', () => queryAll());

// Webview preload forwards Ctrl+wheel here (guest sends `nextbrowser:wheel`
// with a per-notch factor). event.sender is the guest webContents that zoomed;
// forward the factor to the host renderer which owns per-window zoom state.
ipcMain.on('nextbrowser:wheel', (event, factor) => {
  try { event.sender.hostWebContents?.send('nextbrowser:zoomWheel', event.sender.id, factor); } catch (_) {}
});

ipcMain.handle('nextbrowser:create', (e, data) => {
  const t = now();
  db.run('INSERT INTO sites(name,url,notes,category,flow,tags,is_favorite,accounts,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    [data.name || '', data.url || '', data.notes || '', data.category || '未分类', data.flow || '',
     JSON.stringify(data.tags || []), data.is_favorite ? 1 : 0,
     JSON.stringify(data.accounts || []), t, t]);
  persist();
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
});

ipcMain.handle('nextbrowser:update', (e, data) => {
  const t = now();
  db.run('UPDATE sites SET name=?,url=?,notes=?,category=?,flow=?,tags=?,is_favorite=?,accounts=?,updated_at=? WHERE id=?',
    [data.name, data.url, data.notes || '', data.category || '未分类', data.flow || '',
     JSON.stringify(data.tags || []), data.is_favorite ? 1 : 0,
     JSON.stringify(data.accounts || []), t, data.id]);
  persist();
  return true;
});

ipcMain.handle('nextbrowser:delete', (e, id) => {
  db.run('DELETE FROM sites WHERE id=?', [id]);
  persist();
  return true;
});

ipcMain.handle('nextbrowser:duplicate', (e, id) => {
  const list = queryAll();
  const src = list.find(s => s.id === id);
  if (!src) return null;
  const t = now();
  db.run('INSERT INTO sites(name,url,notes,category,flow,tags,is_favorite,accounts,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    [src.name + ' 副本', src.url, src.notes, src.category, src.flow || '', JSON.stringify(src.tags),
     src.is_favorite ? 1 : 0, JSON.stringify(src.accounts), t, t]);
  persist();
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
});

// ---- flows (groupings) ----
ipcMain.handle('nextbrowser:listFlows', () => {
  const r = db.exec('SELECT id,name FROM flows ORDER BY id ASC');
  if (!r.length) return [];
  return r[0].values.map(v => ({ id: v[0], name: v[1] }));
});
ipcMain.handle('nextbrowser:createFlow', (e, name) => {
  const t = now();
  db.run('INSERT INTO flows(name, created_at) VALUES(?,?)', [String(name || '').trim() || '新分组', t]);
  persist();
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
});
ipcMain.handle('nextbrowser:renameFlow', (e, id, name) => {
  const old = db.exec('SELECT name FROM flows WHERE id=?', [id]);
  const oldName = old.length ? old[0].values[0][0] : null;
  const newName = String(name || '').trim() || '未命名';
  if (oldName) db.run('UPDATE sites SET flow=? WHERE flow=?', [newName, oldName]);
  db.run('UPDATE flows SET name=? WHERE id=?', [newName, id]);
  persist();
  return true;
});
ipcMain.handle('nextbrowser:deleteFlow', (e, id) => {
  const r = db.exec('SELECT name FROM flows WHERE id=?', [id]);
  const name = r.length ? r[0].values[0][0] : null;
  if (name) db.run('UPDATE sites SET flow=? WHERE flow=?', ['', name]); // move sites back to 默认
  db.run('DELETE FROM flows WHERE id=?', [id]);
  persist();
  return true;
});

// canvas layout persistence
ipcMain.handle('nextbrowser:getLayout', () => {
  const r = db.exec('SELECT data FROM layout WHERE id=1');
  if (!r.length) return null;
  try { return JSON.parse(r[0].values[0][0]); } catch (e) { return null; }
});

ipcMain.handle('nextbrowser:saveLayout', (e, data) => {
  db.run('INSERT OR REPLACE INTO layout(id,data) VALUES(1,?)', [JSON.stringify(data)]);
  persist();
  return true;
});

ipcMain.handle('nextbrowser:openExternal', (e, url) => {
  if (url && /^https?:/i.test(url)) shell.openExternal(url);
  return true;
});

ipcMain.handle('nextbrowser:clearSession', async (e, partition) => {
  try {
    await session.fromPartition(partition).clearStorageData();
    return true;
  } catch (err) { console.error(err); return false; }
});

// Capture the current window contents as a data URL — used to snapshot the old
// theme so the circular theme-switch reveal can mask it away from the click point.
ipcMain.handle('nextbrowser:capture', async () => {
  try {
    const win = BrowserWindow.getAllWindows()[0];
    const img = await win.webContents.capturePage();
    return img.isEmpty() ? null : img.toDataURL();
  } catch (err) { console.error('capture error:', err); return null; }
});

// Sync Electron's preferred color scheme with the app theme. This makes every
// webview report the matching `prefers-color-scheme`, so sites with their own
// dark theme switch automatically — no forced color inversion.
ipcMain.handle('nextbrowser:setNativeTheme', (e, theme) => {
  try { nativeTheme.themeSource = theme === 'light' ? 'light' : 'dark'; return true; }
  catch (err) { console.error(err); return false; }
});

/* ---------------- browser history import ---------------- */
function browserUserDataDir(browser) {
  const la = process.env.LOCALAPPDATA || '';
  if (browser === 'edge') return path.join(la, 'Microsoft', 'Edge', 'User Data');
  if (browser === 'chrome') return path.join(la, 'Google', 'Chrome', 'User Data');
  return null;
}

// Collect every <profile>/History file under the browser's User Data dir.
function findHistoryFiles(base) {
  if (!base || !fs.existsSync(base)) return [];
  const out = [];
  try {
    fs.readdirSync(base, { withFileTypes: true }).forEach(d => {
      if (!d.isDirectory()) return;
      const p = path.join(base, d.name, 'History');
      if (fs.existsSync(p)) out.push(p);
    });
  } catch (e) { console.error('findHistoryFiles:', e.message); }
  return out;
}

// Copy a (possibly locked) History db to a temp file, then read urls/visits.
function readHistoryFile(file, out) {
  let tmp = null;
  try {
    tmp = path.join(os.tmpdir(), 'nb_hist_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '.db');
    fs.copyFileSync(file, tmp);
    const buf = fs.readFileSync(tmp);
    const db = new SQL.Database(new Uint8Array(buf));
    const r = db.exec(`SELECT u.url, u.title, MAX(v.visit_time) AS last, COUNT(*) AS visits
      FROM urls u JOIN visits v ON u.id = v.url
      WHERE u.hidden = 0 GROUP BY u.id ORDER BY last DESC`);
    db.close();
    if (!r.length) return;
    for (const v of r[0].values) {
      const url = v[0] || '';
      if (!/^https?:/i.test(url)) continue;
      // Chromium visit_time = microseconds since 1601-01-01 -> epoch ms
      const last = Math.floor((v[2] || 0) / 1000) - 11644473600000;
      out.push({ url, title: v[1] || '', lastVisit: last > 0 ? last : 0, visits: v[3] || 0 });
    }
  } catch (e) {
    console.error('readHistoryFile:', file, e.message);
  } finally {
    if (tmp && fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch (e) {} }
  }
}

ipcMain.handle('nextbrowser:historyList', (e, browser) => {
  const base = browserUserDataDir(browser);
  const files = base ? findHistoryFiles(base) : [];
  const items = [];
  files.forEach(f => readHistoryFile(f, items));
  // dedupe by url, keep the most recent visit
  const map = new Map();
  for (const it of items) {
    const prev = map.get(it.url);
    if (!prev || it.lastVisit > prev.lastVisit) map.set(it.url, it);
  }
  const list = [...map.values()].sort((a, b) => b.lastVisit - a.lastVisit).slice(0, 5000);
  return { base: base || null, files: files.length, count: list.length, items: list };
});

app.whenReady().then(async () => {
  // Remove the default Electron menu (File/Edit/View/Window/Help) entirely —
  // this is a product window, not a dev shell. autoHideMenuBar in createWindow
  // is a second safety net; nulling the app menu makes Alt never show it.
  Menu.setApplicationMenu(null);
  app.setAppUserModelId('com.nextbrowser.desktop');
  initSqlJs({ locateFile: f => path.join(__dirname, 'node_modules', 'sql.js', 'dist', f) })
    .then(S => {
      SQL = S;
      initDb();
      seedIfEmpty();
      createWindow();
    })
    .catch(e => { console.error('sql.js init failed', e); app.quit(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
