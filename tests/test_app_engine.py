"""앱 엔진(app/engine.js)과 파이썬 엔진이 같은 결과를 내는지 확인해요.

기본은 종목마다 최근 3일만 봐요. 전체 날짜는 APP_ENGINE_FULL=1로 돌려요.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import unittest
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backtest_conditions import EXPECTED_BARS, KST, SYMBOLS, load_bars  # noqa: E402
from compare_hold import hold_asset  # noqa: E402
from daytrading.engine import SESSION_START, Config, Engine  # noqa: E402

# 첫 판단 전 끊김, 장중 끊김(보유 중일 수 있음)
GAPS = (None, (90, 100), (240, 250))
UNTILS = (60, 107, 200, 245, 330, 369)
STOPS = (0.005, 0.01, 0.02)
# 앱에서 바꿀 수 있는 규칙이에요. 조건을 하나씩, 그리고 섞어서 봐요.
RULES = (
    {"stopLoss": 0.03, "target": 0.05, "volumeMultiple": 1, "maxEntries": 3},
    {"stopLoss": 0.02, "target": 0.03, "volumeMultiple": 3, "maxEntries": 1},
    {"useVwap": 0, "volumeMultiple": 0},
    {"useTrend": 0, "breakout": 1},
    {"rsiMax": 60, "maxGap": 0.01, "volumeMultiple": 0},
    {"buyFrom": 180, "buyUntil": 240, "target": 0},
    {"trail": 0.005, "target": 0, "stopLoss": 0.02},
    {"maxHold": 30, "volumeMultiple": 1, "trail": 0.01},
    {"useVwap": 0, "useTrend": 0, "volumeMultiple": 2, "breakout": 1, "rsiMax": 80, "maxGap": 0.02,
     "buyUntil": 180, "maxEntries": 2, "stopLoss": 0.015, "target": 0.02, "trail": 0.01, "maxHold": 60},
)
BASE = {"stopLoss": 0.01, "target": 0.015, "volumeMultiple": 1.5, "maxEntries": 3, "useVwap": 1, "useTrend": 1, "breakout": 0,
        "rsiMax": 0, "maxGap": 0, "buyFrom": 105, "buyUntil": 355, "trail": 0, "maxHold": 0}


def run_rule(bars: list, start: datetime, changed: dict) -> object:
    """평가에 쓰는 파이썬 엔진은 고치지 않고, 새 조건을 밖에서 따로 구현해 앱과 비교해요."""
    rule = {**BASE, **changed}
    engine = Engine(bars, config=Config(stop_loss=rule["stopLoss"], target=rule["target"] or 9, max_entries=rule["maxEntries"], require_conditions=False))
    minute = {b.start: b for b in bars}
    judged: list[dict] = []
    record, check, enter = engine._event, engine._check_exit, engine._enter
    holding: dict = {}

    def event(name: str, moment: datetime, **detail: object) -> None:
        if name == "JUDGMENT":
            judged.append(detail)
        record(name, moment, **detail)

    def gate(moment: datetime) -> bool:
        j, t = judged[-1], int((moment - start).total_seconds() // 60)
        closes = [minute[start + timedelta(minutes=m)].close for m in range(4, t, 5)][-15:]
        moves = [b - a for a, b in zip(closes, closes[1:])]
        up, total = sum(m for m in moves if m > 0), sum(abs(m) for m in moves)
        rsi = 100 * up / total if total else 50
        morning = max(minute[start + timedelta(minutes=m)].high for m in range(60))
        return (
            (not rule["useVwap"] or j["close"] > j["vwap"])
            and (not rule["useTrend"] or j["avg5"] > j["avg20"])
            and (not rule["volumeMultiple"] or j["volume_multiple"] >= rule["volumeMultiple"])
            and (not rule["breakout"] or j["close"] > morning)
            and (not rule["rsiMax"] or rsi < rule["rsiMax"])
            and (not rule["maxGap"] or j["close"] / j["vwap"] - 1 <= rule["maxGap"])
            and rule["buyFrom"] <= t <= rule["buyUntil"]
        )

    def entering(moment: datetime, bar: object, reason: str) -> None:
        enter(moment, bar, reason)
        holding.update(at=moment, top=max(engine.avg_price or 0, bar.high))

    def exit_reason(moment: datetime, bar: object) -> str | None:
        reason = check(moment, bar)
        if reason != "손절":
            if rule["trail"] and bar.low <= holding["top"] * (1 - rule["trail"]):
                reason = "추적 손절"
            elif reason is None and rule["maxHold"] and moment - holding["at"] >= timedelta(minutes=rule["maxHold"]):
                reason = "시간 청산"
        holding["top"] = max(holding["top"], bar.high)
        return reason

    engine._event, engine.gate, engine._enter, engine._check_exit = event, gate, entering, exit_reason
    return engine.run(start)


def compare(symbol: str, full: bool) -> tuple[int, int, list[str]]:
    days = {}
    for folder in ("minute", "minute_test"):
        path = ROOT / "data" / folder / f"{symbol}.csv"
        if path.exists():
            days.update({d: b for d, b in load_bars(path).items() if len(b) == EXPECTED_BARS})
    names = sorted(days) if full else sorted(days)[-3:]
    cases = [(i, stop, True, gap, None) for i in range(len(names)) for stop in STOPS for gap in GAPS]
    cases = [(*c, None) for c in cases]
    cases += [(i, stop, False, None, None, None) for i in range(len(names)) for stop in STOPS]
    # 장중까지만 돌린 경우(실시간 탭)
    cases += [(i, 0.01, True, gap, until, None) for i in range(len(names)) for gap in GAPS for until in UNTILS]
    cases += [(i, r.get("stopLoss", 0.01), True, None, None, r) for i in range(len(names)) for r in RULES]
    payload = {
        "days": [[[b.open, b.high, b.low, b.close, b.volume] for b in days[n]] for n in names],
        "cases": cases,
    }
    done = subprocess.run(
        ["node", str(ROOT / "tests" / "app_engine_runner.js")],
        input=json.dumps(payload), capture_output=True, text=True, check=True,
    )
    trades = 0
    problems = []
    for case, (status, final, app_trades, app_hold) in zip(cases, json.loads(done.stdout), strict=True):
        index, stop, conditions, gap, until, rule = case
        day = names[index]
        bars = [b for t, b in enumerate(days[day]) if not (gap and gap[0] <= t < gap[1])]
        start = datetime.combine(day, SESSION_START, KST)
        result = run_rule(bars, start, rule) if rule else Engine(bars, config=Config(stop_loss=stop, require_conditions=conditions)).run(
            start, until=None if until is None else start + timedelta(minutes=until)
        )
        expected = [
            [t.side, int((t.time - start).total_seconds() // 60), t.price, t.shares, t.fee, t.tax, t.reason]
            for t in result.trades
        ]
        trades += len(expected)
        hold = hold_asset(bars[0].open, bars[-1].close) - 10_000_000
        same = abs(app_hold - hold) < 0.01 and status == result.status and abs(final - result.final_asset) < 0.01 and len(expected) == len(app_trades)
        for mine, theirs in zip(app_trades, expected):
            same = same and mine[:2] == theirs[:2] and mine[6] == theirs[6]
            same = same and all(abs(a - b) < 0.01 for a, b in zip(mine[2:6], theirs[2:6]))
        if not same:
            problems.append(f"{symbol} {day} {case[1:]}")
    return len(cases), trades, problems


@unittest.skipUnless(shutil.which("node"), "node가 있어야 해요")
@unittest.skipUnless((ROOT / "data" / "minute").exists(), "1분봉 자료가 있어야 해요")
class AppEngineTest(unittest.TestCase):
    def test_same_result_as_python_engine(self) -> None:
        full = os.environ.get("APP_ENGINE_FULL") == "1"
        with ProcessPoolExecutor(max_workers=min(5, os.cpu_count() or 1)) as pool:
            results = list(pool.map(compare, [s for s, _ in SYMBOLS], [full] * len(SYMBOLS)))
        problems = [p for r in results for p in r[2]]
        print(f"앱 엔진 대조: {sum(r[0] for r in results)}건, 체결 {sum(r[1] for r in results)}개, 불일치 {len(problems)}건")
        self.assertEqual(problems, [])


if __name__ == "__main__":
    unittest.main()
