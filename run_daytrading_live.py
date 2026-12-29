#!/usr/bin/env python3
"""장중 실시간 모의매매를 부분 실행으로 점검하고 결과를 저장해요.

실제 주문·계좌·자금은 쓰지 않고, 토스증권 OpenAPI의 1분봉만 읽어요.
장 마감 전에는 마지막 봉 종가로 평가하고, 15:10까지는 청산하지 않아요.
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
ASSET_CHANGE_THRESHOLD = 1000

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
    parser = argparse.ArgumentParser(description="장중 실시간 모의매매를 점검해요.")
    parser.add_argument("--date", default=None, help="대상 날짜(YYYY-MM-DD, 기본은 오늘 KST)")
    parser.add_argument("--until", default=None, help="마지막 봉 시각(HH:MM 또는 now, 기본은 직전 완료 봉)")
    parser.add_argument("--output", type=Path, default=None, help="결과 JSON 경로")
    parser.add_argument("--state", type=Path, default=None, help="변경 감지 상태 JSON 경로")
    parser.add_argument("--log", type=Path, default=None, help="실행 기록 JSONL 경로")
    parser.add_argument("--cash", type=float, default=DEFAULT_CASH, help="종목별 가상 자금")
    parser.add_argument("--bars", type=int, default=DEFAULT_BARS, help="종목당 가져올 1분봉 최대 수")
    return parser.parse_args(argv)


def parse_until(value: str | None, now: datetime, target: date) -> datetime:
    session_start = datetime.combine(target, SESSION_START, KST)
    session_end = datetime.combine(target, SESSION_END, KST)
    if value is None or value.lower() == "now":
        if now.time() >= SESSION_END:
            return session_end
        completed = now.replace(second=0, microsecond=0) - timedelta(minutes=1)
        return max(session_start, completed)
    try:
        hour, minute = (int(part) for part in value.split(":"))
    except ValueError as error:
        raise ValueError("until은 HH:MM 또는 now 형식으로 입력해 주세요.") from error
    candidate = datetime.combine(target, time(hour, minute), KST)
    return min(candidate, session_end)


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
    until: datetime,
) -> list[Bar]:
    """1분봉 시각을 봉 시작 시각으로 써서 09:00부터 until까지 봉만 골라요."""

    session_start = datetime.combine(target, SESSION_START, KST)
    bars: dict[datetime, Bar] = {}
    for candle in candles:
        start = datetime.fromisoformat(candle["timestamp"].replace("Z", "+00:00")).astimezone(KST)
        end = start + timedelta(minutes=1)
        if start.date() != target or start < session_start or start > until:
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
    until: datetime,
    partial: bool,
) -> dict[str, Any]:
    start_asset = result.start_asset if result.start_asset is not None else DEFAULT_CASH
    final_asset = result.final_asset if result.final_asset is not None else start_asset
    pnl = final_asset - start_asset
    missing = max(0, expected_bars - len(bars))
    return {
        "종목": f"{name}({symbol})",
        "심볼": symbol,
        "상태": result.status,
        "부분 실행": partial,
        "기준 시각": until.isoformat(timespec="minutes"),
        "평가 기준": "마지막 봉 종가" if partial else "15:10 청산 후",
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


def trade_key(item: dict[str, Any], trade: dict[str, Any]) -> str:
    return f"{item['심볼']}|{trade['구분']}|{trade['시각']}|{trade['가격']}|{trade['수량']}"


def load_state(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"trade_keys": {}, "statuses": {}}
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"trade_keys": {}, "statuses": {}}
    if not isinstance(state, dict):
        return {"trade_keys": {}, "statuses": {}}
    state.setdefault("trade_keys", {})
    state.setdefault("statuses", {})
    return state


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    now = datetime.now(KST)
    try:
        target = date.fromisoformat(args.date) if args.date else now.date()
        until = parse_until(args.until, now, target)
    except ValueError as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    if target.weekday() >= 5:
        print("NO_MARKET_DAY")
        return 0
    if until < datetime.combine(target, SESSION_START, KST):
        print("NO_MARKET_TIME")
        return 0

    output = args.output or Path(f"output/live_{target}.json")
    state_path = args.state or output.with_suffix(".state.json")
    log = args.log or output.with_suffix(".jsonl")
    day_start = datetime.combine(target, SESSION_START, KST)
    partial = until < datetime.combine(target, SESSION_END, KST)
    expected_bars = int((until - day_start).total_seconds() // 60) + 1

    try:
        client = tc.TossClient.from_env()
    except tc.ConfigError as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    results: list[dict[str, Any]] = []
    for symbol, name in SYMBOLS:
        try:
            candles = fetch_candles(client, symbol, args.bars)
            bars = bars_for_day(candles, target, until)
            if not bars:
                raise tc.DataQualityError("해당 시각까지의 1분봉이 없어요.")
            result = Engine(bars, config=Config(start_cash=args.cash)).run(day_start, until=until)
            results.append(result_to_dict(symbol, name, bars, result, expected_bars, until, partial))
        except (tc.ConfigError, tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
            results.append(
                {
                    "종목": f"{name}({symbol})",
                    "심볼": symbol,
                    "상태": "오류",
                    "부분 실행": partial,
                    "기준 시각": until.isoformat(timespec="minutes"),
                    "오류": str(error),
                }
            )

    old_state = load_state(state_path)
    old_keys: dict[str, set[str]] = {
        symbol: set(keys) for symbol, keys in old_state.get("trade_keys", {}).items()
    }
    old_statuses: dict[str, str] = old_state.get("statuses", {})
    old_assets: dict[str, float] = {
        symbol: float(value) for symbol, value in old_state.get("assets", {}).items()
    }
    current_keys: dict[str, set[str]] = {}
    current_assets: dict[str, float] = {}
    new_trades: list[dict[str, Any]] = []
    status_changes: list[dict[str, str]] = []
    asset_changes: list[dict[str, Any]] = []
    name_by_symbol: dict[str, str] = {}

    for item in results:
        if item.get("상태") == "오류":
            continue
        name_by_symbol[item["심볼"]] = item["종목"]
        keys = {trade_key(item, trade) for trade in item.get("체결", [])}
        current_keys[item["심볼"]] = keys
        current_assets[item["심볼"]] = round(item.get("최종 자산", 0), 2)
        for trade in item.get("체결", []):
            key = trade_key(item, trade)
            if key not in old_keys.get(item["심볼"], set()):
                new_trades.append({**trade, "종목": item["종목"]})
        previous_status = old_statuses.get(item["심볼"])
        if previous_status is not None and previous_status != item["상태"]:
            status_changes.append(
                {"종목": item["종목"], "이전 상태": previous_status, "현재 상태": item["상태"]}
            )

    for symbol, asset in current_assets.items():
        previous = old_assets.get(symbol)
        if previous is None:
            continue
        difference = round(asset - previous, 2)
        if abs(difference) >= ASSET_CHANGE_THRESHOLD:
            asset_changes.append(
                {
                    "종목": name_by_symbol[symbol],
                    "심볼": symbol,
                    "이전 평가 자산": round(previous, 2),
                    "현재 평가 자산": round(asset, 2),
                    "차이": difference,
                }
            )

    total_start = sum(item.get("시작 자산", 0) for item in results)
    total_final = sum(item.get("최종 자산", 0) for item in results)
    total_pnl = total_final - total_start
    buys = sum(1 for item in results for trade in item.get("체결", []) if trade["구분"] == "매수")
    sells = sum(1 for item in results for trade in item.get("체결", []) if trade["구분"] == "매도")
    summary = {
        "실행 시각(KST)": now.isoformat(timespec="seconds"),
        "기준 시각": until.isoformat(timespec="minutes"),
        "날짜": target.isoformat(),
        "부분 실행": partial,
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
        "신규 체결": new_trades,
        "상태 변화": status_changes,
        "평가 금액 변화": asset_changes,
        "안내": "실제 주문·실계좌·실제 자금은 사용하지 않았어요. 장 마감 전 평가는 마지막 봉 종가 기준이며 성과 평가가 아니에요.",
    }

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    with log.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(summary, ensure_ascii=False) + "\n")

    state = {
        "마지막 실행": now.isoformat(timespec="seconds"),
        "기준 시각": until.isoformat(timespec="minutes"),
        "trade_keys": {symbol: sorted(keys) for symbol, keys in current_keys.items()},
        "statuses": {item["심볼"]: item["상태"] for item in results if item.get("상태") != "오류"},
        "assets": {symbol: round(asset, 2) for symbol, asset in current_assets.items()},
    }
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"실행 시각(KST): {now.isoformat(timespec='seconds')}")
    print(f"기준 시각: {until.isoformat(timespec='minutes')} ({'부분 실행' if partial else '마감 후 전체'})")
    if new_trades:
        print("신규 체결:")
        for trade in new_trades:
            print(
                f"  {trade['종목']} {trade['구분']} {trade['시각'][11:16]} "
                f"{trade['가격']:,.0f}원 x {trade['수량']}주 ({trade['사유']})"
            )
    if status_changes:
        print("상태 변화:")
        for change in status_changes:
            print(f"  {change['종목']}: {change['이전 상태']} → {change['현재 상태']}")
    if asset_changes:
        print("평가 금액 변화:")
        for change in asset_changes:
            print(
                f"  {change['종목']} {change['이전 평가 자산']:,.0f} → "
                f"{change['현재 평가 자산']:,.0f} ({change['차이']:+,.0f}원)"
            )
    print(
        f"합계: 최종 자산 {total_final:,.0f}원, 손익 {total_pnl:,.0f}원, "
        f"매수 {buys}건, 매도 {sells}건"
    )
    if not new_trades and not status_changes and not asset_changes and partial:
        print("NO_CHANGE")
    else:
        for item in results:
            if item.get("상태") == "오류":
                print(f"{item['종목']}: 오류 - {item.get('오류')}")
            elif new_trades or status_changes or not partial:
                print(
                    f"{item['종목']}: {item['상태']} 진입 {item.get('진입 횟수', 0)}회, "
                    f"체결 {len(item.get('체결', []))}건, "
                    f"평가 자산 {item.get('최종 자산', 0):,.0f}원"
                )
    return 0 if not any(item.get("상태") == "오류" for item in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())