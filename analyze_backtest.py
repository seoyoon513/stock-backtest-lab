#!/usr/bin/env python3
"""백테스트 결과에서 '조건 있음'과 '조건 없음'의 일별·종목별 차이를 계산해요.

pandas/scipy를 쓰는 분석 전용 스크립트예요. 실제 주문·자금은 쓰지 않아요.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from scipy import stats

STRAT_NET = "전략(조건 있음)·비용 포함"
BENCH_NET = "무조건 매수(조건 없음)·비용 포함"
STRAT_GROSS = "전략(조건 있음)·비용 전"
BENCH_GROSS = "무조건 매수(조건 없음)·비용 전"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="조건 있음/없음 비교 분석이에요.")
    parser.add_argument("--input", type=Path, default=Path("output/backtest_conditions_2026-09-28_2026-12-23.json"))
    parser.add_argument("--output", type=Path, default=Path("output/analysis_conditions.json"))
    return parser.parse_args(argv)


def collect(data: dict[str, Any], strategy_label: str, benchmark_label: str) -> pd.DataFrame:
    rows: list[dict[str, Any]] = []
    for symbol, item in data["종목별"].items():
        strategy = item["변형"][strategy_label]["일별"]
        benchmark = item["변형"][benchmark_label]["일별"]
        for left, right in zip(strategy, benchmark):
            rows.append(
                {
                    "종목": item["이름"],
                    "심볼": symbol,
                    "날짜": left["날짜"],
                    "전략 수익률": left["수익률"],
                    "무조건 수익률": right["수익률"],
                    "전략 손익": left["손익"],
                    "무조건 손익": right["손익"],
                }
            )
    frame = pd.DataFrame(rows)
    frame["수익률 차이"] = frame["전략 수익률"] - frame["무조건 수익률"]
    frame["손익 차이"] = frame["전략 손익"] - frame["무조건 손익"]
    return frame


def describe(values: pd.Series) -> dict[str, Any]:
    clean = values.dropna()
    if clean.empty:
        return {"비교 일수": 0}
    positive = int((clean > 0).sum())
    negative = int((clean < 0).sum())
    zero = int((clean == 0).sum())
    return {
        "비교 일수": int(len(clean)),
        "전략이 더 좋은 날": positive,
        "전략이 더 나쁜 날": negative,
        "같은 날": zero,
        "평균": round(float(clean.mean()), 8),
        "중앙값": round(float(clean.median()), 8),
        "표준편차": round(float(clean.std(ddof=1)), 8) if len(clean) > 1 else 0.0,
        "사분위": {
            "Q1": round(float(clean.quantile(0.25)), 8),
            "Q3": round(float(clean.quantile(0.75)), 8),
        },
        "최소": round(float(clean.min()), 8),
        "최대": round(float(clean.max()), 8),
    }


def test(values: pd.Series) -> dict[str, Any]:
    clean = values.dropna().to_numpy()
    if len(clean) < 3 or np.allclose(clean, 0):
        return {"검정": "표본 부족 또는 차이가 0"}
    result: dict[str, Any] = {"비교 일수": int(len(clean))}
    try:
        wilcoxon = stats.wilcoxon(clean, zero_method="wilcox", alternative="two-sided")
        result["윌콕슨"] = {"통계량": round(float(wilcoxon.statistic), 4), "p값": round(float(wilcoxon.pvalue), 6)}
    except ValueError:
        pass
    try:
        paired = stats.ttest_rel(clean, np.zeros_like(clean))
        result["대응 t검정"] = {"t값": round(float(paired.statistic), 4), "p값": round(float(paired.pvalue), 6)}
    except ValueError:
        pass
    if len(clean) > 1 and clean.std(ddof=1) > 0:
        result["Cohen's d"] = round(float(clean.mean() / clean.std(ddof=1)), 4)
    return result


def bootstrap_ci(values: pd.Series, runs: int = 10_000, seed: int = 42) -> dict[str, Any]:
    clean = values.dropna().to_numpy()
    if clean.size == 0:
        return {}
    rng = np.random.default_rng(seed)
    indices = rng.integers(0, clean.size, size=(runs, clean.size))
    samples = clean[indices]
    means = samples.mean(axis=1)
    medians = np.median(samples, axis=1)
    return {
        "평균 95% 신뢰구간": [round(float(np.percentile(means, 2.5)), 8), round(float(np.percentile(means, 97.5)), 8)],
        "중앙값 95% 신뢰구간": [round(float(np.percentile(medians, 2.5)), 8), round(float(np.percentile(medians, 97.5)), 8)],
    }


def per_stock(frame: pd.DataFrame, data: dict[str, Any], strategy_label: str, benchmark_label: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for symbol, item in data["종목별"].items():
        strategy = item["변형"][strategy_label]
        benchmark = item["변형"][benchmark_label]
        subset = frame[frame["심볼"] == symbol]
        rows.append(
            {
                "심볼": symbol,
                "이름": item["이름"],
                "전략 최종 자산": strategy["최종 자산"],
                "무조건 최종 자산": benchmark["최종 자산"],
                "최종 자산 차이": round(strategy["최종 자산"] - benchmark["최종 자산"], 2),
                "전략 손익": strategy["손익"],
                "무조건 손익": benchmark["손익"],
                "일별 수익률 차이 평균": round(float(subset["수익률 차이"].mean()), 8) if len(subset) else None,
                "우위 일수": int((subset["수익률 차이"] > 0).sum()) if len(subset) else 0,
                "비교 일수": int(len(subset)),
            }
        )
    return rows


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    data = json.loads(args.input.read_text(encoding="utf-8"))
    output: dict[str, Any] = {"입력": str(args.input), "기간": data["기간"], "비용 포함": {}, "비용 전": {}}

    for regime, strategy_label, benchmark_label in (
        ("비용 포함", STRAT_NET, BENCH_NET),
        ("비용 전", STRAT_GROSS, BENCH_GROSS),
    ):
        frame = collect(data, strategy_label, benchmark_label)
        output[regime] = {
            "총계": data["합계"][strategy_label],
            "무조건 총계": data["합계"][benchmark_label],
            "최종 자산 차이": round(
                data["합계"][strategy_label]["최종 자산"] - data["합계"][benchmark_label]["최종 자산"], 2
            ),
            "일별 수익률 차이 600(종목-일)": {
                "기술통계": describe(frame["수익률 차이"]),
                "검정": test(frame["수익률 차이"]),
                "부트스트랩": bootstrap_ci(frame["수익률 차이"]),
            },
            "일별 집계(60일)": {
                "기술통계": describe(frame.groupby("날짜")["수익률 차이"].mean()),
                "검정": test(frame.groupby("날짜")["수익률 차이"].mean()),
            },
            "종목별 집계(10종목)": {
                "기술통계": describe(frame.groupby("심볼")["수익률 차이"].mean()),
                "검정": test(frame.groupby("심볼")["수익률 차이"].mean()),
            },
            "종목별 표": per_stock(frame, data, strategy_label, benchmark_label),
        }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"분석 저장: {args.output}")
    for regime in ("비용 포함", "비용 전"):
        item = output[regime]
        daily = item["일별 수익률 차이 600(종목-일)"]
        print(
            f"[{regime}] 최종 차이 {item['최종 자산 차이']:,.0f}원, "
            f"우위 {daily['기술통계']['전략이 더 좋은 날']}일 / "
            f"열위 {daily['기술통계']['전략이 더 나쁜 날']}일, "
            f"평균 차이 {daily['기술통계']['평균']:.6%}, "
            f"중앙값 {daily['기술통계']['중앙값']:.6%}"
        )
        print(f"  윌콕슨 p={item['일별 수익률 차이 600(종목-일)']['검정'].get('윌콕슨', {}).get('p값')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())