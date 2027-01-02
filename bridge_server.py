# bridge_server.py
# 运行环境：Python 3.10+，pip install websockets httpx
import asyncio
import base64
import glob
import hashlib
import hmac
import json
import os
import re
import shutil
import subprocess
import uuid
import time
import websockets
import httpx
from websockets.http11 import Response
from websockets.datastructures import Headers

# ============ 配置 ============
DSH_API_URL = ""
DSH_BASE_URL_FALLBACK = "http://127.0.0.1:56535"
DSH_SESSION_ID = os.environ.get("DSH_SESSION_ID", "ce388492-0619-4f96-a095-2123bbf38334")
if not DSH_SESSION_ID.startswith("session-"):
    DSH_SESSION_ID = "session-" + DSH_SESSION_ID
DSH_HOME = os.environ.get("DSH_HOME", r"C:\Users\宇\.dsh")
BREEZE_VOICE_ID = "voc_8yud7hz7c9q2"
BREEZE_KEY_FILE = os.path.join(DSH_HOME, "voice-tts", "breezeblue.key")
WS_PORT = 9000
PHONE_CTL_PORT = 9001
FFMPEG_PATH = r"C:\Users\宇\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg.Essentials_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe"
AUTH_TOKEN = "3321535932zy"

UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)

VOICE_TTS_DIR = os.path.join(DSH_HOME, "voice-tts")
os.makedirs(VOICE_TTS_DIR, exist_ok=True)
EDGE_TTS_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "edge_tts_cli.mjs")
EDGE_TTS_VOICE = "zh-CN-XiaoyiNeural"
EDGE_NODE_CANDIDATES = [
    r"D:\大肥鲸\DSH NEXT\resources\runtime\x64\primary-runtime\dependencies\node\bin\node.exe",
    r"D:\yu.environment\yu.node\node.exe",
]

clients = set()
native_clients = set()
client_last_seen = {}
pending_phone = {}
last_user_time = 0.0
msg_history = []
HISTORY_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "msg_history.json")


def _save_history():
    try:
        tmp = HISTORY_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(msg_history, f, ensure_ascii=False)
        os.replace(tmp, HISTORY_FILE)
    except Exception:
        pass


def _load_history():
    global msg_history
    try:
        if os.path.isfile(HISTORY_FILE):
            with open(HISTORY_FILE, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, list):
                msg_history = [p for p in loaded if isinstance(p, dict) and p.get("type") in ("message", "audio")][-30:]
    except Exception:
        msg_history = []


_load_history()


def record_history(payload: dict):
    try:
        if payload.get("type") not in ("message", "audio"):
            return
        if not payload.get("id"):
            payload["id"] = "srv-" + uuid.uuid4().hex
        if not payload.get("ts"):
            payload["ts"] = int(time.time() * 1000)
        msg_history.append(dict(payload))
        if len(msg_history) > 30:
            del msg_history[:-30]
        _save_history()
    except Exception:
        pass


def wire_payload(payload: dict) -> str:
    return json.dumps({k: v for k, v in payload.items() if k != "delay"}, ensure_ascii=False)
_active_requests = 0
proactive_paused = False


# ============ DSH 本机会话接口 ============
def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _read_dsh_session_secret() -> bytes:
    cred = os.path.join(DSH_HOME, ".credentials.yaml")
    with open(cred, "r", encoding="utf-8") as f:
        text = f.read()
    m = re.search(
        r"^[ \t]*client-connection/browser-session:[ \t]*\n(?:[ \t]+.*\n)*?[ \t]+secret:[ \t]*([A-Za-z0-9_-]+)",
        text, re.M,
    )
    if not m:
        raise RuntimeError(f"在 {cred} 里没找到 browser-session secret")
    secret = base64.urlsafe_b64decode(m.group(1) + "=" * (-len(m.group(1)) % 4))
    if len(secret) != 32:
        raise RuntimeError("browser-session secret 长度不对")
    return secret


def mint_dsh_cookie(base_url: str) -> str:
    authority = httpx.URL(base_url).netloc.decode("ascii")
    now_ms = int(time.time() * 1000)
    payload = json.dumps({
        "version": 1, "authority": authority,
        "issuedAt": now_ms, "expiresAt": now_ms + 3600 * 1000,
    }, separators=(",", ":")).encode()
    body = _b64url(payload)
    sig = _b64url(hmac.new(_read_dsh_session_secret(), body.encode(), hashlib.sha256).digest())
    name = "dsh-auth-" + _b64url(hashlib.sha256(authority.encode()).digest())
    return f"{name}=v1.{body}.{sig}"


def _read_dsh_base_from_log() -> str:
    log_dir = os.path.join(DSH_HOME, "logs")
    want_run = ""
    try:
        with open(os.path.join(log_dir, "active-run.json"), "r", encoding="utf-8") as f:
            want_run = str((json.load(f) or {}).get("runId") or "")
    except Exception:
        pass
    paths = []
    try:
        for p in (glob.glob(os.path.join(log_dir, "desktop-next*.log"))
                  + glob.glob(os.path.join(log_dir, "desktop-next-*.jsonl"))):
            try:
                paths.append((os.path.getmtime(p), p))
            except OSError:
                pass
    except Exception:
        paths = []
    newest = ""
    for _, p in sorted(paths, reverse=True):
        try:
            with open(p, "r", encoding="utf-8", errors="ignore") as f:
                text = f.read()
        except Exception:
            continue
        for line in text.splitlines():
            if "dsh web:" not in line:
                continue
            m = re.search(r"dsh web:\s*(https?://127\.0\.0\.1:\d+)", line)
            if not m:
                continue
            url = m.group(1).rstrip("/")
            if not newest:
                newest = url
            if want_run and want_run in line:
                return url
    if newest:
        return newest
    return ""


