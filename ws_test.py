import asyncio
import json
import websockets

async def main():
    async with websockets.connect("ws://127.0.0.1:9000") as ws:
        await ws.send(json.dumps({"token": "3321535932zy"}))
        await ws.send(json.dumps({"type": "user_message", "text": "测试"}))
        for _ in range(5):
            try:
                msg = await asyncio.wait_for(ws.recv(), timeout=5)
                print(msg)
            except asyncio.TimeoutError:
                break

asyncio.run(main())