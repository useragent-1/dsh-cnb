"""Runs inside the dedicated Octop container. Only DSH can claim NPC requests."""
import base64
import re
import urllib.parse
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import time
import urllib.request
import urllib.error
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread

ROOT = Path(os.environ["HOME"])
MODEL = "cnb-npc"
LOCAL = "http://127.0.0.1:8798/v1"
lock = Lock()
jobs = {}
turns = {}
cloud_models = os.environ.get("DSH_CLOUD_MODELS", "").split(",")
agent = None
phase = "starting"
last_contact = 0


def secret(name):
    path = ROOT / name
    if not path.exists():
        with path.open("x") as f:
            f.write("A7" + secrets.token_hex(22))
    return path.read_text().strip()


def setup():
    global phase
    if not (ROOT / ".octop/octop.db").exists():
        phase = "initializing"
        subprocess.run(["octop", "init", "--yes"], check=True, env={
            **os.environ, "OCTOP_ADMIN_USERNAME": "admin", "OCTOP_ADMIN_PASSWORD": secret(".admin")
        })
    from octop.cli.support.offline_ops import (
        create_provider_offline, open_cli_services, set_active_model_offline
    )
    with open_cli_services(None) as services:
        present = services.provider_repo.get_by_name(MODEL)
        if not services.user_repo.get_by_username("dsh"):
            from octop.infra.users.password import hash_password
            services.user_repo.create(username="dsh", password_hash=hash_password(secret(".dsh")), role="user")
        gateway = Path("/tmp/dsh-cloud-key")
        if gateway.is_file():
            models = [dict(id=model, name=model, enabled=True, input=["text"]) for model in cloud_models]
            entry = services.provider_repo.get_by_name("cnb-cloud")
            options = dict(kind="openai", base_url="http://market-cnb-ai:8794/v1",
                           api_key=gateway.read_text().strip(), models_json=json.dumps(models))
            if entry:
                services.provider_repo.update(entry.id, **options)
            else:
                services.provider_repo.create(name="cnb-cloud", **options)
    if not present:
        create_provider_offline(name=MODEL, display_name="CNB NPC · WorkBuddyCode",
                                kind="openai", base_url=LOCAL, api_key=local_key,
                                models=[dict(id=MODEL, name="CNB NPC", enabled=True, input=["text"])])
    set_active_model_offline(MODEL, MODEL)
    phase = "loading"


def api(path, data=None, token=""):
    request = urllib.request.Request("http://127.0.0.1:8088/api/" + path,
        json.dumps(data).encode() if data else None,
        {"Content-Type": "application/json", "Authorization": "Bearer " + token})
    with urllib.request.urlopen(request, timeout=20) as reply:
        return json.load(reply)


def login(user):
    return api("auth/login", {"username": user, "password": (ROOT / ("." + user)).read_text()})["access_token"]


def first_agent(user):
    token = login(user)
    agents = api("agents", token=token)
    row = agents[0] if agents else api("agents/from-expert/default", {
        "name": "DSH 助理", "default_model": MODEL + "/" + MODEL}, token)
    return row["agent_id"]


class DesktopViewport:
    """Temporary RandR modes on a single TigerVNC output. Never restart Xvnc."""
    def __init__(self, display):
        self.display = display
        self.original = None
        self.mode = None
        self.lock = Lock()
        self.closed = False

    def randr(self, *args):
        return subprocess.run(["xrandr", "--display", self.display, *map(str, args)],
                              timeout=3, capture_output=True, text=True, check=True).stdout

    def current(self):
        outputs = re.findall(r"^(\S+) connected (?:primary )?(\d+x\d+)\+", self.randr("--query"), re.M)
        if len(outputs) == 1 and outputs[0][0] == "VNC-0":
            return outputs[0][1]

    def remove(self, name):
        for args in [("--delmode", "VNC-0", name), ("--rmmode", name)]:
            try:
                self.randr(*args)
            except (OSError, subprocess.SubprocessError):
                pass

    def fit(self, width, height):
        if (not re.fullmatch(r":[1-9]\d*(?:\.0)?", self.display or "") or
                type(width) is not int or type(height) is not int or
                not (320 <= width <= 1920 and 240 <= height <= 1920)):
            return
        with self.lock:
            if self.closed:
                return
            try:
                current = self.current()
                if not current or current == f"{width}x{height}":
                    return
                if not self.original:
                    self.original = current
                name = "dsh-" + secrets.token_hex(6)
                clock = round((width + 64) * (height + 24) * 60 / 1e6, 3)
                self.randr("--newmode", name, clock, width, width+16, width+32, width+64,
                           height, height+3, height+6, height+24)
                try:
                    self.randr("--addmode", "VNC-0", name)
                    self.randr("--output", "VNC-0", "--mode", name)
                except (OSError, subprocess.SubprocessError):
                    self.remove(name)
                    return
                if self.mode:
                    self.remove(self.mode)
                self.mode = name
            except (OSError, subprocess.SubprocessError):
                pass  # Keep streaming at the existing size on older desktops.

    def restore(self):
        with self.lock:
            self.closed = True
            if self.mode:
                try:
                    if re.search(r"^\s*" + self.mode + r"\s+.*\*", self.randr("--query"), re.M):
                        self.randr("--output", "VNC-0", "--mode", self.original)
                except (OSError, subprocess.SubprocessError):
                    pass
                self.remove(self.mode)


