from fastapi import FastAPI, Depends, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from sqlalchemy import create_engine, Column, Integer, String, Boolean, Text, DateTime, JSON, or_, select, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker, Session
from pydantic import BaseModel, HttpUrl, Field, field_validator
from datetime import datetime, timezone
import os, re, traceback
from urllib.parse import urlparse, urljoin
import httpx

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./data/app.db")
connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
Base = declarative_base()

# 每卡独立代理端口范围（8181 是仪表盘，代理从 8182 起）
PROXY_BASE = 8182
PROXY_MAX = 8281


class Site(Base):
    __tablename__ = "sites"
    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)
    url = Column(String(500), nullable=False)
    username = Column(String(255), default="")
    password = Column(Text, default="")
    accounts = Column(JSON, default=list)
    notes = Column(Text, default="")
    category = Column(String(100), default="未分类")
    tags = Column(JSON, default=list)
    is_favorite = Column(Boolean, default=False)
    sort_order = Column(Integer, default=0)
    proxy_port = Column(Integer, default=0)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class SiteIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    url: HttpUrl
    username: str = ""
    password: str = ""
    accounts: list[dict[str, str]] = Field(default_factory=list)
    notes: str = ""
    category: str = "未分类"
    tags: list[str] = []
    is_favorite: bool = False
    sort_order: int = 0

    @field_validator("name")
    @classmethod
    def trim_name(cls, v):
        v = v.strip()
        if not v:
            raise ValueError("名称不能为空")
        return v


class SiteOut(SiteIn):
    id: int
    proxy_port: int = 0
    created_at: datetime
    updated_at: datetime | None = None
    model_config = {"from_attributes": True}


class ReorderIn(BaseModel):
    ids: list[int]


def db():
    s = SessionLocal()
    try:
        yield s
    finally:
        s.close()


def item(s: Site):
    if not s.accounts:
        s.accounts = []
    value = SiteOut.model_validate(s)
    if not value.accounts and (value.username or value.password):
        value.accounts = [{"username": value.username, "password": value.password, "label": "账户 1"}]
    return value


# ---- 数据库初始化 + 迁移 ----
Base.metadata.create_all(engine)
with engine.begin() as connection:
    columns = {column["name"] for column in inspect(engine).get_columns("sites")}
    if "accounts" not in columns:
        connection.execute(text("ALTER TABLE sites ADD COLUMN accounts JSON"))
    if "proxy_port" not in columns:
        connection.execute(text("ALTER TABLE sites ADD COLUMN proxy_port INTEGER"))

def _next_free_port(s):
    used = set()
    for (p,) in s.query(Site.proxy_port).filter(Site.proxy_port.isnot(None)).all():
        used.add(p)
    for p in range(PROXY_BASE, PROXY_MAX + 1):
        if p not in used:
            return p
    return 0


# 为历史站点回填 / 修复端口（保证每站唯一且在范围内）
with SessionLocal() as s:
    all_sites = s.query(Site).order_by(Site.id).all()
    used = set()
    for site in all_sites:
        p = site.proxy_port
        if p and PROXY_BASE <= p <= PROXY_MAX and p not in used:
            used.add(p)
            continue
        for cand in range(PROXY_BASE, PROXY_MAX + 1):
            if cand not in used:
                site.proxy_port = cand
                used.add(cand)
                break
    s.commit()


# ==================== 仪表盘应用 (api_app, :8000) ====================
api_app = FastAPI(title="API Relay Portal", version="0.1.0")
api_app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

_favicon_cache: dict[str, tuple[str, bytes] | None] = {}
_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) NextBrowser/1.0"}


def _http_get(url: str):
    try:
        return httpx.get(url, timeout=8.0, follow_redirects=True, headers=_UA)
    except Exception:
        return None


def _fetch_image(url: str):
    r = _http_get(url)
    if not r or r.status_code != 200 or not r.content:
        return None, None
    ct = r.headers.get("content-type", "").split(";")[0].lower()
    if "text" in ct or "html" in ct:
        return None, None
    if not ct.startswith("image/"):
        ct = "image/x-icon"
    return r.content, ct


def _find_icon(url: str):
    r = _http_get(url)
    if not r or r.status_code != 200:
        return None
    base = str(r.url)
    for tag in re.finditer(r'<link[^>]*rel=["\']?(?:shortcut\s+)?icon["\']?[^>]*>', r.text, re.I):
        m = re.search(r'href=["\']([^"\']+)["\']', tag.group(0), re.I)
        if m:
            return urljoin(base, m.group(1))
    return None


@api_app.get("/api/favicon")
def favicon(url: str = Query(...)):
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(400, "无效的 URL")
    host = parsed.netloc.lower()
    if host in _favicon_cache:
        cached = _favicon_cache[host]
        if cached:
            return Response(content=cached[1], media_type=cached[0])
        raise HTTPException(404, "未找到图标")
    try:
        icon = _find_icon(url)
        if icon:
            data, media = _fetch_image(icon)
            if data:
                _favicon_cache[host] = (media, data)
                return Response(content=data, media_type=media)
        data, media = _fetch_image(f"{parsed.scheme}://{host}/favicon.ico")
        if data:
            _favicon_cache[host] = (media, data)
            return Response(content=data, media_type=media)
    except Exception:
        pass
    _favicon_cache[host] = None
    raise HTTPException(404, "未找到图标")


@api_app.get("/health")
def health():
    return {"status": "ok"}


