import base64
import http.server as http
import json
import os
from pathlib import Path
import select
import time
import urllib.parse
import uuid

base = "http://127.0.0.1:9117"
conn = "58a72e35-14b7-45bc-aab6-3ee4c361ab34"
repos = {}
blobs = {}


class Api(http.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, result, status=200, mime="application/json", rangeinfo=None):
        data = result if isinstance(result, bytes) else json.dumps(result).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        if rangeinfo:
            self.send_header("Content-Range", rangeinfo)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def request_api(self):
        path = urllib.parse.urlsplit(self.path).path
        method = self.command
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        if path.startswith("/store/"):
            if method == "POST":
                marker = os.getenv("FUTO_DEVICE_NETWORK_DIR")
                repo = path.split("/")[2]
                if marker and repo in repos and path.startswith(f"/store/{repo}/data/"):
                    armed = Path(marker, repo + ".arm")
                    try:
                        armed.rename(armed.with_suffix(".pending"))
                    except FileNotFoundError:
                        pass
                    else:
                        if select.select([self.connection], [], [], 15)[0]:
                            armed.with_suffix(".interrupted").touch()
                            return
                        return self.send(b"", 504)
                if not path.endswith("/"):
                    blobs[path] = body
                return self.send(b"")
            if method == "GET" and path.endswith("/"):
                items = [
                    {"name": k.split("/")[-1], "size": len(v)}
                    for k, v in blobs.items()
                    if k.startswith(path)
                ]
                return self.send(items, 200, "application/vnd.x.restic.rest.v2")
            if path not in blobs:
                return self.send(b"", 404)
            if method == "DELETE":
                del blobs[path]
                return self.send(b"")
            content = blobs[path]
            if self.headers.get("Range"):
                a, b = self.headers.get("Range").split("=")[1].split("-")
                a = int(a or 0)
                b = min(int(b) if b else len(content) - 1, len(content) - 1)
                return self.send(
                    content[a : b + 1],
                    206,
                    "application/octet-stream",
                    f"bytes {a}-{b}/{len(content)}",
                )
            return self.send(content, 200, "application/octet-stream")
        if path in ("/", "/meta"):
            return self.send({"api_root": base + "/api"})
        p = path.removeprefix("/api/").strip("/")
        if p == "auth/oidc/device/authorize":
            return self.send(
                {
                    "deviceCode": "fixture",
                    "userCode": "TEST-ONLY",
                    "verificationUri": base + "/activate",
                    "expiresIn": 90,
                    "interval": 1,
                },
                201,
            )
        if p == "auth/oidc/device/token":
            return self.send({"status": "SUCCESS", "accessToken": "fixture-local-only"})
        if p == "auth":
            account = "01234567-89ab-cdef-0123-456789abcdef"
            for cookie in self.headers.get("Cookie", "").split(";"):
                if cookie.strip().startswith("yucca-access-token=fixture-owner-"):
                    account = str(uuid.uuid5(uuid.NAMESPACE_URL, cookie.strip()))
            return self.send(
                {
                    "id": account,
                    "name": "CLI Test",
                    "email": "fixture@example.invalid",
                    "sessionId": "demo",
                    "connectionId": conn,
                    "features": {},
                }
            )
        if p == "auth/logout":
            return self.send({})
        if p == "announcements":
            return self.send({"announcements": []})
        if p.startswith("metrics/") or p.endswith("/schedule"):
            return self.send(b"", 204)
        if p == "repository":
            if method == "GET":
                return self.send({"repositories": list(repos.values())})
            rid = str(uuid.uuid4())
            repos[rid] = {
                "id": rid,
                "worm": False,
                "name": json.loads(body)["name"],
                "connectionId": conn,
                "connectionType": "linux",
                "metrics": {},
            }
            return self.send({"repository": repos[rid]}, 201)
        if p.startswith("repository/"):
            rid = p.split("/")[1]
            if rid not in repos:
                return self.send({}, 404)
            if p.endswith("/restic"):
                expiry = (
                    base64.urlsafe_b64encode(
                        json.dumps({"exp": int(time.time()) + 3600}).encode()
                    )
                    .decode()
                    .rstrip("=")
                )
                return self.send(
                    {
                        "url": "rest:http://fixture:test."
                        + expiry
                        + ".local@127.0.0.1:9117/store/"
                        + rid
                    },
                    201,
                )
            if method in ("PATCH", "PUT"):
                repos[rid].update(json.loads(body))
            return self.send({"repository": repos[rid]})
        return self.send({}, 404)

    do_GET = do_PATCH = do_DELETE = do_POST = do_PUT = do_HEAD = request_api
