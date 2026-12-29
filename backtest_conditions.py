#!/usr/bin/env python3
"""v2.2 데이트레이딩 규칙을 과거 60거래일에 적용하고 '조건 없이 매수'와 비교해요.

실제 주문·계좌·자금은 쓰지 않고, 토스증권 OpenAPI에서 받은 1분봉으로 가상
시뮬레이션만 해요. 비용은 수수료·세금·슬리피지를 포함한 순액으로 계산해요.
"""

from __future__ import annotations

import argparse
import csv
import json
import statistics
from collections import defaultdict
from dataclasses import replace
from datetime import date, datetime, time as dt_time, timedelta, timezone
from pathlib import Path
from typing import Any

from daytrading.engine import Bar, Config, Engine

KST = timezone(timedelta(hours=9))
SESSION_START = dt_time(9, 0)
SESSION_END = dt_time(15, 10)
EXPECTED_BARS = 371
START_CASH = 10_000_000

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

VARIANTS = [
    ("전략(조건 있음)·비용 포함", True, True),
    ("무조건 매수(조건 없음)·비용 포함", False, True),
    ("전략(조건 있음)·비용 전", True, False),
    ("무조건 매수(조건 없음)·비용 전", False, False),
]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="v2.2 규칙과 무조건 매수를 60거래일에 비교해요.")
    parser.add_argument("--start", default="2026-09-28", help="시작 날짜(YYYY-MM-DD)")
    parser.add_argument("--end", default="2026-12-23", help="끝 날짜(YYYY-MM-DD)")
    parser.add_argument("--data-dir", type=Path, default=Path("data/minute"), help="1분봉 CSV 폴더")
    parser.add_argument("--output", type=Path, default=Path("output/backtest_conditions.json"), help="결과 JSON")
    parser.add_argument("--limit-days", type=int, default=0, help="앞에서 며칠만 시험(0이면 전체)")
    return parser.parse_args(argv)


def load_bars(path: Path) -> dict[date, list[Bar]]:
    by_day: dict[date, list[Bar]] = defaultdict(list)
    with path.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            stamp = datetime.fromisoformat(row["timestamp"])
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=KST)
            stamp = stamp.astimezone(KST)
            by_day[stamp.date()].append(
                Bar(
                    start=stamp,
                    end=stamp + timedelta(minutes=1),
                    open=float(row["open"]),
                    high=float(row["high"]),
                    low=float(row["low"]),
                    close=float(row["close"]),
                    volume=float(row["volume"]),
                )
            )
    return {day: sorted(bars, key=lambda bar: bar.start) for day, bars in by_day.items()}


def validate_days(days_by_stock: dict[str, dict[date, list[Bar]]]) -> tuple[list[date], dict[str, list[str]]]:
    """모든 종목에 같은 날짜를 쓰기 위해 유효한 날짜의 교집합을 써요."""

    valid_by_symbol: dict[str, set[date]] = {}
    issues: dict[str, list[str]] = {}
    for symbol, days in days_by_stock.items():
        valid: set[date] = set()
        problems: list[str] = []
        for day, bars in sorted(days.items()):
            if len(bars) != EXPECTED_BARS:
                problems.append(f"{day.isoformat()}: 봉 {len(bars)}개(필요 {EXPECTED_BARS}개)")
                continue
            if bars[0].start.time() != SESSION_START or bars[-1].start != datetime.combine(day, SESSION_END, KST):
                problems.append(f"{day.isoformat()}: 첫/마지막 봉이 09:00/15:10이 아니에요.")
                continue
            if any(bars[index + 1].start - bars[index].start != timedelta(minutes=1) for index in range(len(bars) - 1)):
                problems.append(f"{day.isoformat()}: 1분봉 간격이 끊겼어요.")
                continue
            valid.add(day)
        valid_by_symbol[symbol] = valid
        issues[symbol] = problems

    common = set.intersection(*valid_by_symbol.values()) if valid_by_symbol else set()
    ordered = sorted(common)
    return ordered, issues


def round_trips(trades: list[Any]) -> list[float]:
    """매수와 매도 순서를 짝지어 왕복 손익을 계산해요(매수 수수료 포함)."""

    results: list[float] = []
    pending_buy: tuple[float, float] | None = None
    for trade in trades:
        if trade.side == "BUY":
            pending_buy = (trade.amount, trade.fee)
        elif trade.side == "SELL" and pending_buy is not None:
            proceeds = trade.amount - trade.fee - trade.tax
            results.append(proceeds - (pending_buy[0] + pending_buy[1]))
            pending_buy = None
    return results


def make_config(*, require_conditions: bool, with_costs: bool) -> Config:
    config = Config(require_conditions=require_conditions)
    if not with_costs:
        config = replace(
            config,
            buy_fee=0.0,
            sell_fee=0.0,
            sell_tax=0.0,
            slippage=0.0,
        )
    return config