@api_app.get("/api/sites", response_model=list[SiteOut])
def list_sites(search: str = "", category: str = "", favorite: bool | None = None, s: Session = Depends(db)):
    q = select(Site)
    if search:
        term = f"%{search}%"
        q = q.where(or_(Site.name.like(term), Site.url.like(term), Site.notes.like(term), Site.category.like(term)))
    if category:
        q = q.where(Site.category == category)
    if favorite is not None:
        q = q.where(Site.is_favorite == favorite)
    return [item(x) for x in s.scalars(q.order_by(Site.is_favorite.desc(), Site.sort_order, Site.name)).all()]


@api_app.post("/api/sites", response_model=SiteOut, status_code=201)
def create_site(data: SiteIn, s: Session = Depends(db)):
    x = Site(**data.model_dump(mode="json"))
    x.proxy_port = _next_free_port(s)
    s.add(x)
    s.commit()
    s.refresh(x)
    return item(x)


@api_app.get("/api/sites/{site_id}", response_model=SiteOut)
def get_site(site_id: int, s: Session = Depends(db)):
    x = s.get(Site, site_id)
    if not x:
        raise HTTPException(404, "站点不存在")
    return item(x)


@api_app.put("/api/sites/{site_id}", response_model=SiteOut)
def update_site(site_id: int, data: SiteIn, s: Session = Depends(db)):
    x = s.get(Site, site_id)
    if not x:
        raise HTTPException(404, "站点不存在")
    for k, v in data.model_dump(mode="json").items():
        setattr(x, k, v)
    s.commit()
    s.refresh(x)
    return item(x)


@api_app.delete("/api/sites/{site_id}")
def delete_site(site_id: int, s: Session = Depends(db)):
    x = s.get(Site, site_id)
    if not x:
        raise HTTPException(404, "站点不存在")
    s.delete(x)
    s.commit()
    return {"ok": True}


@api_app.post("/api/sites/reorder")
def reorder(data: ReorderIn, s: Session = Depends(db)):
    for i, sid in enumerate(data.ids):
        x = s.get(Site, sid)
        if x:
            x.sort_order = i
    s.commit()
    return {"ok": True}


# ==================== 代理应用 (proxy_app, :8182~:8281) ====================
proxy_app = FastAPI(title="NextBrowser Proxy", version="0.1.0")
_proxy_clients: dict[int, httpx.AsyncClient] = {}
_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]


def _origin_of(url: str) -> str:
    p = urlparse(url)
    return f"{p.scheme}://{p.netloc}"


def _netloc_of(url: str) -> str:
    return urlparse(url).netloc


def _rewrite_url(raw: str, origin: str, netloc: str) -> str:
    if raw.startswith(origin):
        return raw[len(origin):] or "/"
    if raw.startswith("//"):
        rest = raw[2:]
        host, _, tail = rest.partition("/")
        if host == netloc or host.endswith("." + netloc):
            return "/" + tail
        return raw
    return raw


def _rewrite_html(content: bytes, origin: str, netloc: str) -> bytes:
    text = content.decode("utf-8", "replace")
    text = re.sub(r'((?:src|href|action|poster|data-src)=["\'])([^"\']+)',
                  lambda m: m.group(1) + _rewrite_url(m.group(2), origin, netloc), text)
    return text.encode()


def _rewrite_css(content: bytes, origin: str, netloc: str) -> bytes:
    text = content.decode("utf-8", "replace")
    text = re.sub(r'url\(\s*(["\']?)([^)"\']+)\1\s*\)',
                  lambda m: f"url({m.group(1)}{_rewrite_url(m.group(2).strip(), origin, netloc)}{m.group(1)})", text)
    return text.encode()


@proxy_app.api_route("/{path:path}", methods=_METHODS)
async def proxy(path: str, request: Request):
    port = request.scope["server"][1]
    session = SessionLocal()
    try:
        site = session.execute(select(Site).where(Site.proxy_port == port)).scalar_one_or_none()
    finally:
        session.close()
    if not site or not site.url:
        raise HTTPException(404, "未找到对应站点")
    origin = _origin_of(site.url)
    netloc = _netloc_of(site.url)
    target = site.url if not path else f"{origin}/{path}"

    client = _proxy_clients.get(port)
    if client is None:
        client = httpx.AsyncClient(follow_redirects=False, timeout=25)
        _proxy_clients[port] = client
    body = await request.body()
    headers = {k: v for k, v in request.headers.items() if k.lower() not in ("host", "content-length", "accept-encoding")}
    headers["Accept-Encoding"] = "identity"
    try:
        r = await client.request(request.method, target, params=dict(request.query_params), content=body, headers=headers)
    except httpx.HTTPError as exc:
        traceback.print_exc()
        raise HTTPException(502, f"代理请求失败: {type(exc).__name__}")

    hd: dict[str, str] = {}
    cookies: list[str] = []
    for k, v in r.headers.items():
        lk = k.lower()
        if lk == "set-cookie":
            continue
        if lk in ("content-length", "transfer-encoding", "content-encoding", "connection", "keep-alive"):
            continue
        hd[k] = v
    for cookie in r.headers.get_list("set-cookie"):
        cookie = re.sub(r";?\s*Domain=[^;]*", "", cookie, flags=re.I)
        cookies.append(cookie)
    if r.status_code in (301, 302, 303, 307, 308) and "location" in r.headers:
        hd["location"] = _rewrite_url(r.headers["location"], origin, netloc)
    ct = r.headers.get("content-type", "")
    content = r.content
    if "text/html" in ct:
        content = _rewrite_html(content, origin, netloc)
    elif "text/css" in ct:
        content = _rewrite_css(content, origin, netloc)
    resp = Response(content=content, status_code=r.status_code, headers=hd, media_type=ct.split(";")[0] or None)
    for c in cookies:
        resp.raw_headers.append((b"set-cookie", c.encode("latin-1", "replace")))
    return resp
