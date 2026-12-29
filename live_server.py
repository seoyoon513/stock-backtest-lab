"""앱에 토스 시세, AI 답, 리포트를 넘겨주는 서버예요. 내 컴퓨터에서만 열려요.

    python3 live_server.py   →  http://127.0.0.1:8765/app/#live

토스 키와 AI 키는 이 프로그램만 읽고 브라우저로 보내지 않아요. 시세 조회만 하고 주문은 하지 않아요.
받은 시세는 app/live.local.js에도 남겨서, 연결이 끊겨도 마지막 자료를 볼 수 있어요.
리포트는 output/app-report.jsonl에 한 줄씩 쌓여요. 시세는 넣지 않고 결과만 남겨요.
"""

from __future__ import annotations

import argparse
import json
import re
import threading
import time as clock
from datetime import date, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import toss_client as tc
import upstage_ai
from run_daytrading_live import KST, SESSION_END, SESSION_START, SYMBOLS, bars_for_day, fetch_candles

ROOT = Path(__file__).resolve().parent
SNAPSHOT = ROOT / "app" / "live.local.js"
REPORT = ROOT / "output" / "app-report.jsonl"
FULL_DAY = 371
RECENT = 30


class Feed:
    """오늘 1분봉을 모아 둬요. 처음에는 전부, 그다음부터는 최근 것만 받아요."""

    def __init__(self, client: Any, snapshot: Path | None = SNAPSHOT) -> None:
        self.client = client
        self.snapshot = snapshot
        self.day: date | None = None
        self.bars: dict[str, dict[int, list[float]]] = {}
        self.updated: str | None = None
        self.error: str | None = None
        self.lock = threading.Lock()

    def refresh(self, now: datetime) -> None:
        today = now.date()
        if self.day != today:
            with self.lock:
                self.day, self.bars = today, {}
        start = datetime.combine(today, SESSION_START, KST)
        # 지금 만들어지는 중인 봉은 값이 계속 바뀌니 빼요.
        last = min(now.replace(second=0, microsecond=0) - timedelta(minutes=1), datetime.combine(today, SESSION_END, KST))
        errors = []
        if last >= start:
            minute = int((last - start).total_seconds() // 60)
            for symbol, name in SYMBOLS:
                have = self.bars.get(symbol, {})
                recent = have and minute - max(have) < RECENT - 5
                try:
                    candles = fetch_candles(self.client, symbol, RECENT if recent else FULL_DAY + 29)
                    new = {
                        int((b.start - start).total_seconds() // 60): [b.open, b.high, b.low, b.close, b.volume]
                        for b in bars_for_day(candles, today, last)
                    }
                except (tc.ConfigError, tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
                    errors.append(f"{name}: {error}")
                    continue
                with self.lock:
                    self.bars[symbol] = {**have, **new}
        with self.lock:
            self.error = errors[0] if errors else None
            if len(errors) < len(SYMBOLS):
                self.updated = now.isoformat(timespec="seconds")
        data = self.payload()
        if self.snapshot and data["stocks"] and not errors:
            text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            self.snapshot.write_text(f"window.LIVE_SNAPSHOT={text};\n", encoding="utf-8")

    def payload(self) -> dict[str, Any]:
        with self.lock:
            stocks = {
                f"s{symbol}": {"name": name, "bars": [self.bars[symbol].get(t) for t in range(max(self.bars[symbol]) + 1)]}
                for symbol, name in SYMBOLS
                if self.bars.get(symbol)
            }
            return {
                "date": self.day.isoformat() if self.day else None,
                "updated": self.updated,
                "error": self.error,
                "stocks": stocks,
            }

    def done(self) -> bool:
        return self.day == datetime.now(KST).date() and all(
            FULL_DAY - 1 in self.bars.get(symbol, {}) for symbol, _ in SYMBOLS
        )

    def loop(self) -> None:
        while True:
            if not self.done():
                try:
                    self.refresh(datetime.now(KST))
                except Exception as error:  # 한 번 실패해도 다음 분에 다시 받아요.
                    self.error = f"시세를 정리하지 못했어요: {error}"
                print(f"{datetime.now(KST):%H:%M:%S} 종목 {len(self.bars)}개" + (f" · {self.error}" if self.error else ""), flush=True)
            # 매분 5초에 맞춰서, 방금 끝난 1분봉을 받아요.
            clock.sleep(60 - (clock.time() - 5) % 60)


class Report:
    """테스트, AI 추천, 퀴즈, 모의매매 결과를 모아요. 같은 id로 다시 오면 나중 것을 보여줘요."""

    FIELDS = ("id", "when", "kind", "rule", "result", "note")
    QUIZ = ("first", "second", "missed", "cards", "explain", "decision", "why")

    def __init__(self, path: Path = REPORT, results: Path = ROOT / "output") -> None:
        self.path, self.results = path, results
        self.lock = threading.Lock()

    def add(self, item: Any) -> None:
        if not isinstance(item, dict) or not item.get("id") or not item.get("kind"):
            raise ValueError
        row = {key: str(item.get(key) or "")[:500] for key in self.FIELDS + (self.QUIZ if item["kind"] == "퀴즈" else ())}
        row["when"] = row["when"] or datetime.now(KST).strftime("%Y-%m-%d %H:%M")
        with self.lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as file:
                file.write(json.dumps(row, ensure_ascii=False) + "\n")

    def evaluations(self) -> list[dict[str, str]]:
        """run_daytrading_live.py가 하루를 마치고 남긴 평가 결과예요."""
        rows = []
        for path in sorted(self.results.glob("live_*.json")):
            if not re.fullmatch(r"live_\d{4}-\d\d-\d\d\.json", path.name):
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                total = data["합계"]
                if data["부분 실행"]:
                    continue
                rows.append({
                    "id": f"eval|{data['날짜']}", "when": data["실행 시각(KST)"][:16].replace("T", " "), "kind": "3개월 평가",
                    "rule": "기본 규칙", "result": f"{total['수익률']:+.2%}, {total['매수 건수']}번 사고 {total['매도 건수']}번 팖",
                    "note": f"{data['날짜']} 하루 결과",
                })
            except (OSError, ValueError, KeyError, TypeError):
                continue
        return rows

    def rows(self) -> list[dict[str, str]]:
        items = {row["id"]: row for row in self.evaluations()}
        with self.lock:
            lines = self.path.read_text(encoding="utf-8").splitlines() if self.path.exists() else []
        for line in lines:
            try:
                row = json.loads(line)
                items[row["id"]] = row
            except (ValueError, KeyError, TypeError):
                continue
        return sorted(items.values(), key=lambda row: row.get("when", ""), reverse=True)


def allowed(path: str) -> bool:
    """앱과 발표 화면만 보여줘요. .env 같은 다른 파일은 열어 주지 않아요."""
    try:
        parts = Path(path).resolve().relative_to(ROOT).parts
    except ValueError:
        return False
    return parts[:1] in (("app",), ("talk",)) or parts == ("work", "learning.html")


def make_handler(feed: Feed, report: Report | None = None) -> type[SimpleHTTPRequestHandler]:
    report = report or Report()
    actions = {"/api/ai/coach": upstage_ai.coach, "/api/ai/quiz": upstage_ai.quiz, "/api/ai/explain": upstage_ai.explain}

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, directory=str(ROOT), **kwargs)

        def log_message(self, *_: Any) -> None:
            pass

        def end_headers(self) -> None:
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def local(self) -> bool:
            return self.headers.get("Host", "").split(":")[0] in {"127.0.0.1", "localhost"}

        def send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:
            # 다른 웹사이트가 이 서버로 AI를 부르거나 기록을 남기지 못하게 막아요.
            origin = self.headers.get("Origin")
            if not self.local() or (origin and origin != f"http://{self.headers['Host']}") or self.headers.get_content_type() != "application/json":
                self.send_error(403)
                return
            try:
                size = int(self.headers.get("Content-Length", ""))
                if not 0 < size <= 64_000:
                    raise ValueError
                data = json.loads(self.rfile.read(size))
                if self.path == "/api/report":
                    report.add(data)
                    self.send_json({"ok": True})
                elif self.path in actions:
                    self.send_json(actions[self.path](data))
                else:
                    self.send_error(404)
            except upstage_ai.AIError as error:
                self.send_json({"error": str(error)}, 502)
            except (ValueError, TypeError, KeyError, AttributeError):
                self.send_json({"error": "보낸 내용을 읽지 못했어요."}, 400)
            except OSError as error:
                self.send_json({"error": f"리포트를 저장하지 못했어요: {error.strerror}"}, 500)

        def do_GET(self) -> None:
            if not self.local():
                self.send_error(403)
            elif self.path == "/api/live":
                self.send_json(feed.payload())
            elif self.path == "/api/report":
                self.send_json(report.rows())
            elif self.path == "/":
                self.send_response(302)
                self.send_header("Location", "/app/")
                self.end_headers()
            else:
                super().do_GET()

        def send_head(self) -> Any:
            if not allowed(self.translate_path(self.path)):
                self.send_error(404)
                return None
            return super().send_head()

    return Handler


def main() -> int:
    parser = argparse.ArgumentParser(description="오늘 실시간 탭 서버")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    try:
        feed = Feed(tc.TossClient.from_env(ROOT / ".env"))
    except tc.ConfigError as error:
        print(f"오류: {error}")
        return 2
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(feed))
    threading.Thread(target=feed.loop, daemon=True).start()
    print(f"http://127.0.0.1:{args.port}/app/#live 를 열어 주세요. 끝내려면 Ctrl+C를 누르세요.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("서버를 껐어요.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
