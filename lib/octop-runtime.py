"""Runs inside the dedicated Octop container. Only DSH can claim NPC requests."""
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import time
import urllib.request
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


def run_turn(turn, data):
    from websockets.sync.client import connect
    try:
        token = login("dsh")
        path = "ws://127.0.0.1:8088/api/agents/" + agent + "/chat/ws?token=" + token
        with connect(path, proxy=None, close_timeout=2) as ws:
            frame = dict(type="user_turn", text=data["text"], session_key="dsh-" + data["thread"],
                         messages=[{"role": "user", "content": data["text"]}],
                         default_model=data["model"])
            if data.get("remote"):
                frame["thread_id"] = data["remote"]
            if turn["status"] == "canceled":
                return
            ws.send(json.dumps(frame))
            end = time.monotonic() + 1500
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
                    turn["remote"] = event["thread_id"]
                if kind == "token":
                    turn["reply"] = (turn["reply"] + (event.get("text") or event.get("content") or ""))[-64000:]
                elif kind in ("tool_start", "tool_call", "tool_end"):
                    turn["stage"] = str(event.get("name") or event.get("tool_name") or "调用工具")[:120]
                elif kind == "hitl_required" or (kind == "turn.ended" and event.get("hitl_paused")):
                    turn.update(status="failed", error="Octop 正在等待操作确认。未自动授权，请在 Octop 确认。")
                    return
                elif kind in ("turn.busy", "steer.rejected"):
                    turn.update(status="failed", error="Octop 会话正忙，请等待上一个任务结束或新建对话。")
                    return
                elif kind in ("error", "done", "turn.ended"):
                    if kind == "error" or event.get("status") in ("error", "failed", "canceled") or not turn["reply"]:
                        turn["error"] = str(event.get("message") or "Octop 未返回正文")[:400]
                        turn["status"] = "failed"
                    else:
                        turn["status"] = "succeeded"
                    return
            raise TimeoutError()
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
            if any(t["status"] == "running" for t in turns.values()):
                return 409, {}
            if len(turns) >= 32:
                del turns[next(iter(turns))]
            turn = turns[ident] = dict(status="running", reply="", stage="Octop")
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
        for name, spec in sorted(tools.items(), key=lambda item: "open-computer-use" not in item[0]):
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
            if not 0 < size <= 4000000:
                return self.respond(413, {})
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError()
            if self.server.server_port == 8798:
                if self.path != "/v1/chat/completions":
                    return self.respond(404, {})
                return self.chat(data)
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
            return self.respond(200, {"phase": phase, "job": current})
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
    local_key = secret(".model-key")
    for address in [("0.0.0.0", 8797), ("127.0.0.1", 8798)]:
        server = ThreadingHTTPServer(address, Handler)
        Thread(target=server.serve_forever, daemon=True).start()
    if not shutil.which("octop"):
        phase = "installing"
        subprocess.run([sys.executable, "-m", "pip", "install", "uv"], check=True)
        subprocess.run(["uv", "pip", "install", "--system", "octop==1.0.3"], check=True)
    setup()
    app = subprocess.Popen(["octop", "run", "--host", "0.0.0.0", "--port", "8088"])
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
