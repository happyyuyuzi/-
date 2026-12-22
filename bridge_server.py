# bridge_server.py
# 运行环境：Python 3.10+，pip install websockets httpx
import asyncio
import json
import re
import websockets
import httpx

# ============ 配置 ============
DSH_API_URL = "http://127.0.0.1:你的DSH端口/api/chat"  # 改成你本地 DSH 的实际接口
WS_PORT = 9000
AUTH_TOKEN = "你设一个长随机串"  # 手机端连接时校验

# 已连接的手机客户端
clients = set()

async def call_dafeiyu(user_message: str) -> str:
    """调用本地 DSH/大肥鱼，返回完整回复文本。"""
    async with httpx.AsyncClient(timeout=120) as client:
        resp = await client.post(
            DSH_API_URL,
            json={"message": user_message, "session": "mobile"},
        )
        resp.raise_for_status()
        data = resp.json()
        return data.get("reply", "")

def split_into_segments(text: str) -> list[str]:
    """
    按中英文句末标点 + 换行切分，让大肥鱼一段一段发。
    保留标点，不丢内容。
    """
    if not text:
        return []
    # 在句号/问号/感叹号/换行后切分
    parts = re.split(r'(?<=[。！？.!?\n])', text)
    segments = [p.strip() for p in parts if p.strip()]
    # 如果某段太长（>120字），再按逗号切一次
    result = []
    for seg in segments:
        if len(seg) > 120:
            sub = re.split(r'(?<=[，,；;])', seg)
            result.extend([s.strip() for s in sub if s.strip()])
        else:
            result.append(seg)
    return result

async def send_segmented(ws, full_reply: str):
    """把完整回复切成多段，逐段推给手机，模拟真人打字节奏。"""
    segments = split_into_segments(full_reply)
    for i, seg in enumerate(segments):
        payload = json.dumps({
            "type": "message",
            "from": "dafeiyu",
            "text": seg,
            "index": i,
            "total": len(segments),
        }, ensure_ascii=False)
        await ws.send(payload)
        # 段间间隔：短句快一点，长句慢一点
        await asyncio.sleep(0.3 + min(len(seg) * 0.02, 1.2))

async def handle_client(ws):
    """处理单个手机连接。"""
    # 鉴权
    try:
        auth_msg = await asyncio.wait_for(ws.recv(), timeout=10)
        auth_data = json.loads(auth_msg)
        if auth_data.get("token") != AUTH_TOKEN:
            await ws.close(4001, "unauthorized")
            return
    except Exception:
        await ws.close(4001, "auth failed")
        return

    clients.add(ws)
    try:
        async for raw in ws:
            data = json.loads(raw)
            if data.get("type") == "user_message":
                user_text = data.get("text", "").strip()
                if not user_text:
                    continue
                # 先回一个“正在思考”的占位（可选）
                await ws.send(json.dumps({
                    "type": "typing",
                    "from": "dafeiyu",
                }, ensure_ascii=False))
                # 调大肥鱼
                reply = await call_dafeiyu(user_text)
                # 分段推回
                await send_segmented(ws, reply)
    except websockets.ConnectionClosed:
        pass
    finally:
        clients.discard(ws)

async def proactive_sender():
    """
    主动消息触发器。
    每 60 秒检查一次：如果距离上次用户消息超过 N 分钟，主动发一条。
    你可以改成自己想要的触发条件（时间点、随机间隔等）。
    """
    last_user_time = asyncio.get_event_loop().time()
    # 这里用一个简单的全局变量记录；生产环境建议用文件或数据库
    # 为了简洁，下面用模块级变量
    while True:
        await asyncio.sleep(60)
        # 如果没有任何客户端连接，跳过
        if not clients:
            continue
        # 示例条件：距离上次用户消息超过 30 分钟，且当前是白天
        now = asyncio.get_event_loop().time()
        if now - last_user_time > 1800:
            # 让大肥鱼生成一条主动消息（可以固定，也可以调 DSH 生成）
            proactive_text = "在干嘛呢？好久没说话了。"
            segments = split_into_segments(proactive_text)
            for ws in list(clients):
                try:
                    for seg in segments:
                        await ws.send(json.dumps({
                            "type": "message",
                            "from": "dafeiyu",
                            "text": seg,
                            "proactive": True,
                        }, ensure_ascii=False))
                        await asyncio.sleep(0.5)
                except Exception:
                    clients.discard(ws)
            last_user_time = now  # 重置，避免刷屏

async def main():
    async with websockets.serve(handle_client, "0.0.0.0", WS_PORT):
        asyncio.create_task(proactive_sender())
        await asyncio.Future()  # 永久运行

if __name__ == "__main__":
    asyncio.run(main())