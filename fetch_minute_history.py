#!/usr/bin/env python3
"""10개 종목의 과거 1분봉을 토스증권 OpenAPI에서 받아 CSV로 저장해요.

주문·계좌·자금은 쓰지 않고 시세 조회만 해요. 날짜별로 09:00~15:10 봉이
371개인지 확인하고, 빠진 날은 결과에서 빼요.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from datetime import date, datetime, time as dt_time, timedelta, timezone
from pathlib import Path
from typing import Any

import toss_client as tc

KST = timezone(timedelta(hours=9))
SESSION_START = dt_time(9, 0)
SESSION_END = dt_time(15, 10)
EXPECTED_BARS = 371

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
    parser = argparse.ArgumentParser(description="10개 종목 과거 1분봉을 받아요.")
    parser.add_argument("--start", default="2026-09-28", help="시작 날짜(YYYY-MM-DD)")
    parser.add_argument("--end", default="2026-12-23", help="끝 날짜(YYYY-MM-DD)")
    parser.add_argument("--outdir", type=Path, default=Path("data/minute"), help="저장 폴더")
    parser.add_argument("--limit-days", type=int, default=0, help="앞에서 며칠만 시험(0이면 전체)")
    parser.add_argument("--symbols", default="", help="쉼표로 구분한 6자리 코드(빈 값이면 전체)")
    parser.add_argument("--manifest", type=Path, default=None, help="메타 JSON 경로")
    return parser.parse_args(argv)


def parse_day(value: str) -> date:
    return date.fromisoformat(value)


def fetch_day(client: tc.TossClient, symbol: str, day: date) -> list[dict[str, Any]]:
    """한 장의 09:00~15:10 1분봉을 가져와요. 두 번 요청해 앞뒤를 채워요."""

    start_stamp = datetime.combine(day, SESSION_START, KST).isoformat()
    end_stamp = datetime.combine(day, SESSION_END, KST).isoformat()
    bars: dict[datetime, dict[str, Any]] = {}
    middle_stamp = datetime.combine(day, dt_time(11, 50), KST).isoformat()
    boundaries = (end_stamp, middle_stamp, start_stamp)
    for before in boundaries:
        batch, _ = client.get_candles(symbol, interval="1m", count=200, before=before)
        for candle in batch:
            stamp = datetime.fromisoformat(candle["timestamp"].replace("Z", "+00:00")).astimezone(KST)
            if not (SESSION_START <= stamp.time() < datetime.combine(day, dt_time(15, 11), KST).time()):
                continue
            bars[stamp] = {
                "timestamp": stamp.isoformat(timespec="seconds"),
                "open": float(candle["openPrice"]),
                "high": float(candle["highPrice"]),
                "low": float(candle["lowPrice"]),
                "close": float(candle["closePrice"]),
                "volume": float(candle["volume"]),
            }

    ordered = [bars[key] for key in sorted(bars)]
    if len(ordered) != EXPECTED_BARS:
        raise tc.DataQualityError(f"봉이 {len(ordered)}개예요(필요 {EXPECTED_BARS}개).")
    for bar in ordered:
        if min(bar["open"], bar["high"], bar["low"], bar["close"]) <= 0 or bar["volume"] < 0:
            raise tc.DataQualityError("가격이나 거래량이 0 이하예요.")
        if bar["low"] > min(bar["open"], bar["close"]) or bar["high"] < max(bar["open"], bar["close"]):
            raise tc.DataQualityError("OHLC가 서로 맞지 않아요.")
    return ordered


def save_rows(rows: list[dict[str, Any]], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["timestamp", "open", "high", "low", "close", "volume"],
        )
        writer.writeheader()
        for row in rows:
            writer.writerow(row)
    temporary.replace(path)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    start_day = parse_day(args.start)
    end_day = parse_day(args.end)
    if start_day > end_day:
        print("오류: 시작 날짜가 끝 날짜보다 늦어요.", file=sys.stderr)
        return 2

    days = [start_day + timedelta(days=offset) for offset in range((end_day - start_day).days + 1)]
    days = [day for day in days if day.weekday() < 5]
    if args.limit_days:
        days = days[: args.limit_days]
    selected = [
        item for item in SYMBOLS
        if not args.symbols or item[0] in {part.strip() for part in args.symbols.split(",") if part.strip()}
    ]
    if not selected:
        print("오류: --symbols에 종목이 없어요.", file=sys.stderr)
        return 2

    try:
        client = tc.TossClient.from_env()
    except tc.ConfigError as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    manifest: dict[str, Any] = {
        "출처": "토스증권 OpenAPI 1분봉",
        "시작": args.start,
        "끝": args.end,
        "요일 기준 날짜 수": len(days),
        "종목": [],
        "주문 사용": False,
    }

    for symbol, name in selected:
        output = args.outdir / f"{symbol}.csv"
        existing: list[dict[str, Any]] = []
        if output.exists():
            with output.open(newline="", encoding="utf-8") as handle:
                existing = list(csv.DictReader(handle))
        done_days = {row["timestamp"][:10] for row in existing}

        rows = list(existing)
        missing: list[str] = []
        for day in days:
            if day.isoformat() in done_days:
                continue
            try:
                day_rows = fetch_day(client, symbol, day)
            except (tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
                missing.append(f"{day.isoformat()}: {error}")
                print(f"{symbol} {name} {day}: 실패 - {error}", file=sys.stderr)
                continue
            rows.extend(day_rows)
            done_days.add(day.isoformat())
            print(f"{symbol} {name} {day}: {len(day_rows)}봉", flush=True)
            save_rows(rows, output)

        manifest["종목"].append(
            {
                "심볼": symbol,
                "이름": name,
                "파일": str(output),
                "저장 봉 수": len(rows),
                "첫 봉": rows[0]["timestamp"] if rows else None,
                "마지막 봉": rows[-1]["timestamp"] if rows else None,
                "빠진 날": missing,
            }
        )
        time.sleep(0.5)

    manifest_path = args.manifest or (args.outdir / "manifest.json")
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"메타 저장: {manifest_path}")
    return 0 if not any(item["빠진 날"] for item in manifest["종목"]) else 1


if __name__ == "__main__":
    raise SystemExit(main())