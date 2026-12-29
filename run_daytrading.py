#!/usr/bin/env python3
"""10개 종목에 v2.2 데이트레이딩 규칙을 하루치 1분봉으로 적용해요.

실제 주문·계좌·자금은 쓰지 않고, 토스증권 Open API의 1분봉만 읽어요.
결과는 가상 시뮬레이션이며 성과 평가가 아니에요.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any

import toss_client as tc
from daytrading.engine import Bar, Config, Engine, EngineResult

KST = timezone(timedelta(hours=9))
SESSION_START = time(9, 0)
SESSION_END = time(15, 10)
SESSION_END_EXCLUSIVE = time(15, 11)
DEFAULT_CASH = 10_000_000
DEFAULT_BARS = 1200

SYMBOLS = [
    ("005930", "삼성전자"),
    ("000660", "SK하이닉스"),
    ("005380", "현대자동차"),
    ("051910", "LG화학"),
    ("105560", "KB금융"),
    ("035420", "NAVER"),
    ("006400", "삼성SDI"),
    ("012330", "현대모비스"),
    ("000810", "삼성화재"),
    ("051900", "LG생활건강"),
]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="10개 종목에 데이트레이딩 규칙을 적용해요.")
    parser.add_argument("--date", default="2026-12-24", help="시뮬레이션할 날짜(YYYY-MM-DD)")
    parser.add_argument("--output", type=Path, default=None, help="결과 JSON 경로")
    parser.add_argument("--log", type=Path, default=None, help="결과 JSONL 경로")
    parser.add_argument("--cash", type=float, default=DEFAULT_CASH, help="종목별 가상 자금")
    parser.add_argument("--bars", type=int, default=DEFAULT_BARS, help="종목당 가져올 1분봉 최대 수")
    return parser.parse_args(argv)


def fetch_candles(client: tc.TossClient, symbol: str, max_bars: int) -> list[dict[str, Any]]:
    raw: list[dict[str, Any]] = []
    before: str | None = None
    while len(raw) < max_bars:
        batch, next_before = client.get_candles(
            symbol,
            interval="1m",
            count=min(200, max_bars - len(raw)),
            before=before,
        )
        if not batch:
            break
        raw.extend(batch)
        if not next_before:
            break
        before = next_before
    return raw


def bars_for_day(
    candles: list[dict[str, Any]],
    target: date,
) -> list[Bar]:
    """1분봉 시각을 봉 시작 시각으로 써서 09:00~15:10 봉만 골라요."""

    bars: dict[datetime, Bar] = {}
    for candle in candles:
        start = datetime.fromisoformat(candle["timestamp"].replace("Z", "+00:00")).astimezone(KST)
        end = start + timedelta(minutes=1)
        if start.date() != target or not (SESSION_START <= start.time() < SESSION_END_EXCLUSIVE):
            continue
        if start in bars:
            raise tc.DataQualityError(f"{start.isoformat()} 1분봉이 중복됐어요.")

        open_price = float(candle["openPrice"])
        high_price = float(candle["highPrice"])
        low_price = float(candle["lowPrice"])
        close_price = float(candle["closePrice"])
        volume = float(candle["volume"])
        if min(open_price, high_price, low_price, close_price) <= 0 or volume < 0:
            raise tc.DataQualityError(f"{start.date()} 가격이나 거래량이 0 이하예요.")
        if low_price > min(open_price, close_price) or high_price < max(open_price, close_price):
            raise tc.DataQualityError(f"{start.date()} OHLC가 서로 맞지 않아요.")

        bars[start] = Bar(
            start=start,
            end=end,
            open=open_price,
            high=high_price,
            low=low_price,
            close=close_price,
            volume=volume,
        )
    return [bars[key] for key in sorted(bars)]


def trade_to_dict(trade: Any) -> dict[str, Any]:
    return {
        "구분": "매수" if trade.side == "BUY" else "매도",
        "시각": trade.time.isoformat(timespec="seconds"),
        "가격": round(trade.price, 2),
        "수량": trade.shares,
        "금액": round(trade.amount, 2),
        "수수료": round(trade.fee, 2),
        "세금": round(trade.tax, 2),
        "사유": trade.reason,
        "손익": round(trade.pnl, 2) if trade.pnl is not None else None,
    }


def result_to_dict(
    symbol: str,
    name: str,
    bars: list[Bar],
    result: EngineResult,
    expected_bars: int,
) -> dict[str, Any]:
    start_asset = result.start_asset if result.start_asset is not None else DEFAULT_CASH
    final_asset = result.final_asset if result.final_asset is not None else start_asset
    pnl = final_asset - start_asset
    missing = max(0, expected_bars - len(bars))
    return {
        "종목": f"{name}({symbol})",
        "심볼": symbol,
        "상태": result.status,
        "시작 자산": round(start_asset, 2),
        "최종 자산": round(final_asset, 2),
        "손익": round(pnl, 2),
        "수익률": round(pnl / start_asset, 6) if start_asset else None,
        "진입 횟수": result.entry_count,
        "보유 주식": result.shares,
        "평균 단가": round(result.avg_price, 2) if result.avg_price is not None else None,
        "매수 잠금": result.locked_buys,
        "정지": result.stopped,
        "미청산": result.unclear,
        "체결": [trade_to_dict(trade) for trade in result.trades],
        "메시지": result.messages,
        "데이터": {
            "봉 수": len(bars),
            "필요한 봉 수": expected_bars,
            "누락 봉": missing,
            "첫 봉": bars[0].start.isoformat(timespec="minutes") if bars else None,
            "마지막 봉": bars[-1].start.isoformat(timespec="minutes") if bars else None,
        },
    }


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        target = date.fromisoformat(args.date)
    except ValueError:
        print("오류: 날짜는 YYYY-MM-DD 형식으로 입력해 주세요.", file=sys.stderr)
        return 2

    output = args.output or Path(f"output/daytrading_{target}.json")
    log = args.log or output.with_suffix(".jsonl")
    day_start = datetime.combine(target, SESSION_START, KST)
    expected_bars = int(
        (datetime.combine(target, SESSION_END_EXCLUSIVE, KST) - day_start).total_seconds() // 60
    )

    try:
        client = tc.TossClient.from_env()
    except tc.ConfigError as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    results: list[dict[str, Any]] = []
    for symbol, name in SYMBOLS:
        try:
            candles = fetch_candles(client, symbol, args.bars)
            bars = bars_for_day(candles, target)
            if not bars:
                raise tc.DataQualityError("해당 날짜의 1분봉이 없어요.")
            result = Engine(bars, config=Config(start_cash=args.cash)).run(day_start)
            results.append(result_to_dict(symbol, name, bars, result, expected_bars))
        except (tc.ConfigError, tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
            results.append(
                {
                    "종목": f"{name}({symbol})",
                    "심볼": symbol,
                    "상태": "오류",
                    "오류": str(error),
                }
            )

    total_start = sum(item.get("시작 자산", 0) for item in results)
    total_final = sum(item.get("최종 자산", 0) for item in results)
    total_pnl = total_final - total_start
    buys = sum(1 for item in results for trade in item.get("체결", []) if trade["구분"] == "매수")
    sells = sum(1 for item in results for trade in item.get("체결", []) if trade["구분"] == "매도")
    summary = {
        "실행 시각(KST)": datetime.now(KST).isoformat(timespec="seconds"),
        "날짜": target.isoformat(),
        "규칙": "데이트레이딩 v2.2 (1분봉/5분봉, 09:00~15:10)",
        "종목 수": len(results),
        "종목별 가상 자금": args.cash,
        "데이터": "토스증권 OpenAPI 1분봉",
        "주문 사용": False,
        "결과": results,
        "합계": {
            "시작 자산": round(total_start, 2),
            "최종 자산": round(total_final, 2),
            "손익": round(total_pnl, 2),
            "수익률": round(total_pnl / total_start, 6) if total_start else None,
            "매수 건수": buys,
            "매도 건수": sells,
            "진입 종목 수": sum(1 for item in results if item.get("진입 횟수", 0) > 0),
            "정지 종목 수": sum(1 for item in results if item.get("정지")),
            "미청산 종목 수": sum(1 for item in results if item.get("미청산")),
            "오류 종목 수": sum(1 for item in results if item.get("상태") == "오류"),
        },
        "안내": "실제 주문·실계좌·실제 자금은 사용하지 않았어요. 1분봉으로 가상 매매를 시뮬레이션한 결과이며 성과 평가가 아니에요.",
    }

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    with log.open("a", encoding="utf-8") as handle:
        for item in results:
            handle.write(json.dumps(item, ensure_ascii=False) + "\n")

    for item in results:
        if item.get("상태") == "오류":
            print(f"{item['종목']}: 오류 - {item.get('오류')}")
        else:
            print(
                f"{item['종목']}: {item['상태']} 진입 {item['진입 횟수']}회, "
                f"체결 {len(item['체결'])}건, 최종 자산 {item['최종 자산']:,.0f}원, "
                f"손익 {item['손익']:,.0f}원"
            )
    print(f"합계: 최종 자산 {total_final:,.0f}원, 손익 {total_pnl:,.0f}원")
    print(f"결과 저장: {output}")
    print(f"기록: {log}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())