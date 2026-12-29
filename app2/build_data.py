#!/usr/bin/env python3
"""app/의 토스증권 1분봉을 app2 형식으로 변환해 data.local.js와 live.json/live.local.js를 만든다.

app2 폴더에서 `python3 build_data.py`로 실행해요.
"""
from __future__ import annotations

import json
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent / "app"
OUT_DIR = Path(__file__).resolve().parent
DAY_COUNT = 60


def load_js(path: Path, var: str):
    text = path.read_text(encoding="utf-8")
    prefix = "window." + var
    if prefix not in text:
        raise SystemExit(f"{path}에서 window.{var}를 찾지 못했어요.")
    payload = text.split(prefix, 1)[1].lstrip()
    if payload.startswith("="):
        payload = payload[1:]
    return json.loads(payload.rstrip().rstrip(";"))


def bars6(bars):
    """Convert [open, high, low, close, volume] to [minute, open, high, low, close, volume]."""
    return [[540 + i, float(b[0]), float(b[1]), float(b[2]), float(b[3]), float(b[4])] for i, b in enumerate(bars)]


def main() -> None:
    market = load_js(APP_DIR / "data.local.js", "MARKET_DATA")
    live = load_js(APP_DIR / "live.local.js", "LIVE_SNAPSHOT")

    all_days = list(next(iter(market["stocks"].values()))["days"].keys())
    dates = all_days[:DAY_COUNT]
    if len(dates) != DAY_COUNT:
        raise SystemExit(f"app/ 데이터가 60거래일보다 짧아요: {len(dates)}일")

    stocks = []
    for symbol, stock in market["stocks"].items():
        days = []
        for day in dates:
            bars = stock.get("days", {}).get(day)
            if bars:
                days.append([day, bars6(bars)])
        stocks.append({"symbol": symbol, "name": stock["name"], "days": days})

    data_payload = {
        "source": "토스증권 1분봉",
        "sample": False,
        "testDays": market.get("testDays", ["2026-09-28", "2026-12-23"]),
        "period": {"start": dates[0], "end": dates[-1], "days": len(dates)},
        "days": dates,
        "stocks": stocks,
    }
    (OUT_DIR / "data.local.js").write_text(
        "// app/data.local.js의 토스증권 1분봉을 app2 형식으로 변환한 파일이에요.\n"
        "window.APP2_DATA = " + json.dumps(data_payload, separators=(",", ":"), ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )

    live_stocks = []
    for symbol, stock in live["stocks"].items():
        live_stocks.append({"symbol": symbol, "name": stock["name"], "date": live["date"], "bars": bars6(stock["bars"])})
    snapshot = {
        "date": live["date"],
        "updated": live.get("updated"),
        "asOf": live.get("updated"),
        "source": "토스증권 1분봉",
        "live": False,
        "stocks": live_stocks,
    }
    (OUT_DIR / "live.json").write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    (OUT_DIR / "live.local.js").write_text(
        "// app/live.local.js의 토스 스냅샷을 app2 형식으로 변환한 파일이에요.\n"
        "window.APP2_LIVE_SNAPSHOT = " + json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )
    print(
        f"wrote data.local.js ({len(stocks)} stocks, {len(dates)} days, "
        f"{sum(len(s['days']) for s in stocks)} stock-days), live.local.js and live.json "
        f"({live['date']} {len(live_stocks)} stocks)"
    )


if __name__ == "__main__":
    main()