def install_desktop_viewport(stream):
    # Both hooks run only after Octop has authenticated the desktop WebSocket.
    import asyncio
    handle_input, stream_loop = stream._handle_input, stream._stream_loop
    active = {}

    async def display(ws, session, **kwargs):
        viewport = DesktopViewport(session.display)
        active[ws] = viewport
        try:
            await stream_loop(ws, session, **kwargs)
        finally:
            active.pop(ws, None)
            await asyncio.to_thread(viewport.restore)

    async def receive(ws, session, msg, **kwargs):
        if msg.get("type") != "dsh_viewport":
            return await handle_input(ws, session, msg, **kwargs)
        viewport = active.get(ws)
        if viewport and len(active) == 1:
            await asyncio.to_thread(viewport.fit, msg.get("width"), msg.get("height"))

    stream._handle_input = receive
    stream._stream_loop = display


def serve_octop():
    """Octop 1.0.3 reports ownership but does not itself pause browser_use."""
    import asyncio
    from collections import Counter
    from octop.cli.main import cli
    from octop.api.routers.browser import harness, stream
    from octop.infra.agents.middleware import browser_profile as profiles

    busy = Counter()
    original = profiles.BrowserProfileMiddleware

    def profile_for(request):
        name = request.tool_call.get("name") or ""
        if name != "browser_use" and "open-computer-use" not in name:
            return None
        uid = profiles.parse_octop_user_id((profiles.get_config().get("configurable") or {}).get("user"))
        return profiles.user_browser_profile(uid) if uid else None

    class ControlledBrowser(original):
        # Preserve Octop's built-in profile binding, tool permissions and
        # screenshot path checks. Do not replay or restart a paused turn.
        async def awrap_tool_call(self, request, handler):
            profile = profile_for(request)
            if not profile:
                return await super().awrap_tool_call(request, handler)
            while harness.control_owner_for(profile) == "user":
                await asyncio.sleep(0.25)
            busy[profile] += 1
            try:
                return await super().awrap_tool_call(request, handler)
            finally:
                busy[profile] -= 1

        def wrap_tool_call(self, request, handler):
            profile = profile_for(request)
            if not profile:
                return super().wrap_tool_call(request, handler)
            if harness.control_owner_for(profile) == "user":
                return profiles.ToolMessage(content="用户已接管浏览器，等待交还后再操作。",
                    tool_call_id=request.tool_call.get("id", ""), status="error")
            busy[profile] += 1
            try:
                return super().wrap_tool_call(request, handler)
            finally:
                busy[profile] -= 1

    snapshot = stream._send_session_snapshot

    async def report(send_json, profile, *, sess):
        async def emit(payload):
            if payload.get("type") == "session_update":
                payload["dsh_busy"] = busy[profile] > 0
                payload["dsh_headless"] = getattr(getattr(sess, "_internal", None), "_headless", None)
            await send_json(payload)
        await snapshot(emit, profile, sess=sess)

    from octop.api.routers.desktop import stream as desktop_stream
    install_desktop_viewport(desktop_stream)
    profiles.BrowserProfileMiddleware = ControlledBrowser
    stream._send_session_snapshot = report
    sys.exit(cli())


# One browser stream per workspace. Multiple windows share the latest frame.
# Never persist the browser URL, screenshot bytes or the Octop access token.
browser_lock = Lock()
browser = None


def jpeg_viewport(jpeg):
    # Chromium emits baseline JPEG. Read the frame header, not the whole image.
    header = base64.b64decode(jpeg[:8192])
    pos = 2
    while pos + 9 <= len(header) and header[pos] == 255:
        if header[pos + 1] in (192, 193, 194):
            return (int.from_bytes(header[pos+7:pos+9], "big"),
                    int.from_bytes(header[pos+5:pos+7], "big"))
        pos += 2 + int.from_bytes(header[pos+2:pos+4], "big")
    return None


