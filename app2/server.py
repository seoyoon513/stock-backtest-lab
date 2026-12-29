#!/usr/bin/env python3
"""Serve app2 and the small local API used by the screen.

Run: python3 server.py
Then open http://127.0.0.1:8766/
"""
from __future__ import annotations

import json
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE = Path(__file__).resolve().parent
APP_DIR = BASE.parent / "app"
OUTPUT = BASE / "output"
REPORT = OUTPUT / "app-report.jsonl"
# AI 코치는 app과 같은 코드를 써요. 분석표 계산과 용어 카드도 app의 원본 파일을 그대로 읽어요.
SHARED = {f"/app1/{name}": APP_DIR / name for name in ("engine.js", "rules.js", "learn.js")}

sys.path.insert(0, str(BASE.parent))
import upstage_ai  # noqa: E402


def load_app_live() -> dict:
    """app/live.local.js의 최신 스냅샷을 app2 형식으로 읽어요."""
    text = (APP_DIR / "live.local.js").read_text(encoding="utf-8")
    prefix = "window.LIVE_SNAPSHOT"
    if prefix not in text:
        raise ValueError("LIVE_SNAPSHOT not found")
    payload = text.split(prefix, 1)[1].lstrip()
    if payload.startswith("="):
        payload = payload[1:]
    data = json.loads(payload.strip().rstrip(";"))
    stocks = []
    for symbol, stock in data["stocks"].items():
        bars = [[540 + i, float(b[0]), float(b[1]), float(b[2]), float(b[3]), float(b[4])] for i, b in enumerate(stock["bars"])]
        stocks.append({"symbol": symbol, "name": stock["name"], "date": data["date"], "bars": bars})
    return {
        "date": data["date"],
        "updated": data.get("updated"),
        "asOf": data.get("updated"),
        "source": "토스증권 1분봉",
        "live": False,
        "stocks": stocks,
    }


def read_records() -> list[dict]:
    if not REPORT.exists():
        return []
    records = []
    for line in REPORT.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return records


def append_records(records) -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with REPORT.open("a", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE), **kwargs)

    def _json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/live":
            try:
                data = load_app_live()
            except Exception:
                try:
                    data = json.loads((BASE / "live.json").read_text(encoding="utf-8"))
                except Exception:
                    self._json({"error": "live data not found"}, 503)
                    return
            self._json({
                "ok": True,
                "source": data.get("source", "토스증권 1분봉"),
                "date": data.get("date"),
                "asOf": data.get("asOf") or data.get("updated"),
                "updated": data.get("updated"),
                "live": data.get("live", False),
                "stocks": data.get("stocks", []),
            })
            return
        if path == "/api/report":
            self._json({"records": read_records()})
            return
        if path.startswith("/api/"):
            self._json({"error": "not found"}, 404)
            return
        if path in SHARED:
            body = SHARED[path].read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def _coach(self):
        # 다른 웹사이트가 이 서버로 AI를 부르지 못하게 막아요.
        host, origin = self.headers.get("Host", ""), self.headers.get("Origin")
        if host.split(":")[0] not in {"127.0.0.1", "localhost"} or (origin and origin != f"http://{host}") or self.headers.get_content_type() != "application/json":
            self._json({"error": "이 화면에서만 쓸 수 있어요."}, 403)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
            if not 0 < size <= 64_000:
                raise ValueError
            self._json(upstage_ai.coach(json.loads(self.rfile.read(size))))
        except upstage_ai.AIError as error:
            self._json({"error": str(error)}, 502)
        except (ValueError, TypeError, KeyError, AttributeError):
            self._json({"error": "보낸 내용을 읽지 못했어요."}, 400)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/ai/coach":
            self._coach()
            return
        if path != "/api/report":
            self._json({"error": "not found"}, 404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            self._json({"error": "invalid json"}, 400)
            return
        records = []
        if isinstance(payload, dict):
            for key in ("tests", "live", "quizzes", "coaches"):
                records.extend(payload.get(key, []))
        elif isinstance(payload, list):
            records = payload
        append_records([r for r in records if isinstance(r, dict) and r.get("id")])
        self._json({"ok": True, "count": len(records)})

    def do_DELETE(self):
        if urlparse(self.path).path != "/api/report":
            self._json({"error": "not found"}, 404)
            return
        OUTPUT.mkdir(parents=True, exist_ok=True)
        REPORT.write_text("", encoding="utf-8")
        self._json({"ok": True})

    def log_message(self, fmt, *args):
        print("[app2]", fmt % args)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8766"))
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"app2 listening on http://127.0.0.1:{port}/")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