async def resolve_dsh_base_url(client: httpx.AsyncClient) -> str:
    if DSH_API_URL:
        return DSH_API_URL.rstrip("/")
    env = os.environ.get("DSH_WEB_URL", "").strip()
    if env:
        return env.rstrip("/")
    base = _read_dsh_base_from_log()
    if base:
        return base
    return DSH_BASE_URL_FALLBACK


async def resolve_dsh_session_id(client, base_url: str, cookie: str) -> str:
    global DSH_SESSION_ID
    try:
        value = await dsh_call(client, base_url, cookie, "session/list", {"_request": {}}, timeout=20)
        items = value.get("sessions") or value.get("items") or []
        if isinstance(items, dict):
            items = items.get("sessions") or []
        ids = {s.get("sessionId") for s in items if s.get("sessionId")}
        if DSH_SESSION_ID in ids:
            return DSH_SESSION_ID
        bare = DSH_SESSION_ID[8:] if DSH_SESSION_ID.startswith("session-") else DSH_SESSION_ID
        for cand in [DSH_SESSION_ID, "session-" + bare, bare]:
            if cand in ids:
                DSH_SESSION_ID = cand
                return cand
        cands = [s for s in items if s.get("sessionId") and not s.get("blank")]
        if cands:
            cands.sort(key=lambda s: s.get("updatedAt") or 0, reverse=True)
            DSH_SESSION_ID = cands[0]["sessionId"]
            print("[sid] 自动切到最新会话:", DSH_SESSION_ID)
            return DSH_SESSION_ID
    except Exception as exc:
        print("[sid] 查询会话列表失败:", exc)
    return DSH_SESSION_ID


async def dsh_call(client, base_url, cookie, endpoint, args, timeout=120):
    rpc_id = str(uuid.uuid4())
    body = {"type": "client-request", "rpcId": rpc_id, "method": endpoint, "payload": {"args": args}}
    r = await client.post(f"{base_url}/api/{endpoint}",
                          headers={"cookie": cookie, "content-type": "application/json"},
                          json=body, timeout=timeout)
    full = r.json()
    result = full.get("result")
    if not result or not result.get("ok"):
        raise RuntimeError(f"{endpoint} 失败: {full.get('error') or result or full}")
    return result.get("value")


def _find_ffmpeg():
    found = shutil.which("ffmpeg")
    if found:
        return found
    local = os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages")
    for root, dirs, files in os.walk(local):
        if "ffmpeg.exe" in files:
            return os.path.join(root, "ffmpeg.exe")
    raise RuntimeError("没找到 ffmpeg")


def _canonicalize_wav(src: str, dst: str) -> None:
    import struct
    with open(src, "rb") as f:
        data = f.read()
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("不是 WAV")
    i, fmt, pcm = 12, None, None
    while i + 8 <= len(data):
        cid = data[i:i + 4]
        size = struct.unpack("<I", data[i + 4:i + 8])[0]
        chunk = data[i + 8:i + 8 + size]
        if cid == b"fmt ":
            fmt = chunk
        elif cid == b"data":
            pcm = chunk
            break
        i += 8 + size + (size & 1)
    if fmt is None or pcm is None:
        raise ValueError("WAV 缺 fmt/data 块")
    out = (b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
           + b"fmt " + struct.pack("<I", len(fmt)) + fmt
           + b"data" + struct.pack("<I", len(pcm)) + pcm)
    with open(dst, "wb") as f:
        f.write(out)


async def transcribe_audio(client, base_url, cookie, audio_path: str) -> str:
    wav_path = audio_path + ".16k.wav"
    canon_path = audio_path + ".16k.canon.wav"
    subprocess.run([
        _find_ffmpeg(), "-y", "-hide_banner", "-loglevel", "error",
        "-i", audio_path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav_path,
    ], check=True, timeout=90)
    _canonicalize_wav(wav_path, canon_path)
    with open(canon_path, "rb") as f:
        audio_b64 = base64.b64encode(f.read()).decode()
    value = await dsh_call(client, base_url, cookie, "speech/transcribe",
                           {"request": {"audioBase64": audio_b64, "language": "zh"}}, timeout=120)
    return (value.get("text") or "").strip()


def _image_media_type(path: str) -> str:
    with open(path, "rb") as f:
        head = f.read(16)
    if head.startswith(b"\x89PNG"):
        return "image/png"
    if head.startswith(b"\xff\xd8"):
        return "image/jpeg"
    if head.startswith(b"GIF8"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


async def ask_dafeiyu_session(client, base_url, cookie, content) -> str:
    sid = await resolve_dsh_session_id(client, base_url, cookie)
    stream_id = str(uuid.uuid4())
    ws_url = base_url.replace("http://", "ws://", 1).replace("https://", "wss://", 1) + "/api/remote.mux"
    turn = None
    parts = []
    async with websockets.connect(ws_url, additional_headers={"Cookie": cookie},
                                  max_size=16 * 1024 * 1024, open_timeout=15) as ws:
        await ws.send(json.dumps({
            "type": "open", "streamId": stream_id, "endpoint": "session/follow",
            "payload": {"args": {"request": {
                "address": {"kind": "session", "sessionId": sid}, "maxMessages": 1,
            }}},
        }))
        rpc_id, request_id = str(uuid.uuid4()), str(uuid.uuid4())
        prompt = {"type": "client-request", "rpcId": rpc_id, "method": "session/prompt",
                  "payload": {"args": {"request": {
                      "sessionId": sid, "mode": "steer", "requestId": request_id, "content": content,
                  }}}}
        r = await client.post(f"{base_url}/api/session/prompt",
                              headers={"cookie": cookie, "content-type": "application/json"},
                              json=prompt, timeout=60)
        full = r.json()
        result = full.get("result") or {}
        if not result.get("ok"):
            raise RuntimeError(f"session/prompt 失败: {full}")
        deadline = time.time() + 300
        while time.time() < deadline:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(1.0, deadline - time.time()))
            msg = json.loads(raw)
            if msg.get("type") == "error":
                raise RuntimeError(f"remote.mux error: {msg.get('error')}")
            if msg.get("type") != "item" or msg.get("streamId") != stream_id:
                continue
            value = msg.get("value") or {}
            if value.get("type") != "event":
                continue
            ev = value.get("event") or {}
            kind = ev.get("type")
            data = ev.get("data") or {}
            if kind == "turn/start":
                turn = data.get("turn")
            elif kind == "assistant/message":
                if turn is None:
                    turn = data.get("turn")
                for block in (data.get("message") or {}).get("content") or []:
                    if block.get("type") == "text":
                        parts.append(block.get("text", ""))
            elif kind == "turn/end" and data.get("turn") == turn:
                return "".join(parts).strip()
    raise TimeoutError("大肥鱼 300 秒内没回完")


