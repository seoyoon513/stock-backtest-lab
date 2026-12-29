"""규칙 검증용 10개 케이스예요. 각 케이스의 기대 답은 손절/청산/한도 결과예요."""

from __future__ import annotations

import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from daytrading.engine import Bar, Config, Engine, Gap

KST = timezone(timedelta(hours=9))
DAY = datetime(2026, 12, 25, tzinfo=KST)
START = DAY.replace(hour=9, minute=0)
LIQUIDATION = DAY.replace(hour=15, minute=11)


def at(hour: int, minute: int) -> datetime:
    return DAY.replace(hour=hour, minute=minute)


def make_bars(overrides: dict[datetime, dict] | None = None) -> list[Bar]:
    bars: list[Bar] = []
    moment = START
    while moment < LIQUIDATION:
        values = {
            "open": 100000.0,
            "high": 100100.0,
            "low": 99900.0,
            "close": 100000.0,
            "volume": 1000.0,
        }
        if overrides and moment in overrides:
            values.update(overrides[moment])
        bars.append(
            Bar(
                start=moment,
                end=moment + timedelta(minutes=1),
                open=values["open"],
                high=values["high"],
                low=values["low"],
                close=values["close"],
                volume=values["volume"],
            )
        )
        moment += timedelta(minutes=1)
    return bars


def spike(
    start_hour: int,
    start_minute: int,
    end_hour: int,
    end_minute: int,
    price: float = 101000.0,
    volume: float = 2000.0,
) -> dict[datetime, dict]:
    out: dict[datetime, dict] = {}
    moment = at(start_hour, start_minute)
    end = at(end_hour, end_minute) + timedelta(minutes=1)
    while moment < end:
        out[moment] = {
            "open": price,
            "high": price + 100,
            "low": price - 100,
            "close": price,
            "volume": volume,
        }
        moment += timedelta(minutes=1)
    return out


def flat_from(hour: int, minute: int, price: float = 101000.0, volume: float = 1000.0) -> dict[datetime, dict]:
    out: dict[datetime, dict] = {}
    moment = at(hour, minute)
    while moment < LIQUIDATION:
        out[moment] = {
            "open": price,
            "high": price + 100,
            "low": price - 100,
            "close": price,
            "volume": volume,
        }
        moment += timedelta(minutes=1)
    return out


def merge(*dicts: dict[datetime, dict]) -> dict[datetime, dict]:
    out: dict[datetime, dict] = {}
    for values in dicts:
        out.update(values)
    return out


