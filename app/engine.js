/* 데이트레이딩 규칙 v2.2. daytrading/engine.py를 브라우저용으로 옮긴 것이에요.
   두 엔진이 같은 결과를 내는지는 tests/test_app_engine.py가 확인해요.
   until을 주면 그 분까지만 돌려요(장중). 이때는 가진 주식을 마지막 가격으로 평가해요.
   bars는 09:00부터 1분마다 [시가, 고가, 저가, 종가, 거래량]이고, 빠진 봉은 null이에요. */
(function (root) {
  const FIRST = 105, LAST = 355, CLOSE = 370; // 10:45, 14:55, 15:10
  const DEFAULTS = {
    startCash: 10000000, maxPosition: 0.40, reducedAsset: 8500000, reducedPosition: 0.20,
    minCash: 0.10, stopLoss: 0.01, target: 0.015, dailyLossLimit: 0.01, assetStop: 7500000,
    maxEntries: 3, reentryBan: 30, buyFee: 0.00015, sellFee: 0.00015, sellTax: 0.0020,
    slippage: 0.00065, tick: 100, volumeMultiple: 1.5, requireConditions: true,
    // 아래는 앱에서 바꿔 볼 수 있는 조건이에요. 0이면 그 조건을 쓰지 않아요. 기본값은 v2.2 규칙과 같아요.
    useVwap: 1, useTrend: 1, breakout: 0, rsiMax: 0, maxGap: 0, buyFrom: FIRST, buyUntil: LAST, trail: 0, maxHold: 0
  };

  // 파이썬 round()처럼 딱 절반이면 짝수로 맞춰요.
  function roundEven(x) {
    const f = Math.floor(x), d = x - f;
    if (d === 0.5) return f % 2 === 0 ? f : f + 1;
    return d < 0.5 ? f : f + 1;
  }

  // RSI: 최근 14번의 5분 움직임 가운데 오른 폭이 차지하는 비율(0~100)이에요.
  function rsi(closes) {
    let up = 0, down = 0;
    for (let i = closes.length - 14; i < closes.length; i += 1) {
      const move = closes[i] - closes[i - 1];
      if (move > 0) up += move; else down -= move;
    }
    return up + down === 0 ? 50 : (100 * up) / (up + down);
  }

  function runDay(bars, options) {
    const c = Object.assign({}, DEFAULTS, options);
    const end = Math.min(CLOSE, c.until === undefined ? CLOSE : c.until), partial = end < CLOSE;
    const trades = [], judgments = [], vwapLine = [];
    let cash = c.startCash, shares = 0, avg = null, entries = 0;
    let locked = null, stopped = false, unclear = false, readyAt = null;
    let entryAt = null, peak = null;
    let pending = null, pendingAt = null, missing = [], last = null;

    const fill = (price) => roundEven(price / c.tick) * c.tick;
    const asset = () => (last ? cash + shares * last[3] : cash);
    const lock = (t, reason) => { if (!locked) locked = { t, reason }; };

    // 5분봉과 VWAP은 빠진 봉이 하나도 없을 때만 계산해요.
    const fives = [];
    let volumeSum = 0, weighted = 0, complete = true;

    function sell(t, bar, reason) {
      const price = fill(bar[0] * (1 - c.slippage));
      const amount = shares * price, fee = amount * c.sellFee, tax = amount * c.sellTax;
      trades.push({ side: "SELL", t, price, shares, amount, fee, tax, reason });
      cash += amount - fee - tax;
      shares = 0; avg = null;
      if (reason === "손절") readyAt = t + c.reentryBan;
    }

    for (let t = 0; t <= end; t += 1) {
      if (stopped && shares === 0 && !pending) break;
      const bar = bars[t] || null;

      if (complete && t > 0) {
        const p = bars[t - 1];
        if (!p) complete = false;
        else {
          volumeSum += p[4];
          weighted += ((p[1] + p[2] + p[3]) / 3) * p[4];
          if (t % 5 === 0) {
            const part = bars.slice(t - 5, t);
            fives.push({ close: p[3], volume: part.reduce((s, b) => s + b[4], 0) });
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
          sell(t, bar, pending);
          pending = pendingAt = null;
        }

        if (t % 5 === 0 && t >= FIRST && t <= LAST) {
          if (!complete || volumeSum <= 0) lock(t, "데이터 누락");
          else {
            const closes = fives.map((f) => f.close), volumes = fives.map((f) => f.volume);
            const sum = (list) => list.reduce((s, x) => s + x, 0);
            const vwap = weighted / volumeSum, close = closes[closes.length - 1];
            const avg5 = sum(closes.slice(-5)) / 5, avg20 = sum(closes.slice(-20)) / 20;
            const volume = volumes[volumes.length - 1], before = sum(volumes.slice(-21, -1)) / 20;
            const above = close > vwap, rising = avg5 > avg20, busy = volume >= before * c.volumeMultiple;
            const strength = rsi(closes), gap = close / vwap - 1;
            // 켜 둔 조건만 담아요. 모두 맞아야 사요.
            const checks = {};
            if (c.useVwap) checks.vwap = above;
            if (c.useTrend) checks.trend = rising;
            if (c.volumeMultiple) checks.volume = busy;
            if (c.breakout) checks.breakout = close > Math.max(...bars.slice(0, 60).map((b) => b[1]));
            if (c.rsiMax) checks.rsi = strength < c.rsiMax;
            if (c.maxGap) checks.gap = gap <= c.maxGap;
            if (c.buyFrom > FIRST || c.buyUntil < LAST) checks.time = t >= c.buyFrom && t <= c.buyUntil;
            const pass = Object.values(checks).every(Boolean);
            const j = { t, close, vwap, avg5, avg20, multiple: before ? volume / before : null, rsi: strength, gap, above, rising, busy, checks, pass };
            judgments.push(j);
            const allowed = !stopped && !unclear && shares === 0 && !locked &&
              entries < c.maxEntries && !(readyAt !== null && t <= readyAt);
            if ((pass || !c.requireConditions) && allowed) {
              const total = asset();
              const ratio = total <= c.reducedAsset ? c.reducedPosition : c.maxPosition;
              const spend = Math.min(total * ratio, cash * (1 - c.minCash));
              const price = fill(bar[0] * (1 + c.slippage));
              const count = price > 0 ? Math.floor(spend / (price * (1 + c.buyFee))) : 0;
              if (count > 0) {
                const amount = count * price, fee = amount * c.buyFee;
                cash -= amount + fee;
                shares = count; avg = price; entries += 1; entryAt = t; peak = Math.max(price, bar[1]);
                trades.push({ side: "BUY", t, price, shares: count, amount, fee, tax: 0, reason: "매수 조건 통과", judgment: j });
              }
            }
          }
        }

        const now = asset();
        if (now <= c.startCash * (1 - c.dailyLossLimit)) lock(t, "하루 손실 한도");
        if (now <= c.assetStop) {
          stopped = true;
          if (shares > 0) { pending = "자산 정지"; pendingAt = t + 1; }
        }
        if (t === CLOSE && shares > 0) {
          if (missing.length) unclear = true;
          else if (!(pending && pendingAt <= t)) {
            sell(t, bar, pending || "15:10 청산");
            pending = pendingAt = null;
          }
        }
      }
      if (shares === 0 && pending) pending = pendingAt = null;
    }

    if (shares > 0 && !partial) unclear = true;
    const finalAsset = asset();
    return {
      status: unclear ? "UNCLEAR" : stopped ? "STOPPED" : partial ? "IN_PROGRESS" : "COMPLETED",
      finalAsset, pnl: finalAsset - c.startCash, trades, judgments, vwapLine, missing, locked,
      shares, config: c
    };
  }

  // '그냥 보유': 09:00 시가에 자산의 40%를 사서 들고 있고, 15:10 종가로 평가해요. 매수 수수료만 빼요.
  function holdDay(bars, options) {
    const c = Object.assign({}, DEFAULTS, options);
    const first = bars.find(Boolean), last = bars.slice().reverse().find(Boolean);
    const cost = first[0] * (1 + c.buyFee);
    const shares = Math.floor((c.startCash * c.maxPosition) / cost);
    return { shares, buy: first[0], last: last[3], pnl: shares * last[3] - shares * cost };
  }

  const api = { runDay, holdDay, DEFAULTS };
  if (typeof module !== "undefined") module.exports = api;
  else root.BotEngine = api;
})(this);