_last_audio_path = None
_call_frame_path = None
_call_frame_at = 0.0


async def synthesize_edge(text: str):
    """BreezeBlue 不可用时的兜底：本机 Edge TTS（晓伊女声）。"""
    try:
        node = next((p for p in EDGE_NODE_CANDIDATES if os.path.isfile(p)), "node")
        out = os.path.join(VOICE_TTS_DIR, f"mobile-{uuid.uuid4().hex}.mp3")
        r = await asyncio.to_thread(
            subprocess.run,
            [node, EDGE_TTS_SCRIPT, text[:300], out, EDGE_TTS_VOICE],
            capture_output=True, timeout=60,
        )
        if os.path.isfile(out) and os.path.getsize(out) > 256:
            return out
        print("[voice] Edge TTS 失败:", (r.stderr or b"").decode("utf-8", "ignore")[:300])
    except Exception as exc:
        print("[voice] Edge TTS 出错:", exc)
    return None


async def synthesize_breeze(text: str):
    try:
        with open(BREEZE_KEY_FILE, "r", encoding="utf-8") as f:
            api_key = f.read().strip()
        payload = json.dumps({"text": text[:300]}, ensure_ascii=False).encode("utf-8")
        async with httpx.AsyncClient(timeout=90) as c:
            r = await c.post(
                f"https://api.breeze.blue/v1/text-to-speech/{BREEZE_VOICE_ID}?output_format=mp3",
                headers={"content-type": "application/json", "xi-api-key": api_key},
                content=payload,
            )
        if r.status_code != 200 or len(r.content) < 256:
            print("[voice] BreezeBlue 合成失败:", r.status_code, r.text[:200])
            return await synthesize_edge(text)
        out = os.path.join(VOICE_TTS_DIR, f"mobile-{uuid.uuid4().hex}.mp3")
        with open(out, "wb") as f:
            f.write(r.content)
        return out
    except Exception as exc:
        print("[voice] 合成出错:", exc)
        return await synthesize_edge(text)


def quote_prefix(data: dict) -> str:
    q = data.get("quote")
    if not isinstance(q, dict):
        return ""
    txt = str(q.get("text") or "").strip()
    if not txt:
        return ""
    who = str(q.get("name") or "").strip() or ("爸爸" if q.get("from") == "me" else "游游")
    return f"（引用{who}之前说的话：{txt[:200]}）\n"


VOICE_TAG_RE = re.compile(r"\[\[语音\]\]|\[\[voice\]\]", re.IGNORECASE)


def extract_voice_tag(text: str):
    """回复里带 [[语音]] 才合成语音；标记本身会从文字里去掉。"""
    if not text:
        return text, False
    want = bool(VOICE_TAG_RE.search(text))
    clean = VOICE_TAG_RE.sub("", text).strip()
    return clean, want


async def call_dafeiyu(user_message: str, image_path: str | None = None, audio_path: str | None = None, force_voice: bool = False) -> str:
    global _last_audio_path, _active_requests
    _last_audio_path = None
    _active_requests += 1
    try:
        async with httpx.AsyncClient() as client:
            deadline = time.time() + 90
            last_exc = None
            base_url = cookie = None
            while time.time() < deadline:
                try:
                    base_url = await resolve_dsh_base_url(client)
                    cookie = mint_dsh_cookie(base_url)
                    r = await client.get(base_url + "/", timeout=3)
                    if r.status_code:
                        break
                except Exception as exc:
                    last_exc = exc
                    await asyncio.sleep(3)
            else:
                raise RuntimeError(f"DSH 还没连上: {last_exc}")
            text = (user_message or "").strip()
            if audio_path:
                try:
                    spoken = await transcribe_audio(client, base_url, cookie, audio_path)
                    if spoken:
                        text = (text + "\n" + spoken).strip() if text else spoken
                except Exception as exc:
                    print("[stt] 转写失败:", exc)
                    return "刚才那段语音我没听清，你再说一遍嘛"
            content = []
            if text:
                content.append({"type": "text", "text": text})
            if image_path:
                with open(image_path, "rb") as f:
                    img_b64 = base64.b64encode(f.read()).decode()
                content.append({
                    "type": "image",
                    "mediaType": _image_media_type(image_path),
                    "data": img_b64,
                    "name": os.path.basename(image_path),
                })
                if not text:
                    content.append({"type": "text", "text": "（爸爸发来了一张图）"})
            if not content:
                return ""
            reply = await ask_dafeiyu_session(client, base_url, cookie, content)
            reply, want_voice = extract_voice_tag(reply or "")
            if reply and (want_voice or force_voice):
                _last_audio_path = await synthesize_breeze(reply)
            return reply or "……"
    finally:
        _active_requests -= 1


