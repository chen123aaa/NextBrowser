"""启动 NextBrowser 后端：仪表盘 API 在 :8000，每卡独立代理端口 8182..8281。"""
import asyncio
import uvicorn

from main import api_app, proxy_app, PROXY_BASE, PROXY_MAX


async def run_one(app, port):
    config = uvicorn.Config(app, host="0.0.0.0", port=port, log_level="warning")
    config.load()
    server = uvicorn.Server(config)
    server.lifespan = config.lifespan_class(config)
    await server.startup()
    await server.main_loop()


async def main():
    print(f"[serve] 仪表盘 API -> :8000")
    print(f"[serve] 代理端口 -> :{PROXY_BASE}..:{PROXY_MAX}")
    tasks = [asyncio.create_task(run_one(api_app, 8000))]
    for port in range(PROXY_BASE, PROXY_MAX + 1):
        tasks.append(asyncio.create_task(run_one(proxy_app, port)))
    await asyncio.gather(*tasks)


if __name__ == "__main__":
    asyncio.run(main())
