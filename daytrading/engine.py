"""데이트레이딩 규칙 v2.2 가상 시뮬레이션 엔진.

실제 주문·계좌·자금은 사용하지 않아요. 1분봉과 5분봉, VWAP, 손절/익절,
일일 손실 잠금, 재진입 금지, 데이터 끊김/백필을 처리해요.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, time, timezone
from typing import Callable, Iterable

KST = timezone(timedelta(hours=9))
SESSION_START = time(9, 0)
SESSION_END = time(15, 10)
FIRST_JUDGMENT = time(10, 45)
LAST_JUDGMENT = time(14, 55)
LIQUIDATION = time(15, 10)


def _at(day: datetime, value: time) -> datetime:
    return day.replace(hour=value.hour, minute=value.minute, second=0, microsecond=0)


def _session_start(value: datetime) -> datetime:
    return value.replace(hour=SESSION_START.hour, minute=SESSION_START.minute, second=0, microsecond=0)


def _add_minutes(value: datetime, minutes: int) -> datetime:
    return value + timedelta(minutes=minutes)


def _round_tick(price: float, tick: float) -> float:
    if tick <= 0:
        return price
    return round(price / tick) * tick


@dataclass(frozen=True)
class Bar:
    """1분봉. start는 봉 시작, end는 봉 종료 시각이에요."""

    start: datetime
    end: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float

    @classmethod
    def from_api(
        cls,
        timestamp: datetime,
        open_price: float,
        high_price: float,
        low_price: float,
        close_price: float,
        volume: float,
    ) -> "Bar":
        end = timestamp.astimezone(KST)
        return cls(
            start=end - timedelta(minutes=1),
            end=end,
            open=float(open_price),
            high=float(high_price),
            low=float(low_price),
            close=float(close_price),
            volume=float(volume),
        )


@dataclass(frozen=True)
class Gap:
    """1분봉 누락 이벤트예요. backfilled_at이 있으면 나중에 복원된 거예요."""

    bar_start: datetime
    detected_at: datetime
    backfilled_at: datetime | None = None


@dataclass(frozen=True)
class Config:
    start_cash: float = 10_000_000
    max_position: float = 0.40
    reduced_asset: float = 8_500_000
    reduced_position: float = 0.20
    min_cash: float = 0.10
    stop_loss: float = 0.01
    target: float = 0.015
    daily_loss_limit: float = 0.01
    asset_stop: float = 7_500_000
    max_entries: int = 3
    reentry_ban: timedelta = timedelta(minutes=30)
    buy_fee: float = 0.00015
    sell_fee: float = 0.00015
    sell_tax: float = 0.0020
    slippage: float = 0.00065
    tick_size: float = 100.0
    require_conditions: bool = True


@dataclass
class Trade:
    side: str
    time: datetime
    price: float
    shares: int
    amount: float
    fee: float
    tax: float
    reason: str
    pnl: float | None = None
    cash_before: float | None = None
    asset_before: float | None = None


@dataclass
class EngineResult:
    status: str
    cash: float
    shares: int
    avg_price: float | None
    start_asset: float | None
    final_asset: float | None
    entry_count: int
    locked_buys: bool
    stopped: bool
    unclear: bool
    trades: list[Trade]
    events: list[dict]
    messages: list[str]


class Engine:
    def __init__(
        self,
        bars: Iterable[Bar],
        gaps: Iterable[Gap] = (),
        config: Config | None = None,
        *,
        initial_cash: float | None = None,
        prior_shares: int = 0,
        prior_avg_price: float | None = None,
        prior_close: float | None = None,
        gate: Callable[[datetime], bool] | None = None,
    ) -> None:
        self.config = config or Config()
        self.bars = {bar.start: bar for bar in sorted(bars, key=lambda item: item.start)}
        self.gaps = {gap.bar_start: gap for gap in gaps}
        self.gate = gate or (lambda _now: True)
        self.cash = self.config.start_cash if initial_cash is None else float(initial_cash)
        self.shares = int(prior_shares)
        self.avg_price = prior_avg_price
        self.entry_time: datetime | None = None
        self.entry_count = 0
        self.locked_buys = False
        self.stopped = False
        self.unclear = False
        self.reentry_ready_at: datetime | None = None
        self.start_asset: float | None = None
        self.trades: list[Trade] = []
        self.events: list[dict] = []
        self.messages: list[str] = []
        self.pending_exit: str | None = None
        self.pending_exit_at: datetime | None = None
        self.gap_seen: set[datetime] = set()
        self.gap_open = 0
        self.prior_close = prior_close
        if prior_shares and prior_close is not None:
            self.start_asset = self.cash + self.shares * float(prior_close)
        else:
            self.start_asset = None

    def _bar(self, moment: datetime) -> Bar | None:
        gap = self.gaps.get(moment)
        if gap is not None and (gap.backfilled_at is None or gap.backfilled_at > moment):
            return None
        return self.bars.get(moment)

    def _last_bar(self, moment: datetime) -> Bar | None:
        for candidate in sorted(self.bars, reverse=True):
            if candidate <= moment:
                gap = self.gaps.get(candidate)
                if gap is not None and (gap.backfilled_at is None or gap.backfilled_at > moment):
                    continue
                return self.bars[candidate]
        return None

    def _price(self, moment: datetime) -> float | None:
        bar = self._bar(moment) or self._last_bar(moment)
        return bar.close if bar else None

    def _asset(self, moment: datetime) -> float:
        price = self._price(moment)
        if price is None:
            return self.cash
        return self.cash + self.shares * price

    def _event(self, kind: str, moment: datetime, **details) -> None:
        self.events.append({"kind": kind, "time": moment.isoformat(), **details})

    def _message(self, text: str) -> None:
        self.messages.append(text)

    def _five_minute_bar(self, end: datetime) -> Bar | None:
        start = _add_minutes(end, -5)
        bars = [self._bar(_add_minutes(start, minutes)) for minutes in range(5)]
        if any(bar is None for bar in bars):
            return None
        assert bars[0] is not None and bars[-1] is not None
        return Bar(
            start=start,
            end=end,
            open=bars[0].open,
            high=max(bar.high for bar in bars if bar is not None),
            low=min(bar.low for bar in bars if bar is not None),
            close=bars[-1].close,
            volume=sum(bar.volume for bar in bars if bar is not None),
        )

    def _vwap(self, end: datetime) -> float | None:
        start = _session_start(end)
        total_volume = 0.0
        total_weighted = 0.0
        moment = start
        while moment < end:
            bar = self._bar(moment)
            if bar is None:
                return None
            typical = (bar.high + bar.low + bar.close) / 3
            total_volume += bar.volume
            total_weighted += typical * bar.volume
            moment = _add_minutes(moment, 1)
        if total_volume <= 0:
            return None
        return total_weighted / total_volume

    def _five_minute_bars(self, end: datetime) -> list[Bar]:
        bars: list[Bar] = []
        moment = _session_start(end)
        while moment < end:
            bar = self._five_minute_bar(_add_minutes(moment, 5))
            if bar is None:
                return []
            bars.append(bar)
            moment = _add_minutes(moment, 5)
        return bars

    def _entry_allowed(self, moment: datetime) -> bool:
        if self.stopped or self.unclear or self.shares != 0:
            return False
        if self.locked_buys or self.entry_count >= self.config.max_entries:
            return False
        if self.reentry_ready_at is not None and moment <= self.reentry_ready_at:
            return False
        return True

    def _enter(self, moment: datetime, bar: Bar, reason: str) -> None:
        asset = self._asset(moment)
        cash_before = self.cash
        ratio = self.config.reduced_position if asset <= self.config.reduced_asset else self.config.max_position
        max_spend = min(asset * ratio, self.cash * (1 - self.config.min_cash))
        if max_spend <= 0:
            return
        fill = _round_tick(bar.open * (1 + self.config.slippage), self.config.tick_size)
        if fill <= 0:
            return
        shares = int(max_spend // (fill * (1 + self.config.buy_fee)))
        if shares <= 0:
            return
        amount = shares * fill
        fee = amount * self.config.buy_fee
        self.cash -= amount + fee
        self.shares = shares
        self.avg_price = fill
        self.entry_time = moment
        self.entry_count += 1
        self.trades.append(
            Trade(
                side="BUY",
                time=moment,
                price=fill,
                shares=shares,
                amount=amount,
                fee=fee,
                tax=0.0,
                reason=reason,
                cash_before=cash_before,
                asset_before=asset,
            )
        )
        self._event("BUY", moment, price=fill, shares=shares, amount=amount, fee=fee, reason=reason)

    def _sell(self, moment: datetime, bar: Bar, reason: str) -> None:
        if self.shares <= 0:
            return
        fill = _round_tick(bar.open * (1 - self.config.slippage), self.config.tick_size)
        if fill <= 0:
            return
        amount = self.shares * fill
        fee = amount * self.config.sell_fee
        tax = amount * self.config.sell_tax
        shares = self.shares
        pnl = None
        if self.avg_price is not None:
            pnl = amount - fee - tax - shares * self.avg_price
        self.cash += amount - fee - tax
        self.trades.append(
            Trade(
                side="SELL",
                time=moment,
                price=fill,
                shares=shares,
                amount=amount,
                fee=fee,
                tax=tax,
                reason=reason,
                pnl=pnl,
            )
        )
        self.shares = 0
        self.avg_price = None
        self.entry_time = None
        if reason == "손절":
            self.reentry_ready_at = moment + self.config.reentry_ban
        self._event("SELL", moment, price=fill, shares=shares, amount=amount, fee=fee, tax=tax, reason=reason, pnl=pnl)

    def _check_exit(self, moment: datetime, bar: Bar) -> str | None:
        if self.avg_price is None:
            return None
        stop = self.avg_price * (1 - self.config.stop_loss)
        target = self.avg_price * (1 + self.config.target)
        hit_stop = bar.low <= stop
        hit_target = bar.high >= target
        if hit_stop and hit_target:
            return "손절"
        if hit_stop:
            return "손절"
        if hit_target:
            return "익절"
        return None

    def _reconcile_backfills(self, moment: datetime) -> None:
        for gap_start, gap in list(self.gaps.items()):
            if gap.backfilled_at != moment:
                continue
            if gap_start in self.gap_seen:
                self.gap_seen.remove(gap_start)
                self.gap_open = max(0, self.gap_open - 1)
            bar = self.bars.get(gap_start)
            if bar is None or self.shares == 0 or self.avg_price is None:
                continue
            reason = self._check_exit(gap_start, bar)
            if reason is not None:
                self.pending_exit = f"지연 {reason}"
                self.pending_exit_at = moment

    def run(self, day: datetime, until: datetime | None = None) -> EngineResult:
        day_start = _at(day, SESSION_START)
        if until is not None and until.tzinfo is None:
            raise ValueError("until에는 타임존이 있는 시각을 넘겨 주세요.")
        end = until if until is not None else _at(day, LIQUIDATION)
        if end < day_start:
            raise ValueError("실행 시작 시각보다 이른 시각에는 실행할 수 없어요.")
        end = min(end, _at(day, LIQUIDATION))
        partial = end < _at(day, LIQUIDATION)

        if self.start_asset is None:
            self.start_asset = self.cash + self.shares * (self.prior_close or 0)

        moment = day_start
        last_bar: Bar | None = None
        while moment <= end:
            if self.stopped and self.shares == 0 and self.pending_exit is None:
                break
            self._reconcile_backfills(moment)
            bar = self._bar(moment)
            if bar is None:
                if moment not in self.gap_seen:
                    self.gap_seen.add(moment)
                    self.gap_open += 1
                gap = self.gaps.get(moment)
                if gap is not None and gap.backfilled_at is None:
                    self._event("GAP", moment, bar_start=gap.bar_start.isoformat(), backfilled_at=None)
                    self.locked_buys = True
                    if self.shares > 0:
                        self._message(f"{moment:%H:%M} 1분봉이 없어 신규 매수를 멈추고 보유를 유지해요.")
                elif gap is not None and gap.backfilled_at == moment:
                    self._event("BACKFILL", moment, bar_start=gap.bar_start.isoformat())
                    self._reconcile_backfills(moment)
                else:
                    self._event("MISSING", moment)
                    self.locked_buys = True
            else:
                last_bar = bar
                if self.shares > 0 and self.pending_exit is None:
                    reason = self._check_exit(moment, bar)
                    if reason is not None:
                        self.pending_exit = reason
                        self.pending_exit_at = _add_minutes(moment, 1)
                        self._event("EXIT_PENDING", moment, reason=reason, next_bar=_add_minutes(moment, 1).isoformat())
                elif self.shares > 0 and self.pending_exit is not None:
                    if self.pending_exit_at is not None and moment >= self.pending_exit_at:
                        self._sell(moment, bar, self.pending_exit or "청산")
                        self.pending_exit = None
                        self.pending_exit_at = None
                        if self.pending_exit is None and self.shares == 0:
                            pass

                if moment.minute % 5 == 0 and FIRST_JUDGMENT <= moment.time() <= LAST_JUDGMENT:
                    five = self._five_minute_bar(moment)
                    if five is None:
                        self._event("INCOMPLETE_5M", moment)
                        self.locked_buys = True
                    else:
                        vwap = self._vwap(moment)
                        bars5 = self._five_minute_bars(moment)
                        if vwap is None or len(bars5) < 20:
                            self._event("INCOMPLETE_CONTEXT", moment)
                            self.locked_buys = True
                        else:
                            closes = [item.close for item in bars5]
                            volumes = [item.volume for item in bars5]
                            avg5 = sum(closes[-5:]) / 5
                            avg20 = sum(closes[-20:]) / 20
                            current_volume = volumes[-1]
                            prior_volume = sum(volumes[-21:-1]) / 20
                            conditions = (
                                five.close > vwap
                                and avg5 > avg20
                                and current_volume >= prior_volume * 1.5
                            )
                            if not self.config.require_conditions:
                                conditions = True
                            self._event(
                                "JUDGMENT",
                                moment,
                                close=five.close,
                                vwap=vwap,
                                avg5=avg5,
                                avg20=avg20,
                                volume_multiple=current_volume / prior_volume if prior_volume else None,
                                conditions=conditions,
                            )
                            if conditions and self._entry_allowed(moment) and self.gate(moment):
                                if bar is not None:
                                    self._enter(moment, bar, "매수 조건 통과")
                                else:
                                    self._event("MISSING_ENTRY_BAR", moment)
                                    self.locked_buys = True

                asset = self._asset(moment)
                if self.start_asset is not None and asset <= self.start_asset * (1 - self.config.daily_loss_limit):
                    self.locked_buys = True
                    self._event("DAILY_LOCK", moment, asset=asset, start_asset=self.start_asset)
                if asset <= self.config.asset_stop:
                    self.stopped = True
                    if self.shares > 0:
                        self.pending_exit = "자산 정지"
                        self.pending_exit_at = _add_minutes(moment, 1)
                    self._event("ASSET_STOP", moment, asset=asset)

                if moment == _at(day, LIQUIDATION) and self.shares > 0:
                    if self.gap_open > 0:
                        self.unclear = True
                        self._message("미복구 데이터 끊김이 있어 15:10에 청산하지 않고 미청산으로 기록해요.")
                    elif self.pending_exit is not None and self.pending_exit_at is not None and self.pending_exit_at <= moment:
                        pass
                    else:
                        reason = self.pending_exit or "15:10 청산"
                        self._sell(moment, bar, reason)
                        self.pending_exit = None
                        self.pending_exit_at = None
                        self._event("LIQUIDATED", moment, reason=reason)

            if self.shares == 0 and self.pending_exit is not None:
                self.pending_exit = None
                self.pending_exit_at = None

            moment = _add_minutes(moment, 1)

        if partial:
            if self.shares > 0:
                self._message("장 마감 전 부분 실행이라 15:10 청산 전이에요.")
        else:
            if self.shares > 0 and not self.stopped:
                self.unclear = True
                self._message("15:10까지 청산하지 못해 미청산으로 기록해요.")
            if self.stopped and self.shares > 0:
                self.unclear = True
                self._message("자산 정지 후 보유 중이라 미청산으로 기록해요.")

        final_price = self._price(end) or self._price(day_start)
        final_asset = self.cash + self.shares * final_price if final_price is not None else self.cash
        if partial:
            status = "STOPPED" if self.stopped else "IN_PROGRESS"
        else:
            status = "UNCLEAR" if self.unclear else ("STOPPED" if self.stopped else "COMPLETED")
        return EngineResult(
            status=status,
            cash=self.cash,
            shares=self.shares,
            avg_price=self.avg_price,
            start_asset=self.start_asset,
            final_asset=final_asset,
            entry_count=self.entry_count,
            locked_buys=self.locked_buys,
            stopped=self.stopped,
            unclear=self.unclear,
            trades=self.trades,
            events=self.events,
            messages=self.messages,
        )


def run_day(
    day: datetime,
    bars: Iterable[Bar],
    gaps: Iterable[Gap] = (),
    config: Config | None = None,
    **kwargs,
) -> EngineResult:
    return Engine(bars, gaps, config, **kwargs).run(day)