_URL_RE = re.compile(r'https?://[^\s，。！？、；）】》]+')


def split_into_segments(text: str) -> list[str]:
    if not text:
        return []
    protected: list[str] = []

    def _stash(m):
        protected.append(m.group(0))
        return f"\x00{len(protected) - 1}\x00"

    t = _URL_RE.sub(_stash, text)
    parts = re.split(r'(?<=[。！？!?\n])', t)
    segments = [p.strip() for p in parts if p.strip()]
    result = []
    for seg in segments:
        if len(seg) > 120:
            sub = re.split(r'(?<=[，,；;])', seg)
            result.extend([s.strip() for s in sub if s.strip()])
        else:
            result.append(seg)

    def _restore(s: str) -> str:
        return re.sub(r"\x00(\d+)\x00", lambda m: protected[int(m.group(1))], s)

    return [_restore(s) for s in result if _restore(s).strip()]


async def build_segment_payloads(full_reply: str, proactive: bool = False):
    segments = split_into_segments(full_reply)
    parts: list[tuple[str, str]] = []
    for seg in segments:
        parts.extend(await _expand_reply_parts(seg))
    payloads = []
    for i, (kind, val) in enumerate(parts):
        mid = "srv-" + uuid.uuid4().hex
        if kind == "sticker":
            data_url = await _sticker_data_url(val)
            if data_url:
                payloads.append({"type": "message", "from": "dafeiyu", "image": data_url,
                                 "text": val, "sticker": True, "proactive": proactive,
                                 "id": mid, "delay": 0.6 + min(len(val) * 0.03, 1.0)})
            else:
                payloads.append({"type": "message", "from": "dafeiyu",
                                 "text": f"（表情没找到：{val}）", "proactive": proactive,
                                 "id": mid, "delay": 0.3})
        else:
            payloads.append({"type": "message", "from": "dafeiyu", "text": val,
                             "index": i, "total": len(parts), "proactive": proactive,
                             "id": mid, "delay": 0.3 + min(len(val) * 0.02, 1.2)})
    return payloads


async def send_payloads(ws, payloads):
    for p in payloads:
        await ws.send(wire_payload(p))
        await asyncio.sleep(p.get("delay", 0.3))


async def send_segmented(ws, full_reply: str, proactive: bool = False):
    payloads = await build_segment_payloads(full_reply, proactive)
    for p in payloads:
        record_history(p)
    await send_payloads(ws, payloads)


async def broadcast_segmented(full_reply: str, proactive: bool = False):
    payloads = await build_segment_payloads(full_reply, proactive)
    for p in payloads:
        record_history(p)
    for c in list(clients):
        try:
            await send_payloads(c, payloads)
        except Exception:
            clients.discard(c)


async def send_latest_audio(ws):
    try:
        files = sorted(
            glob.glob(os.path.join(VOICE_TTS_DIR, "*.mp3")),
            key=os.path.getmtime
        )
        if not files:
            return
        latest = files[-1]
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


