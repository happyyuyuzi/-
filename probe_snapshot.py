import asyncio, json, uuid, sys, os
sys.path.insert(0, r"D:\yu.project\yu.大肥鱼聊天")
import bridge_server as bs
import websockets, httpx

async def main():
    async with httpx.AsyncClient() as client:
        base = await bs.resolve_dsh_base_url(client)
        cookie = bs.mint_dsh_cookie(base)
        sid = await bs.resolve_dsh_session_id(client, base, cookie)
    print("base", base, "sid", sid)
    ws_url = base.replace("http://","ws://",1)+"/api/remote.mux"
    async with websockets.connect(ws_url, additional_headers={"Cookie":cookie}, max_size=16*1024*1024, open_timeout=15) as ws:
        stream_id = str(uuid.uuid4())
        await ws.send(json.dumps({"type":"open","streamId":stream_id,"endpoint":"session/follow","payload":{"args":{"request":{"address":{"kind":"session","sessionId":sid},"maxMessages":10}}}}))
        try:
            for _ in range(4):
                raw = await asyncio.wait_for(ws.recv(), timeout=8)
                msg = json.loads(raw)
                v = msg.get("value") or {}
                print("MSG", msg.get("type"), "value.type", v.get("type"), "keys", list(v.keys())[:10])
                if v.get("type") == "snapshot":
                    recs = v.get("records") or v.get("messages") or v.get("items") or []
                    print("records n", len(recs))
                    if recs:
                        r = recs[-1]
                        print("last rec keys", list(r.keys())[:10], "type", r.get("type"))
                        ev = r.get("event") or r
                        print("event type", ev.get("type"))
                        print("event data keys", list((ev.get("data") or {}).keys())[:10])
                    break
        except asyncio.TimeoutError:
            print("timeout waiting snapshot")

asyncio.run(main())
