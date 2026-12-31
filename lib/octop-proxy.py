"""Start the verified client inside Octop's private network namespace."""
import os
import subprocess
import time
import urllib.request


def start_openrung(country, proxies, test_urls):
    # Never pass the relay process Octop's environment or model credentials.
    args = ["/tmp/dsh-openrung", "connect", "-headless"]
    if country:
        args += ["-relay-country", country]
    home = "/tmp/dsh-openrung-home"
    os.makedirs(home, mode=0o700, exist_ok=True)
    client = subprocess.Popen(args, env={
        "PATH": os.environ["PATH"], "HOME": home, "OPENRUNG_PROXY_PORT": "17890",
    }, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.environ.update(proxies)
    proxy = urllib.request.build_opener(urllib.request.ProxyHandler({"https": proxies["HTTPS_PROXY"]}))
    deadline = time.monotonic() + 90
    while client.poll() is None and time.monotonic() < deadline:
        for url in test_urls:
            try:
                with proxy.open(url, timeout=6) as response:
                    if response.status == 200:
                        print("Octop OpenRung HTTPS verified", flush=True)
                        return
            except OSError:
                pass
        time.sleep(2)
    if client.poll() is None:
        client.terminate()
    raise RuntimeError("Octop OpenRung HTTPS verification failed")