# Run installs on loopback, independently of the DSH client's HTTP connection.
# Both installers may run apt/dpkg. Only one may modify the container at a time.
install_lock = Lock()
desktop_lock = Lock()
desktop_job = {}


class SetupFailure(Exception):
    pass


def install_component(component, job):
    name = "远程桌面" if component == "desktop" else "Chromium"
    job["line"] = "等待另一个组件安装完成"
    with install_lock:
        job["line"] = "正在准备" + name
        req = urllib.request.Request("http://127.0.0.1:8088/api/" + component + "/install",
            data=b"", headers={"Authorization": "Bearer " + login("admin"), "Accept-Language": "zh-CN"})
        deadline = time.monotonic() + 900
        cause = None
        with urllib.request.urlopen(req, timeout=900) as res:
            for line in res:
                if time.monotonic() > deadline:
                    raise TimeoutError()
                if not line.startswith(b"data:"):
                    continue
                event = json.loads(line[5:])
                # Never forward raw package-manager output, URLs or credentials.
                log = str(event.get("log", "")) + " " + str(event.get("error", ""))
                for pattern, stage in (
                    ("No space left|空间不足", "云环境磁盘空间不足"),
                    ("Could not resolve|Failed to fetch|apt-get update failed|无法解析", "云环境无法访问软件源"),
                    ("dpkg.*lock|Could not get lock", "云端软件包管理器被占用"),
                    ("timed out|timeout|超时", "云端下载或启动超时"),
                    ("apt|依赖|packages|dependencies", "正在安装系统依赖"),
                    ("Chromium|download|下载", "正在准备 Chromium"),
                    ("start|启动", "正在启动" + name),
                    ("install|安装", "正在安装" + name),
                ):
                    if re.search(pattern, log, re.I):
                        if stage.startswith("正在"):
                            job["line"] = stage
                        else:
                            cause = stage
                        break
                if event.get("done"):
                    if not event.get("success"):
                        detail = cause or ("上一步：" + job["line"] + "，请检查工作区日志")
                        raise SetupFailure(name + "安装失败 · " + detail)
                    job["line"] = "正在验证" + name
                    return
            raise SetupFailure(name + "安装连接中断，请检查云端状态")


def setup_error(error):
    if isinstance(error, SetupFailure):
        return str(error)
    if isinstance(error, urllib.error.HTTPError):
        return "Octop 返回 HTTP " + str(error.code) + ("，请检查账号权限" if error.code in (401, 403) else "")
    if isinstance(error, TimeoutError):
        return "云端安装或启动超时，请检查网络和可用资源"
    return "Octop 服务连接异常，请检查云端日志"


def start_desktop(job):
    try:
        install_component("desktop", job)
        status = api("desktop/status", token=login("admin"))
        if not status.get("ok") or status.get("setup_state") != "ready" or not status.get("display"):
            raise SetupFailure("桌面安装后未检测到可用显示器，请检查云端日志")
        job.update(line="远程桌面已就绪", failed=False)
    except Exception as error:
        job.update(line=setup_error(error), failed=True)
    finally:
        job["busy"] = False


def desktop_install(data):
    global desktop_job
    if phase != "ready" or data.get("action") not in ("status", "start"):
        return 400, {}
    with desktop_lock:
        if data["action"] == "start" and not desktop_job.get("busy"):
            desktop_job = dict(busy=True, line="正在准备远程桌面", started=time.monotonic())
            Thread(target=start_desktop, args=(desktop_job,), daemon=True).start()
        result = {k: desktop_job[k] for k in ("busy", "line", "failed") if k in desktop_job}
        if result.get("busy"):
            result["elapsed"] = int(time.monotonic() - desktop_job["started"])
        return 200, result


