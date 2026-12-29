/*
 * app1(app/engine.js)의 v2.2 시뮬레이션을 app2 데이터 형식에 맞춘 호환 모듈이에요.
 * app2의 모의매매/하루 실행/60일 테스트가 app1과 같은 체결·비용·비중 기준을 쓰게 해요.
 */
(function (global) {
  "use strict";

  var FIRST = 105, LAST = 355, CLOSE = 370; // 10:45, 14:55, 15:10
  var START_CASH = 10000000;
  var BUY_FEE = 0.00015;
  var SELL_FEE = 0.00015;
  var SELL_TAX = 0.0020;
  var SLIPPAGE = 0.00065;
  var TICK = 100;
  var MAX_POSITION = 0.40;
  var REDUCED_ASSET = 8500000;
  var REDUCED_POSITION = 0.20;
  var MIN_CASH = 0.10;
  var DAILY_LOSS_LIMIT = 0.01;
  var ASSET_STOP = 7500000;
  var REENTRY_BAN = 30;

  function roundEven(x) {
    var f = Math.floor(x), d = x - f;
    if (d === 0.5) return f % 2 === 0 ? f : f + 1;
    return d < 0.5 ? f : f + 1;
  }

  function toMinutes(hhmm) {
    var p = String(hhmm).split(":");
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function fmtMinutes(minutes) {
    var m = Number(minutes);
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }

  function barsFromPrepared(prepared) {
    var bars = new Array(371).fill(null);
    (prepared.bars || []).forEach(function (bar) {
      var idx = bar.t - 540;
      if (idx >= 0 && idx < 371) bars[idx] = [bar.o, bar.h, bar.l, bar.c, bar.v];
    });
    return bars;
  }

  function rulesToApp1(rules) {
    return {
      useVwap: rules.vwap ? 1 : 0,
      useTrend: rules.trend ? 1 : 0,
      volumeMultiple: Number(rules.volume) || 0,
      breakout: rules.morning ? 1 : 0,
      rsiMax: Number(rules.rsi) || 0,
      maxGap: (Number(rules.distance) || 0) / 100,
      buyFrom: toMinutes(rules.buyStart) - 540,
      buyUntil: toMinutes(rules.buyEnd) - 540,
      maxEntries: rules.maxTrades,
      stopLoss: -Number(rules.stop) / 100,
      target: Number(rules.target) / 100,
      trail: Number(rules.trail) / 100,
      maxHold: Number(rules.timeExit) || 0
    };
  }

  function reasonsFromChecks(checks, rules) {
    var reasons = [];
    if (checks.vwap) reasons.push("VWAP 위");
    if (checks.trend) reasons.push("상승 흐름");
    if (checks.volume) reasons.push("거래량 " + (Number(rules.volume) || 0) + "배");
    if (checks.breakout) reasons.push("오전 고점 돌파");
    if (checks.rsi) reasons.push("RSI " + (Number(rules.rsi) || 0) + " 미만");
    if (checks.gap) reasons.push("VWAP " + (Number(rules.distance) || 0) + "% 이내");
    if (checks.time) reasons.push("시간 조건");
    return reasons;
  }

  function bucketsFromJudgment(j, price) {
    var mult = j.multiple == null ? 0 : j.multiple;
    var volumeBucket = mult >= 3 ? "3배 이상" : mult >= 2 ? "2~3배" : mult >= 1.5 ? "1.5~2배" : mult >= 1 ? "1~1.5배" : "1배 미만";
    var rsiBucket = j.rsi < 50 ? "50 미만" : j.rsi < 60 ? "50~60" : j.rsi < 70 ? "60~70" : j.rsi < 80 ? "70~80" : "80 이상";
    var dist = j.vwap ? (price / j.vwap - 1) * 100 : 0;
    var vwapDistanceBucket = dist <= 0 ? "VWAP 이하" : dist <= 0.5 ? "0~0.5%" : dist <= 1 ? "0.5~1%" : "1% 초과";
    return { volumeBucket: volumeBucket, rsiBucket: rsiBucket, vwapDistance: dist, vwapDistanceBucket: vwapDistanceBucket };
  }

  function simulateDay(prepared, rules, opts) {
    opts = opts || {};
    var cash = opts.cash != null ? opts.cash : START_CASH;
    var startCash = cash;
    var buyConditions = opts.buyConditions !== false;
    var cost = opts.cost !== false;
    var forceClose = opts.forceClose !== false;
    var upto = opts.uptoMinute != null ? opts.uptoMinute : null;

    var bars = barsFromPrepared(prepared);
    var lastAvailable = 370;
    for (var z = 370; z >= 0; z--) {
      if (bars[z]) { lastAvailable = z; break; }
    }
    var lastIndex = 370;
    if (upto != null) {
      lastIndex = Math.min(370, upto - 540, lastAvailable);
    } else {
      lastIndex = lastAvailable;
    }
    if (lastIndex < 0) lastIndex = 0;
    var partial = lastIndex < 370;

    var c = {
      startCash: startCash,
      maxPosition: MAX_POSITION,
      reducedAsset: REDUCED_ASSET,
      reducedPosition: REDUCED_POSITION,
      minCash: MIN_CASH,
      stopLoss: -Number(rules.stop) / 100,
      target: Number(rules.target) / 100,
      dailyLossLimit: DAILY_LOSS_LIMIT,
      assetStop: ASSET_STOP,
      maxEntries: rules.maxTrades,
      reentryBan: REENTRY_BAN,
      buyFee: cost ? BUY_FEE : 0,
      sellFee: cost ? SELL_FEE : 0,
      sellTax: cost ? SELL_TAX : 0,
      slippage: cost ? SLIPPAGE : 0,
      tick: TICK,
      volumeMultiple: Number(rules.volume) || 0,
      requireConditions: buyConditions,
      useVwap: rules.vwap ? 1 : 0,
      useTrend: rules.trend ? 1 : 0,
      breakout: rules.morning ? 1 : 0,
      rsiMax: Number(rules.rsi) || 0,
      maxGap: (Number(rules.distance) || 0) / 100,
      buyFrom: toMinutes(rules.buyStart) - 540,
      buyUntil: toMinutes(rules.buyEnd) - 540,
      trail: Number(rules.trail) / 100,
      maxHold: Number(rules.timeExit) || 0
    };

    var trades = [];
    var fills = [];
    var judgments = [];
    var vwapLine = [];
    var missing = [];
    var locked = null;
    var stopped = false;
    var unclear = false;
    var readyAt = null;
    var entryAt = null;
    var peak = null;
    var pending = null;
    var pendingAt = null;
    var last = null;
    var shares = 0;
    var avg = null;
    var entries = 0;
    var openPos = null;
    var complete = true;
    var fives = [];
    var volumeSum = 0, weighted = 0;

    var fill = function (price) { return roundEven(price / c.tick) * c.tick; };
    var asset = function () { return last ? cash + shares * last[3] : cash; };
    var lock = function (t, reason) { if (!locked) locked = { t: t, reason: reason }; };

    var events = [];

    function closePosition(t, bar, reason) {
      var price = fill(bar[0] * (1 - c.slippage));
      var amount = shares * price;
      var fee = amount * c.sellFee;
      var tax = amount * c.sellTax;
      cash += amount - fee - tax;
      var pnl = amount - fee - tax - (openPos ? openPos.entryCost : 0);
      fills.push({ side: "SELL", t: t, price: price, shares: shares, amount: amount, fee: fee, tax: tax, reason: reason });
      if (openPos) {
        trades.push({
          date: prepared.day.date,
          symbol: prepared.day.symbol || "",
          name: prepared.day.name || "",
          entryMinute: openPos.entryMinute,
          exitMinute: t,
          entryPrice: openPos.entryPrice,
          exitPrice: price,
          shares: openPos.shares,
          pnl: pnl,
          returnPct: openPos.entryCost ? (pnl / openPos.entryCost) * 100 : 0,
          holdingMinutes: t - openPos.entryMinute,
          entryReasons: openPos.entryReasons,
          exitReason: reason,
          volumeBucket: openPos.volumeBucket,
          rsiBucket: openPos.rsiBucket,
          vwapDistance: openPos.vwapDistance,
          vwapDistanceBucket: openPos.vwapDistanceBucket
        });
        events.push({ type: "exit", minute: t, reason: reason, price: price, shares: shares, pnl: pnl });
        if (reason === "손절") readyAt = t + c.reentryBan;
        openPos = null;
      }
      shares = 0;
      avg = null;
    }

    for (var t = 0; t <= lastIndex; t++) {
      if (stopped && shares === 0 && !pending) break;
      var bar = bars[t] || null;

      if (complete && t > 0) {
        var p = bars[t - 1];
        if (!p) complete = false;
        else {
          volumeSum += p[4];
          weighted += ((p[1] + p[2] + p[3]) / 3) * p[4];
          if (t % 5 === 0) {
            var part = bars.slice(t - 5, t);
            fives.push({ close: p[3], volume: part.reduce(function (s, b) { return s + b[4]; }, 0) });
          }
        }
      }
      vwapLine.push(complete && volumeSum > 0 ? weighted / volumeSum : null);

      if (!bar) {
        missing.push(t);
        lock(t, "데이터 누락");
      } else {
        last = bar;
        if (shares > 0 && !pending) {
          if (bar[2] <= avg * (1 - c.stopLoss)) pending = "손절";
          else if (c.trail && bar[2] <= peak * (1 - c.trail)) pending = "추적 손절";
          else if (c.target && bar[1] >= avg * (1 + c.target)) pending = "익절";
          else if (c.maxHold && t - entryAt >= c.maxHold) pending = "시간 청산";
          peak = Math.max(peak, bar[1]);
          if (pending) pendingAt = t + 1;
        } else if (shares > 0 && pending && t >= pendingAt) {
          closePosition(t, bar, pending);
          pending = pendingAt = null;
        }

        if (t % 5 === 0 && t >= FIRST && t <= LAST) {
          if (!complete || volumeSum <= 0) lock(t, "데이터 누락");
          else {
            var closes = fives.map(function (f) { return f.close; });
            var volumes = fives.map(function (f) { return f.volume; });
            var sum = function (list) { return list.reduce(function (s, x) { return s + x; }, 0); };
            var vwap = weighted / volumeSum;
            var close = closes[closes.length - 1];
            var avg5 = sum(closes.slice(-5)) / 5;
            var avg20 = sum(closes.slice(-20)) / 20;
            var volume = volumes[volumes.length - 1];
            var before = sum(volumes.slice(-21, -1)) / 20;
            var above = close > vwap;
            var rising = avg5 > avg20;
            var busy = volume >= before * c.volumeMultiple;
            var strength = (function () {
              var up = 0, down = 0;
              for (var i = closes.length - 14; i < closes.length; i++) {
                var move = closes[i] - closes[i - 1];
                if (move > 0) up += move; else down -= move;
              }
              return up + down === 0 ? 50 : (100 * up) / (up + down);
            })();
            var gap = close / vwap - 1;
            var checks = {};
            if (c.useVwap) checks.vwap = above;
            if (c.useTrend) checks.trend = rising;
            if (c.volumeMultiple) checks.volume = busy;
            if (c.breakout) {
              var highs = bars.slice(0, 60).filter(Boolean).map(function (b) { return b[1]; });
              checks.breakout = close > Math.max.apply(null, highs);
            }
            if (c.rsiMax) checks.rsi = strength < c.rsiMax;
            if (c.maxGap) checks.gap = gap <= c.maxGap;
            if (c.buyFrom > FIRST || c.buyUntil < LAST) checks.time = t >= c.buyFrom && t <= c.buyUntil;
            var pass = Object.keys(checks).every(function (k) { return checks[k]; });
            var j = {
              t: t, close: close, vwap: vwap, avg5: avg5, avg20: avg20,
              multiple: before ? volume / before : null, rsi: strength, gap: gap,
              above: above, rising: rising, busy: busy, checks: checks, pass: pass
            };
            judgments.push(j);
            vwapLine.push(vwap);
            var allowed = !stopped && !unclear && shares === 0 && !locked &&
              entries < c.maxEntries && !(readyAt !== null && t <= readyAt);
            if ((pass || !c.requireConditions) && allowed) {
              var total = asset();
              var ratio = total <= c.reducedAsset ? c.reducedPosition : c.maxPosition;
              var spend = Math.min(total * ratio, cash * (1 - c.minCash));
              var price = fill(bar[0] * (1 + c.slippage));
              var count = price > 0 ? Math.floor(spend / (price * (1 + c.buyFee))) : 0;
              if (count > 0) {
                var amount = count * price;
                var fee = amount * c.buyFee;
                cash -= amount + fee;
                shares = count;
                avg = price;
                entries += 1;
                entryAt = t;
                peak = Math.max(price, bar[1]);
                var bucket = bucketsFromJudgment(j, price);
                openPos = {
                  date: prepared.day.date,
                  symbol: prepared.day.symbol || "",
                  name: prepared.day.name || "",
                  shares: count,
                  entryMinute: t,
                  entryPrice: price,
                  entryCost: amount + fee,
                  entryReasons: reasonsFromChecks(checks, rules),
                  volumeBucket: bucket.volumeBucket,
                  rsiBucket: bucket.rsiBucket,
                  vwapDistance: bucket.vwapDistance,
                  vwapDistanceBucket: bucket.vwapDistanceBucket
                };
                fills.push({ side: "BUY", t: t, price: price, shares: count, amount: amount, fee: fee, tax: 0, reason: "매수 조건 통과", judgment: j });
                events.push({ type: "entry", minute: t, price: price, shares: count, reason: openPos.entryReasons.join(", ") });
              }
            }
          }
        }

        var now = asset();
        if (now <= c.startCash * (1 - c.dailyLossLimit)) lock(t, "하루 손실 한도");
        if (now <= c.assetStop) {
          stopped = true;
          if (shares > 0) { pending = "자산 정지"; pendingAt = t + 1; }
        }
        if (t === CLOSE && shares > 0 && forceClose) {
          if (missing.length) unclear = true;
          else if (!(pending && pendingAt <= t)) {
            closePosition(t, bar, pending || "15:10 청산");
            pending = pendingAt = null;
          }
        }
      }
      if (shares === 0 && pending) pending = pendingAt = null;
    }

    if (shares > 0 && !partial) unclear = true;
    var lastBar = last;
    var finalAsset = asset();
    var unrealized = openPos ? openPos.shares * (lastBar ? lastBar[3] : 0) - openPos.entryCost : 0;
    var closedPnl = trades.reduce(function (s, x) { return s + x.pnl; }, 0);

    return {
      date: prepared.day.date,
      symbol: prepared.day.symbol || "",
      name: prepared.day.name || "",
      trades: trades,
      fills: fills,
      buys: entries,
      sells: fills.filter(function (f) { return f.side === "SELL"; }).length,
      pnl: finalAsset - startCash,
      closedPnl: closedPnl,
      finalCash: cash,
      equity: finalAsset,
      unrealized: unrealized,
      endPrice: lastBar ? lastBar[3] : 0,
      openPrice: bars[0] ? bars[0][0] : (lastBar ? lastBar[0] : 0),
      startPrice: bars[0] ? bars[0][0] : (lastBar ? lastBar[0] : 0),
      currentPrice: lastBar ? lastBar[3] : 0,
      status: openPos ? "보유" : "현금",
      app1Status: unclear ? "UNCLEAR" : stopped ? "STOPPED" : partial ? "IN_PROGRESS" : "COMPLETED",
      stopped: stopped,
      unclear: unclear,
      forcedClose: Boolean(openPos === null && trades.length && trades[trades.length - 1].exitReason === "time" && trades[trades.length - 1].exitMinute === lastIndex),
      partial: unclear ? "데이터 누락·미청산" : (partial && openPos ? "장중 미청산" : null),
      events: events,
      judgments: judgments,
      vwapLine: vwapLine,
      missing: missing,
      locked: locked,
      config: c,
      prepared: prepared
    };
  }

  function holdDay(bars, options) {
    var c = Object.assign({
      startCash: START_CASH,
      maxPosition: MAX_POSITION,
      buyFee: BUY_FEE
    }, options || {});
    var first = bars.find(Boolean);
    var last = bars.slice().reverse().find(Boolean);
    if (!first || !last) return { shares: 0, buy: 0, last: 0, pnl: 0 };
    var cost = first[0] * (1 + c.buyFee);
    var shares = Math.floor((c.startCash * c.maxPosition) / cost);
    return { shares: shares, buy: first[0], last: last[3], pnl: shares * last[3] - shares * cost };
  }

  function holdBacktest(data, opts) {
    opts = opts || {};
    var splitIndex = opts.splitIndex != null ? opts.splitIndex : 39;
    var start = opts.cash != null ? opts.cash : START_CASH;
    var count = data.days.length;

    function path(from) {
      var equity = new Array(count - from + 1).fill(0);
      equity[0] = start * data.stocks.length;
      data.stocks.forEach(function (stock) {
        var days = stock.days;
        if (from >= days.length) return;
        var firstPrepared = App2Engine.prepareDay({ date: days[from].date, bars: days[from].bars, symbol: stock.symbol, name: stock.name });
        var firstBars = barsFromPrepared(firstPrepared);
        var firstBar = firstBars.find(Boolean);
        if (!firstBar) return;
        var cost = firstBar[0] * (1 + BUY_FEE);
        var shares = Math.floor((start * MAX_POSITION) / cost);
        for (var i = from; i < count; i++) {
          var prepared = App2Engine.prepareDay({ date: days[i].date, bars: days[i].bars, symbol: stock.symbol, name: stock.name });
          var bars = barsFromPrepared(prepared);
          var last = bars.slice().reverse().find(Boolean);
          if (!last) continue;
          equity[i - from + 1] += start - shares * cost + shares * last[3];
        }
      });
      return equity;
    }

    var splitAt = Math.min(splitIndex + 1, count);
    var equity = path(0), later = path(splitAt);
    var startTotal = start * data.stocks.length;
    var splitEq = equity[splitAt] != null ? equity[splitAt] : startTotal;
    var finalEq = equity[equity.length - 1];
    var daily = equity.slice(1).map(function (value, i) { return { date: data.days[i], equity: value }; });
    return {
      perStock: [],
      finalCash: finalEq,
      startCash: startTotal,
      equityAtSplit: splitEq,
      returnPct: finalEq / startTotal - 1,
      learningReturnPct: splitEq / startTotal - 1,
      confirmationReturnPct: later.length > 1 ? later[later.length - 1] / later[0] - 1 : 0,
      trades: 0,
      winRate: 0,
      daily: daily
    };
  }

  function runHold(data, opts) {
    opts = opts || {};
    var initial = opts.cash != null ? opts.cash : START_CASH;
    var perStock = [];
    var dailyByDate = {};
    var splitIndex = opts.splitIndex != null ? opts.splitIndex : 39;
    var splitTotal = 0;

    data.stocks.forEach(function (stock) {
      var shares = 0;
      var cash = initial;
      var first = true;
      stock.days.forEach(function (day, index) {
        var prepared = App2Engine.prepareDay({ date: day.date, bars: day.bars, symbol: stock.symbol, name: stock.name });
        if (first) {
          var hold = holdDay(barsFromPrepared(prepared), { startCash: initial, maxPosition: MAX_POSITION, buyFee: BUY_FEE });
          shares = hold.shares;
          cash = initial - shares * hold.buy * (1 + BUY_FEE);
          first = false;
        }
        var last = prepared.bars[prepared.bars.length - 1].c;
        if (index === splitIndex) splitTotal += cash + shares * last;
        dailyByDate[day.date] = (dailyByDate[day.date] || 0) + cash + shares * last;
      });
      var last = stock.days[stock.days.length - 1].bars[stock.days[stock.days.length - 1].bars.length - 1].c;
      perStock.push({
        symbol: stock.symbol,
        name: stock.name,
        finalCash: cash + shares * last,
        returnPct: ((cash + shares * last) / initial - 1) * 100,
        trades: 0,
        winRate: 0
      });
    });

    var start = data.stocks.length * initial;
    var final = perStock.reduce(function (a, s) { return a + s.finalCash; }, 0);
    return {
      perStock: perStock,
      finalCash: final,
      startCash: start,
      equityAtSplit: splitTotal,
      returnPct: (final / start - 1) * 100,
      trades: 0,
      winRate: 0,
      daily: Object.keys(dailyByDate).sort().map(function (date) { return { date: date, equity: dailyByDate[date] }; })
    };
  }

  global.App1Compat = {
    simulateDay: simulateDay,
    holdDay: holdDay,
    holdBacktest: holdBacktest,
    runHold: runHold
  };
})(window);