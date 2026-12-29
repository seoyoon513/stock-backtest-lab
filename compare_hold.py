"""60거래일 동안 '그냥 보유'했을 때와 봇의 결과를 비교해요.

첫날 09:00 시가에 종목마다 자산의 40%를 사서 마지막 날 15:10 종가로 평가해요.
매수 수수료만 빼고, 아직 팔지 않았으니 매도 비용은 넣지 않아요(매매 규칙 v1의 비교 방식).
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from backtest_conditions import START_CASH, SYMBOLS, load_bars

ROOT = Path(__file__).resolve().parent
RESULT = ROOT / "output" / "backtest_conditions_2026-09-28_2026-12-23.json"
BUY_FEE = 0.00015


def hold_asset(open_price: float, last_price: float, cash: float = START_CASH) -> float:
    shares = int(cash * 0.40 // (open_price * (1 + BUY_FEE)))
    return cash - shares * open_price * (1 + BUY_FEE) + shares * last_price


def main() -> None:
    result = json.loads(RESULT.read_text(encoding="utf-8"))
    first, last = (date.fromisoformat(result["날짜"][i]) for i in (0, -1))
    total = 0.0
    for symbol, name in SYMBOLS:
        days = load_bars(ROOT / "data" / "minute" / f"{symbol}.csv")
        asset = hold_asset(days[first][0].open, days[last][-1].close)
        total += asset
        print(f"{name}: {asset - START_CASH:+,.0f}원")
    start = START_CASH * len(SYMBOLS)
    print(f"그냥 보유 합계({first}~{last}): {total - start:+,.0f}원 ({total / start - 1:+.2%})")
    print(f"이 봇 합계: {result['합계']['전략(조건 있음)·비용 포함']['수익률']:+.2%}")


if __name__ == "__main__":
    main()