def watch_browser(view, install):
    try:
        from websockets.sync.client import connect
        if install:
            install_component("browser", view)
        token = login("dsh")
        passive = view["passive"]
        env = None if passive else api("browser/env-status", token=token)
        if env is not None and not env.get("browsers_ok"):
            if install:
                if env.get("needs_enable"):
                    raise SetupFailure("Chromium 已安装，但 Octop 未确认启用，请检查工作区写入权限")
                raise SetupFailure("安装后未检测到可用的 Chromium，请检查云端软件源和磁盘空间")
            with browser_lock:
                view["state"] = "disabled" if env.get("needs_enable") else "missing"
            return
        with browser_lock:
            view.update(state="starting", line="正在连接浏览器画面")
        url = "ws://127.0.0.1:8088/api/browser-stream/ws?token=" + token
        if passive:
            # Desktop ownership works even when Chromium isn't installed.
            url += "&listen_only=1"
        with connect(url, proxy=None, close_timeout=2, max_size=4 * 1024 * 1024, max_queue=2) as ws:
            # No URL: attach to browser_use's existing user profile without navigating.
            ws.send(json.dumps(dict(type="start", width=view["width"], height=view["height"])))
            with browser_lock:
                view.update(socket=ws, token=token)
            start = time.monotonic()
            while True:
                with browser_lock:
                    now = time.monotonic()
                    if now - view["seen"] > 15 or browser is not view:
                        return
                    if now - view.get("received", start) > 45:
                        raise TimeoutError()
                try:
                    msg = json.loads(ws.recv(timeout=1))
                except TimeoutError:
                    continue
                if msg.get("type") == "error":
                    raise ValueError()
                with browser_lock:
                    if msg.get("type") == "session_update":
                        owner = msg.get("control_owner")
                        if owner == "user" and msg.get("dsh_busy"):
                            owner = "yielding"
                        if not view.get("switching") and owner in ("user", "agent", "yielding") and "dsh_busy" in msg:
                            if owner != view.get("control"):
                                view.update(control=owner, lease=secrets.token_hex(12))
                            view["headless"] = msg.get("dsh_headless")
                            if passive:
                                view.update(state="live", received=time.monotonic())
                        view["host"] = (urllib.parse.urlsplit(msg.get("current_url") or "").hostname or "")[:160]
                    if msg.get("type") == "tabs":
                        view["tabs"] = [dict(id=t["id"], active=bool(t.get("active")),
                                             host=(urllib.parse.urlsplit(t.get("url") or "").hostname or "")[:160])
                                        for t in msg.get("tabs", [])[:24] if isinstance(t.get("id"), str)]
                    if msg.get("type") == "frame":
                        jpeg = msg["data"]
                        if not jpeg.startswith("/9j/") or len(jpeg) > 3000000:
                            raise ValueError()
                        view["received"] = time.monotonic()
                        actual = jpeg_viewport(jpeg)
                        if actual:
                            view["actual"] = actual
                        # A capture concurrent with Chromium's metrics override
                        # may restore the old viewport. Retry between captures.
                        if actual == (view["width"], view["height"]):
                            view["retries"] = 0
                        elif (actual and view.get("retries", 0) < 5 and
                              view["received"] >= view.get("nextResize", 0)):
                            ws.send(json.dumps(dict(type="resize", width=view["width"], height=view["height"])))
                            view.update(nextResize=view["received"] + 0.5, retries=view.get("retries", 0) + 1)
                        if view.get("frame") != jpeg:
                            view.update(frame=jpeg, seq=view["seq"] + 1, state="live")
    except Exception as error:
        with browser_lock:
            view.update(state="error", line=setup_error(error), installFailed=install)
    finally:
        with browser_lock:
            for key in ("frame", "socket", "token", "lease", "tabs", "host"):
                view.pop(key, None)
            if view["state"] in ("live", "starting", "installing"):
                view["state"] = "idle"