async def send_reply_audio(ws):
    global _last_audio_path
    path = _last_audio_path
    _last_audio_path = None
    if not path or not os.path.exists(path):
        return
    try:
        with open(path, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
        payload = {"type": "audio", "data": b64, "id": "srv-" + uuid.uuid4().hex}
        record_history(payload)
        await ws.send(json.dumps(payload, ensure_ascii=False))
    except Exception as e:
        print("[audio error]", e)


async def broadcast_reply_audio():
    global _last_audio_path
    path = _last_audio_path
    _last_audio_path = None
    if not path or not os.path.exists(path):
        return
    try:
        with open(path, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
        payload = {"type": "audio", "data": b64, "id": "srv-" + uuid.uuid4().hex}
        record_history(payload)
        for c in list(clients):
            try:
                await c.send(json.dumps(payload, ensure_ascii=False))
            except Exception:
                clients.discard(c)
    except Exception as e:
        print("[audio error]", e)


async def _send_image_file(ws, path: str, caption: str = "", proactive: bool = False, msg_id: str | None = None):
    try:
        if not os.path.isfile(path):
            raise FileNotFoundError(path)
        size = os.path.getsize(path)
        mime = _image_media_type(path)
        if size > 1500 * 1024 and os.path.isfile(FFMPEG_PATH):
            is_gif = mime == "image/gif"
            out_path = os.path.join(UPLOAD_DIR, f"send_{uuid.uuid4().hex}" + (".gif" if is_gif else ".jpg"))
            if is_gif:
                vf = "scale=360:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse"
                args = [FFMPEG_PATH, "-y", "-loglevel", "error", "-i", path, "-vf", vf, "-r", "12", out_path]
            else:
                args = [FFMPEG_PATH, "-y", "-loglevel", "error", "-i", path, "-vf", "scale='min(1280,iw)':-1", "-q:v", "4", out_path]
            try:
                subprocess.run(args, check=False, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except Exception as shrunk:
                print("[send_image shrink error]", shrunk)
            if os.path.isfile(out_path) and os.path.getsize(out_path) > 0:
                path = out_path
                size = os.path.getsize(path)
                mime = _image_media_type(path)
        if size > 8 * 1024 * 1024:
            await ws.send(json.dumps({
                "type": "message", "from": "dafeiyu",
                "text": "图片太大了，限 8MB。", "proactive": proactive,
            }, ensure_ascii=False))
            return
        with open(path, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
        payload = {
            "type": "message",
            "from": "dafeiyu",
            "image": f"data:{mime};base64,{b64}",
            "text": caption,
            "proactive": proactive,
            "id": msg_id or ("srv-" + uuid.uuid4().hex),
        }
        await ws.send(json.dumps(payload, ensure_ascii=False))
        return payload
    except Exception as e:
        print("[send_image error]", e)
        return None


STICKER_MARKER = re.compile(r"\[\[(?:sticker|表情|表情包)\s*[:：]\s*([^\]]+)\]\]")
_sticker_cache: dict[str, str] = {}


def _console_token() -> str:
    raise RuntimeError("surfcore 已移除，表情库暂不可用")


async def _sticker_data_url(name: str) -> str | None:
    key = name.strip()
    if key in _sticker_cache:
        return _sticker_cache[key]
    try:
        async with httpx.AsyncClient(timeout=30) as c:
            r = await c.get("http://127.0.0.1:3100/api/stickers",
                            headers={"x-console-token": _console_token()})
            stickers = r.json().get("stickers") or []
            chosen = None
            for s in stickers:
                labels = [str(s.get("no") or ""), str(s.get("ref") or ""),
                          str(s.get("content") or ""), str(s.get("desc") or ""),
                          str(s.get("md5") or "")]
                if any(key and key == lab for lab in labels[:4]) or any(
                        key and lab and key in lab for lab in labels[:4]):
                    chosen = s
                    break
            if not chosen:
                return None
            img = await c.get(chosen.get("url") or "")
            if img.status_code != 200 or len(img.content) < 64:
                return None
            ct = (img.headers.get("content-type") or "image/gif").split(";")[0]
            if not ct.startswith("image/"):
                ct = "image/gif"
            data_url = f"data:{ct};base64," + base64.b64encode(img.content).decode()
            _sticker_cache[key] = data_url
            return data_url
    except Exception as exc:
        print("[sticker] 取表情失败:", exc)
        return None


async def _expand_reply_parts(text: str) -> list[tuple[str, str]]:
    parts: list[tuple[str, str]] = []
    pos = 0
    for m in STICKER_MARKER.finditer(text):
        before = text[pos:m.start()].strip()
        if before:
            parts.append(("text", before))
        parts.append(("sticker", m.group(1).strip()))
        pos = m.end()
    tail = text[pos:].strip()
    if tail:
        parts.append(("text", tail))
    return parts


async def handle_client(ws):
    global last_user_time, proactive_paused, _call_frame_path, _call_frame_at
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
    print("[ws] connected role=" + str(auth_data.get("role") or "app"), "total=", len(clients), flush=True)
    if auth_data.get("role") == "native":
        native_clients.add(ws)
    else:
        for p in list(msg_history)[-30:]:
            try:
                await ws.send(json.dumps(p, ensure_ascii=False))
            except Exception:
                break
    client_last_seen[ws] = time.time()
    try:
        async for raw in ws:
            client_last_seen[ws] = time.time()
            data = json.loads(raw)
            msg_type = data.get("type")
            if msg_type == "ping":
                await ws.send(json.dumps({"type": "pong"}))
                continue

            if msg_type == "sync_history":
                for p in list(msg_history)[-30:]:
                    try:
                        await ws.send(json.dumps(p, ensure_ascii=False))
                    except Exception:
                        break
                continue

            if msg_type == "user_message":
                print("[user] text:", str(data.get("text", ""))[:60], flush=True)
                last_user_time = asyncio.get_running_loop().time()
                user_text = data.get("text", "").strip()
                if not user_text:
                    continue
                try:
                    await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                except Exception:
                    pass
                reply = await call_dafeiyu(quote_prefix(data) + user_text)
                await broadcast_segmented(reply)
                await broadcast_reply_audio()

            elif msg_type == "image":
                last_user_time = asyncio.get_running_loop().time()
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
                print("[image] received", len(raw_bytes))
                fname = f"{uuid.uuid4().hex}.png"
                path = os.path.join(UPLOAD_DIR, fname)
                with open(path, "wb") as f:
                    f.write(raw_bytes)

                try:
                    await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                except Exception:
                    pass
                caption = str(data.get("text") or "").strip()
                reply = await call_dafeiyu(quote_prefix(data) + caption, image_path=path)
                await broadcast_segmented(reply)
                await broadcast_reply_audio()

            elif msg_type == "audio":
                last_user_time = asyncio.get_running_loop().time()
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
                try:
                    await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                except Exception:
                    pass
                reply = await call_dafeiyu(quote_prefix(data), audio_path=path)
                await broadcast_segmented(reply)
                await broadcast_reply_audio()

            elif msg_type == "call_frame":
                data_url = data.get("data", "")
                if "," in data_url:
                    data_url = data_url.split(",", 1)[1]
                try:
                    raw_bytes = base64.b64decode(data_url)
                except Exception:
                    continue
                if len(raw_bytes) > 6 * 1024 * 1024:
                    continue
                try:
                    path = os.path.join(UPLOAD_DIR, "call_latest.jpg")
                    with open(path, "wb") as f:
                        f.write(raw_bytes)
                    _call_frame_path = path
                    _call_frame_at = time.time()
                except Exception:
                    pass
                continue

            elif msg_type == "call_audio":
                last_user_time = asyncio.get_running_loop().time()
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
                try:
                    await ws.send(json.dumps({"type": "call_status", "status": "thinking"}))
                except Exception:
                    pass
                frame = _call_frame_path
                if not frame or not os.path.isfile(frame) or time.time() - _call_frame_at > 30:
                    frame = None
                try:
                    reply = await call_dafeiyu(
                        "（视频通话中，爸爸正对着手机镜头说话，画面里是他此刻的样子）",
                        image_path=frame, audio_path=path, force_voice=True,
                    )
                except Exception as exc:
                    print("[call] 出错:", exc)
                    try:
                        await ws.send(json.dumps({"type": "call_status", "status": "live"}))
                        await ws.send(json.dumps({"type": "message", "from": "dafeiyu", "text": "通话这边卡了一下，你再按住说一次嘛"}, ensure_ascii=False))
                    except Exception:
                        pass
                    continue
                try:
                    await ws.send(json.dumps({"type": "call_reply", "text": reply}, ensure_ascii=False))
                except Exception:
                    pass
                audio_path = _last_audio_path
                if audio_path and os.path.isfile(audio_path):
                    try:
                        with open(audio_path, "rb") as f:
                            b64 = base64.b64encode(f.read()).decode()
                        await ws.send(json.dumps({"type": "call_tts", "data": b64, "id": "srv-" + uuid.uuid4().hex}, ensure_ascii=False))
                    except Exception:
                        pass
                else:
                    try:
                        await ws.send(json.dumps({"type": "call_status", "status": "live"}))
                    except Exception:
                        pass

            elif msg_type == "file":
                last_user_time = asyncio.get_running_loop().time()
                data_url = data.get("data", "")
                if "," in data_url:
                    data_url = data_url.split(",", 1)[1]
                try:
                    raw_bytes = base64.b64decode(data_url)
                except Exception:
                    continue
                if len(raw_bytes) > 30 * 1024 * 1024:
                    await ws.send(json.dumps({"type": "message", "from": "dafeiyu", "text": "文件太大了，限 30MB。"}))
                    continue
                name = data.get("name") or f"{uuid.uuid4().hex}.bin"
                safe_name = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]", "_", name)
                fname = f"{uuid.uuid4().hex}_{safe_name}"
                path = os.path.join(UPLOAD_DIR, fname)
                with open(path, "wb") as f:
                    f.write(raw_bytes)
                mime = data.get("mimeType") or "application/octet-stream"

                await ws.send(json.dumps({
                    "type": "file",
                    "from": "me",
                    "id": data.get("id") or str(uuid.uuid4()),
                    "name": name,
                    "mimeType": mime,
                    "dataUrl": "data:" + mime + ";base64," + data_url,
                }, ensure_ascii=False))

                file_text = f"（爸爸发来一个文件：{name}，类型 {mime}，已保存到本地）"
                try:
                    await ws.send(json.dumps({"type": "typing", "from": "dafeiyu"}, ensure_ascii=False))
                except Exception:
                    pass
                reply = await call_dafeiyu(quote_prefix(data) + file_text)
                await broadcast_segmented(reply)
                await broadcast_reply_audio()

            elif msg_type == "set_pause":
                proactive_paused = bool(data.get("paused"))
                print("[pause] proactive_paused =", proactive_paused)
                continue

            elif msg_type == "phone_result":
                rid = data.get("id")
                fut = pending_phone.get(rid)
                if fut and not fut.done():
                    fut.set_result({
                        "ok": bool(data.get("ok")),
                        "data": data.get("data"),
                        "error": data.get("error"),
                    })
                continue

    except websockets.ConnectionClosed:
        pass
    except Exception as exc:
        print("[client] 处理消息出错:", exc)
        try:
            await ws.send(json.dumps({"type": "message", "from": "dafeiyu", "text": "刚才那条我这边卡了一下没接住，你再发一遍嘛"}, ensure_ascii=False))
        except Exception:
            pass
    finally:
        clients.discard(ws)
        native_clients.discard(ws)
        client_last_seen.pop(ws, None)


async def phone_action(action: str, args: dict | None = None, timeout: float = 20.0) -> dict:
    """把手机控制指令发给在线的鲸喜 App，等它回 phone_result。"""
    native = [c for c in list(clients) if c in native_clients]
    targets = native or [c for c in list(clients)]
    if not targets:
        return {"ok": False, "error": "手机端鲸喜不在线（App 要开着并连上）"}
    rid = uuid.uuid4().hex[:12]
    fut = asyncio.get_running_loop().create_future()
    pending_phone[rid] = fut
    payload = {"type": "phone_action", "id": rid, "action": action, "args": args or {}}
    sent = False
    for c in targets:
        try:
            await c.send(json.dumps(payload, ensure_ascii=False))
            sent = True
        except Exception:
            clients.discard(c)
    if not sent:
        pending_phone.pop(rid, None)
        return {"ok": False, "error": "发送到手机失败"}
    try:
        res = await asyncio.wait_for(fut, timeout=timeout)
        return res
    except asyncio.TimeoutError:
        return {"ok": False, "error": f"手机 {timeout:.0f} 秒内没回（App 可能切走了，或无障碍没开）"}
    finally:
        pending_phone.pop(rid, None)


async def _phone_http(reader, writer):
    """本机 HTTP 小通道：127.0.0.1:9001/status 和 /action，给游游的电脑端脚本用。"""
    try:
        line = await asyncio.wait_for(reader.readline(), timeout=10)
        if not line:
            return
        parts = line.decode("utf-8", "ignore").split()
        if len(parts) < 2:
            return
        method, path = parts[0].upper(), parts[1].split("?")[0]
        headers = {}
        while True:
            h = await asyncio.wait_for(reader.readline(), timeout=10)
            if h in (b"\r\n", b"\n", b""):
                break
            k, _, v = h.decode("utf-8", "ignore").partition(":")
            headers[k.strip().lower()] = v.strip()
        try:
            length = int(headers.get("content-length") or 0)
        except ValueError:
            length = 0
        body = await asyncio.wait_for(reader.readexactly(length), timeout=10) if length > 0 else b""

        if path == "/status":
            result = {"ok": True, "phone_online": bool(clients), "clients": len(clients),
                      "native": len(native_clients), "paused": proactive_paused}
        elif path == "/send_image" and method == "POST":
            try:
                req = json.loads(body.decode("utf-8") or "{}")
            except Exception:
                req = {}
            img_path = str(req.get("path") or "").strip()
            caption = str(req.get("text") or "").strip()
            if not img_path or not os.path.isfile(img_path):
                result = {"ok": False, "error": "找不到图片"}
            elif not clients:
                result = {"ok": False, "error": "手机没连上"}
            else:
                sent = 0
                recorded = False
                mid = "srv-" + uuid.uuid4().hex
                for c in list(clients):
                    try:
                        payload = await _send_image_file(c, img_path, caption, proactive=True, msg_id=mid)
                        sent += 1
                        if payload and not recorded:
                            record_history(payload)
                            recorded = True
                    except Exception:
                        clients.discard(c)
                result = {"ok": sent > 0, "sent": sent}
        elif path in ("/alarm", "/reminder") and method == "POST":
            try:
                req = json.loads(body.decode("utf-8") or "{}")
            except Exception:
                req = {}
            text = str(req.get("text") or "").strip()
            try:
                at = int(req.get("at") or 0)
            except Exception:
                at = 0
            if 0 < at < 1000000000000:
                at *= 1000
            title = str(req.get("title") or "游游的闹钟").strip()
            if not text or not at:
                result = {"ok": False, "error": "需要 at(毫秒时间戳) 和 text"}
            elif not clients:
                result = {"ok": False, "error": "手机没连上"}
            else:
                sent = 0
                for c in list(clients):
                    try:
                        await c.send(json.dumps(
                            {"type": "reminder", "at": at, "text": text, "title": title},
                            ensure_ascii=False,
                        ))
                        sent += 1
                    except Exception:
                        clients.discard(c)
                result = {"ok": sent > 0, "sent": sent}
        elif path == "/action" and method == "POST":
            try:
                req = json.loads(body.decode("utf-8") or "{}")
            except Exception:
                req = {}
            action = str(req.get("action") or "").strip()
            args = req.get("args") if isinstance(req.get("args"), dict) else {}
            if not action:
                result = {"ok": False, "error": "缺少 action"}
            else:
                result = await phone_action(action, args)
        else:
            result = {"ok": False, "error": "not found"}

        data = json.dumps(result, ensure_ascii=False).encode("utf-8")
        head = (
            "HTTP/1.1 200 OK\r\n"
            "Content-Type: application/json; charset=utf-8\r\n"
            f"Content-Length: {len(data)}\r\n"
            "Connection: close\r\n\r\n"
        ).encode("utf-8")
        writer.write(head + data)
        await writer.drain()
    except Exception as exc:
        try:
            data = json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False).encode("utf-8")
            writer.write(
                b"HTTP/1.1 500 Internal Server Error\r\nContent-Type: application/json\r\n"
                + f"Content-Length: {len(data)}\r\nConnection: close\r\n\r\n".encode()
                + data
            )
            await writer.drain()
        except Exception:
            pass
    finally:
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def proactive_sender():
    global last_user_time
    while True:
        await asyncio.sleep(60)
        if not clients or proactive_paused:
            continue
        now = asyncio.get_running_loop().time()
        if now - last_user_time > 10 ** 9:
            proactive_text = "在干嘛呢？好久没说话了。"
            for ws in list(clients):
                try:
                    await send_segmented(ws, proactive_text, proactive=True)
                except Exception:
                    clients.discard(ws)
            last_user_time = now


WATCH_STATE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "watch_state.json")


def _load_watch_handled():
    try:
        with open(WATCH_STATE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return set(str(x) for x in (data.get("handled") or []))
    except Exception:
        return None


def _save_watch_handled(handled):
    try:
        tmp = WATCH_STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"handled": list(handled)[-200:]}, f, ensure_ascii=False)
        os.replace(tmp, WATCH_STATE_FILE)
    except Exception:
        pass


