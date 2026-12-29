(function (global) {
  "use strict";

  var START_CASH = 10000000;
  var COMMISSION = 0.00015;
  var TAX = 0.0018;
  var STOP_LEVEL = 7500000;
  var POSITION_SHARE = 0.20;
  var CASH_FLOOR = 0.10;
  var DAILY_LOSS_LOCK = 0.01;

  function toMinutes(hhmm) {
    var p = String(hhmm).split(":");
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function fmtMinutes(minutes) {
    var m = Number(minutes);
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }

  function tickSize(price) {
    if (price < 2000) return 1;
    if (price < 5000) return 5;
    if (price < 20000) return 10;
    if (price < 50000) return 50;
    if (price < 200000) return 100;
    return 500;
  }

  function roundTick(price) {
    var step = tickSize(price);
    return Math.round(price / step) * step;
  }

  function buyFill(price, cost) {
    var p = cost ? roundTick(price + tickSize(price)) : price;
    return p;
  }

  function sellFill(price, cost) {
    var p = cost ? roundTick(price - tickSize(price)) : price;
    return p;
  }

  function normalizeData(raw) {
    if (!raw || !Array.isArray(raw.stocks)) throw new Error("시세 데이터가 없어요.");
    return {
      days: raw.days || [],
      stocks: raw.stocks.map(function (s) {
        return {
          symbol: s.symbol,
          name: s.name,
          days: (s.days || []).map(function (row) {
            return {
              date: row[0],
              bars: row[1].map(function (b) {
                return { t: b[0], o: b[1], h: b[2], l: b[3], c: b[4], v: b[5] };
              })
            };
          })
        };
      })
    };
  }

  function average(arr) {
    if (!arr.length) return 0;
    return arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
  }

  function rsi(closes, period) {
    if (closes.length <= period) return 50;
    var gains = 0;
    var losses = 0;
    for (var i = closes.length - period; i < closes.length; i++) {
      var diff = closes[i] - closes[i - 1];
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    if (losses === 0) return 100;
    var rs = gains / losses;
    return 100 - 100 / (1 + rs);
  }

  function prepareDay(day) {
    var bars = day.bars;
    var gap = false;
    for (var g = 1; g < bars.length; g++) {
      if (bars[g].t !== bars[g - 1].t + 1) { gap = true; break; }
    }

    var buckets = {};
    bars.forEach(function (bar) {
      var idx = Math.floor((bar.t - 540) / 5);
      if (!buckets[idx]) {
        buckets[idx] = { t: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v, n: 1 };
      } else {
        var b = buckets[idx];
        b.o = b.o;
        b.h = Math.max(b.h, bar.h);
        b.l = Math.min(b.l, bar.l);
        b.c = bar.c;
        b.v += bar.v;
        b.n += 1;
      }
    });

    var keys = Object.keys(buckets).map(Number).sort(function (a, b) { return a - b; });
    var bins = keys.map(function (k) {
      var b = buckets[k];
      b.end = k === keys[keys.length - 1] ? bars[bars.length - 1].t : b.t + 4;
      return b;
    });

    var vwapNum = 0;
    var vwapDen = 0;
    var closes = [];
    var vols = [];
    var morningHigh = -Infinity;
    var prepared = bins.map(function (b) {
      var tp = (b.h + b.l + b.c) / 3;
      vwapNum += tp * b.v;
      vwapDen += b.v;
      closes.push(b.c);
      vols.push(b.v);
      if (b.t < 600) morningHigh = Math.max(morningHigh, b.h);
      var last5 = average(closes.slice(-5));
      var prev20 = average(closes.slice(-25, -5));
      var volPrev20 = average(vols.slice(-25, -5));
      return {
        t: b.t, end: b.end, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v,
        vwap: vwapDen ? vwapNum / vwapDen : b.c,
        last5: last5,
        prev20: prev20,
        volPrev20: volPrev20,
        rsi: rsi(closes, 14),
        morningHigh: morningHigh === -Infinity ? b.h : morningHigh
      };
    });

    var minuteInfo = bars.map(function (bar) {
      var idx = -1;
      while (idx + 1 < prepared.length && prepared[idx + 1].end <= bar.t) idx += 1;
      return prepared[idx];
    });

    return { day: day, bars: bars, bins: prepared, minuteInfo: minuteInfo, gap: gap };
  }

  function evaluateEntry(info, rules, buyConditions) {
    if (!info) return { ok: false, reasons: [] };
    if (buyConditions === false) return { ok: true, reasons: ["조건 없이 사기"] };

    var reasons = [];
    var ok = true;
    if (rules.vwap) {
      if (info.c > info.vwap) reasons.push("VWAP 위"); else ok = false;
    }
    if (rules.trend) {
      if (info.last5 > info.prev20) reasons.push("상승 흐름"); else ok = false;
    }
    if (Number(rules.volume) > 0) {
      if (info.v >= info.volPrev20 * Number(rules.volume)) reasons.push("거래량 " + rules.volume + "배"); else ok = false;
    }
    if (rules.morning) {
      if (info.c > info.morningHigh) reasons.push("오전 고점 돌파"); else ok = false;
    }
    if (Number(rules.rsi) > 0) {
      if (info.rsi < Number(rules.rsi)) reasons.push("RSI " + rules.rsi + " 미만"); else ok = false;
    }
    if (Number(rules.distance) > 0) {
      if (info.c <= info.vwap * (1 + Number(rules.distance) / 100)) reasons.push("VWAP " + rules.distance + "% 이내"); else ok = false;
    }
    return { ok: ok, reasons: reasons };
  }

  function buckets(info, rules, price) {
    var volMult = info.volPrev20 ? info.v / info.volPrev20 : 0;
    var volumeBucket = volMult >= 3 ? "3배 이상" : volMult >= 2 ? "2~3배" : volMult >= 1.5 ? "1.5~2배" : volMult >= 1 ? "1~1.5배" : "1배 미만";
    var rsiBucket = info.rsi < 50 ? "50 미만" : info.rsi < 60 ? "50~60" : info.rsi < 70 ? "60~70" : info.rsi < 80 ? "70~80" : "80 이상";
    var dist = info.vwap ? (price / info.vwap - 1) * 100 : 0;
    var vwapDistanceBucket = dist <= 0 ? "VWAP 이하" : dist <= 0.5 ? "0~0.5%" : dist <= 1 ? "0.5~1%" : "1% 초과";
    return { volumeBucket: volumeBucket, rsiBucket: rsiBucket, vwapDistance: dist, vwapDistanceBucket: vwapDistanceBucket };
  }

  function simulateDay(prepared, rules, opts) {
    if (typeof App1Compat !== "undefined") return App1Compat.simulateDay(prepared, rules, opts);
    opts = opts || {};
    var cash = opts.cash != null ? opts.cash : START_CASH;
    var buyConditions = opts.buyConditions !== false;
    var cost = opts.cost !== false;
    var forceClose = opts.forceClose !== false;
    var upto = opts.uptoMinute != null ? opts.uptoMinute : null;

    var bars = prepared.bars;
    var lastIndex = bars.length - 1;
    if (upto != null) {
      for (var u = 0; u < bars.length; u++) {
        if (bars[u].t > upto) { lastIndex = u - 1; break; }
      }
      if (lastIndex < 0) lastIndex = 0;
    }

    var pos = null;
    var pending = null;
    var buys = 0;
    var trades = [];
    var events = [];
    var dayStartEquity = cash;
    var cooldownUntil = -1;
    var lossLocked = false;

    function recordExit(index, reason, px) {
      var bar = bars[index];
      var proceeds = pos.shares * px;
      var fee = cost ? proceeds * (COMMISSION + TAX) : 0;
      cash += proceeds - fee;
      var pnl = proceeds - fee - pos.entryCost;
      trades.push({
        date: prepared.day.date,
        symbol: pos.symbol,
        name: pos.name,
        entryMinute: pos.entryMinute,
        exitMinute: bar.t,
        entryPrice: pos.entryPrice,
        exitPrice: px,
        shares: pos.shares,
        pnl: pnl,
        returnPct: pos.entryCost ? (pnl / pos.entryCost) * 100 : 0,
        holdingMinutes: bar.t - pos.entryMinute,
        entryReasons: pos.entryReasons,
        exitReason: reason,
        volumeBucket: pos.volumeBucket,
        rsiBucket: pos.rsiBucket,
        vwapDistance: pos.vwapDistance,
        vwapDistanceBucket: pos.vwapDistanceBucket
      });
      events.push({ type: "exit", minute: bar.t, reason: reason, price: px, shares: pos.shares, pnl: pnl });
      if (reason === "stop") cooldownUntil = Math.max(cooldownUntil, bar.t + 30);
      pos = null;
    }

    for (var i = 0; i <= lastIndex; i++) {
      var bar = bars[i];
      var time = bar.t;

      if (pending && pending.at === i) {
        if (pending.type === "buy") {
          var equity = cash;
          if (equity <= STOP_LEVEL) {
            events.push({ type: "dailyLossStop", minute: time });
            pending = null;
          } else {
            var limit = Math.min(equity * POSITION_SHARE, cash * 0.90);
            var px = buyFill(bar.o, cost);
            var shares = Math.floor(limit / px);
            if (shares > 0) {
              var buyCost = shares * px;
              var fee = cost ? buyCost * COMMISSION : 0;
              if (cash - buyCost - fee >= equity * CASH_FLOOR || buyCost + fee <= cash) {
                cash -= buyCost + fee;
                var info = pending.info;
                pos = {
                  symbol: prepared.day.symbol || "",
                  name: prepared.day.name || "",
                  shares: shares,
                  entryMinute: bar.t,
                  entryPrice: px,
                  entryCost: buyCost + fee,
                  highest: Math.max(bar.h, px),
                  stopPrice: px * (1 + Number(rules.stop) / 100),
                  entryReasons: pending.reasons,
                  volumeBucket: pending.bucket.volumeBucket,
                  rsiBucket: pending.bucket.rsiBucket,
                  vwapDistance: pending.bucket.vwapDistance,
                  vwapDistanceBucket: pending.bucket.vwapDistanceBucket
                };
                buys += 1;
                events.push({ type: "entry", minute: bar.t, price: px, shares: shares, reason: pending.reasons.join(", ") });
              }
            }
          }
          pending = null;
        } else if (pending.type === "exit" && pos) {
          recordExit(i, pending.reason, sellFill(bar.o, cost));
          pending = null;
        }
      }

      if (pos && i < lastIndex) {
        pos.highest = Math.max(pos.highest, bar.h);
        var stopPrice = pos.stopPrice;
        if (Number(rules.trail) > 0) stopPrice = Math.min(stopPrice, pos.highest * (1 - Number(rules.trail) / 100));
        var hit = null;
        if (bar.l <= stopPrice) hit = "stop";
        else if (bar.h >= pos.entryPrice * (1 + Number(rules.target) / 100)) hit = "target";
        else if (Number(rules.timeExit) > 0 && time - pos.entryMinute >= Number(rules.timeExit)) hit = "time";
        if (hit) pending = { type: "exit", at: Math.min(i + 1, lastIndex), reason: hit };
      }

      if (!pos && !pending && i < lastIndex && buys < rules.maxTrades &&
          time >= toMinutes(rules.buyStart) && time <= toMinutes(rules.buyEnd)) {
        if (time < cooldownUntil) continue;
        if (cash <= STOP_LEVEL) {
          if (!lossLocked) { events.push({ type: "dailyLossStop", minute: time }); lossLocked = true; }
          continue;
        }
        if (cash < dayStartEquity * (1 - DAILY_LOSS_LOCK)) {
          if (!lossLocked) { events.push({ type: "dailyLossLock", minute: time }); lossLocked = true; }
          continue;
        }
        if (prepared.gap) continue;
        var info = prepared.minuteInfo[i];
        if (!info) continue;
        var ev = evaluateEntry(info, rules, buyConditions);
        if (ev.ok) {
          pending = {
            type: "buy",
            at: Math.min(i + 1, lastIndex),
            reasons: ev.reasons,
            info: info,
            bucket: buckets(info, rules, info.c)
          };
        }
      }
    }

    if (pos && forceClose && lastIndex === bars.length - 1) {
      recordExit(lastIndex, "time", bars[lastIndex].c);
    }

    var lastBar = bars[lastIndex];
    var openPrice = bars.length ? bars[0].o : lastBar.c;
    var unrealized = pos ? pos.shares * lastBar.c - pos.entryCost : 0;
    var finalCash = cash;
    var equity = cash + (pos ? pos.shares * lastBar.c : 0);

    return {
      date: prepared.day.date,
      symbol: prepared.day.symbol || "",
      name: prepared.day.name || "",
      trades: trades,
      buys: buys,
      pnl: trades.reduce(function (a, t) { return a + t.pnl; }, 0),
      finalCash: finalCash,
      equity: equity,
      unrealized: unrealized,
      endPrice: lastBar.c,
      openPrice: openPrice,
      startPrice: bars[0] ? bars[0].o : lastBar.c,
      currentPrice: lastBar.c,
      status: pos ? "보유" : "현금",
      forcedClose: Boolean(pos && trades.length && trades[trades.length - 1].exitReason === "time" && trades[trades.length - 1].exitMinute === lastBar.t),
      partial: prepared.gap && pos ? "데이터 누락·미청산" : null,
      events: events,
      prepared: prepared
    };
  }

  function runStock(data, rules, opts) {
    opts = opts || {};
    var splitIndex = opts.splitIndex != null ? opts.splitIndex : 39;
    var perStock = [];
    var daily = [];
    var allTrades = [];

    data.stocks.forEach(function (stock) {
      var stockCash = opts.cash != null ? opts.cash : START_CASH;
      var equityAtSplit = null;
      stock.days.forEach(function (day, index) {
        var prepared = prepareDay({ date: day.date, bars: day.bars, symbol: stock.symbol, name: stock.name });
        var result = simulateDay(prepared, rules, {
          cash: stockCash,
          buyConditions: opts.buyConditions,
          cost: opts.cost,
          forceClose: true
        });
        stockCash = result.finalCash;
        if (index === splitIndex) equityAtSplit = stockCash;
        daily.push({ date: day.date, equity: stockCash, symbol: stock.symbol });
        allTrades.push.apply(allTrades, result.trades.map(function (t) {
          return Object.assign({}, t, { stockIndex: data.stocks.indexOf(stock), dayIndex: index });
        }));
      });
      perStock.push({
        symbol: stock.symbol,
        name: stock.name,
        startCash: opts.cash != null ? opts.cash : START_CASH,
        finalCash: stockCash,
        equityAtSplit: equityAtSplit == null ? stockCash : equityAtSplit,
        returnPct: ((stockCash / (opts.cash != null ? opts.cash : START_CASH)) - 1) * 100,
        trades: allTrades.filter(function (t) { return t.symbol === stock.symbol; }).length,
        winRate: (function () {
          var st = allTrades.filter(function (t) { return t.symbol === stock.symbol && t.entryMinute >= 0; });
          if (!st.length) return 0;
          return st.filter(function (t) { return t.pnl > 0; }).length / st.length * 100;
        })()
      });
    });

    var finalTotal = perStock.reduce(function (a, s) { return a + s.finalCash; }, 0);
    var startTotal = perStock.reduce(function (a, s) { return a + s.startCash; }, 0);
    var splitTotal = perStock.reduce(function (a, s) { return a + (s.equityAtSplit == null ? s.finalCash : s.equityAtSplit); }, 0);

    return {
      perStock: perStock,
      finalCash: finalTotal,
      startCash: startTotal,
      returnPct: (finalTotal / startTotal - 1) * 100,
      equityAtSplit: splitTotal,
      learningReturnPct: (splitTotal / startTotal - 1) * 100,
      confirmationReturnPct: finalTotal > 0 ? ((finalTotal / splitTotal - 1) * 100) : 0,
      learningTrades: allTrades.filter(function (t) { return t.dayIndex <= splitIndex; }).length,
      confirmationTrades: allTrades.filter(function (t) { return t.dayIndex > splitIndex; }).length,
      trades: allTrades.length,
      tradeList: allTrades,
      winRate: allTrades.length ? allTrades.filter(function (t) { return t.pnl > 0; }).length / allTrades.length * 100 : 0,
      daily: daily
    };
  }

  function runHold(data, opts) {
    if (typeof App1Compat !== "undefined") return App1Compat.runHold(data, opts);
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
        var prepared = prepareDay({ date: day.date, bars: day.bars, symbol: stock.symbol, name: stock.name });
        if (first) {
          var px = buyFill(prepared.bars[0].o, opts.cost !== false);
          var budget = initial * 0.40;
          shares = Math.floor(budget / px);
          var cost = shares * px + (opts.cost !== false ? shares * px * COMMISSION : 0);
          cash -= cost;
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

  function backtest(data, rules, opts) {
    opts = opts || {};
    var splitIndex = opts.splitIndex != null ? opts.splitIndex : 39;
    var rule = runStock(data, rules, Object.assign({ splitIndex: splitIndex }, opts));
    var def = runStock(data, App2Rules.defaults(), Object.assign({ splitIndex: splitIndex }, opts));
    var noCond = runStock(data, rules, Object.assign({ splitIndex: splitIndex, buyConditions: false }, opts));
    var noCost = runStock(data, rules, Object.assign({ splitIndex: splitIndex, cost: false }, opts));
    var hold = (typeof App1Compat !== "undefined")
      ? App1Compat.holdBacktest(data, Object.assign({ splitIndex: splitIndex }, opts))
      : runHold(data, Object.assign({ splitIndex: splitIndex }, opts));

    var dates = data.days;
    function sumByDate(list) {
      var map = {};
      list.forEach(function (d) { map[d.date] = (map[d.date] || 0) + d.equity; });
      return map;
    }
    var ruleMap = sumByDate(rule.daily);
    var defMap = sumByDate(def.daily);
    var noCondMap = sumByDate(noCond.daily);
    var noCostMap = sumByDate(noCost.daily);
    var holdMap = {};
    hold.daily.forEach(function (d) { holdMap[d.date] = d.equity; });
    var daily = dates.map(function (date) {
      return {
        date: date,
        rule: ruleMap[date] || 0,
        default: defMap[date] || 0,
        noConditions: noCondMap[date] || 0,
        noCost: noCostMap[date] || 0,
        hold: holdMap[date] || 0
      };
    });

    var analysis = rule.tradeList.map(function (t) {
      return {
        date: t.date,
        symbol: t.symbol,
        name: t.name,
        entryMinute: t.entryMinute,
        entryTime: fmtMinutes(t.entryMinute),
        exitMinute: t.exitMinute,
        exitTime: fmtMinutes(t.exitMinute),
        reason: t.entryReasons.join(" / "),
        exitReason: t.exitReason,
        shares: t.shares,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        pnl: t.pnl,
        returnPct: t.returnPct,
        holdingMinutes: t.holdingMinutes,
        volumeBucket: t.volumeBucket,
        rsiBucket: t.rsiBucket,
        vwapDistance: t.vwapDistance,
        vwapDistanceBucket: t.vwapDistanceBucket
      };
    });

    return {
      period: { start: dates[0], end: dates[dates.length - 1], splitIndex: splitIndex, learningDays: splitIndex + 1, confirmationDays: Math.max(0, dates.length - splitIndex - 1) },
      scenarios: {
        rule: rule,
        default: def,
        noConditions: noCond,
        noCost: noCost,
        hold: hold
      },
      daily: daily,
      analysis: analysis
    };
  }

  function makeVerdict(result) {
    var rule = result.scenarios.rule;
    var def = result.scenarios.default;
    var hold = result.scenarios.hold;
    var confTrades = rule.confirmationTrades;
    if (confTrades < 10) {
      return { level: "wait", text: "확인 기간 거래가 " + confTrades + "건으로 10건 미만이라 판단을 미뤄야 해요. 표본이 늘면 다시 보세요." };
    }
    var diff = rule.confirmationReturnPct - hold.confirmationReturnPct;
    if (diff > 1 && rule.confirmationReturnPct > 0) {
      return { level: "good", text: "확인 기간에서 규칙 성과가 그냥 보유를 " + diff.toFixed(2) + "%p 앞섰어요. 다만 한 시장 국면의 파일럿이라 표본 한계가 있어요." };
    }
    if (rule.confirmationReturnPct > 0 && diff <= 1) {
      return { level: "check", text: "규칙 수익은 플러스지만 보유를 앞섰다고 보기 어려워요. 덜 잃는 규칙인지, 버는 규칙인지 더 확인하자." };
    }
    return { level: "no", text: "확인 기간 수익이 기본 규칙/그냥 보유를 못 넘었어요. 덜 잃는 규칙일지언정 버는 규칙은 아니라고 봐요." };
  }

  function makeConclusion(result) {
    var rule = result.scenarios.rule;
    var hold = result.scenarios.hold;
    var confTrades = rule.confirmationTrades;
    if (confTrades < 10) {
      return "확인 기간 거래가 " + confTrades + "건으로 적어 한 줄 판단을 미뤄요. 더 많은 표본에서 다시 확인하세요.";
    }
    var diff = rule.confirmationReturnPct - hold.confirmationReturnPct;
    if (diff > 1 && rule.confirmationReturnPct > 0) {
      return "확인 기간 규칙이 보유를 " + diff.toFixed(2) + "%p 앞서서 맡겨볼 만해요. 다만 표본 한계를 함께 보세요.";
    }
    if (rule.confirmationReturnPct > 0) {
      return "더 확인하자. 확인 기간 규칙 수익 " + rule.confirmationReturnPct.toFixed(2) + "%로 보유 대비 우위가 분명하지 않아요.";
    }
    return "맡기지 말자. 확인 기간 규칙 수익 " + rule.confirmationReturnPct.toFixed(2) + "%로 보유/기본 규칙을 못 넘었어요.";
  }

  function hourlyLog(result) {
    var hours = {};
    result.events.forEach(function (ev) {
      if (ev.type === "exit" || ev.type === "entry") {
        var hour = Math.floor(ev.minute / 60);
        if (!hours[hour]) hours[hour] = { hour: hour, entries: 0, exits: 0, pnl: 0, events: [] };
        if (ev.type === "entry") hours[hour].entries += 1;
        else { hours[hour].exits += 1; hours[hour].pnl += ev.pnl || 0; }
        hours[hour].events.push(ev);
      } else if (ev.type === "dailyLossLock" || ev.type === "dailyLossStop") {
        var h2 = Math.floor(ev.minute / 60);
        if (!hours[h2]) hours[h2] = { hour: h2, entries: 0, exits: 0, pnl: 0, events: [] };
        hours[h2].events.push(ev);
      }
    });
    return Object.keys(hours).map(Number).sort(function (a, b) { return a - b; }).map(function (h) {
      return { hour: h, label: String(h).padStart(2, "0") + "시대", entries: hours[h].entries, exits: hours[h].exits, pnl: hours[h].pnl, events: hours[h].events };
    });
  }

  function runDay(data, symbol, date, rules, opts) {
    opts = opts || {};
    var stock = data.stocks.find(function (s) { return s.symbol === symbol; }) || data.stocks[0];
    var day = stock.days.find(function (d) { return d.date === date; }) || stock.days[0];
    var prepared = prepareDay({ date: day.date, bars: day.bars, symbol: stock.symbol, name: stock.name });
    var result = simulateDay(prepared, rules, Object.assign({ cash: START_CASH, forceClose: true }, opts));
    var noCond = simulateDay(prepared, rules, { cash: START_CASH, forceClose: true, buyConditions: false, cost: opts.cost !== false });
    var noCost = simulateDay(prepared, rules, { cash: START_CASH, forceClose: true, cost: false });
    return {
      stock: stock,
      prepared: prepared,
      result: result,
      noConditions: noCond,
      noCost: noCost,
      hold: (typeof App1Compat !== "undefined"
        ? (function () {
            var bars = prepared.bars.map(function (b) { return [b.o, b.h, b.l, b.c, b.v]; });
            var h = App1Compat.holdDay(bars, { startCash: START_CASH, maxPosition: 0.40, buyFee: 0.00015 });
            var finalCash = START_CASH - h.shares * h.buy * (1 + 0.00015) + h.shares * h.last;
            return { finalCash: finalCash, shares: h.shares, entryPrice: h.buy, lastPrice: h.last, returnPct: (finalCash / START_CASH - 1) * 100 };
          })()
        : (function () {
          var shares = Math.floor(START_CASH * 0.4 / buyFill(prepared.bars[0].o, true));
          var cost = shares * prepared.bars[0].o + shares * prepared.bars[0].o * COMMISSION;
          var last = prepared.bars[prepared.bars.length - 1].c;
          var finalCash = START_CASH - cost + shares * last;
          return { finalCash: finalCash, shares: shares, entryPrice: prepared.bars[0].o, lastPrice: last, returnPct: (finalCash / START_CASH - 1) * 100 };
        })()),
      hourly: hourlyLog(result)
    };
  }

  function liveSnapshot(data, rules, uptoMinute) {
    var stock = data.stocks[0];
    var day = stock.days[stock.days.length - 1];
    var prepared = prepareDay({ date: day.date, bars: day.bars, symbol: stock.symbol, name: stock.name });
    var result = simulateDay(prepared, rules, { cash: START_CASH, forceClose: true, uptoMinute: uptoMinute });
    return { stock: stock, prepared: prepared, result: result };
  }

  function liveSnapshots(data, rules, uptoMinute) {
    return data.stocks.map(function (stock) {
      var day = stock.days[stock.days.length - 1];
      var prepared = prepareDay({ date: day.date, bars: day.bars, symbol: stock.symbol, name: stock.name });
      var result = simulateDay(prepared, rules, { cash: START_CASH, forceClose: true, uptoMinute: uptoMinute });
      return { stock: stock, prepared: prepared, result: result };
    });
  }

  global.App2Engine = {
    START_CASH: START_CASH,
    COMMISSION: COMMISSION,
    TAX: TAX,
    normalizeData: normalizeData,
    prepareDay: prepareDay,
    evaluateEntry: evaluateEntry,
    simulateDay: simulateDay,
    backtest: backtest,
    makeVerdict: makeVerdict,
    makeConclusion: makeConclusion,
    runDay: runDay,
    runHold: runHold,
    liveSnapshot: liveSnapshot,
    liveSnapshots: liveSnapshots,
    toMinutes: toMinutes,
    fmtMinutes: fmtMinutes
  };
})(window);
