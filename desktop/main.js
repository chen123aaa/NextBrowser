const { app, BrowserWindow, ipcMain, shell, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const initSqlJs = require('sql.js');

// Ensure crisp rendering on high-DPI / scaled displays (Windows 150% etc.)
app.commandLine.appendSwitch('high-dpi-support', '1');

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
    category: r[4], tags: safeJson(r[5], []), is_favorite: !!r[6],
    accounts: safeJson(r[7], []),
    created_at: r[8], updated_at: r[9],
  };
}

function safeJson(s, def) {
  try { return JSON.parse(s); } catch (e) { return def; }
}

function queryAll() {
  const r = db.exec('SELECT id,name,url,notes,category,tags,is_favorite,accounts,created_at,updated_at FROM sites ORDER BY is_favorite DESC, id ASC');
  if (!r.length) return [];
  const cols = r[0].columns, rows = r[0].values;
  return rows.map(v => {
    const o = {};
    cols.forEach((c, i) => o[c] = v[i]);
    return {
      id: o.id, name: o.name, url: o.url, notes: o.notes,
      category: o.category, tags: safeJson(o.tags, []), is_favorite: !!o.is_favorite,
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
    tags TEXT DEFAULT '[]',
    is_favorite INTEGER DEFAULT 0,
    accounts TEXT DEFAULT '[]',
    created_at TEXT,
    updated_at TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS layout(id INTEGER PRIMARY KEY, data TEXT)`);
  persist();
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

// ---- IPC ----
ipcMain.handle('nextbrowser:list', () => queryAll());

ipcMain.handle('nextbrowser:create', (e, data) => {
  const t = now();
  db.run('INSERT INTO sites(name,url,notes,category,tags,is_favorite,accounts,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    [data.name || '', data.url || '', data.notes || '', data.category || '未分类',
     JSON.stringify(data.tags || []), data.is_favorite ? 1 : 0,
     JSON.stringify(data.accounts || []), t, t]);
  persist();
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
});

ipcMain.handle('nextbrowser:update', (e, data) => {
  const t = now();
  db.run('UPDATE sites SET name=?,url=?,notes=?,category=?,tags=?,is_favorite=?,accounts=?,updated_at=? WHERE id=?',
    [data.name, data.url, data.notes || '', data.category || '未分类',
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
  db.run('INSERT INTO sites(name,url,notes,category,tags,is_favorite,accounts,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    [src.name + ' 副本', src.url, src.notes, src.category, JSON.stringify(src.tags),
     src.is_favorite ? 1 : 0, JSON.stringify(src.accounts), t, t]);
  persist();
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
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

app.whenReady().then(async () => {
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
