"""시연 앱이 읽을 app/data.local.js를 만들어요.

토스 시세가 들어가므로 이 파일은 .gitignore에 있고 GitHub에 올리지 않아요.
data/minute, data/minute_test, data/minute_new 폴더의 1분봉 CSV를 읽어요.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from backtest_conditions import EXPECTED_BARS, SYMBOLS, load_bars

ROOT = Path(__file__).resolve().parent
# 60일 테스트에 쓰는 기간이에요. backtest_conditions.py의 기간과 같아요.
TEST_DAYS = ["2026-09-28", "2026-12-23"]
FOLDERS = ("data/minute", "data/minute_test", "data/minute_new")


def number(value: float) -> float | int:
    return int(value) if value == int(value) else value


def main() -> None:
    parser = argparse.ArgumentParser(description="시연 앱 데이터 만들기")
    parser.add_argument("--days", type=int, default=61, help="최근 며칠을 넣을지")
    args = parser.parse_args()

    stocks = {}
    for symbol, name in SYMBOLS:
        days = {}
        for folder in FOLDERS:
            path = ROOT / folder / f"{symbol}.csv"
            if path.exists():
                for day, bars in load_bars(path).items():
                    if len(bars) == EXPECTED_BARS:
                        days[day.isoformat()] = [
                            [number(v) for v in (b.open, b.high, b.low, b.close, b.volume)] for b in bars
                        ]
        recent = sorted(days)[-args.days :]
        # 숫자만 있는 키는 브라우저가 순서를 바꿔서 글자를 붙여요.
        stocks[f"s{symbol}"] = {"name": name, "days": {day: days[day] for day in recent}}

    data = {"source": "토스증권 1분봉", "sample": False, "testDays": TEST_DAYS, "stocks": stocks}
    output = ROOT / "app" / "data.local.js"
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    output.write_text(f"window.MARKET_DATA={text};\n", encoding="utf-8")
    all_days = sorted({day for stock in stocks.values() for day in stock["days"]})
    print(f"{output.relative_to(ROOT)}: 종목 {len(stocks)}개, {all_days[0]}~{all_days[-1]}, {output.stat().st_size / 1e6:.1f}MB")


if __name__ == "__main__":
    main()
