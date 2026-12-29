#!/usr/bin/env python3
"""토스증권 일봉/분봉을 CSV로 저장해요. 주문은 보내지 않아요."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

import toss_client as tc


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="토스증권 시세를 CSV로 저장해요(읽기 전용).")
    parser.add_argument("--symbol", default="035420", help="종목 심볼(6자리 코드 또는 티커)")
    parser.add_argument("--interval", choices=["1d", "1m"], default="1d", help="봉 주기")
    parser.add_argument("--count", type=int, default=245, help="저장할 봉 수(최대 1000)")
    parser.add_argument("--output", type=Path, default=None, help="CSV 경로")
    parser.add_argument("--meta", type=Path, default=None, help="메타 JSON 경로")
    parser.add_argument("--env", default=".env", help="클라이언트 키가 있는 .env 경로")
    return parser.parse_args(argv)


def build_meta(
    *,
    symbol: str,
    interval: str,
    requested: int,
    rows: list[dict[str, Any]],
    output: Path,
    meta: Path,
) -> dict[str, Any]:
    return {
        "출처": "토스증권 OpenAPI",
        "종목": symbol,
        "주기": interval,
        "요청 봉 수": requested,
        "저장 행 수": len(rows),
        "기간": [rows[0]["date"], rows[-1]["date"]],
        "저장 파일": str(output),
        "메타 파일": str(meta),
        "수집 시각(KST)": datetime.now(tc.KST).isoformat(timespec="seconds"),
        "주문 사용": False,
    }


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    output = args.output or Path(f"data/toss_{args.symbol}.{args.interval}.csv")
    meta = args.meta or output.with_suffix(".meta.json")

    try:
        client = tc.TossClient.from_env(args.env)
        rows = client.fetch_candles(args.symbol, interval=args.interval, count=args.count)
        if not rows:
            raise tc.DataQualityError("토스증권에서 캔들을 하나도 받지 못했어요.")
        tc.write_rows(rows, output)
        meta.write_text(
            json.dumps(
                build_meta(
                    symbol=args.symbol,
                    interval=args.interval,
                    requested=args.count,
                    rows=rows,
                    output=output,
                    meta=meta,
                ),
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except (tc.ConfigError, tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    print(f"저장: {output} ({len(rows)}행, {rows[0]['date']}~{rows[-1]['date']})")
    print(f"마지막 종가: {rows[-1]['close']:,.0f}원")
    print(f"메타: {meta}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())