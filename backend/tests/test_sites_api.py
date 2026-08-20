import os, tempfile
os.environ["DATABASE_URL"]="sqlite:///./test_sites.db"
from fastapi.testclient import TestClient
from app.main import app, Base, engine
Base.metadata.drop_all(engine); Base.metadata.create_all(engine)
client=TestClient(app)
def test_crud_and_search():
    r=client.post("/api/sites",json={"name":"测试中转","url":"https://example.com","username":"u","password":"p","tags":["GPT"]})
    assert r.status_code==201; site=r.json(); assert site["name"]=="测试中转"
    assert client.get("/api/sites?search=GPT").json()[0]["id"]==site["id"]
    assert client.put(f'/api/sites/{site["id"]}',json={**{k:site[k] for k in ["name","url","username","password","notes","category","tags","is_favorite","sort_order"]},"name":"已修改"}).json()["name"]=="已修改"
    assert client.patch(f'/api/sites/{site["id"]}/favorite').json()["is_favorite"] is True
    assert client.delete(f'/api/sites/{site["id"]}').status_code==204
