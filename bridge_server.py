# bridge_server.py
# 运行环境：Python 3.10+，pip install websockets httpx
import asyncio
import base64
import glob
import json
import os
import re
import uuid
import time
import websockets
import httpx

# ============ 配置 ============
# 你本地 DSH/大肥鱼接口，未接真实接口前可留占位，先用测试模式
DSH_API_URL = "http://127.0.0.1:你的DSH端口/api/chat"
WS_PORT = 9000
AUTH_TOKEN = "3321535932zy"

UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)

# 你截图里的大肥鱼语音目录
VOICE_TTS_DIR = r"C:\Users\宇\Documents\deepseek-harness\default-workspace\surfcore-install\surfcore-0.8.9\state\voice-tts"

clients = set()
last_user_time = asyncio.get_event_loop().time()


async def call_dafeiyu(user_message: str, image_path: str | None = None, audio_path: str | None = None) -> str:
    """
    目前是测试模式。接真实 DSH 后改这里。
    """
    if image_path:
        return f"我收到图片了：{os.path.basename(image_path)}。这张图看着不错。"
    if audio_path:
        return f"我收到语音了：{os.path.basename(audio_path)}。"
    return f"我听到你说：{user_message}。这是一段测试回复。第二句话在这里。"


def split_into_segments(text: str) -> list[str]:
    if not text:
        return []
    parts = re.split(r'(?<=[。！？.!?\n])', text)
    segments = [p.strip() for p in parts if p.strip()]
    result = []
    for seg in segments:
        if len(seg) > 120:
            sub = re.split(r'(?<=[，,；;])', seg)
            result.extend([s.strip() for s in sub if s.strip()])
        else:
            result.append(seg)
    return result


async def send_segmented(ws, full_reply: str):
    segments = split_into_segments(full_reply)
    for i, seg in enumerate(segments):
        await ws.send(json.dumps({
            "type": "message",
            "from": "dafeiyu",
            "text": seg,
            "index": i,
            "total": len(segments),
        }, ensure_ascii=False))
        await asyncio.sleep(0.3 + min(len(seg) * 0.02, 1.2))


async def send_latest_audio(ws):
    """读取 voice-tts 目录最新 mp3，转 Base64 推给手机。"""
    try:
        files = sorted(
            glob.glob(os.path.join(VOICE_TTS_DIR, "*.mp3")),
            key=os.path.getmtime
        )
        if not files:
            return
        latest = files[-1]
        # 只推最近 15 秒内生成的文件，避免重复推旧语音
        if time.time() - os.path.getmtime(latest) > 15:
            return
        with open(latest, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
        await ws.send(json.dumps({
            "type": "audio",
            "data": b64,
        }, ensure_ascii=False))
    except Exception as e:
        print("[audio error]", e)


async def handle_client(ws):
    global last_user_time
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
            msg_type = data.get("type")

            if msg_type == "user_message":
                last_user_time = asyncio.get_event_loop().time()
                user_text = data.get("text", "").strip()
                if not user_text:
                    continue
                await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                reply = await call_dafeiyu(user_text)
                await send_segmented(ws, reply)
                await send_latest_audio(ws)

            elif msg_type == "image":
                last_user_time = asyncio.get_event_loop().time()
                data_url = data.get("data", "")
                if "," in data_url:
                    data_url = data_url.split(",", 1)[1]
                try:
                    raw_bytes = base64.b64decode(data_url)
                except Exception:
                    continue
                if len(raw_bytes) > 8 * 1024 * 1024:
                    await ws.send(json.dumps({"type": "message", "from": "dafeiyu", "text": "图片太大了，限 8MB。"}))
                    continue
                fname = f"{uuid.uuid4().hex}.png"
                path = os.path.join(UPLOAD_DIR, fname)
                with open(path, "wb") as f:
                    f.write(raw_bytes)

                await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                reply = await call_dafeiyu("", image_path=path)
                await send_segmented(ws, reply)
                await send_latest_audio(ws)

            elif msg_type == "audio":
                last_user_time = asyncio.get_event_loop().time()
                data_url = data.get("data", "")
                if "," in data_url:
                    data_url = data_url.split(",", 1)[1]
                try:
                    raw_bytes = base64.b64decode(data_url)
                except Exception:
                    continue
                fname = f"{uuid.uuid4().hex}.webm"
                path = os.path.join(UPLOAD_DIR, fname)
                with open(path, "wb") as f:
                    f.write(raw_bytes)
                await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                reply = await call_dafeiyu("", audio_path=path)
                await send_segmented(ws, reply)
                await send_latest_audio(ws)

    except websockets.ConnectionClosed:
        pass
    finally:
        clients.discard(ws)


async def proactive_sender():
    global last_user_time
    while True:
        await asyncio.sleep(60)
        if not clients:
            continue
        now = asyncio.get_event_loop().time()
        if now - last_user_time > 1800:
            proactive_text = "在干嘛呢？好久没说话了。"
            for ws in list(clients):
                try:
                    await send_segmented(ws, proactive_text)
                except Exception:
                    clients.discard(ws)
            last_user_time = now


async def main():
    print(f"[bridge] listening ws://0.0.0.0:{WS_PORT}")
    async with websockets.serve(handle_client, "0.0.0.0", WS_PORT):
        asyncio.create_task(proactive_sender())
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())