def browser_input(event):
    kind = event["type"]
    if kind in ("goback", "goforward", "reload", "tab_new"):
        return dict(type=kind)
    if kind == "navigate":
        url = event["url"]
        if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\s\\\x00-\x1f]", url):
            raise ValueError()
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme in ("http", "https") and parsed.hostname and parsed.username is None:
            return dict(type=kind, url=url)
    if kind in ("click", "scroll"):
        x, y = event["x"], event["y"]
        if type(x) is int and type(y) is int and 0 <= x < 1280 and 0 <= y < 800:
            if kind == "click":
                return dict(type=kind, x=x, y=y)
            dy = event["deltaY"]
            if type(dy) is int and 0 < abs(dy) <= 1600:
                return dict(type=kind, x=x, y=y, deltaY=dy)
    if kind == "type" and isinstance(event["text"], str) and 0 < len(event["text"]) <= 4096:
        return dict(type=kind, text=event["text"])
    if kind == "keydown" and event["key"] in ("Enter", "Backspace", "Delete", "Escape", "Tab", "Home", "End",
                                               "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "a"):
        return dict(type=kind, key=event["key"], ctrlKey=event["key"] == "a")
    if kind == "tab_switch" and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", event["tab_id"]):
        return dict(type=kind, tab_id=event["tab_id"])
    raise ValueError()


def control_browser(data):
    action = data["action"]
    with browser_lock:
        view = browser
        if (not view or view["state"] != "live" or not view.get("lease") or
                data.get("lease") != view["lease"] or view.get("switching")):
            return 412, {}
        if action == "desktopCheck":
            return (200, {"accepted": True}) if view.get("control") == "user" else (412, {})
        if action == "input":
            if view.get("control") != "user" or view.get("passive"):
                return 412, {}
            event = browser_input(data["event"])
            if event["type"] in ("click", "scroll"):
                width, height = view.get("actual", (1280, 800))
                event["x"] = event["x"] * width // 1280
                event["y"] = event["y"] * height // 800
            if event["type"] == "tab_switch" and not any(t["id"] == event["tab_id"] for t in view.get("tabs", [])):
                return 412, {}
            try:
                view["socket"].send(json.dumps(event))
            except Exception:
                return 503, {}
            return 200, {"accepted": True}
        view["switching"] = True
        token = view["token"]
    try:
        target = "user" if action == "take" else "agent"
        result = api("browser/sessions/auto/handoff", {"target": target}, token)
        if result.get("ok") and result["session"]["control_owner"] == target:
            return 200, {"accepted": True}
    except (OSError, ValueError, KeyError):
        pass
    finally:
        with browser_lock:
            view["switching"] = False
            view["lease"] = secrets.token_hex(12)
            # Require fresh confirmation via the stream before accepting input.
            view.pop("control", None)
    return 503, {}


def browser_action(data):
    global browser
    action = data.get("action")
    if action in ("take", "release", "input", "desktopCheck") and phase == "ready":
        return control_browser(data)
    if action not in ("watch", "retry", "enable", "observe") or phase != "ready":
        return 400, {}
    with browser_lock:
        now = time.monotonic()
        state = browser and browser["state"]
        install = action == "enable" and (not browser or browser["passive"] or
                                          state in ("idle", "disabled", "missing", "error"))
        passive = action == "observe"
        width, height = data.get("width", 1280), data.get("height", 800)
        if type(width) is not int or type(height) is not int or not (320 <= width <= 1600 and 240 <= height <= 1600):
            return 400, {}
        switch = browser and ((browser["passive"] and not passive) or
                              (passive and (state in ("missing", "disabled") or
                               (not browser["passive"] and now - browser["watching"] > 15 and state != "installing"))))
        if install or not state or switch or state == "idle" or (state in ("missing", "disabled", "error") and
                                           (action == "retry" or now - browser["seen"] > 15)):
            browser = dict(state="installing" if install else "starting", seen=now, seq=secrets.randbits(42),
                           passive=passive, width=width, height=height, watching=now, started=now)
            Thread(target=watch_browser, args=(browser, install), daemon=True).start()
        browser["seen"] = now
        if passive:
            return 200, {k: browser[k] for k in ("state", "seq", "lease", "control") if k in browser}
        browser["watching"] = now
        if "width" in data and (width, height) != (browser["width"], browser["height"]):
            browser.update(width=width, height=height, retries=0, nextResize=0)
        result = {k: browser[k] for k in ("state", "seq", "host", "lease", "control", "headless", "tabs") if k in browser}
        if browser["state"] in ("installing", "error", "starting"):
            result.update(line=browser.get("line"), installFailed=browser.get("installFailed", False),
                          elapsed=int(now - browser["started"]))
        if browser["state"] == "live" and browser["seq"] != data.get("seq"):
            result["frame"] = browser["frame"]
        return 200, result


def returned_image(event, token):
    # Octop's dashboard sends attachment frames with a workspace URL or
    # inline data. Resolve only this agent's output paths, never fetch URLs.
    raw = event.get("path")
    if not raw:
        url = urllib.parse.urlsplit(event.get("preview_url") or event.get("url") or "")
        prefix = "/api/agents/" + agent + "/"
        if not url.scheme and not url.netloc and url.path in (prefix + "media/preview", prefix + "workspace/download"):
            query = urllib.parse.parse_qs(url.query)
            raw = (query.get("source") or query.get("path") or [""])[0]
    if isinstance(raw, str) and len(raw) <= 2048:
        if raw.startswith(("/", "file:///")) and "/outbound/" in raw:
            raw = "outbound/" + raw.rsplit("/outbound/", 1)[1]
        if (raw.startswith("outbound/") and len(raw) <= 512 and
                all(p and not p.startswith(".") for p in raw.split("/")) and
                not re.search(r"[\\:\x00-\x1f\x7f]", raw) and re.search(r"\.(png|jpe?g|webp|gif)$", raw, re.I)):
            return raw
    encoded = event.get("data")
    if not isinstance(encoded, str) or not 0 < len(encoded) <= 11184812:
        return
    blob = base64.b64decode(encoded, validate=True)
    if len(blob) > 8388608:
        return
    ext = next((ext for magic, ext in [(b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpg"),
                                       (b"GIF87a", "gif"), (b"GIF89a", "gif")] if blob.startswith(magic)), None)
    if blob.startswith(b"RIFF") and blob[8:12] == b"WEBP":
        ext = "webp"
    if not ext:
        return
    import httpx
    name = uuid.uuid4().hex + "." + ext
    path = "outbound/" + name
    httpx.post("http://127.0.0.1:8088/api/agents/" + agent + "/workspace/upload",
               params={"path": path, "from_workspace": "true"}, files={"file": (name, blob)},
               headers={"Authorization": "Bearer " + token}, trust_env=False, timeout=15).raise_for_status()
    return path


def run_turn(turn, data):
    from websockets.exceptions import ConnectionClosed
    from websockets.sync.client import connect
    try:
        token = login("dsh")
        path = "ws://127.0.0.1:8088/api/agents/" + agent + "/chat/ws?token=" + token
        # Tool frames can include base64-encoded browser screenshots. Keep a
        # finite limit above the 8 MiB workspace file cap, and bound the queue.
        with connect(path, proxy=None, close_timeout=2, max_size=16 * 1024 * 1024,
                     max_queue=4, ping_interval=20, ping_timeout=75) as ws:
            frame = dict(type="user_turn", text=data["text"], session_key="dsh-" + data["thread"],
                         messages=[{"role": "user", "content": data["text"]}],
                         default_model=data["model"])
            if data.get("remote"):
                frame["thread_id"] = data["remote"]
            if turn["status"] == "canceled":
                return
            ws.send(json.dumps(frame))
            end = time.monotonic() + 1500
            shots = set()
            last_shot = None
            while time.monotonic() < end:
                if turn["status"] == "canceled":
                    if turn.get("remote"):
                        ws.send(json.dumps(dict(type="cancel", thread_id=turn["remote"])))
                    return
                try:
                    event = json.loads(ws.recv(timeout=2))
                except TimeoutError:
                    continue
                kind = event.get("type", "")
                if event.get("thread_id"):
                    if data.get("remote") and event["thread_id"] != data["remote"]:
                        continue
                    turn["remote"] = event["thread_id"]
                if kind == "token":
                    turn["reply"] = (turn["reply"] + (event.get("text") or event.get("content") or ""))[-64000:]
                elif kind == "state_update" and event.get("node") == "model":
                    # Non-streaming providers (including NPC) can omit tool_call_chunk.
                    for message in (event.get("data") or {}).get("messages", []):
                        for call in message.get("tool_calls") or []:
                            if call.get("name") == "browser_use":
                                turn.update(browser=True, stage="browser_use")
                                if (data.get("screenshot") and call.get("id") and
                                        (call.get("args") or {}).get("action") in ("snapshot", "screenshot")):
                                    shots.add(call["id"])
                elif kind == "tool_result" and shots:
                    for result in event.get("messages") or []:
                        blocks = result.get("content")
                        if (result.get("tool_call_id") not in shots or result.get("name") != "browser_use"
                                or result.get("status") == "error" or not isinstance(blocks, list)):
                            continue
                        for block in blocks:
                            if isinstance(block, dict) and block.get("type") == "image":
                                path = returned_image({"path": block.get("path")}, token)
                                if path:
                                    last_shot = path
                elif kind == "attachment" and len(turn.get("images", [])) < 4:
                    try:
                        path = returned_image(event, token)
                        if path and path not in turn.get("images", []):
                            turn["images"] = [*turn.get("images", []), path]
                    except Exception:
                        turn["imageError"] = True
                elif kind in ("tool_start", "tool_call", "tool_end", "tool_call_chunk"):
                    turn["stage"] = str(event.get("name") or event.get("tool_name") or "调用工具")[:120]
                    if turn["stage"].split("/")[-1] == "browser_use":
                        turn["browser"] = True
                elif kind == "hitl_required" or (kind == "turn.ended" and event.get("hitl_paused")):
                    turn.update(status="failed", error="Octop 正在等待操作确认。未自动授权，请在 Octop 确认。")
                    return
                elif kind in ("turn.busy", "steer.rejected"):
                    turn.update(status="failed", error="Octop 会话正忙，请等待上一个任务结束或新建对话。")
                    return
                elif kind in ("error", "done", "turn.ended"):
                    if last_shot and not turn.get("images"):
                        turn["images"] = [last_shot]
                    if kind == "error" or event.get("status") in ("error", "failed", "canceled") or not (turn["reply"] or turn.get("images")):
                        turn["error"] = str(event.get("message") or "Octop 未返回正文")[:400]
                        turn["status"] = "failed"
                    else:
                        turn["status"] = "succeeded"
                    return
            raise TimeoutError()
    except ConnectionClosed as exc:
        if turn["status"] != "canceled":
            # Never expose the websocket URL, token or arbitrary server reason.
            codes = [part.code for part in (exc.sent, exc.rcvd) if part is not None]
            large = 1009 in codes
            turn.update(status="failed", errorCode="ws_size" if large else "ws_closed",
                        error="Octop 工具消息超过接收上限" if large else "Octop 对话连接已断开")
    except Exception as exc:
        if turn["status"] != "canceled":
            turn.update(status="failed", error="Octop 对话中断 (" + type(exc).__name__ + ")")


def turn_action(path, data):
    ident = data.get("id")
    if not isinstance(ident, str) or not 1 <= len(ident) <= 64:
        raise ValueError()
    with lock:
        turn = turns.get(ident)
        if path == "/turn" and not turn:
            if data["model"] not in [MODEL + "/" + MODEL] + ["cnb-cloud/" + m for m in cloud_models]:
                raise ValueError()
            if not agent or not 0 < len(data["text"]) <= 12000:
                raise ValueError()
            running = [t for t in turns.values() if t["status"] == "running"]
            if len(running) >= 2 or any(t["thread"] == data["thread"] or
                                        t.get("remote") == data.get("remote") for t in running):
                return 409, {}
            if len(turns) >= 32:
                del turns[next(k for k, t in turns.items() if t["status"] != "running")]
            turn = turns[ident] = dict(status="running", reply="", stage="Octop",
                                       thread=data["thread"], remote=data.get("remote"))
            Thread(target=run_turn, args=(turn, data), daemon=True).start()
        if not turn:
            return 404, {}
        if path == "/cancel" and turn["status"] == "running":
            turn["status"] = "canceled"
        return 200, turn.copy()


def render(body):
    # Preserve tool results and recent turns. Do not forward images or entire Base64 blobs.
    messages = []
    for row in body["messages"]:
        text = row.get("content") or ""
        if isinstance(text, list):
            text = "\n".join(p.get("text", "") for p in text if p.get("type") in ("text", "input_text"))
        messages.append(json.dumps([row.get("role"), text, row.get("tool_calls")], ensure_ascii=False))
    tools = {t["function"]["name"]: t["function"] for t in body.get("tools") or [] if t.get("type") == "function"}
    prompt = "你是 Octop 的模型，只生成下一条助手回复。不要自行执行命令、读写仓库或推送。"
    if tools and body.get("tool_choice") != "none":
        prompt += ('若需调用 Octop 的工具，仅返回一个 JSON 对象 {"tool":"工具名","arguments":{}}，'
                   '否则直接用自然语言回答。可用工具及参数：\n')
        # Long connector names and tool lists can otherwise push desktop
        # actions outside the NPC prompt budget. Preserve full lines.
        for name, spec in sorted(tools.items(), key=lambda item: not any(k in item[0] for k in ("browser_use", "open-computer-use", "send_file", "generate_image"))):
            params = spec.get("parameters", {}).get("properties", {})
            line = name + "(" + ",".join(params) + ") " + (spec.get("description") or "")[:60] + "\n"
            if len(prompt) + len(line) <= 4400:
                prompt += line
    system = "\n".join(m for m in messages if m.startswith(('["system"', '["developer"')))
    history = "\n".join(m for m in messages if not m.startswith(('["system"', '["developer"')))
    return prompt[:4400] + "\n" + system[:3000] + "\n对话记录：\n" + history[-8000:], tools


def answer(text, tools):
    try:
        parsed = json.loads(text.strip().removeprefix("```json").removesuffix("```"))
        if isinstance(parsed, dict) and parsed.get("tool") in tools and isinstance(parsed.get("arguments"), dict):
            return {"content": None, "tool_calls": [{
                "id": "call_" + uuid.uuid4().hex, "type": "function",
                "function": {"name": parsed["tool"], "arguments": json.dumps(parsed["arguments"], ensure_ascii=False)}
            }]}
    except (ValueError, TypeError):
        pass
    return {"content": text}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, code, data):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(json.dumps(data, ensure_ascii=False).encode())

    def authorized(self):
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return False
        key = auth[7:].encode()
        if self.server.server_port == 8798:
            return secrets.compare_digest(key, local_key.encode())
        return secrets.compare_digest(hashlib.sha256(key).hexdigest(), os.environ["DSH_NPC_HASH"])

    def do_GET(self):
        if self.path == "/v1/models" and self.server.server_port == 8798 and self.authorized():
            return self.respond(200, dict(object="list", data=[dict(id=MODEL, object="model", owned_by="cnb")]))
        self.respond(404, {})

    def do_POST(self):
        global last_contact
        if not self.authorized():
            return self.respond(401, {})
        try:
            size = int(self.headers.get("Content-Length", 0))
            # The loopback NPC provider can receive the same image-rich tool
            # messages. Keep the public control endpoint at its original cap.
            limit = 16 * 1024 * 1024 if self.server.server_port == 8798 else 4000000
            if not 0 < size <= limit:
                return self.respond(413, {})
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError()
            if self.server.server_port == 8798:
                if self.path != "/v1/chat/completions":
                    return self.respond(404, {})
                return self.chat(data)
            if self.path == "/desktop-install":
                return self.respond(*desktop_install(data))
            if self.path == "/browser":
                return self.respond(*browser_action(data))
            if self.path in ("/turn", "/progress", "/cancel"):
                return self.respond(*turn_action(self.path, data))
            if self.path == "/credentials" and phase == "ready":
                return self.respond(200, {"username": "admin", "password": (ROOT / ".admin").read_text()})
            if self.path != "/poll":
                return self.respond(404, {})
            last_contact = time.monotonic()
            with lock:
                job = jobs.get(data.get("id"))
                if job and ("reply" in data or "error" in data):
                    job["outcome"] = data
                    job["done"].set()
                current = next((dict(id=k, prompt=j["prompt"]) for k, j in jobs.items() if not j["done"].is_set()), None)
            return self.respond(200, {"phase": phase, "job": current, "parallelChats": True})
        except (KeyError, TypeError, ValueError, AttributeError):
            self.respond(400, {})

    def chat(self, data):
        if not data.get("messages") or data.get("model") != MODEL:
            return self.respond(400, {"error": {"message": "Expected cnb-npc and messages"}})
        if time.monotonic() - last_contact > 65:
            return self.respond(503, {"error": {"message": "DSH 助理离线，请检查 CNB 登录和工作区"}})
        prompt, tools = render(data)
        ident = uuid.uuid4().hex
        job = {"prompt": prompt, "done": Event()}
        with lock:
            if len(jobs) >= 4:
                return self.respond(429, {"error": {"message": "NPC 队列已满"}})
            jobs[ident] = job
        stream = data.get("stream")
        try:
            if stream:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
            for _ in range(90):
                if job["done"].wait(10):
                    break
                if stream:
                    self.wfile.write(b": waiting for CNB NPC\n\n")
            result = job.get("outcome", {"error": "NPC 等待超时，请在 DSH 查看任务"})
        finally:
            with lock:
                jobs.pop(ident, None)
        if "error" in result and not stream:
            return self.respond(502, {"error": {"message": result["error"]}})
        msg = answer(result.get("reply") or "NPC 调用失败：" + result.get("error", "未返回正文"), tools)
        msg["role"] = "assistant"
        finish = "tool_calls" if "tool_calls" in msg else "stop"
        meta = dict(id="chatcmpl-" + ident, model=MODEL, created=int(time.time()))
        if not stream:
            return self.respond(200, dict(**meta, object="chat.completion",
                                         choices=[dict(index=0, message=msg, finish_reason=finish)]))
        if "tool_calls" in msg:
            msg["tool_calls"][0]["index"] = 0
        for delta, reason in [(msg, None), ({}, finish)]:
            chunk = dict(**meta, object="chat.completion.chunk",
                         choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:2] == ["run"]:
        serve_octop()
    local_key = secret(".model-key")
    for address in [("0.0.0.0", 8797), ("127.0.0.1", 8798)]:
        server = ThreadingHTTPServer(address, Handler)
        Thread(target=server.serve_forever, daemon=True).start()
    if not shutil.which("octop"):
        phase = "installing"
        subprocess.run([sys.executable, "-m", "pip", "install", "uv"], check=True)
        subprocess.run(["uv", "pip", "install", "--system", "octop==1.0.3"], check=True)
    setup()
    app = subprocess.Popen([sys.executable, __file__, "run", "--host", "0.0.0.0", "--port", "8088"])
    while app.poll() is None:
        try:
            with urllib.request.urlopen("http://127.0.0.1:8088/api/health", timeout=4) as res:
                if res.status == 200 and phase != "ready":
                    try:
                        if not (ROOT / ".agent-created").exists():
                            first_agent("admin")
                            (ROOT / ".agent-created").touch()
                    except (OSError, KeyError, ValueError):
                        print("Default agent unavailable. Create an expert in the dashboard.")
                    agent = first_agent("dsh")
                    phase = "ready"
        except (OSError, KeyError, ValueError):
            phase = "loading"
        time.sleep(8)
    sys.exit(1)
