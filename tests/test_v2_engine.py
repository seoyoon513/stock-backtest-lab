"""v2.2 데이트레이딩 시뮬레이션의 가짜 데이터 테스트예요."""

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


class DataAndCostsTest(unittest.TestCase):
    def test_five_minute_bar_and_vwap(self) -> None:
        bars = [
            Bar(at(9, 0), at(9, 1), 100, 110, 90, 105, 100),
            Bar(at(9, 1), at(9, 2), 105, 115, 100, 110, 200),
            Bar(at(9, 2), at(9, 3), 110, 120, 105, 115, 300),
            Bar(at(9, 3), at(9, 4), 115, 125, 110, 120, 400),
            Bar(at(9, 4), at(9, 5), 120, 130, 115, 125, 500),
        ]
        engine = Engine(bars)
        five = engine._five_minute_bar(at(9, 5))
        self.assertEqual(five.open, 100)
        self.assertEqual(five.high, 130)
        self.assertEqual(five.low, 90)
        self.assertEqual(five.close, 125)
        self.assertEqual(five.volume, 1500)
        expected = (
            (110 + 90 + 105) / 3 * 100
            + (115 + 100 + 110) / 3 * 200
            + (120 + 105 + 115) / 3 * 300
            + (125 + 110 + 120) / 3 * 400
            + (130 + 115 + 125) / 3 * 500
        ) / 1500
        self.assertAlmostEqual(engine._vwap(at(9, 5)), expected, places=6)


