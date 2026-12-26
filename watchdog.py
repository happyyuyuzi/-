# watchdog.py — 盯住手机聊天要用的两个常驻程序：bridge_server.py（本地 9000）和 frpc（公网转发）
import os
import socket
import subprocess
import sys
import time

BASE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable
FRP_DIR = os.path.join(BASE, "frp", "frp_0.61.0_windows_amd64")
FRPC = os.path.join(FRP_DIR, "frpc.exe")
FRPC_CONF = os.path.join(FRP_DIR, "frpc.toml")
LOG = os.path.join(BASE, "watchdog.log")
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008


def log(msg):
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(f"[{ts}] {msg}\n")
    except Exception:
        pass


def port_open(port=9000):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2):
            return True
    except OSError:
        return False


def frpc_running():
    try:
        out = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq frpc.exe"],
            capture_output=True, text=True, timeout=10, creationflags=CREATE_NO_WINDOW,
        ).stdout
        return "frpc.exe" in out
    except Exception:
        return False


def start_bridge():
    log("bridge_server down -> starting")
    out = open(os.path.join(BASE, "bridge_server.log"), "ab")
    err = open(os.path.join(BASE, "bridge_server.err.log"), "ab")
    subprocess.Popen(
        [PY, "bridge_server.py"], cwd=BASE, stdout=out, stderr=err,
        stdin=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS, close_fds=True,
    )


def start_frpc():
    log("frpc down -> starting")
    out = open(os.path.join(FRP_DIR, "frpc.out.log"), "ab")
    err = open(os.path.join(FRP_DIR, "frpc.err.log"), "ab")
    subprocess.Popen(
        [FRPC, "-c", FRPC_CONF], cwd=FRP_DIR, stdout=out, stderr=err,
        stdin=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS, close_fds=True,
    )


if __name__ == "__main__":
    log("watchdog started")
    while True:
        try:
            if not port_open(9000):
                start_bridge()
            if not frpc_running():
                start_frpc()
        except Exception as exc:
            log(f"watchdog error: {exc}")
        time.sleep(15)