def run_sequence(
    days: list[date],
    bars_by_day: dict[date, list[Bar]],
    config: Config,
    start_cash: float,
) -> dict[str, Any]:
    cash = start_cash
    equity = [cash]
    records: list[dict[str, Any]] = []

    for day in days:
        bars = bars_by_day[day]
        result = Engine(bars, config=config, initial_cash=cash).run(
            datetime.combine(day, SESSION_START, KST)
        )
        final_cash = result.final_asset if result.final_asset is not None else cash
        trades = result.trades
        trips = round_trips(trades)
        buys = sum(1 for trade in trades if trade.side == "BUY")
        sells = sum(1 for trade in trades if trade.side == "SELL")
        day_pnl = final_cash - cash
        records.append(
            {
                "날짜": day.isoformat(),
                "상태": result.status,
                "시작 자산": round(cash, 2),
                "최종 자산": round(final_cash, 2),
                "손익": round(day_pnl, 2),
                "수익률": round(day_pnl / cash, 6) if cash else None,
                "매수 건수": buys,
                "매도 건수": sells,
                "왕복 거래 수": len(trips),
                "왕복 손익 합": round(sum(trips), 2),
                "수수료 합": round(sum(trade.fee for trade in trades), 2),
                "세금 합": round(sum(trade.tax for trade in trades), 2),
                "손절 잠금": result.locked_buys,
                "정지": result.stopped,
                "미청산": result.unclear,
                "메시지": result.messages,
                "체결": [
                    {
                        "구분": "매수" if trade.side == "BUY" else "매도",
                        "시각": trade.time.isoformat(timespec="seconds"),
                        "가격": round(trade.price, 2),
                        "수량": trade.shares,
                        "금액": round(trade.amount, 2),
                        "수수료": round(trade.fee, 2),
                        "세금": round(trade.tax, 2),
                        "사유": trade.reason,
                    }
                    for trade in trades
                ],
            }
        )
        if result.unclear:
            raise RuntimeError(f"{day.isoformat()} 미청산이 생겨 뒷날을 이어 갈 수 없어요.")
        cash = final_cash
        equity.append(cash)

    return {"시작 자산": start_cash, "최종 자산": cash, "일별": records, "자산 경로": equity}


