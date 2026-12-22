import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools/iphone-backup/tests"))
from server import Api, http


class Fixture(Api):
    def send(self, result, *args, **kwargs):
        if isinstance(result, dict) and "verificationUri" in result:
            result["verificationUri"] = "https://example.invalid/activate"
        return super().send(result, *args, **kwargs)


http.ThreadingHTTPServer(("127.0.0.1", 9117), Fixture).serve_forever()
