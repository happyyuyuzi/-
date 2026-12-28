# phone_ctl.py
# 游游在电脑端控制鲸喜 App 的手机操控通道（本机 127.0.0.1:9001）
# 用法:
#   python phone_ctl.py status
#   python phone_ctl.py screen
#   python phone_ctl.py tap x=540 y=1200
#   python phone_ctl.py swipe x1=500 y1=1500 x2=500 y2=500 duration=300
#   python phone_ctl.py click_text text=推荐
#   python phone_ctl.py input text=你好
#   python phone_ctl.py launch app=bilibili        (bilibili / douyin / wechat / qq)
#   python phone_ctl.py open_url url=https://www.bilibili.com
#   python phone_ctl.py back | home | recents
#   python phone_ctl.py screenshot out=phone_screenshot.jpg
import json
import sys
import time
import datetime
import urllib.request

BASE = "http://127.0.0.1:9001"

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


def _parse_val(v: str):
    if v in ("true", "false"):
        return v == "true"
    try:
        return json.loads(v)
    except Exception:
        return v


def main():
    argv = sys.argv[1:]
    if not argv:
        print("用法: python phone_ctl.py status | screen | tap x=.. y=.. | swipe x1=.. y1=.. x2=.. y2=.. | click_text text=.. | input text=.. | launch app=bilibili | open_url url=.. | back | home | recents")
        return
    action = argv[0]
    if action == "status":
        with urllib.request.urlopen(BASE + "/status", timeout=10) as r:
            print(r.read().decode("utf-8"))
        return
    if action == "alarm":
        params = {}
        for a in argv[1:]:
            if "=" in a:
                k, v = a.split("=", 1)
                params[k.strip()] = v
        text = params.get("text", "起床啦爸爸")
        if "at" in params:
            at = int(float(params["at"]))
        elif "in" in params:
            at = int((time.time() + float(params["in"])) * 1000)
        elif "time" in params:
            hh, mm = [int(x) for x in params["time"].split(":")[:2]]
            now = datetime.datetime.now()
            when = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if when <= now:
                when += datetime.timedelta(days=1)
            at = int(when.timestamp() * 1000)
        else:
            at = int((time.time() + 60) * 1000)
        if at < 1000000000000:
            at *= 1000
        body = json.dumps(
            {"at": at, "text": text, "title": params.get("title", "游游的闹钟")},
            ensure_ascii=False,
        ).encode("utf-8")
        req = urllib.request.Request(
            BASE + "/alarm", data=body, headers={"Content-Type": "application/json"}, method="POST"
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                print(r.read().decode("utf-8"))
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return
    if action == "screenshot":
        out = "phone_screenshot.jpg"
        for a in argv[1:]:
            if a.startswith("out="):
                out = a.split("=", 1)[1]
        body = json.dumps({"action": "screenshot", "args": {}}).encode("utf-8")
        req = urllib.request.Request(
            BASE + "/action", data=body,
            headers={"Content-Type": "application/json"}, method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                resp = json.loads(r.read().decode("utf-8"))
            data = resp.get("data")
            if isinstance(data, str):
                data = json.loads(data)
            if isinstance(data, dict) and data.get("ok") and data.get("jpg"):
                import base64, os
                with open(out, "wb") as f:
                    f.write(base64.b64decode(data["jpg"]))
                print(json.dumps({"ok": True, "saved": os.path.abspath(out), "width": data.get("width"), "height": data.get("height")}, ensure_ascii=False))
            else:
                print(json.dumps({"ok": False, "data": data}, ensure_ascii=False))
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return
    params = {}
    for a in argv[1:]:
        if "=" in a:
            k, v = a.split("=", 1)
            params[k.strip()] = _parse_val(v)
    body = json.dumps({"action": action, "args": params}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        BASE + "/action",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            print(r.read().decode("utf-8"))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
