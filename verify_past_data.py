#!/usr/bin/env python3
"""과거 데이터 동작 확인용 최소 검증 스크립트예요.

실제 주문·실제 자금·성과 평가는 하지 않고, 공개 일봉으로 계산과 실행 규칙만
한 번 확인해요. AI 모델은 아직 연결하지 않았고, 매매 근거 세 개로 판정해요.
"""

from __future__ import annotations

import csv
import json
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

TICKER = "035420.KS"
NAME = "네이버(035420)"
START_CASH = 10_000_000
BUY_FEE = 0.00015
SELL_FEE = 0.00015
SELL_TAX = 0.0020
MAX_SHARE_RATIO = 0.40
MIN_CASH_RATIO = 0.10
STOP_LOSS = 0.10
REBUY_COOLDOWN_DAYS = 5
REDUCED_LIMIT_ASSET = 8_500_000
STOP_ASSET = 7_500_000
DATA_PATH = Path("data/035420.KS.csv")
OUTPUT_PATH = Path("output/past_data_check.json")
PRICE_FIELDS = ("open", "high", "low", "close", "volume")


def fetch_rows() -> list[dict]:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{TICKER}?range=1y&interval=1d"
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = json.load(response)
    result = payload["chart"]["result"][0]
    quote = result["indicators"]["quote"][0]
    rows = []
    for index, stamp in enumerate(result["timestamp"]):
        rows.append(
            {
                "date": datetime.fromtimestamp(stamp, timezone.utc).date().isoformat(),
                "open": quote["open"][index],
                "high": quote["high"][index],
                "low": quote["low"][index],
                "close": quote["close"][index],
                "volume": quote["volume"][index],
            }
        )
    return rows


def clean_rows(raw: list[dict]) -> tuple[list[dict], list[str]]:
    issues: list[str] = []
    cleaned: dict[str, dict] = {}
    for row in raw:
        day = str(row.get("date") or "")
        try:
            values = {key: float(row[key]) for key in PRICE_FIELDS}
        except (KeyError, TypeError, ValueError):
            issues.append(f"{day or '날짜 없음'}: 숫자가 아닌 가격이 있어 건너뛰었어요.")
            continue
        if min(values["open"], values["high"], values["low"], values["close"]) <= 0 or values["volume"] < 0:
            issues.append(f"{day}: 가격이나 거래량이 0 이하라 건너뛰었어요.")
            continue
        if day in cleaned:
            issues.append(f"{day}: 같은 날짜가 두 번 있어 마지막 값을 썼어요.")
        cleaned[day] = {"date": day, **values}
    return [cleaned[key] for key in sorted(cleaned)], issues


def load_rows() -> tuple[list[dict], list[str]]:
    if DATA_PATH.exists():
        with DATA_PATH.open(newline="", encoding="utf-8") as handle:
            raw = list(csv.DictReader(handle))
    else:
        raw = fetch_rows()
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        with DATA_PATH.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=["date", *PRICE_FIELDS])
            writer.writeheader()
            writer.writerows(raw)
    return clean_rows(raw)


def indicators(rows: list[dict], index: int) -> dict:
    closes = [row["close"] for row in rows]
    volumes = [row["volume"] for row in rows]
    ma20 = sum(closes[index - 19 : index + 1]) / 20
    ma60 = sum(closes[index - 59 : index + 1]) / 60
    change5 = (closes[index] / closes[index - 5] - 1) * 100
    average_volume = sum(volumes[index - 19 : index + 1]) / 20
    return {
        "종가": closes[index],
        "20일 평균": ma20,
        "60일 평균": ma60,
        "5일 상승률": change5,
        "거래량": volumes[index],
        "20일 평균 거래량": average_volume,
        "거래량 배수": volumes[index] / average_volume if average_volume else None,
    }


def direction(value: float | None) -> int:
    if value is None:
        return 0
    if value > 0:
        return 1
    if value < 0:
        return -1
    return 0


def decide(rows: list[dict], index: int) -> dict:
    info = indicators(rows, index)
    close = info["종가"]
    votes = [
        direction(close - info["20일 평균"]),
        direction(close - info["60일 평균"]),
        direction(info["5일 상승률"]),
    ]
    positive = votes.count(1)
    negative = votes.count(-1)
    signal = "사기" if positive >= 2 else "팔기" if negative >= 2 else "보유"
    return {"정보": info, "신호": signal, "표": votes}


def new_state() -> dict:
    return {"현금": START_CASH, "주식": 0, "평균단가": None, "재매수금지인덱스": None, "정지": False}