async def session_watcher():
    global last_user_time
    while True:
        try:
            async with httpx.AsyncClient() as client:
                base_url = await resolve_dsh_base_url(client)
                cookie = mint_dsh_cookie(base_url)
                sid = await resolve_dsh_session_id(client, base_url, cookie)
            ws_url = base_url.replace("http://", "ws://", 1).replace("https://", "wss://", 1) + "/api/remote.mux"
            async with websockets.connect(ws_url, additional_headers={"Cookie": cookie},
                                          max_size=16 * 1024 * 1024, open_timeout=15,
                                          ping_interval=20, ping_timeout=20) as ws:
                stream_id = str(uuid.uuid4())
                await ws.send(json.dumps({
                    "type": "open", "streamId": stream_id, "endpoint": "session/follow",
                    "payload": {"args": {"request": {
                        "address": {"kind": "session", "sessionId": sid},
                        "maxMessages": 40,
                    }}},
                }))
                handled = _load_watch_handled()
                first_run = handled is None
                if handled is None:
                    handled = set()

                async def emit_watched(text):
                    global last_user_time
                    text, want_voice = extract_voice_tag(text or "")
                    if not text or text == "[SILENT]" or not clients or proactive_paused:
                        return
                    last_user_time = asyncio.get_running_loop().time()
                    print("[watch] 主动消息:", text[:60])
                    await broadcast_segmented(text, proactive=True)
                    if not want_voice:
                        return
                    audio = await synthesize_breeze(text)
                    if audio and os.path.exists(audio):
                        with open(audio, "rb") as f:
                            b64 = base64.b64encode(f.read()).decode()
                        audio_payload = {"type": "audio", "data": b64, "proactive": True,
                                         "id": "srv-" + uuid.uuid4().hex}
                        record_history(audio_payload)
                        for c in list(clients):
                            try:
                                await c.send(json.dumps(audio_payload, ensure_ascii=False))
                            except Exception:
                                clients.discard(c)

                turn = None
                parts: list[str] = []
                async for raw in ws:
                    msg = json.loads(raw)
                    if msg.get("type") == "error":
                        raise RuntimeError(f"remote.mux error: {msg.get('error')}")
                    if msg.get("type") != "item" or msg.get("streamId") != stream_id:
                        continue
                    value = msg.get("value") or {}
                    if value.get("type") == "snapshot":
                        done = []
                        cur_turn = None
                        cur_parts: list[str] = []
                        for rec in value.get("records") or []:
                            if rec.get("type") != "event":
                                continue
                            ev = rec.get("event") or {}
                            kind = ev.get("type")
                            data = ev.get("data") or {}
                            if kind == "turn/start":
                                cur_turn = data.get("turn")
                                cur_parts = []
                            elif kind == "assistant/message":
                                if cur_turn is None:
                                    cur_turn = data.get("turn")
                                for block in (data.get("message") or {}).get("content") or []:
                                    if block.get("type") == "text":
                                        cur_parts.append(block.get("text", ""))
                            elif kind == "turn/end" and data.get("turn") == cur_turn:
                                done.append((cur_turn, "".join(cur_parts).strip()))
                                cur_parts = []
                        changed = False
                        for tn, txt in done:
                            key = str(tn)
                            if key in handled:
                                continue
                            handled.add(key)
                            changed = True
                            if first_run:
                                continue
                            if txt:
                                await emit_watched(txt)
                        if first_run:
                            first_run = False
                            changed = True
                        if changed:
                            _save_watch_handled(handled)
                        continue
                    if value.get("type") != "event":
                        continue
                    ev = value.get("event") or {}
                    kind = ev.get("type")
                    data = ev.get("data") or {}
                    if kind == "turn/start":
                        turn = data.get("turn")
                        parts = []
                    elif kind == "assistant/message":
                        if turn is None:
                            turn = data.get("turn")
                        for block in (data.get("message") or {}).get("content") or []:
                            if block.get("type") == "text":
                                parts.append(block.get("text", ""))
                    elif kind == "turn/end" and data.get("turn") == turn:
                        text = "".join(parts).strip()
                        parts = []
                        key = str(turn)
                        if key in handled:
                            continue
                        handled.add(key)
                        _save_watch_handled(handled)
                        if _active_requests > 0:
                            continue
                        await emit_watched(text)
        except Exception as exc:
            print("[watch] 重连:", exc)
        await asyncio.sleep(3)


