import asyncio, json, uuid, sys
sys.path.insert(0, r"D:\yu.project\yu.大肥鱼聊天")
import bridge_server as bs
import websockets, httpx

async def main():
    async with httpx.AsyncClient() as client:
        base = await bs.resolve_dsh_base_url(client)
        cookie = bs.mint_dsh_cookie(base)
        sid = await bs.resolve_dsh_session_id(client, base, cookie)
    ws_url = base.replace("http://","ws://",1)+"/api/remote.mux"
    async with websockets.connect(ws_url, additional_headers={"Cookie":cookie}, max_size=16*1024*1024, open_timeout=15) as ws:
        stream_id = str(uuid.uuid4())
        await ws.send(json.dumps({"type":"open","streamId":stream_id,"endpoint":"session/follow","payload":{"args":{"request":{"address":{"kind":"session","sessionId":sid},"maxMessages":40}}}}))
        raw = await asyncio.wait_for(ws.recv(), timeout=10)
        msg = json.loads(raw); v = msg.get("value") or {}
        recs = v.get("records") or []
        print("snapshot records", len(recs))
        from collections import Counter
        c = Counter((r.get("event") or {}).get("type") for r in recs)
        print(dict(c))
        for r in recs:
            ev = r.get("event") or {}
            if ev.get("type") in ("assistant/message","turn/end","turn/start"):
                d = ev.get("data") or {}
                if ev.get("type") == "assistant/message":
                    m = d.get("message") or {}
                    txt = "".join(b.get("text","") for b in (m.get("content") or []) if b.get("type")=="text")
                    print(ev["type"], "turn", d.get("turn"), "text", txt[:60])
                else:
                    print(ev["type"], "data keys", list(d.keys())[:8], "turn", d.get("turn"))
asyncio.run(main())
