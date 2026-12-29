#!/usr/bin/env python3
"""토스증권 Open API 일봉으로 모의투자 한 사이클을 실행해요.

실제 주문·계좌·자금은 쓰지 않고, 판단일 종가로 신호를 낸 뒤 다음 거래일
시가로 가상 체결해요. 장 마감 전에는 마지막 완성 사이클(직전 종가 판단→
오늘 시가 실행)을 기록하고, 마감 후에는 오늘 종가 판단과 다음 거래일 시가
예약을 기록해요.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any

import toss_client as tc
import verify_past_data as vp

KST = timezone(timedelta(hours=9))
CLOSE_TIME = time(15, 30)
DEFAULT_OUTPUT = Path("output/paper_trade.json")
DEFAULT_LOG = Path("output/paper_trade_log.jsonl")
HOLD_RATIO = 0.40


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="토스 Open API 일봉으로 모의투자 한 사이클을 실행해요.")
    parser.add_argument("--symbol", default="035420", help="종목 심볼(6자리 코드 또는 티커)")
    parser.add_argument("--count", type=int, default=120, help="API에서 받을 일봉 수")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="결과 JSON 경로")
    parser.add_argument("--log", type=Path, default=DEFAULT_LOG, help="기록 JSONL 경로")
    parser.add_argument("--env", default=".env", help="클라이언트 키가 있는 .env 경로")
    parser.add_argument("--csv", type=Path, default=None, help="API 대신 저장된 CSV를 읽어요(확인용)")
    parser.add_argument(
        "--cycle",
        choices=["completed", "pending"],
        default=None,
        help="사이클을 강제로 골라요. 생략하면 현재 시각에 맞게 골라요.",
    )
    return parser.parse_args(argv)


def now_kst() -> datetime:
    return datetime.now(KST)


def next_trading_day(day: date) -> date:
    day = day + timedelta(days=1)
    while day.weekday() >= 5:
        day = day + timedelta(days=1)
    return day


def choose_cycle(rows: list[dict[str, Any]], cycle: str | None) -> tuple[int, int | None, str]:
    if len(rows) < 2:
        raise tc.DataQualityError("판단과 실행에 최소 2개의 일봉이 필요해요.")
    if cycle == "completed":
        return len(rows) - 2, len(rows) - 1, "completed"
    if cycle == "pending":
        return len(rows) - 1, None, "pending"

    last = rows[-1]
    today = date.today().isoformat()
    if last["date"] == today and now_kst().time() < CLOSE_TIME:
        return len(rows) - 2, len(rows) - 1, "completed"
    return len(rows) - 1, None, "pending"


def pending_action(
    decision: dict[str, Any],
    state: dict[str, Any],
    rows: list[dict[str, Any]],
    decision_index: int,
    execution_date: str,
) -> dict[str, Any]:
    import copy

    probe_state = copy.deepcopy(state)
    probe = vp.execute(
        decision["신호"],
        probe_state,
        rows,
        decision_index,
        rows[decision_index]["close"],
        decision_index + 1,
    )
    base = {
        "구분": probe["구분"],
        "수량": 0,
        "금액": 0,
        "수수료": 0,
        "세금": 0,
        "체결일": execution_date,
    }
    if probe["구분"] in {"매수", "매도"}:
        base["이유"] = f"{probe['이유']} 다음 거래일({execution_date}) 시가에 체결 예정이에요."
    else:
        base["이유"] = probe["이유"]
    return base


def build_comparison(
    rows: list[dict[str, Any]],
    execution_index: int | None,
    state: dict[str, Any],
    decision_index: int,
    *,
    intraday: bool,
) -> dict[str, Any]:
    if execution_index is None:
        return {
            "비교 대상": "첫 실행 전이라 '그냥 보유' 비교를 아직 시작하지 않아요.",
            "상태": "대기",
        }

    start_price = rows[execution_index]["open"]
    shares = int((vp.START_CASH * HOLD_RATIO) // (start_price * (1 + vp.BUY_FEE)))
    amount = shares * start_price
    fee = amount * vp.BUY_FEE
    cash = vp.START_CASH - amount - fee
    last_price = rows[-1]["close"]
    hold_asset = cash + shares * last_price
    bot_asset = state["현금"] + state["주식"] * last_price
    result = {
        "비교 대상": f"첫 실행일 같은 날 같은 시가에 {vp.NAME} 40% 매수 후 보유(같은 매수 수수료, 청산 비용 없음)",
        "비교 시작일": rows[execution_index]["date"],
        "비교 시작가": start_price,
        "보유 주식": shares,
        "보유 현금": round(cash, 2),
        "마지막 가격": last_price,
        "가격 기준": "장중(마감 전)" if intraday else "마감 후",
        "보유 방식 자산": round(hold_asset, 2),
        "봇 자산": round(bot_asset, 2),
        "차이": round(bot_asset - hold_asset, 2),
        "차이율": round(bot_asset / hold_asset - 1, 6) if hold_asset else None,
        "마지막 판단일": rows[decision_index]["date"] if decision_index is not None else None,
    }
    return result


def build_result(
    rows: list[dict[str, Any]],
    *,
    symbol: str,
    source: str,
    decision_index: int,
    execution_index: int | None,
    cycle: str,
    intraday: bool,
) -> dict[str, Any]:
    decision = vp.decide(rows, decision_index)
    state = vp.new_state()
    execution_date = rows[execution_index]["date"] if execution_index is not None else None

    if execution_index is None:
        action = pending_action(decision, state, rows, decision_index, next_trading_day(date.fromisoformat(rows[-1]["date"])).isoformat())
        execution_price = None
    else:
        execution_price = rows[execution_index]["open"]
        action = vp.execute(
            decision["신호"],
            state,
            rows,
            decision_index,
            execution_price,
            execution_index,
        )

    asset = state["현금"] + state["주식"] * (execution_price if execution_price is not None else rows[decision_index]["close"])
    comparison = build_comparison(
        rows,
        execution_index,
        state,
        decision_index,
        intraday=intraday,
    )
    self_tests = vp.run_self_tests()

    if action["구분"] in {"매수", "매도"}:
        actual_rules = {
            "매수 한도": "발동" if action["구분"] == "매수" else "해당 없음",
            "손절 10%": "발동" if "손절" in action["이유"] else "미발동",
            "자산 750만원 정지": "발동" if state["정지"] else "미발동",
            "재매수 금지": "발동" if "재매수 금지" in action["이유"] else "미발동",
        }
    else:
        actual_rules = {
            "매수 한도": "해당 없음(체결 없음)",
            "손절 10%": "미발동",
            "자산 750만원 정지": "미발동",
            "재매수 금지": "미발동",
        }

    first_execution = execution_date or next_trading_day(date.fromisoformat(rows[-1]["date"])).isoformat()
    evaluation_start = next_trading_day(date.fromisoformat(first_execution)).isoformat()
    conclusion_reason = [
        f"판단일 {rows[decision_index]['date']} 종가 기준 신호는 '{decision['신호']}'예요.",
        action["이유"],
        "한 사이클 결과로는 AI의 판단을 판단하기 어려워요.",
    ]
    if comparison.get("차이율") is not None:
        conclusion_reason.append(f"'그냥 보유'와의 차이는 {comparison['차이']:,.0f}원({comparison['차이율']:.4%})이에요.")

    result: dict[str, Any] = {
        "종목": f"네이버({symbol})" if symbol == "035420" else symbol,
        "데이터": {
            "출처": source,
            "행 수": len(rows),
            "기간": [rows[0]["date"], rows[-1]["date"]],
            "건너뛴 행": [],
            "마지막 봉": "장중(마감 전)" if intraday else "마감 후",
        },
        "사이클": {
            "구분": cycle,
            "판단일": rows[decision_index]["date"],
            "실행일": execution_date,
            "실행 시가": execution_price,
        },
        "모델": {
            "이름": "규칙 기반 신호 엔진",
            "버전": "v1",
            "외부 AI 모델": "미연결",
            "근거": "20일·60일 평균, 5일 상승률, 거래량, 보유 상황",
        },
        "판단": {
            "판단일": rows[decision_index]["date"],
            "판단 종가": decision["정보"]["종가"],
            "신호": decision["신호"],
            "근거": vp.build_evidence(decision, state["주식"]),
            "이유": action["이유"],
            "틀렸다고 볼 조건": "20일·60일 평균과 5일 상승률이 모두 반대로 바뀌면 이 신호는 틀렸다고 봐요.",
        },
        "실행": action,
        "상태": {
            "시작 현금": vp.START_CASH,
            "현금": round(state["현금"], 2),
            "주식": state["주식"],
            "자산": round(asset, 2),
            "재매수금지인덱스": state["재매수금지인덱스"],
            "정지": state["정지"],
        },
        "규칙 확인": self_tests,
        "실제 발동": actual_rules,
        "검증": {item["이름"]: item["결과"] for item in self_tests} | {"데이터": "통과"},
        "보유 비교": comparison,
        "평가": {
            "시작일": evaluation_start,
            "기간": "3개월",
            "비고": "첫 정상 실행 다음 거래일 시가부터예요. 이번 사이클은 체결이 없으면 첫 체결은 아직 없어요.",
        },
        "결론": {
            "선택": "더 확인하자",
            "근거": conclusion_reason,
            "한계": "하루치 결과와 한 번의 신호로는 AI의 신뢰성을 판단하기 어려워요. 실제 수익이나 실제 주문은 성공 기준이 아니에요.",
        },
        "안내": "실제 주문·실계좌·실제 자금은 사용하지 않았어요. 토스 Open API는 일봉과 현재가 조회에만 썼고, 주문 API는 호출하지 않아요. 이번 결과는 모의투자이며 성과 평가가 아니에요.",
    }
    return result


def append_log(log_path: Path, result: dict[str, Any]) -> bool:
    if log_path.exists():
        lines = [line for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
        if lines:
            last = json.loads(lines[-1])
            if last.get("판단일") == result["판단"]["판단일"] and last.get("실행일") == result["사이클"]["실행일"]:
                return False
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(result, ensure_ascii=False) + "\n")
    return True


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        if args.csv:
            rows = tc.read_rows(args.csv, source=str(args.csv))
            source = f"저장된 CSV({args.csv})"
        else:
            client = tc.TossClient.from_env(args.env)
            rows = client.fetch_candles(args.symbol, interval="1d", count=args.count)
            source = "토스증권 OpenAPI 일봉"
        rows = tc.validate_rows(rows, source="입력 데이터")

        decision_index, execution_index, cycle = choose_cycle(rows, args.cycle)
        intraday = (
            execution_index is not None
            and rows[execution_index]["date"] == date.today().isoformat()
            and now_kst().time() < CLOSE_TIME
        )
        result = build_result(
            rows,
            symbol=args.symbol,
            source=source,
            decision_index=decision_index,
            execution_index=execution_index,
            cycle=cycle,
            intraday=intraday,
        )
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        appended = append_log(args.log, result)
    except (tc.ConfigError, tc.TossAPIError, tc.DataQualityError, OSError, ValueError) as error:
        print(f"오류: {error}", file=sys.stderr)
        return 2

    print(f"판단일 {result['판단']['판단일']} 종가 {result['판단']['판단 종가']:,.0f}원 → 신호 {result['판단']['신호']}")
    print(f"실행: {result['실행']['구분']} {result['실행']['수량']}주")
    print(f"자산: {result['상태']['자산']:,.0f}원 (현금 {result['상태']['현금']:,.0f}원, 주식 {result['상태']['주식']}주)")
    print(f"결과 저장: {args.output}")
    print(f"기록: {args.log}" + ("" if appended else " (같은 사이클이 이미 있어요)"))
    failed = [item for item in result["규칙 확인"] if item["결과"] != "통과"]
    print(f"규칙 확인: {'모두 통과' if not failed else f'{len(failed)}개 실패'}")
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())