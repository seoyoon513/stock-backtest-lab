/* 바꿀 수 있는 규칙과 60일 테스트, 거래 분석이에요. 화면은 lab.js에 있어요. */
(function (root) {
  const E = typeof module !== "undefined" ? require("./engine.js") : root.BotEngine;
  const percent = (v) => `${+(v * 100).toFixed(1)}%`;
  const at = (t) => `${String(9 + Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  const off = (show) => (v) => (v ? show(v) : "안 봄");
  // term은 용어 카드 이름, brief는 규칙을 한 줄로 쓸 때의 말이에요. 0이면 쓰지 않는 조건이에요.
  const KNOBS = [
    { group: "언제 살까", key: "useVwap", name: "오늘 평균가", term: "vwap", choices: [1, 0], show: off(() => "평균가보다 높을 때"), brief: (v) => v && "평균가 위" },
    { group: "언제 살까", key: "useTrend", name: "최근 흐름", term: "trend", choices: [1, 0], show: off(() => "오르고 있을 때"), brief: (v) => v && "흐름 오름" },
    { group: "언제 살까", key: "volumeMultiple", name: "거래량", term: "volume", choices: [0, 1, 1.5, 2, 3], show: off((v) => `평소의 ${v}배 이상`), brief: (v) => v && `거래량 ${v}배` },
    { group: "언제 살까", key: "breakout", name: "오전 고점 돌파", term: "breakout", choices: [0, 1], show: off(() => "오전 최고가 넘을 때"), brief: (v) => v && "오전 고점 돌파" },
    { group: "언제 살까", key: "rsiMax", name: "과열 피하기(RSI)", term: "rsi", choices: [0, 60, 70, 80], show: off((v) => `RSI ${v} 이상이면 안 삼`), brief: (v) => v && `RSI ${v} 이상 제외` },
    { group: "언제 살까", key: "maxGap", name: "평균가와 거리", term: "gapRate", choices: [0, 0.005, 0.01, 0.02], show: off((v) => `${percent(v)} 넘게 비싸면 안 삼`), brief: (v) => v && `평균가보다 ${percent(v)} 넘게 비싸면 제외` },
    { group: "언제 살까", key: "buyFrom", name: "사기 시작", term: "hours", choices: [105, 180, 240], show: (v) => `${at(v)}부터`, brief: (v) => v !== 105 && `${at(v)}부터` },
    { group: "언제 살까", key: "buyUntil", name: "사기 끝", term: "hours", choices: [355, 240, 180], show: (v) => `${at(v)}까지`, brief: (v) => v !== 355 && `${at(v)}까지` },
    { group: "언제 살까", key: "maxEntries", name: "하루 횟수", term: "entries", choices: [1, 2, 3], show: (v) => `종목마다 ${v}번까지`, brief: (v) => `하루 ${v}번` },
    { group: "언제 팔까", key: "stopLoss", name: "손절", term: "stop", choices: [0.005, 0.01, 0.015, 0.02, 0.03], show: (v) => `${percent(v)} 떨어지면`, brief: (v) => `손절 -${percent(v)}` },
    { group: "언제 팔까", key: "target", name: "익절", term: "target", choices: [0, 0.01, 0.015, 0.02, 0.03, 0.05], show: (v) => (v ? `${percent(v)} 오르면` : "안 함"), brief: (v) => (v ? `익절 +${percent(v)}` : "익절 안 함") },
    { group: "언제 팔까", key: "trail", name: "추적 손절", term: "trail", choices: [0, 0.005, 0.01, 0.02], show: (v) => (v ? `최고가에서 ${percent(v)} 내리면` : "안 함"), brief: (v) => v && `추적 손절 ${percent(v)}` },
    { group: "언제 팔까", key: "maxHold", name: "시간 청산", term: "timeExit", choices: [0, 30, 60, 120], show: (v) => (v ? `산 지 ${v}분 지나면` : "안 함"), brief: (v) => v && `${v}분 뒤 청산` }
  ];
  const BASE = { useVwap: 1, useTrend: 1, volumeMultiple: 1.5, breakout: 0, rsiMax: 0, maxGap: 0, buyFrom: 105, buyUntil: 355, maxEntries: 3, stopLoss: 0.01, target: 0.015, trail: 0, maxHold: 0 };
  const FREE = { buyFee: 0, sellFee: 0, sellTax: 0, slippage: 0 };

  // 정해 둔 값이 아니면 기본값으로 바꿔요. AI 답이나 저장된 값도 여기를 거쳐요.
  function clean(rule) {
    const r = Object.fromEntries(KNOBS.map((k) => {
      const raw = rule ? rule[k.key] : undefined, v = raw === null || raw === "" || raw === undefined ? NaN : Number(raw);
      return [k.key, k.choices.includes(v) ? v : BASE[k.key]];
    }));
    if (r.buyFrom > r.buyUntil) r.buyUntil = 355;
    return r;
  }
  const same = (a, b) => KNOBS.every((k) => a[k.key] === b[k.key]);
  const text = (rule) => KNOBS.map((k) => k.brief(rule[k.key])).filter(Boolean).join(" · ");
  const changes = (a, b) => KNOBS.filter((k) => a[k.key] !== b[k.key]).map((k) => ({ knob: k, from: k.show(a[k.key]), to: k.show(b[k.key]) }));
  // 켜 둔 사는 조건을 한 줄씩 적어요.
  const conditions = (rule) => KNOBS.filter((k) => k.group === "언제 살까" && k.key !== "maxEntries" && k.brief(rule[k.key])).map((k) => `${k.name}: ${k.show(rule[k.key])}`);
  const combinations = () => {
    const times = KNOBS.find((k) => k.key === "buyFrom").choices.flatMap((a) => KNOBS.find((k) => k.key === "buyUntil").choices.filter((b) => a <= b)).length;
    return KNOBS.filter((k) => k.term !== "hours").reduce((n, k) => n * k.choices.length, times);
  };

  // 테스트에 쓸 날짜예요. 앞 2/3로 규칙을 고르고, 뒤 1/3은 확인할 때만 써요.
  function period(data) {
    const [from, to] = data.testDays || ["", "\uffff"];
    const stocks = Object.values(data.stocks).map((s) => Object.keys(s.days).filter((d) => d >= from && d <= to).sort().map((d) => s.days[d]));
    const dates = Object.keys(Object.values(data.stocks)[0].days).filter((d) => d >= from && d <= to).sort();
    const count = Math.min(...stocks.map((s) => s.length));
    return { stocks, names: Object.values(data.stocks).map((s) => s.name), dates: dates.slice(0, count), count, split: Math.round(count * 2 / 3) };
  }

  // 종목마다 1,000만원으로 시작하고, 남은 돈을 다음 날로 이어 가요.
  function backtest(p, options, until) {
    const n = until || p.count, start = E.DEFAULTS.startCash;
    const equity = Array(n + 1).fill(0), deals = [], stocks = [];
    let cost = 0;
    equity[0] = start * p.stocks.length;
    p.stocks.forEach((days, s) => {
      let cash = start;
      for (let i = 0; i < n; i += 1) {
        const r = E.runDay(days[i], Object.assign({}, options, { startCash: cash }));
        cash = r.finalAsset;
        equity[i + 1] += cash;
        r.trades.forEach((x, k) => {
          cost += x.fee + x.tax;
          if (x.side !== "SELL") return;
          const buy = r.trades[k - 1], net = x.amount - x.fee - x.tax - buy.amount - buy.fee;
          deals.push({ s, i, buy, sell: x, net, rate: net / buy.amount });
        });
      }
      const c = E.DEFAULTS, price = days[0][0][0] * (1 + c.buyFee), shares = Math.floor((start * c.maxPosition) / price);
      stocks.push({ name: p.names[s], pnl: cash - start, all: cash / start - 1, hold: (shares * (days[n - 1][370][3] - price)) / start });
    });
    stocks.forEach((x, s) => {
      const mine = deals.filter((d) => d.s === s);
      Object.assign(x, { count: mine.length, wins: mine.filter((d) => d.net > 0).length });
    });
    return summary(p, equity, { deals, stocks, cost, count: deals.length, trainCount: deals.filter((d) => d.i < p.split).length, wins: deals.filter((d) => d.net > 0).length });
  }
  function summary(p, equity, more) {
    const last = equity.length - 1, get = (i) => equity[Math.min(i, last)];
    let top = 0, drawdown = 0;
    equity.forEach((v) => { top = Math.max(top, v); drawdown = Math.min(drawdown, v / top - 1); });
    return Object.assign({ equity, drawdown, all: get(p.count) / equity[0] - 1, train: get(p.split) / equity[0] - 1, test: get(p.count) / get(p.split) - 1, pnl: get(p.count) - equity[0] }, more);
  }

  // 그냥 보유: 첫날 09:00에 40%를 사서 계속 들고 있어요. 확인 기간은 그 기간 첫날에 산 것으로 따로 계산해요.
  function hold(p) {
    const c = E.DEFAULTS, start = c.startCash;
    const path = (from) => {
      const equity = Array(p.count - from + 1).fill(0);
      equity[0] = start * p.stocks.length;
      p.stocks.forEach((days) => {
        const price = days[from][0][0] * (1 + c.buyFee), shares = Math.floor((start * c.maxPosition) / price);
        for (let i = from; i < p.count; i += 1) equity[i - from + 1] += start - shares * price + shares * days[i][370][3];
      });
      return equity;
    };
    const equity = path(0), later = path(p.split);
    return Object.assign(summary(p, equity, {}), { test: later[later.length - 1] / later[0] - 1 });
  }

  /* 거래 분석: 어디서 벌고 잃었는지 묶어서 세요. AI는 이 표를 보고 원인을 짚어요. */
  function analyze(p, r) {
    const list = r.deals.filter((d) => d.i < p.split);
    const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
    const group = (name, label) => {
      const map = new Map();
      list.forEach((d) => { const key = label(d); map.set(key, (map.get(key) || []).concat(d)); });
      return { name, rows: [...map].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, deals]) => ({ key, count: deals.length, win: deals.filter((d) => d.net > 0).length / deals.length, rate: mean(deals.map((d) => d.rate)), net: deals.reduce((t, d) => t + d.net, 0) })) };
    };
    const band = (v, edges, unit) => {
      const i = edges.findIndex((e) => v < e);
      if (i === 0) return `${edges[0]}${unit} 미만`;
      return i < 0 ? `${edges[edges.length - 1]}${unit} 이상` : `${edges[i - 1]}~${edges[i]}${unit}`;
    };
    const wins = list.filter((d) => d.net > 0), losses = list.filter((d) => d.net <= 0), stops = list.filter((d) => d.sell.reason === "손절");
    // 판 뒤 15:10까지 산 가격 위로 돌아온 적이 있는지, 손해 본 거래가 한때 얼마나 올랐는지 봐요.
    const bars = (d) => p.stocks[d.s][d.i];
    const back = stops.filter((d) => bars(d).slice(d.sell.t + 1, 371).some((b) => b && b[3] > d.buy.price)).length;
    const once = losses.filter((d) => bars(d).slice(d.buy.t, d.sell.t).some((b) => b && b[1] >= d.buy.price * 1.007)).length;
    return {
      count: list.length, days: p.split, winRate: list.length ? wins.length / list.length : 0,
      averageWin: mean(wins.map((d) => d.rate)), averageLoss: mean(losses.map((d) => d.rate)),
      payoff: wins.length && losses.length ? mean(wins.map((d) => d.rate)) / Math.abs(mean(losses.map((d) => d.rate))) : null,
      cost: list.reduce((t, d) => t + d.buy.fee + d.sell.fee + d.sell.tax, 0),
      stops: stops.length, stopsBack: back, losses: losses.length, lossesOnceUp: once,
      groups: [
        group("판 이유", (d) => d.sell.reason),
        group("산 시각", (d) => (d.buy.t < 180 ? "10:45~12:00" : d.buy.t < 240 ? "12:00~13:00" : "13:00~14:55")),
        group("산 때의 거래량", (d) => band(d.buy.judgment.multiple || 0, [1.5, 2, 3, 5], "배")),
        group("산 때의 RSI", (d) => band(d.buy.judgment.rsi, [50, 60, 70, 80], "")),
        group("산 때 평균가와 거리", (d) => band(d.buy.judgment.gap * 100, [0.5, 1, 2], "%")),
        group("들고 있던 시간", (d) => { const m = d.sell.t - d.buy.t; return m < 30 ? "1) 30분 안" : m < 60 ? "2) 30~60분" : m < 120 ? "3) 1~2시간" : "4) 2시간 넘게"; }),
        group("종목", (d) => p.names[d.s])
      ]
    };
  }

  const api = { KNOBS, BASE, FREE, clean, text, same, changes, conditions, combinations, period, backtest, hold, analyze, at };
  if (typeof module !== "undefined") module.exports = api;
  else root.Rules = api;
})(this);