def spike_stop(hour: int, minute: int) -> dict[datetime, dict]:
    entry = at(hour, minute + 5)
    stop = at(hour, minute + 6)
    next_bar = at(hour, minute + 7)
    return merge(
        spike(hour, minute, hour, minute + 4),
        {
            entry: {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
            stop: {"open": 101000, "high": 101100, "low": 100000, "close": 100500, "volume": 1000},
            next_bar: {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
        },
    )


def buys(result) -> list:
    return [trade for trade in result.trades if trade.side == "BUY"]


def sells(result) -> list:
    return [trade for trade in result.trades if trade.side == "SELL"]


class RuleCaseTest(unittest.TestCase):
    def run_case(self, overrides: dict[datetime, dict], config: Config | None = None):
        return Engine(make_bars(overrides), config=config).run(DAY)

    def test_c01_entry_then_stop(self) -> None:
        result = self.run_case(
            merge(
                spike(10, 40, 10, 44),
                {
                    at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                    at(10, 46): {"open": 101000, "high": 101100, "low": 100000, "close": 100500, "volume": 1000},
                    at(10, 47): {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
                },
            )
        )
        entries = buys(result)
        exits = sells(result)
        self.assertEqual(len(entries), 1)
        self.assertEqual((entries[0].time, entries[0].price, entries[0].shares), (at(10, 45), 101100, 39))
        self.assertEqual(len(exits), 1)
        self.assertEqual((exits[0].time, exits[0].price, exits[0].reason), (at(10, 47), 99900, "손절"))
        self.assertEqual(result.status, "COMPLETED")

    def test_c02_entry_then_target(self) -> None:
        result = self.run_case(
            merge(
                spike(10, 40, 10, 44),
                {
                    at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                    at(10, 46): {"open": 101000, "high": 103000, "low": 101000, "close": 102000, "volume": 1000},
                    at(10, 47): {"open": 102500, "high": 102600, "low": 102400, "close": 102500, "volume": 1000},
                },
            )
        )
        entries = buys(result)
        exits = sells(result)
        self.assertEqual(len(entries), 1)
        self.assertEqual((entries[0].time, entries[0].price, entries[0].shares), (at(10, 45), 101100, 39))
        self.assertEqual(len(exits), 1)
        self.assertEqual((exits[0].time, exits[0].price, exits[0].reason), (at(10, 47), 102400, "익절"))
        self.assertEqual(result.status, "COMPLETED")

    def test_c03_same_bar_stop_and_target_uses_stop(self) -> None:
        result = self.run_case(
            merge(
                spike(10, 40, 10, 44),
                {
                    at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                    at(10, 46): {"open": 101000, "high": 103000, "low": 99000, "close": 100000, "volume": 1000},
                    at(10, 47): {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
                },
            )
        )
        exits = sells(result)
        self.assertEqual(len(exits), 1)
        self.assertEqual((exits[0].time, exits[0].price, exits[0].reason), (at(10, 47), 99900, "손절"))
        self.assertEqual(result.status, "COMPLETED")

    def test_c04_liquidate_at_1510(self) -> None:
        result = self.run_case(
            merge(
                spike(10, 40, 10, 44),
                {at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
                flat_from(10, 46),
            )
        )
        entries = buys(result)
        exits = sells(result)
        self.assertEqual(len(entries), 1)
        self.assertEqual(len(exits), 1)
        self.assertEqual((exits[0].time, exits[0].price, exits[0].reason), (at(15, 10), 100900, "15:10 청산"))
        self.assertEqual(result.status, "COMPLETED")

    def test_c05_thirty_minute_ban_blocks_then_allows(self) -> None:
        result = self.run_case(
            merge(
                spike_stop(10, 40),
                spike(11, 10, 11, 14),
                {at(11, 15): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
                spike(11, 20, 11, 24),
                {at(11, 25): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            ),
            Config(daily_loss_limit=0.02),
        )
        self.assertEqual([entry.time for entry in buys(result)], [at(10, 45), at(11, 25)])
        self.assertNotIn(at(11, 15), [entry.time for entry in buys(result)])
        self.assertFalse(result.locked_buys)

    def test_c06_max_three_entries(self) -> None:
        result = self.run_case(
            merge(
                spike_stop(10, 40),
                spike_stop(11, 20),
                spike_stop(12, 0),
                spike(12, 40, 12, 44),
                {at(12, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            ),
            Config(daily_loss_limit=0.02),
        )
        self.assertEqual([entry.time for entry in buys(result)], [at(10, 45), at(11, 25), at(12, 5)])
        self.assertEqual(result.entry_count, 3)

    def test_c07_daily_loss_lock(self) -> None:
        result = self.run_case(
            merge(
                spike_stop(10, 40),
                spike_stop(11, 20),
                spike(12, 40, 12, 44),
                {at(12, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            )
        )
        self.assertTrue(result.locked_buys)
        self.assertEqual([entry.time for entry in buys(result)], [at(10, 45), at(11, 25)])
        self.assertNotIn(at(12, 45), [entry.time for entry in buys(result)])

    def test_c08_reduced_position_at_8_5m(self) -> None:
        result = self.run_case(
            merge(spike_stop(10, 40), spike_stop(11, 20)),
            Config(reduced_asset=9_990_000),
        )
        entries = buys(result)
        self.assertEqual(len(entries), 2)
        self.assertEqual((entries[0].shares, entries[0].amount), (39, 3_942_900))
        self.assertEqual((entries[1].shares, entries[1].amount), (19, 1_920_900))
        self.assertLessEqual(entries[1].amount / entries[1].asset_before, 0.20)

    def test_c09_asset_stop(self) -> None:
        result = self.run_case(
            merge(
                spike(10, 40, 10, 44),
                {
                    at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                    at(10, 46): {"open": 101000, "high": 99500, "low": 99000, "close": 99000, "volume": 1000},
                    at(10, 47): {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
                },
            ),
            Config(asset_stop=9_970_000),
        )
        self.assertTrue(result.stopped)
        self.assertEqual(result.status, "STOPPED")
        self.assertEqual(len(sells(result)), 1)
        self.assertEqual((sells(result)[0].time, sells(result)[0].reason), (at(10, 47), "자산 정지"))

    def test_c10_unrecovered_gap_while_holding_is_unclear(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            flat_from(10, 46),
        )
        bars = [bar for bar in make_bars(overrides) if bar.start != at(11, 0)]
        result = Engine(bars, [Gap(at(11, 0), at(11, 0), None)]).run(DAY)
        self.assertEqual(result.status, "UNCLEAR")
        self.assertGreater(result.shares, 0)
        self.assertFalse([trade for trade in sells(result) if trade.time > at(10, 45)])


if __name__ == "__main__":
    unittest.main()