def summarize(sequence: dict[str, Any]) -> dict[str, Any]:
    records = sequence["일별"]
    wins = losses = flat = 0
    for record in records:
        buys = [trade for trade in record["체결"] if trade["구분"] == "매수"]
        sells = [trade for trade in record["체결"] if trade["구분"] == "매도"]
        index = 0
        for sell in sells:
            if index >= len(buys):
                break
            buy = buys[index]
            index += 1
            pnl = (
                sell["금액"] - sell["수수료"] - sell["세금"]
                - (buy["금액"] + buy["수수료"])
            )
            if pnl > 0:
                wins += 1
            elif pnl < 0:
                losses += 1
            else:
                flat += 1

    peak = sequence["자산 경로"][0]
    drawdown = 0.0
    for value in sequence["자산 경로"]:
        peak = max(peak, value)
        drawdown = min(drawdown, (value - peak) / peak if peak else 0.0)

    return {
        "시작 자산": round(sequence["시작 자산"], 2),
        "최종 자산": round(sequence["최종 자산"], 2),
        "손익": round(sequence["최종 자산"] - sequence["시작 자산"], 2),
        "수익률": round((sequence["최종 자산"] / sequence["시작 자산"] - 1), 6)
        if sequence["시작 자산"]
        else None,
        "왕복 거래 수": sum(record["왕복 거래 수"] for record in records),
        "승률": round(wins / (wins + losses + flat), 6) if (wins + losses + flat) else None,
        "이익 거래": wins,
        "손실 거래": losses,
        "본전 거래": flat,
        "최대 낙폭": round(drawdown, 6),
        "일수": len(records),
    }


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    start_day = date.fromisoformat(args.start)
    end_day = date.fromisoformat(args.end)
    if start_day > end_day:
        print("오류: 시작 날짜가 끝 날짜보다 늦어요.", file=__import__("sys").stderr)
        return 2

    days_by_stock: dict[str, dict[date, list[Bar]]] = {}
    names: dict[str, str] = {}
    for symbol, name in SYMBOLS:
        path = args.data_dir / f"{symbol}.csv"
        if not path.exists():
            print(f"오류: {path}가 없어요. 먼저 fetch_minute_history.py를 실행하세요.", file=__import__("sys").stderr)
            return 2
        days_by_stock[symbol] = load_bars(path)
        names[symbol] = name

    days, issues = validate_days(days_by_stock)
    days = [day for day in days if start_day <= day <= end_day]
    if args.limit_days:
        days = days[: args.limit_days]
    if not days:
        print("오류: 유효한 거래일이 없어요.", file=__import__("sys").stderr)
        return 2

    excluded = {symbol: problems for symbol, problems in issues.items() if problems}

    results: dict[str, dict[str, Any]] = {}
    for symbol, name in SYMBOLS:
        bars_by_day = days_by_stock[symbol]
        results[symbol] = {"이름": name, "변형": {}}
        for label, require_conditions, with_costs in VARIANTS:
            config = make_config(require_conditions=require_conditions, with_costs=with_costs)
            sequence = run_sequence(days, bars_by_day, config, START_CASH)
            results[symbol]["변형"][label] = {
                **summarize(sequence),
                "비용 포함": with_costs,
                "조건 사용": require_conditions,
                "일별": sequence["일별"],
            }

    def paired_effect(with_costs: bool) -> dict[str, Any]:
        strategy_label = "전략(조건 있음)·비용 포함" if with_costs else "전략(조건 있음)·비용 전"
        benchmark_label = "무조건 매수(조건 없음)·비용 포함" if with_costs else "무조건 매수(조건 없음)·비용 전"
        differences: list[float] = []
        for symbol in results:
            strategy_records = results[symbol]["변형"][strategy_label]["일별"]
            benchmark_records = results[symbol]["변형"][benchmark_label]["일별"]
            for strategy_record, benchmark_record in zip(strategy_records, benchmark_records):
                differences.append(strategy_record["손익"] - benchmark_record["손익"])
        return {
            "비교 일수": len(differences),
            "전략이 더 좋은 날": sum(1 for value in differences if value > 0),
            "전략이 더 나쁜 날": sum(1 for value in differences if value < 0),
            "같은 날": sum(1 for value in differences if value == 0),
            "평균 일별 차이": round(statistics.mean(differences), 2) if differences else None,
            "중앙값 일별 차이": round(statistics.median(differences), 2) if differences else None,
            "일별 차이 합": round(sum(differences), 2),
        }

    totals: dict[str, Any] = {}
    for label, _, _ in VARIANTS:
        final = sum(results[symbol]["변형"][label]["최종 자산"] for symbol in results)
        start = START_CASH * len(results)
        trades = sum(results[symbol]["변형"][label]["왕복 거래 수"] for symbol in results)
        wins = sum(results[symbol]["변형"][label]["이익 거래"] for symbol in results)
        losses = sum(results[symbol]["변형"][label]["손실 거래"] for symbol in results)
        flat = sum(results[symbol]["변형"][label]["본전 거래"] for symbol in results)
        # 일별 자산 경로를 종목별로 더해 전체 낙폭을 계산해요.
        daily: dict[str, float] = {}
        for symbol in results:
            for record in results[symbol]["변형"][label]["일별"]:
                daily[record["날짜"]] = daily.get(record["날짜"], 0.0) + record["최종 자산"]
        values = [start] + [daily.get(day.isoformat(), 0.0) for day in days]
        peak = values[0]
        drawdown = 0.0
        for value in values:
            peak = max(peak, value)
            drawdown = min(drawdown, (value - peak) / peak if peak else 0.0)
        totals[label] = {
            "시작 자산": round(start, 2),
            "최종 자산": round(final, 2),
            "손익": round(final - start, 2),
            "수익률": round(final / start - 1, 6) if start else None,
            "왕복 거래 수": trades,
            "승률": round(wins / (wins + losses + flat), 6) if (wins + losses + flat) else None,
            "이익 거래": wins,
            "손실 거래": losses,
            "본전 거래": flat,
            "최대 낙폭": round(drawdown, 6),
            "일수": len(days),
        }

    totals["조건 효과·비용 포함"] = paired_effect(True)
    totals["조건 효과·비용 전"] = paired_effect(False)

    output = {
        "규칙": "데이트레이딩 v2.2 (1분봉/5분봉, 09:00~15:10)",
        "기간": {"시작": args.start, "끝": args.end, "거래일": len(days)},
        "날짜": [day.isoformat() for day in days],
        "데이터": {
            "출처": "토스증권 OpenAPI 1분봉",
            "폴더": str(args.data_dir),
            "종목 수": len(results),
            "종목별 제외된 날": excluded,
        },
        "비용": {
            "매수 수수료": 0.00015,
            "매도 수수료": 0.00015,
            "매도 세금": 0.0020,
            "슬리피지": 0.00065,
            "호가 단위": 100,
        },
        "종목별": results,
        "합계": totals,
        "안내": "실제 주문·실계좌·실제 자금은 사용하지 않았어요. 가상 시뮬레이션이며 성과 평가가 아니에요.",
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"결과 저장: {args.output}")
    for label, _, _ in VARIANTS:
        item = totals[label]
        print(
            f"{label}: 최종 {item['최종 자산']:,.0f}원, 손익 {item['손익']:,.0f}원 "
            f"({item['수익률']:.4%}), 거래 {item['왕복 거래 수']}회, 승률 "
            f"{item['승률'] if item['승률'] is not None else 0:.2%}, 최대 낙폭 {item['최대 낙폭']:.2%}"
        )
    for label in ("조건 효과·비용 포함", "조건 효과·비용 전"):
        item = totals[label]
        print(
            f"{label}: 비교 {item['비교 일수']}일, 전략 우위 "
            f"{item['전략이 더 좋은 날']}일 / 열위 {item['전략이 더 나쁜 날']}일, "
            f"평균 차이 {item['평균 일별 차이']:,.0f}원, 중앙값 {item['중앙값 일별 차이']:,.0f}원"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())