class EntryAndExitTest(unittest.TestCase):
    def test_entry_then_stop(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {
                at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                at(10, 46): {"open": 101000, "high": 101100, "low": 100000, "close": 100500, "volume": 1000},
                at(10, 47): {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
            },
        )
        result = Engine(make_bars(overrides)).run(DAY)
        entries = buys(result)
        exits = sells(result)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0].time, at(10, 45))
        self.assertEqual(entries[0].price, 101100)
        self.assertEqual(entries[0].shares, 39)
        self.assertEqual(len(exits), 1)
        self.assertEqual(exits[0].time, at(10, 47))
        self.assertEqual(exits[0].reason, "손절")
        self.assertEqual(exits[0].price, 99900)
        self.assertEqual(result.status, "COMPLETED")

    def test_target_exit(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {
                at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                at(10, 46): {"open": 101000, "high": 103000, "low": 101000, "close": 102000, "volume": 1000},
                at(10, 47): {"open": 102500, "high": 102600, "low": 102400, "close": 102500, "volume": 1000},
            },
        )
        result = Engine(make_bars(overrides)).run(DAY)
        exits = sells(result)
        self.assertEqual(len(exits), 1)
        self.assertEqual(exits[0].time, at(10, 47))
        self.assertEqual(exits[0].reason, "익절")

    def test_simulated_stop_and_target_same_bar_uses_stop(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {
                at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                at(10, 46): {"open": 101000, "high": 103000, "low": 99000, "close": 100000, "volume": 1000},
                at(10, 47): {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
            },
        )
        result = Engine(make_bars(overrides)).run(DAY)
        exits = sells(result)
        self.assertEqual(len(exits), 1)
        self.assertEqual(exits[0].reason, "손절")


class RiskAndScheduleTest(unittest.TestCase):
    def test_thirty_minute_ban_blocks_then_allows(self) -> None:
        overrides = merge(
            spike_stop(10, 40),
            spike(11, 10, 11, 14),
            {at(11, 15): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            spike(11, 20, 11, 24),
            {at(11, 25): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
        )
        result = Engine(make_bars(overrides)).run(DAY)
        entries = buys(result)
        self.assertEqual([entry.time for entry in entries], [at(10, 45), at(11, 25)])
        self.assertNotIn(at(11, 15), [entry.time for entry in entries])

    def test_daily_lock_after_two_losses(self) -> None:
        overrides = merge(
            spike_stop(10, 40),
            spike_stop(11, 20),
            spike(12, 40, 12, 44),
            {at(12, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
        )
        result = Engine(make_bars(overrides)).run(DAY)
        self.assertTrue(result.locked_buys)
        self.assertEqual([entry.time for entry in buys(result)], [at(10, 45), at(11, 25)])

    def test_max_entries_cap(self) -> None:
        config = Config(daily_loss_limit=0.02)
        overrides = merge(
            spike_stop(10, 40),
            spike_stop(11, 20),
            spike_stop(12, 0),
            spike(12, 40, 12, 44),
            {at(12, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
        )
        result = Engine(make_bars(overrides), config=config).run(DAY)
        self.assertEqual([entry.time for entry in buys(result)], [at(10, 45), at(11, 25), at(12, 5)])

    def test_reduced_position_after_8_5m(self) -> None:
        config = Config(reduced_asset=9_990_000)
        overrides = merge(spike_stop(10, 40), spike_stop(11, 20))
        result = Engine(make_bars(overrides), config=config).run(DAY)
        entries = buys(result)
        self.assertEqual(len(entries), 2)
        first, second = entries
        self.assertGreaterEqual(first.amount / first.asset_before, 0.39)
        self.assertLessEqual(first.amount / first.asset_before, 0.41)
        self.assertGreaterEqual(second.amount / second.asset_before, 0.19)
        self.assertLessEqual(second.amount / second.asset_before, 0.21)

    def test_asset_stop(self) -> None:
        config = Config(asset_stop=9_970_000)
        overrides = merge(
            spike(10, 40, 10, 44),
            {
                at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000},
                at(10, 46): {"open": 101000, "high": 99500, "low": 99000, "close": 99000, "volume": 1000},
                at(10, 47): {"open": 100000, "high": 100100, "low": 99900, "close": 100000, "volume": 1000},
            },
        )
        result = Engine(make_bars(overrides), config=config).run(DAY)
        self.assertTrue(result.stopped)
        self.assertEqual(sells(result)[0].reason, "자산 정지")
        self.assertEqual(result.status, "STOPPED")


class DataGapTest(unittest.TestCase):
    def test_gap_while_flat_still_blocks_new_buys_after_backfill(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
        )
        bars = [bar for bar in make_bars(overrides) if bar.start != at(10, 45)]
        gap = Gap(at(10, 45), at(10, 45), at(10, 50))
        result = Engine(bars, [gap]).run(DAY)
        self.assertEqual(buys(result), [])
        self.assertTrue(result.locked_buys)

    def test_unrecovered_gap_while_holding_is_unclear(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            flat_from(10, 46),
        )
        bars = [bar for bar in make_bars(overrides) if bar.start != at(11, 0)]
        gap = Gap(at(11, 0), at(11, 0), None)
        result = Engine(bars, [gap]).run(DAY)
        self.assertEqual(result.status, "UNCLEAR")
        self.assertGreater(result.shares, 0)
        self.assertFalse([trade for trade in sells(result) if trade.time > at(10, 45)])

    def test_backfilled_gap_while_holding_liquidates_at_1510(self) -> None:
        overrides = merge(
            spike(10, 40, 10, 44),
            {at(10, 45): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
            flat_from(10, 46),
        )
        bars = [bar for bar in make_bars(overrides) if bar.start != at(11, 0)]
        gap = Gap(at(11, 0), at(11, 0), at(11, 5))
        result = Engine(bars, [gap]).run(DAY)
        self.assertEqual(result.status, "COMPLETED")
        self.assertEqual(len(buys(result)), 1)
        self.assertEqual(sells(result)[-1].time, at(15, 10))
        self.assertTrue(result.locked_buys)


class ScheduleTest(unittest.TestCase):
    def test_no_entry_before_first_judgment(self) -> None:
        overrides = merge(
            spike(10, 35, 10, 39),
            {at(10, 40): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
        )
        result = Engine(make_bars(overrides)).run(DAY)
        self.assertEqual(buys(result), [])

    def test_last_judgment_is_1455(self) -> None:
        overrides = merge(
            spike(14, 50, 14, 54),
            {at(14, 55): {"open": 101000, "high": 101100, "low": 100900, "close": 101000, "volume": 1000}},
        )
        result = Engine(make_bars(overrides)).run(DAY)
        self.assertEqual([entry.time for entry in buys(result)], [at(14, 55)])


class PriorPositionTest(unittest.TestCase):
    def test_start_asset_includes_prior_position_at_previous_close(self) -> None:
        result = Engine(
            make_bars(),
            config=Config(),
            initial_cash=8_000_000,
            prior_shares=10,
            prior_avg_price=100000,
            prior_close=101000,
        ).run(DAY)
        self.assertAlmostEqual(result.start_asset, 9_010_000)


if __name__ == "__main__":
    unittest.main()