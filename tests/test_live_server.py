"""실시간 서버가 시세를 바르게 모으고, 비밀 파일을 보여주지 않는지 확인해요."""

from __future__ import annotations

import sys
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import toss_client as tc  # noqa: E402
from live_server import Feed, make_handler  # noqa: E402
from run_daytrading_live import KST  # noqa: E402

OPEN = datetime(2026, 12, 29, 9, 0, tzinfo=KST)


class FakeClient:
    def __init__(self) -> None:
        self.now = OPEN
        self.skip: set[int] = set()
        self.fail = False

    def get_candles(self, symbol, interval, count, before=None):
        if self.fail:
            raise tc.TossAPIError("연결 실패")
        end = datetime.fromisoformat(before) if before else self.now.replace(second=0)
        rows = []
        while len(rows) < count and end >= OPEN:
            t = int((end - OPEN).total_seconds() // 60)
            if t not in self.skip:
                rows.append({"timestamp": end.isoformat(), "openPrice": "100", "highPrice": "102", "lowPrice": "99", "closePrice": "101", "volume": str(t)})
            end -= timedelta(minutes=1)
        return rows, (end.isoformat() if end >= OPEN else None)


class FeedTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = FakeClient()
        self.feed = Feed(self.client, snapshot=None)

    def refresh(self, hour: int, minute: int) -> list:
        self.client.now = OPEN.replace(hour=hour, minute=minute, second=5)
        self.feed.refresh(self.client.now)
        return self.feed.payload()["stocks"].get("s005930", {}).get("bars")

    def test_excludes_bar_still_forming_and_merges(self) -> None:
        self.assertEqual(len(self.refresh(13, 0)), 240)
        bars = self.refresh(13, 2)
        self.assertEqual(len(bars), 242)
        self.assertEqual([b[4] for b in bars], list(range(242)))

    def test_missing_minute_is_null(self) -> None:
        self.client.skip = {50}
        bars = self.refresh(10, 30)
        self.assertIsNone(bars[50])
        self.assertIsNotNone(bars[51])

    def test_before_open_is_empty(self) -> None:
        self.assertIsNone(self.refresh(8, 59))

    def test_error_keeps_last_data(self) -> None:
        self.refresh(10, 0)
        self.client.fail = True
        self.assertEqual(len(self.refresh(10, 1)), 60)
        self.assertIn("연결 실패", self.feed.payload()["error"])


class HandlerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(Feed(FakeClient(), snapshot=None)))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def status(self, path: str, method: str = "GET", host: str | None = None) -> int:
        request = urllib.request.Request(f"http://127.0.0.1:{self.server.server_port}{path}", method=method)
        if host:
            request.add_header("Host", host)
        try:
            return urllib.request.urlopen(request, timeout=5).status
        except urllib.error.HTTPError as error:
            error.close()
            return error.code

    def test_app_is_served_and_secrets_are_not(self) -> None:
        for path in ("/app/index.html", "/talk/intro.html", "/work/learning.html", "/api/live"):
            self.assertEqual(self.status(path), 200, path)
        for path in ("/.env", "/app/../.env", "/app/%2e%2e/.env", "/toss_client.py", "/data/", "/work/", "/.git/config"):
            self.assertEqual(self.status(path), 404, path)
            self.assertEqual(self.status(path, "HEAD"), 404, path)
        self.assertEqual(self.status("/api/live", host="example.com"), 403)


if __name__ == "__main__":
    unittest.main()