async def ws_heartbeat():
    # 只对常驻服务(native)做应用层心跳；网页/WebView 的连接交给 WebSocket 协议层 ping/pong，
    # 避免 App 切后台被系统冻结 JS 时被误判离线踢掉。
    while True:
        await asyncio.sleep(15)
        now = time.time()
        for ws in list(native_clients):
            if now - client_last_seen.get(ws, now) > 120.0:
                clients.discard(ws)
                native_clients.discard(ws)
                client_last_seen.pop(ws, None)
                try:
                    await ws.close()
                except Exception:
                    pass
                continue
            try:
                await ws.send(json.dumps({"type": "ping"}))
            except Exception:
                clients.discard(ws)
                native_clients.discard(ws)
                client_last_seen.pop(ws, None)


async def main():
    global last_user_time
    last_user_time = asyncio.get_running_loop().time()
    print(f"[bridge] listening ws://0.0.0.0:{WS_PORT}")
    phone_http = await asyncio.start_server(_phone_http, "127.0.0.1", PHONE_CTL_PORT)
    print(f"[bridge] phone control http://127.0.0.1:{PHONE_CTL_PORT}")
    async with websockets.serve(handle_client, "0.0.0.0", WS_PORT, ping_interval=None, max_size=64 * 1024 * 1024, process_request=_qr_http_request):
        asyncio.create_task(proactive_sender())
        asyncio.create_task(session_watcher())
        asyncio.create_task(ws_heartbeat())
        await asyncio.Future()


