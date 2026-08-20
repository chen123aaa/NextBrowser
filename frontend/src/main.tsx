import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Copy, ExternalLink, Eye, EyeOff, Globe, LayoutGrid, Pencil, Plus, RotateCw, Star, Trash2, X } from "lucide-react";
import "./style.css";

type Account = { label: string; username: string; password: string };
type Site = {
  id?: number; name: string; url: string; username: string; password: string; accounts: Account[];
  notes: string; category: string; tags: string[]; is_favorite: boolean; sort_order: number; proxy_port: number;
};

const blank: Site = { name: "", url: "https://", username: "", password: "", accounts: [{ label: "账户 1", username: "", password: "" }], notes: "", category: "未分类", tags: [], is_favorite: false, sort_order: 0, proxy_port: 0 };
const request = (path: string, options?: RequestInit) => fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
const nameFromUrl = (value: string) => {
  try {
    const host = new URL(value).hostname.replace(/^www\\./, "");
    return host ? host.split(".")[0] : "";
  } catch { return ""; }
};

function IconButton({ label, onClick, children, danger = false }: { label: string; onClick: () => void; children?: any; danger?: boolean }) {
  return <button className={`icon-button${danger ? " danger" : ""}`} aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

function Favicon({ site }: { site: Site }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <div className="site-mark">{site.name.slice(0, 1).toUpperCase()}</div>;
  return <img className="site-mark site-favicon" src={`/api/favicon?url=${encodeURIComponent(site.url)}`} alt="" onError={() => setFailed(true)} />;
}

function NoteField({ site, onSave }: { site: Site; onSave: (id: number, notes: string) => void }) {
  const [value, setValue] = useState(site.notes);
  useEffect(() => { setValue(site.notes); }, [site.notes]);
  return <input className="note-field" value={value} placeholder="暂无备注" aria-label="备注"
    onChange={(e) => setValue(e.target.value)}
    onBlur={() => { if (value !== site.notes) onSave(site.id!, value); }}
    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />;
}

function App() {
  const [sites, setSites] = useState<Site[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [editing, setEditing] = useState<Site | null>(null);
  const [visibleCredentials, setVisibleCredentials] = useState<number | null>(null);
  const [selectedAccount, setSelectedAccount] = useState<Record<number, number>>({});
  const [revealEdit, setRevealEdit] = useState<Record<number, boolean>>({});
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<"dashboard" | "browse">("dashboard");
  const [openWindows, setOpenWindows] = useState<number[]>([]);
  const [hiddenWindows, setHiddenWindows] = useState<number[]>([]);
  const [reloadKey, setReloadKey] = useState<Record<number, number>>({});
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; siteId: number } | null>(null);
  const [winPos, setWinPos] = useState<Record<number, { x: number; y: number; w: number; h: number }>>({});
  const dragRef = useRef<null | { mode: "move" | "resize"; id: number; startX: number; startY: number; ox: number; oy: number; ow: number; oh: number }>(null);
  const openWindow = (id: number) => {
    setOpenWindows((o) => (o.includes(id) ? o : [...o, id]));
    setWinPos((p) => {
      if (p[id]) return p;
      const n = Object.keys(p).length;
      return { ...p, [id]: { x: 28 + (n % 6) * 46, y: 20 + (n % 6) * 38, w: 660, h: 500 } };
    });
  };
  const dragStart = (mode: "move" | "resize", id: number, pos: { x: number; y: number; w: number; h: number }, e: PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { mode, id, startX: e.clientX, startY: e.clientY, ox: pos.x, oy: pos.y, ow: pos.w, oh: pos.h };
  };
  const dragMove = (id: number, e: PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.id !== id) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    setWinPos((p) => {
      const cur = p[id];
      if (!cur) return p;
      if (d.mode === "move") return { ...p, [id]: { ...cur, x: Math.max(0, d.ox + dx), y: Math.max(0, d.oy + dy) } };
      return { ...p, [id]: { ...cur, w: Math.max(340, d.ow + dx), h: Math.max(220, d.oh + dy) } };
    });
  };
  const dragEnd = () => { dragRef.current = null; };

  const load = () => request(`/api/sites?search=${encodeURIComponent(query)}&category=${encodeURIComponent(category)}`).then((r) => r.json()).then(setSites);
  useEffect(() => { load(); }, [query, category]);
  useEffect(() => { const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setContextMenu(null); }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, []);
  const notify = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 1200); };
  const copy = async (value: string) => { await navigator.clipboard?.writeText(value); notify("已复制"); };
  const accountsOf = (site: Site): Account[] => site.accounts?.length ? site.accounts : [{ label: "账户 1", username: site.username || "", password: site.password || "" }];
  const save = async () => {
    if (!editing) return;
    const method = editing.id ? "PUT" : "POST";
    const accounts = accountsOf(editing);
    await request(editing.id ? `/api/sites/${editing.id}` : "/api/sites", { method, body: JSON.stringify({ ...editing, accounts, username: accounts[0]?.username || "", password: accounts[0]?.password || "" }) });
    setEditing(null); load();
  };
  const remove = async (id: number) => { if (window.confirm("确定删除这个站点吗？")) { await request(`/api/sites/${id}`, { method: "DELETE" }); load(); } };
  const toggleFavorite = async (id: number) => { await request(`/api/sites/${id}/favorite`, { method: "PATCH" }); load(); };
  const saveNote = async (id: number, notes: string) => {
    const site = sites.find((s) => s.id === id);
    if (!site) return;
    await request(`/api/sites/${id}`, { method: "PUT", body: JSON.stringify({ name: site.name, url: site.url, notes, category: site.category, tags: site.tags, is_favorite: site.is_favorite, sort_order: site.sort_order, accounts: site.accounts, username: site.username, password: site.password }) });
    load();
  };
  const duplicate = async (id: number) => {
    const site = sites.find((s) => s.id === id);
    if (!site) return;
    await request("/api/sites", { method: "POST", body: JSON.stringify({ name: `${site.name} 副本`, url: site.url, username: site.username, password: site.password, accounts: accountsOf(site), notes: site.notes, category: site.category, tags: site.tags, is_favorite: false, sort_order: site.sort_order }) });
    load(); notify("已复制站点");
  };
  const categories = [...new Set(sites.map((site) => site.category))];

  return <main>
    <header className="topbar"><div className="topbar-left"><h1>NextBrowser</h1><nav className="view-switch"><button className={view === "dashboard" ? "active" : ""} onClick={() => setView("dashboard")}><LayoutGrid size={15} />仪表盘</button><button className={view === "browse" ? "active" : ""} onClick={() => setView("browse")}><Globe size={15} />浏览</button></nav></div><button className="primary add-button" onClick={() => setEditing({ ...blank })}><Plus size={17} />添加站点</button></header>
    {view === "dashboard" && <>
    <section className="toolbar"><input aria-label="搜索" placeholder="搜索平台、网址、备注" value={query} onChange={(e) => setQuery(e.target.value)} /><select aria-label="分类" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">全部分类</option>{categories.map((value) => <option key={value}>{value}</option>)}</select></section>
    {notice && <div className="toast" role="status">{notice}</div>}
    <section className="grid">
      {sites.map((site) => { const accounts = accountsOf(site); const accountIndex = selectedAccount[site.id!] ?? 0; const account = accounts[accountIndex] || accounts[0]; return <article className="card" key={site.id}>
        <div className="card-menu"><IconButton label={site.is_favorite ? "取消收藏" : "收藏"} onClick={() => toggleFavorite(site.id!)}><Star size={16} fill={site.is_favorite ? "currentColor" : "none"} /></IconButton><IconButton label="编辑" onClick={() => setEditing({ ...site, accounts })}><Pencil size={16} /></IconButton><IconButton label="删除" danger onClick={() => remove(site.id!)}><Trash2 size={16} /></IconButton></div>
        <Favicon site={site} /><h2>{site.name}</h2><a className="site-url" href={site.url} target="_blank" rel="noreferrer">{site.url}</a><span className="badge">{site.category}</span><NoteField site={site} onSave={saveNote} />
        {accounts.length > 1 && <select className="account-select" aria-label="选择账户" value={accountIndex} onChange={(e) => setSelectedAccount({ ...selectedAccount, [site.id!]: Number(e.target.value) })}>{accounts.map((item, index) => <option key={index} value={index}>{item.label || `账户 ${index + 1}`}</option>)}</select>}
        <div className="card-actions"><a className="primary action-link" href={site.url} target="_blank" rel="noreferrer">进入网站 <ExternalLink size={14} /></a><button className="ghost" onClick={() => setVisibleCredentials(visibleCredentials === site.id ? null : site.id!)}>{visibleCredentials === site.id ? <><EyeOff size={15} />隐藏凭据</> : <><Eye size={15} />显示凭据</>}</button></div>
        {visibleCredentials === site.id && <div className="credentials"><div><span>账号</span><code>{account.username || "未设置"}</code><IconButton label="复制账号" onClick={() => copy(account.username)}><Copy size={15} /></IconButton></div><div><span>密码</span><code>{account.password || "未设置"}</code><IconButton label="复制密码" onClick={() => copy(account.password)}><Copy size={15} /></IconButton></div></div>}
      </article>; })}
    </section>
    {!sites.length && <div className="empty">暂无站点</div>}
    </>}
    <section className={view === "browse" ? "browse" : "browse view-hidden"}>
      <div className="browse-picker"><span className="browse-label">打开站点</span><div className="browse-chips">{sites.map((site) => <button key={site.id} className={openWindows.includes(site.id!) && !hiddenWindows.includes(site.id!) ? "chip active" : "chip"} onClick={() => { if (openWindows.includes(site.id!)) { setHiddenWindows(hiddenWindows.includes(site.id!) ? hiddenWindows.filter((h) => h !== site.id) : [...hiddenWindows, site.id!]); } else { openWindow(site.id!); } }} onContextMenu={(e) => { e.preventDefault(); setContextMenu({ x: e.clientX, y: e.clientY, siteId: site.id! }); }}>{site.name}</button>)}</div></div>
      {openWindows.length === 0 && <div className="empty">选择上方站点，在界面内打开浏览器窗口</div>}
      <div className="browse-desktop">{openWindows.map((id) => { const site = sites.find((s) => s.id === id); if (!site) return null; const hidden = hiddenWindows.includes(id); const pos = winPos[id] || { x: 28, y: 20, w: 660, h: 500 }; return <div className={hidden ? "browser-window hidden" : "browser-window"} key={id} style={{ left: pos.x, top: pos.y, width: pos.w, height: pos.h }}>
        <div className="browser-bar" onPointerDown={(e) => dragStart("move", id, pos, e)} onPointerMove={(e) => dragMove(id, e)} onPointerUp={dragEnd}><span className="browser-title">{site.name}</span><span className="browser-url">{site.url}</span><div className="browser-actions"><button className="icon-button" aria-label="重新加载" title="重新加载" onClick={() => setReloadKey({ ...reloadKey, [id]: (reloadKey[id] || 0) + 1 })}><RotateCw size={14} /></button><a className="icon-button" aria-label="在新标签页打开" title="在新标签页打开" href={site.url} target="_blank" rel="noreferrer"><ExternalLink size={14} /></a><button className="icon-button" aria-label="复制站点" title="复制站点" onClick={() => duplicate(id)}><Copy size={14} /></button><button className="icon-button" aria-label="关闭窗口" title="关闭窗口" onClick={() => setHiddenWindows([...hiddenWindows, id])}><X size={14} /></button></div></div>
        <iframe key={reloadKey[id] || 0} src={`http://${window.location.hostname}:${site.proxy_port}/`} title={site.name} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" />
        <div className="resize-handle" onPointerDown={(e) => dragStart("resize", id, pos, e)} onPointerMove={(e) => dragMove(id, e)} onPointerUp={dragEnd} />
      </div>; })}</div>
    </section>
    {contextMenu && (() => { const site = sites.find((s) => s.id === contextMenu.siteId); if (!site) return null; return <><div className="context-backdrop" onClick={() => setContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setContextMenu(null); }} /><div className="context-menu" style={{ top: contextMenu.y, left: contextMenu.x }}><button onClick={() => { setContextMenu(null); duplicate(site.id!); }}><Copy size={15} />复制站点</button><button onClick={() => { setContextMenu(null); setEditing({ ...site, accounts: accountsOf(site) }); }}><Pencil size={15} />编辑</button><button className="danger" onClick={() => { setContextMenu(null); remove(site.id!); }}><Trash2 size={15} />删除</button></div></>; })()}
    {editing && <div className="modal"><form onSubmit={(e) => { e.preventDefault(); save(); }}><h2>{editing.id ? "编辑站点" : "添加站点"}</h2><label>平台名称<input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required /></label><label>网站地址<input value={editing.url} onChange={(e) => { const url = e.target.value; setEditing({ ...editing, url, name: editing.name || nameFromUrl(url) }); }} required /></label><section className="account-editor"><div className="section-title"><span>账户</span><button type="button" onClick={() => setEditing({ ...editing, accounts: [...accountsOf(editing), { label: `账户 ${accountsOf(editing).length + 1}`, username: "", password: "" }] })}><Plus size={15} />添加账户</button></div>{accountsOf(editing).map((account, index) => <div className="account-row" key={index}><input placeholder="账户名称" value={account.label} onChange={(e) => { const accounts = accountsOf(editing).map((item, i) => i === index ? { ...item, label: e.target.value } : item); setEditing({ ...editing, accounts }); }} /><input placeholder="登录账号" value={account.username} onChange={(e) => { const accounts = accountsOf(editing).map((item, i) => i === index ? { ...item, username: e.target.value } : item); setEditing({ ...editing, accounts }); }} /><span className="password-field"><input placeholder="登录密码" type={revealEdit[index] ? "text" : "password"} value={account.password} onChange={(e) => { const accounts = accountsOf(editing).map((item, i) => i === index ? { ...item, password: e.target.value } : item); setEditing({ ...editing, accounts }); }} /><button type="button" className="reveal-button" aria-label={revealEdit[index] ? "隐藏密码" : "显示密码"} title={revealEdit[index] ? "隐藏密码" : "显示密码"} onClick={() => setRevealEdit({ ...revealEdit, [index]: !revealEdit[index] })}>{revealEdit[index] ? <EyeOff size={16} /> : <Eye size={16} />}</button></span>{accountsOf(editing).length > 1 && <IconButton label="删除账户" danger onClick={() => setEditing({ ...editing, accounts: accountsOf(editing).filter((_, i) => i !== index) })}><Trash2 size={15} /></IconButton>}</div>)}</section><label>分类<input value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })} /></label><label>备注<input value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} /></label><label>标签（逗号分隔）<input value={editing.tags.join(",")} onChange={(e) => setEditing({ ...editing, tags: e.target.value.split(",").map((tag) => tag.trim()).filter(Boolean) })} /></label><div className="form-actions"><button type="button" onClick={() => setEditing(null)}>取消</button><button className="primary" type="submit">保存</button></div></form></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<App />);
