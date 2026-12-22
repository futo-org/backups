import configparser
import http.server
import json
import os
import pathlib
import shlex
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request


def wait_for_file(path):
    for _ in range(200):
        if path.is_file():
            return
        time.sleep(0.05)
    raise AssertionError(f"Missing upgrade signal {path.name}")


if sys.argv[1:2] == ["systemctl"]:
    if sys.argv[2:] == ["--user", "restart", "futo-backups-devices.service"]:
        pathlib.Path.home().joinpath("restart").touch()
        wait_for_file(pathlib.Path.home() / "restarted")
    else:
        assert sys.argv[2:] == ["--user", "enable", "--now", "futo-backups-devices.service"]
    sys.exit()


def post(base, name, body, token=""):
    req = urllib.request.Request(
        base + "api/" + name,
        data=json.dumps(body).encode(),
        headers={
            "Origin": base.rstrip("/"),
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
            "X-Futo-Devices": "1",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as reply:
            return reply.status, json.load(reply)
    except urllib.error.HTTPError as error:
        return error.code, None


class Cloud(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/meta":
            body = {"api_root": f"http://127.0.0.1:{self.server.server_port}/api"}
        elif self.headers.get("Cookie") != "yucca-access-token=synthetic-owner":
            return self.send_error(401)
        elif self.path == "/api/auth":
            body = {"id": "test-owner"}
        elif self.path == "/api/repository":
            body = {"repositories": [{"id": "device", "name": "FUTO Devices test"}]}
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())


def wait_for_owner(base, token, owner):
    for _ in range(80):
        code, state = post(base, "state", {}, token)
        assert code == 200 and state["managed"]
        assert "synthetic-owner" not in json.dumps(state)
        if state["account"]["ID"] == owner and state["signedIn"] == bool(owner):
            return state
        time.sleep(0.1)
    raise AssertionError("Device dashboard did not follow desktop login")


with tempfile.TemporaryDirectory() as directory, socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
    root = pathlib.Path(directory)
    notify.bind(str(root / "notify"))
    notify.settimeout(10)
    env = {**os.environ, "XDG_DATA_HOME": directory, "XDG_CONFIG_HOME": str(root / "config"), "NOTIFY_SOCKET": str(root / "notify")}
    upgrade = sys.argv[1:] == ["upgrade"]
    managed = upgrade or pathlib.Path("/usr/bin/futo-backups").is_file()
    data = root / "futo-backups" / "devices"
    if managed:
        cloud = http.server.HTTPServer(("127.0.0.1", 0), Cloud)
        threading.Thread(target=cloud.serve_forever, daemon=True).start()
        env.update(HOME=directory, XDG_CONFIG_HOME=str(root / "config"), XDG_STATE_HOME=str(root / "state"))
        config = root / "config/futo-backups/config.json"
        secrets = root / "state/futo-backups/secrets.json"
        for path in (config, secrets):
            path.parent.mkdir(parents=True, mode=0o700)
        config.write_text(json.dumps({"serverURL": f"http://127.0.0.1:{cloud.server_port}/meta", "accountId": "test-owner"}))
        data.mkdir(mode=0o700, parents=True)
        (data / "state.json").write_text(json.dumps({"Account": {"ID": "test-owner"}, "Unlocked": {"device": "fixture-unlock"}}))
    app = "/usr/bin/futo-backups-devices"
    unit = configparser.ConfigParser()
    assert unit.read("/usr/lib/systemd/user/futo-backups-devices.service")
    assert unit["Install"]["WantedBy"] == "default.target"
    command = shlex.split(unit["Service"]["ExecStart"])
    service = subprocess.Popen(command, env=env)
    try:
        assert notify.recv(512) == b"READY=1"
        if upgrade:
            assert not pathlib.Path("/usr/bin/futo-backups").exists()
            pathlib.Path("/tmp/cli-ready").touch()
            wait_for_file(pathlib.Path("/tmp/desktop-installed"))
            assert service.poll() is None
            with subprocess.Popen([app, "open", "2"], env=env, stdout=subprocess.PIPE, text=True) as launcher:
                wait_for_file(root / "restart")
                assert service.wait(timeout=10) == 0
                service = subprocess.Popen(command, env=env)
                assert notify.recv(512) == b"READY=1"
                (root / "restarted").touch()
                link = launcher.communicate(timeout=10)[0].strip()
                assert launcher.returncode == 0
            print("Opening after a live CLI-to-desktop upgrade switched to the managed service")
        else:
            link = subprocess.check_output([app, "open", "2"], env=env, timeout=15, text=True).strip()
        base, invite = urllib.parse.urldefrag(link)
        assert urllib.parse.urlsplit(base).hostname == "127.0.0.1"
        assert post(base, "state", {})[0] == 401
        code, value = post(base, "unlock", {"key": invite})
        assert code == 200
        assert post(base, "unlock", {"key": invite})[0] == 401
        token = value["session"]
        code, state = post(base, "state", {}, token)
        assert code == 200 and state["desktop"] and state["cache"]["Enabled"]
        assert data.stat().st_mode & 0o077 == 0
        assert (data / "connections").read_text() == "2"
        assert state["managed"] == managed
        if managed:
            assert not state["signedIn"]
            time.sleep(5.5)
            saved = (data / "state.json").read_text()
            assert "fixture-unlock" not in saved and json.loads(saved).get("Credentials")
            secrets.write_text(json.dumps({"access-token": "synthetic-owner"}))
            secrets.chmod(0o600)
            assert wait_for_owner(base, token, "test-owner")["unlocked"] == {"device": True}
            assert "synthetic-owner" not in (data / "state.json").read_text()
            secrets.unlink()
            assert not wait_for_owner(base, token, "")["unlocked"]
            assert not json.loads((data / "state.json").read_text()).get("Credentials")
            print("Saved unlock survived a restart without a keyring and cleared on sign-out")
        assert post(base, "lock", {}, token)[0] == 200
        assert post(base, "state", {}, token)[0] == 401
    finally:
        service.terminate()
        result = service.wait(timeout=20)
        if managed:
            cloud.shutdown()
            cloud.server_close()
        assert result == 0
    for _ in range(100):
        if not (root / "futo-backups/devices/port").exists():
            break
        time.sleep(0.05)
    assert not (root / "futo-backups/devices/port").exists()
    session = subprocess.Popen(command, env=env)
    try:
        assert notify.recv(512) == b"READY=1"
        port = int((data / "port").read_text())
        assert post(f"http://127.0.0.1:{port}/", "state", {}, token)[0] == 401
        assert (data / "connections").read_text() == "2"
    finally:
        session.terminate()
        assert session.wait(timeout=20) == 0
print("Device dashboard startup, single-use link, settings, shutdown and session restart passed")