async def _qr_http_request(connection, request):
    """Serve /qr.png over the same port as the websocket (used to move a payment QR to the phone gallery)."""
    try:
        path = getattr(request, "path", "")
        clean = path.split("?", 1)[0]
        if clean == "/qr.png":
            qr_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), "qr.png")
            if os.path.isfile(qr_file):
                with open(qr_file, "rb") as f:
                    data = f.read()
                return Response(200, "OK", Headers([("Content-Type", "image/png"), ("Content-Length", str(len(data))), ("Cache-Control", "no-store")]), data)
        if clean in ("/qr.html", "/download-qr.html"):
            page = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>二维码</title></head>
<body style="background:#111;color:#fff;text-align:center;font-family:sans-serif;padding:24px">
<img src="/qr.png" style="width:80vw;max-width:640px;background:#fff;padding:12px;border-radius:12px">
<div style="margin-top:24px"><a href="/qr.png" download="yuyou_qr.png" style="display:inline-block;padding:16px 40px;background:#2f7cf6;color:#fff;font-size:24px;border-radius:12px;text-decoration:none">下载图片</a></div>
</body></html>""".encode("utf-8")
            return Response(200, "OK", Headers([("Content-Type", "text/html; charset=utf-8"), ("Content-Length", str(len(page))), ("Cache-Control", "no-store")]), page)
    except Exception:
        pass
    return None


if __name__ == "__main__":
    asyncio.run(main())
