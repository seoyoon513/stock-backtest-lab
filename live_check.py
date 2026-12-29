#!/usr/bin/env python3
"""토스 일봉으로 기존 매매 로직의 신호와 가상 체결을 확인해요.

실제 주문·계좌·자금은 사용하지 않아요. 판단일 종가와 실행일 시가는
이미 끝난 거래일 데이터만 써요.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path
from typing import Any

import toss_client as tc
import verify_past_data as vp


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="토스 일봉으로 신호와 가상 체결을 확인해요.")
    parser.add_argument("--symbol", default="035420", help="종목 심볼(6자리 코드 또는 티커)")
    parser.add_argument("--csv", type=Path, default=None, help="API 대신 저장된 CSV를 읽어요")
    parser.add_argument("--count", type=int, default=245, help="API에서 받을 봉 수")
    parser.add_argument("--output", type=Path, default=Path("output/toss_live_check.json"), help="결과 JSON 경로")
    parser.add_argument("--env", default=".env", help="클라이언트 키가 있는 .env 경로")
    return parser.parse_args(argv)


def build_result(
    rows: list[dict[str, Any]],
    *,
    symbol: str,
    source: str,
    current_price: dict[str, Any] | None = None,
) -> dict[str, Any]:
    rows = tc.validate_rows(rows, source="입력 데이터")
    today = date.today().isoformat()
    completed = [row for row in rows if row["date"] < today]
    if len(completed) < 61:
        raise tc.DataQualityError(
            f"판단과 실행에 최소 61개의 완료된 거래일 봉이 필요해요. 현재 {len(completed)}개예요."
        )

    decision_index = len(completed) - 2
    execution_index = len(completed) - 1
    decision = vp.decide(completed, decision_index)
    state = vp.new_state()
    action = vp.execute(
        decision["신호"],
        state,
        completed,
        decision_index,
        completed[execution_index]["open"],
        execution_index,
    )
    execution_price = completed[execution_index]["open"]
    execution_price_for_asset = execution_price if action["구분"] in {"매수", "매도"} else decision["정보"]["종가"]
    asset = state["현금"] + state["주식"] * execution_price_for_asset
    self_tests = vp.run_self_tests()
    verification = {item["이름"]: item["결과"] for item in self_tests} | {"데이터": "통과"}

    result: dict[str, Any] = {
        "종목": f"네이버({symbol})" if symbol == "035420" else symbol,
        "데이터": {
            "출처": source,
            "행 수": len(rows),
            "완료 거래일": len(completed),
            "기간": [rows[0]["date"], rows[-1]["date"]],
            "건너뛴 행": [],
        },
        "판단일": completed[decision_index]["date"],
        "판단 종가": decision["정보"]["종가"],
        "실행일": completed[execution_index]["date"],
        "실행 시가": execution_price,
        "신호": decision["신호"],
        "수량": action["수량"],
        "근거": vp.build_evidence(decision, state["주식"]),
        "이유": action["이유"],
        "틀렸다고 볼 조건": "20일·60일 평균과 5일 상승률이 모두 반대로 바뀌면 이 신호는 틀렸다고 봐요.",
        "실행": action,
        "상태": {
            "시작 현금": vp.START_CASH,
            "현금": state["현금"],
            "주식": state["주식"],
            "자산": asset,
            "재매수금지인덱스": state["재매수금지인덱스"],
            "정지": state["정지"],
        },
        "규칙 확인": self_tests,
        "검증": verification,
        "안내": "연동 확인용 실행이에요. 실제 주문·실계좌·실제 자금은 사용하지 않았고, 성과 평가가 아니에요.",
    }
    if current_price is not None:
        result["현재가"] = {
            "가격": current_price.get("lastPrice"),
            "기준 시각": current_price.get("timestamp"),
            "통화": current_price.get("currency"),
        }
    return result


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        if args.csv:
            rows = tc.read_rows(args.csv, source=str(args.csv))
            source = f"저장된 CSV({args.csv})"
            current_price = None
        else:
            client = tc.TossClient.from_env(args.env)
            rows = client.fetch_candles(args.symbol, interval="1d", count=args.count)
            source = "토스증권 OpenAPI 일봉"
            try:
                prices = client.get_prices(args.symbol)
                current_price = prices[0] if prices else None
            except tc.TossAPIError:
                current_price = None

        result = build_result(rows, symbol=args.symbol, source=source, current_price=current_price)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    except (tc.ConfigError, tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    print(f"판단일 {result['판단일']} 종가 {result['판단 종가']:,.0f}원 → 실행일 {result['실행일']} 시가 {result['실행 시가']:,.0f}원")
    print(f"신호: {result['신호']}, 수량: {result['수량']}주")
    print(f"이유: {result['이유']}")
    failed = [item for item in result["규칙 확인"] if item["결과"] != "통과"]
    print("규칙 확인:", "모두 통과" if not failed else f"{len(failed)}개 실패")
    print(f"결과 저장: {args.output}")
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())