def buy_quantity(asset: float, cash: float, price: float, limit: float) -> int:
    if price <= 0:
        return 0
    max_spend = min(asset * limit, cash * (1 - MIN_CASH_RATIO))
    return int(max_spend // (price * (1 + BUY_FEE)))


def result(kind: str, quantity: int, amount: float, fee: float, tax: float, reason: str) -> dict:
    return {"구분": kind, "수량": quantity, "금액": amount, "수수료": fee, "세금": tax, "이유": reason}


def sell_all(
    state: dict,
    execution_price: float,
    reason: str,
    execution_index: int,
    cooldown: bool = False,
    stop: bool = False,
) -> dict:
    shares = state["주식"]
    amount = shares * execution_price
    fee = amount * SELL_FEE
    tax = amount * SELL_TAX
    state["현금"] += amount - fee - tax
    state["주식"] = 0
    state["평균단가"] = None
    if cooldown or stop:
        state["재매수금지인덱스"] = execution_index + REBUY_COOLDOWN_DAYS
    if stop:
        state["정지"] = True
    return result("매도", shares, amount, fee, tax, reason)


def execute(
    signal: str,
    state: dict,
    rows: list[dict],
    decision_index: int,
    execution_price: float,
    execution_index: int,
) -> dict:
    decision_close = rows[decision_index]["close"]
    asset = state["현금"] + state["주식"] * decision_close
    if state["정지"]:
        return result("정지 상태", 0, 0, 0, 0, "봇이 정지 상태라 새 주문을 내지 않아요.")

    if state["주식"] > 0 and decision_close <= state["평균단가"] * (1 - STOP_LOSS):
        return sell_all(
            state,
            execution_price,
            f"손절 기준(평균단가 {state['평균단가']:,.0f}원의 90% 이하)에 걸려 전량 매도해요.",
            execution_index,
            cooldown=True,
        )

    if state["주식"] > 0 and asset <= STOP_ASSET:
        return sell_all(
            state,
            execution_price,
            f"자산이 {asset:,.0f}원으로 정지 기준({STOP_ASSET:,}원) 이하라 전량 매도하고 봇을 멈춰요.",
            execution_index,
            stop=True,
        )

    if signal == "사기" and state["주식"] == 0:
        if state["재매수금지인덱스"] is not None and decision_index < state["재매수금지인덱스"]:
            return result("매수 없음", 0, 0, 0, 0, "손절 후 5거래일 재매수 금지 기간이라 사지 않아요.")
        limit = 0.20 if asset <= REDUCED_LIMIT_ASSET else MAX_SHARE_RATIO
        quantity = buy_quantity(asset, state["현금"], execution_price, limit)
        if quantity <= 0:
            return result("매수 없음", 0, 0, 0, 0, "매수 한도로 살 수 있는 수량이 0주예요.")
        amount = quantity * execution_price
        fee = amount * BUY_FEE
        state["현금"] -= amount + fee
        state["주식"] += quantity
        state["평균단가"] = execution_price
        state["재매수금지인덱스"] = None
        return result(
            "매수",
            quantity,
            amount,
            fee,
            0,
            f"근거 2개 이상이 같은 방향이라 매수해요. 자산의 {limit:.0%} 한도이고, 체결 후 현금은 {state['현금']:,.0f}원이에요.",
        )

    if signal == "팔기" and state["주식"] > 0:
        return sell_all(state, execution_price, "근거 2개 이상이 반대 방향이라 전량 매도해요.", execution_index)

    if signal == "팔기":
        return result("매도 없음", 0, 0, 0, 0, "'팔기' 신호지만 보유 주식이 없어 실행할 매도가 없어요.")

    return result("보유", 0, 0, 0, 0, "근거가 엇갈려 보유해요.")


def check(name: str, passed: bool, detail: str) -> dict:
    return {"이름": name, "결과": "통과" if passed else "실패", "설명": detail}


def run_self_tests() -> list[dict]:
    row = {"date": "2026-01-02", "open": 100_000, "high": 101_000, "low": 99_000, "close": 100_000, "volume": 1000}
    rows = [row]
    stop_row = {**row, "date": "2026-01-03", "open": 89_000, "high": 90_000, "low": 88_000, "close": 89_000}
    asset_stop_row = {**row, "date": "2026-01-04", "open": 70_000, "high": 71_000, "low": 69_000, "close": 70_000}
    results: list[dict] = []

    state = new_state()
    action = execute("사기", state, rows, 0, 100_000, 0)
    expected = buy_quantity(10_000_000, 10_000_000, 100_000, MAX_SHARE_RATIO)
    results.append(
        check(
            "매수 40% 한도",
            action["구분"] == "매수" and state["주식"] == expected and state["현금"] >= 1_000_000,
            f"{state['주식']}주 매수, 현금 {state['현금']:,.0f}원",
        )
    )

    state = new_state()
    state["현금"] = 8_000_000
    action = execute("사기", state, rows, 0, 100_000, 0)
    expected_reduced = buy_quantity(8_000_000, 8_000_000, 100_000, 0.20)
    results.append(
        check(
            "20% 축소 한도",
            action["구분"] == "매수" and state["주식"] == expected_reduced,
            f"{state['주식']}주 매수, 자산 8,000,000원",
        )
    )

    state = new_state()
    state["주식"] = 100
    state["평균단가"] = 100_000
    state["현금"] = 5_000_000
    action = execute("팔기", state, [stop_row], 0, 89_000, 0)
    results.append(
        check(
            "손절 10%",
            action["구분"] == "매도" and state["주식"] == 0 and state["재매수금지인덱스"] == REBUY_COOLDOWN_DAYS,
            f"매도 {action['수량']}주, 재매수 금지 인덱스 {state['재매수금지인덱스']}",
        )
    )

    state = new_state()
    state["주식"] = 100
    state["평균단가"] = 50_000
    state["현금"] = 500_000
    action = execute("보유", state, [asset_stop_row], 0, 70_000, 0)
    results.append(
        check(
            "자산 750만원 정지",
            action["구분"] == "매도" and state["정지"] is True,
            f"자산 {500_000 + 100 * 70_000:,}원, 정지 {state['정지']}",
        )
    )

    cleaned, issues = clean_rows(
        [{"date": "2026-01-03", "open": 100_000, "high": 101_000, "low": 99_000, "close": None, "volume": 1000}]
    )
    results.append(
        check(
            "결측 데이터",
            len(cleaned) == 0 and len(issues) == 1,
            f"남은 행 {len(cleaned)}개, 안내 {len(issues)}개",
        )
    )

    return results


def build_evidence(decision: dict, shares: int) -> list[str]:
    info = decision["정보"]
    items = [
        f"1) 20일 평균 {info['20일 평균']:,.0f}원, 종가 {info['종가']:,.0f}원",
        f"2) 60일 평균 {info['60일 평균']:,.0f}원, 종가 {info['종가']:,.0f}원",
        f"3) 5일 상승률 {info['5일 상승률']:.2f}%",
    ]
    if info["거래량 배수"] is None:
        items.append("4) 거래량 데이터가 없어요")
    else:
        items.append(f"4) 거래량 {info['거래량']:,.0f}주, 20일 평균의 {info['거래량 배수']:.2f}배")
    items.append(f"5) 보유 주식 {shares}주")
    return items


def run_real_check() -> dict:
    rows, data_issues = load_rows()
    if len(rows) < 60:
        raise SystemExit("60일 평균을 낼 만큼 과거 데이터가 없어요. 더 긴 기간 데이터가 필요해요.")

    today = date.today().isoformat()
    past_indexes = [index for index, row in enumerate(rows) if row["date"] < today]
    if len(past_indexes) < 2:
        raise SystemExit("오늘 전에 완료된 거래일 데이터가 두 개 없어요.")
    execution_index = past_indexes[-1]
    decision_index = execution_index - 1
    decision = decide(rows, decision_index)
    execution_price = rows[execution_index]["open"]
    state = new_state()
    action = execute(decision["신호"], state, rows, decision_index, execution_price, execution_index)
    execution_price_for_asset = execution_price if action["구분"] in ("매수", "매도") else decision["정보"]["종가"]

    self_tests = run_self_tests()
    return {
        "종목": NAME,
        "데이터": {
            "출처": "Yahoo Finance 공개 일봉",
            "행 수": len(rows),
            "기간": [rows[0]["date"], rows[-1]["date"]],
            "건너뛴 행": data_issues,
        },
        "판단일": rows[decision_index]["date"],
        "판단 종가": decision["정보"]["종가"],
        "실행일": rows[execution_index]["date"],
        "실행 시가": execution_price,
        "신호": decision["신호"],
        "수량": action["수량"],
        "근거": build_evidence(decision, state["주식"]),
        "이유": action["이유"],
        "틀렸다고 볼 조건": "20일·60일 평균과 5일 상승률이 모두 반대로 바뀌면 이 신호는 틀렸다고 봐요.",
        "실행": action,
        "상태": {
            "시작 현금": START_CASH,
            "현금": state["현금"],
            "주식": state["주식"],
            "자산": state["현금"] + state["주식"] * execution_price_for_asset,
            "재매수금지인덱스": state["재매수금지인덱스"],
            "정지": state["정지"],
        },
        "규칙 확인": self_tests,
        "검증": {item["이름"]: item["결과"] for item in self_tests} | {"데이터": "통과" if not data_issues else "일부 건너뜀"},
    }


def main() -> int:
    result = run_real_check()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"판단일 {result['판단일']} 종가 {result['판단 종가']:,.0f}원 → 실행일 {result['실행일']} 시가 {result['실행 시가']:,.0f}원")
    print(f"신호: {result['신호']}, 수량: {result['수량']}주")
    print(f"이유: {result['이유']}")
    failed = [item for item in result["규칙 확인"] if item["결과"] != "통과"]
    print("규칙 확인:", "모두 통과" if not failed else f"{len(failed)}개 실패")
    print(f"결과 저장: {OUTPUT_PATH}")
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
