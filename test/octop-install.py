"""Offline checks for the authenticated Octop installation relay."""
import io
import runpy
import threading
import time
from pathlib import Path
from unittest.mock import patch

runtime = Path(__file__).resolve().parents[1] / "lib" / "octop-runtime.py"
install = runpy.run_path(str(runtime))["desktop_install"]
state = install.__globals__
state.update(phase="ready", login=lambda user: "offline")


def stream(success=True):
    return io.BytesIO(b'data: {"log":"start"}\r\n\r\ndata:{"done":true,"success":'
                      + (b'true' if success else b'false') + b'}\n')


def result():
    for _ in range(100):
        job = install({"action": "status"})[1]
        if not job.get("busy"):
            return job
        time.sleep(.02)
    raise AssertionError("job never finished")


release = threading.Event()


def slow_install(req, timeout):
    assert req.full_url == "http://127.0.0.1:8088/api/desktop/install"
    assert release.wait(3)
    return stream()


state["api"] = lambda *a, **kw: dict(ok=True, setup_state="ready", display=":99")
with patch("urllib.request.urlopen", side_effect=slow_install) as fake:
    for _ in range(5):
        assert install({"action": "start"})[1]["busy"]
    release.set()
    assert not result()["failed"] and fake.call_count == 1

state["api"] = lambda *a, **kw: {}
with patch("urllib.request.urlopen", return_value=stream()):
    install({"action": "start"})
    assert result()["failed"]

# Cover verification failure, explicit failure and truncated SSE. No real WS needed.
for reply in [stream(), stream(False), io.BytesIO(b'data:{"log":"private"}\n')]:
    with patch("urllib.request.urlopen", return_value=reply):
        view = dict(passive=False, state="installing")
        state["watch_browser"](view, True)
        assert view["state"] == "error" and view["installFailed"]
        assert "private" not in view["line"]
        assert "安装" in view["line"]
print("Octop install relay OK")
