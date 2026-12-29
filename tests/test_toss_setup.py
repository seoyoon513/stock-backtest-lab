#!/usr/bin/env python3
"""토스 시세 연동을 실제 키 없이 확인하는 테스트예요."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import fetch_toss_data
import live_check
import toss_client as tc


def make_candles(count: int = 245) -> list[dict[str, str]]:
    start = datetime(2025, 12, 22).date()
    end = datetime(2026, 12, 22).date()
    rows: list[dict[str, str]] = []
    day = start
    price = 200000.0
    while day <= end and len(rows) < count:
        if day.weekday() < 5:
            open_price = price
            change = 1000 + ((len(rows) % 7) - 3) * 300
            close_price = max(1000.0, open_price + change)
            high = max(open_price, close_price) + 500
            low = min(open_price, close_price) - 500
            rows.append(
                {
                    "timestamp": f"{day.isoformat()}T00:00:00+09:00",
                    "openPrice": str(int(open_price)),
                    "highPrice": str(int(high)),
                    "lowPrice": str(int(low)),
                    "closePrice": str(int(close_price)),
                    "volume": str(100000 + (len(rows) % 50000)),
                    "currency": "KRW",
                }
            )
            price = close_price
        day += timedelta(days=1)
    if len(rows) < count:
        raise AssertionError(f"캔들이 부족해요: {len(rows)}")
    return rows


CANDLES_OLDEST_FIRST = make_candles()
CANDLES_NEWEST_FIRST = list(reversed(CANDLES_OLDEST_FIRST))


class MockHandler(BaseHTTPRequestHandler):
    token_calls = 0
    candle_calls = 0
    fail_data = False

    def log_message(self, *args: object) -> None:
        pass

    def _send(self, status: int, payload: object) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        if self.path != "/oauth2/token":
            self._send(404, {"error": {"code": "not-found", "message": "없는 경로예요.", "requestId": "r-404"}})
            return
        type(self).token_calls += 1
        length = int(self.headers.get("Content-Length", "0"))
        form = parse_qs(self.rfile.read(length).decode("utf-8"))
        if (
            form.get("grant_type") != ["client_credentials"]
            or form.get("client_id") != ["test-client"]
            or form.get("client_secret") != ["test-secret"]
        ):
            self._send(401, {"error": "invalid_client", "error_description": "키가 틀렸어요."})
            return
        self._send(200, {"access_token": "test-token", "token_type": "Bearer", "expires_in": 3600})

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        params = parse_qs(parsed.query)
        if type(self).fail_data and parsed.path.startswith("/api/"):
            self._send(
                401,
                {"error": {"code": "invalid_token", "message": "토큰이 만료됐어요.", "requestId": "r-401"}},
            )
            return
        if parsed.path == "/api/v1/prices":
            self._send(
                200,
                {
                    "result": [
                        {
                            "symbol": "035420",
                            "timestamp": "2026-12-23T09:00:00+09:00",
                            "lastPrice": "72000",
                            "currency": "KRW",
                        }
                    ]
                },
            )
            return
        if parsed.path == "/api/v1/candles":
            type(self).candle_calls += 1
            before = params.get("before", [None])[0]
            selected = [candle for candle in CANDLES_NEWEST_FIRST if before is None or candle["timestamp"] <= before]
            page = selected[:200]
            next_before = page[-1]["timestamp"] if len(page) == 200 else None
            self._send(200, {"result": {"candles": page, "nextBefore": next_before}})
            return
        self._send(404, {"error": {"code": "not-found", "message": "없는 경로예요.", "requestId": "r-404"}})


class TossIntegrationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self) -> None:
        MockHandler.token_calls = 0
        MockHandler.candle_calls = 0
        MockHandler.fail_data = False
        self.tempdir = TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)

    def client(self) -> tc.TossClient:
        return tc.TossClient("test-client", "test-secret", base_url=self.base_url)

    def test_fetch_candles_paginates_and_sorts(self) -> None:
        rows = self.client().fetch_candles("035420", interval="1d", count=245)
        self.assertEqual(len(rows), 245)
        self.assertEqual(rows[0]["date"], CANDLES_OLDEST_FIRST[0]["timestamp"][:10])
        self.assertEqual(rows[-1]["date"], CANDLES_OLDEST_FIRST[-1]["timestamp"][:10])
        dates = [row["date"] for row in rows]
        self.assertEqual(dates, sorted(dates))
        self.assertEqual(len(set(dates)), 245)
        self.assertEqual(MockHandler.token_calls, 1)
        self.assertGreaterEqual(MockHandler.candle_calls, 2)

    def test_token_is_cached_and_price_works(self) -> None:
        client = self.client()
        client.fetch_candles("035420", count=10)
        prices = client.get_prices("035420")
        self.assertEqual(prices[0]["lastPrice"], "72000")
        self.assertEqual(MockHandler.token_calls, 1)

    def test_401_has_hint_and_no_secret(self) -> None:
        MockHandler.fail_data = True
        with self.assertRaises(tc.TossAPIError) as caught:
            self.client().get_prices("035420")
        message = str(caught.exception)
        self.assertIn("client_id", message)
        self.assertNotIn("test-secret", message)

    def test_csv_roundtrip(self) -> None:
        rows = self.client().fetch_candles("035420", count=30)
        target = Path(self.tempdir.name) / "candles.csv"
        tc.write_rows(rows, target)
        self.assertEqual(tc.read_rows(target), rows)

    def test_live_check_uses_completed_sessions(self) -> None:
        rows = tc.candles_to_rows(CANDLES_OLDEST_FIRST, "1d")
        result = live_check.build_result(rows, symbol="035420", source="테스트")
        self.assertIn(result["신호"], {"사기", "팔기", "보유"})
        self.assertEqual(len(result["규칙 확인"]), 5)
        self.assertTrue(all(item["결과"] == "통과" for item in result["규칙 확인"]))
        self.assertEqual(result["검증"]["데이터"], "통과")
        self.assertIn("실제 주문", result["안내"])

    def test_bad_ohlc_is_rejected(self) -> None:
        bad = [dict(candle) for candle in CANDLES_OLDEST_FIRST[:5]]
        bad[0]["highPrice"] = "1"
        with self.assertRaises(tc.DataQualityError):
            tc.candles_to_rows(bad, "1d")

    def test_fetch_cli_writes_csv_and_meta(self) -> None:
        class FakeClient:
            def fetch_candles(self, symbol, *, interval="1d", count=245, max_pages=20):
                return tc.candles_to_rows(CANDLES_OLDEST_FIRST[:10], interval)

        output = Path(self.tempdir.name) / "candles.csv"
        with mock.patch.object(tc.TossClient, "from_env", classmethod(lambda cls, env_path=".env", **kwargs: FakeClient())):
            code = fetch_toss_data.main(["--symbol", "035420", "--count", "10", "--output", str(output)])
        self.assertEqual(code, 0)
        self.assertTrue(output.exists())
        meta = json.loads(output.with_suffix(".meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["저장 행 수"], 10)
        self.assertEqual(meta["주문 사용"], False)

    def test_live_check_cli_with_csv(self) -> None:
        rows = tc.candles_to_rows(CANDLES_OLDEST_FIRST[:80], "1d")
        csv_path = Path(self.tempdir.name) / "candles.csv"
        tc.write_rows(rows, csv_path)
        output = Path(self.tempdir.name) / "result.json"
        code = live_check.main(["--csv", str(csv_path), "--output", str(output)])
        self.assertEqual(code, 0)
        result = json.loads(output.read_text(encoding="utf-8"))
        self.assertIn(result["신호"], {"사기", "팔기", "보유"})
        self.assertEqual(result["데이터"]["출처"], f"저장된 CSV({csv_path})")


if __name__ == "__main__":
    unittest.main()