(function () {
  const { runDay, holdDay } = BotEngine;
  const { cards, terms, won, pct, clock } = Learn;
  const { BASE, text: ruleText, conditions } = Rules;
  const data = window.MARKET_DATA || SAMPLE_DATA;
  const $ = (id) => document.getElementById(id);
  const state = { rule: { ...BASE } }; // 60일 테스트에서 고른 규칙을 다른 탭도 같이 써요.
  let run = null;

  const el = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  };
  const signed = (n) => (n > 0 ? "+" : "") + won(n);
  const dayName = (key) => {
    if (!/^\d{4}-/.test(key)) return key;
    const d = new Date(key + "T00:00:00");
    return `${d.getMonth() + 1}월 ${d.getDate()}일 (${"일월화수목금토"[d.getDay()]})`;
  };

  /* 입력 */
  function fillDays(symbol) {
    const before = $("day").value;
    const days = Object.keys(data.stocks[symbol].days).sort();
    if (!data.sample) days.reverse();
    $("day").replaceChildren(...days.map((d) => el("option", { value: d, textContent: dayName(d) })));
    if (days.includes(before)) $("day").value = before;
  }
  Object.entries(data.stocks).forEach(([symbol, stock], i) => {
    const input = el("input", { type: "radio", name: "stock", value: symbol, checked: i === 0 });
    input.addEventListener("change", () => fillDays(symbol));
    $("stocks").append(el("label", {}, input, el("span", { textContent: stock.name })));
  });
  fillDays(Object.keys(data.stocks)[0]);
  $("source").textContent = data.sample
    ? "지금은 연습용 가상 자료예요. 실제 종목이나 시세가 아니에요."
    : `${data.source}으로 계산해요.`;

  $("setup").addEventListener("submit", (event) => {
    event.preventDefault();
    const symbol = document.querySelector("[name=stock]:checked").value;
    const day = $("day").value;
    const rule = { ...state.rule };
    const bars = data.stocks[symbol].days[day];
    run = {
      name: data.stocks[symbol].name, day, bars,
      result: runDay(bars, rule),
      plain: runDay(bars, { ...rule, requireConditions: false }),
      hold: holdDay(bars)
    };
    show();
  });

  /* 용어 카드 */
  // from은 다른 탭에서 연 카드예요. 이름이 있으면 그 종목의 예시를 보여주고, 60일 테스트에서는 뜻만 보여줘요.
  function openCard(key, from) {
    const { result: r, hold } = from || run, card = cards[key], today = !card.today || (from && !from.name) ? null : card.today(r, hold);
    if (from && from.onOpen) from.onOpen();
    $("cardTitle").textContent = card.title;
    $("cardBody").replaceChildren(
      el("p", { textContent: card.meaning(r) }),
      ...(today ? [el("p", { className: "today" }, el("strong", { textContent: from ? `${from.name}에서는 ` : "방금 결과에서는 " }), today)] : []),
      el("h3", { textContent: "헷갈리기 쉬운 점" }), el("p", { textContent: card.care })
    );
    $("card").showModal();
  }
  const term = (key, text, from) => {
    const b = el("button", { type: "button", className: "term", textContent: text });
    b.addEventListener("click", () => openCard(key, from));
    return b;
  };

  // 살 때 어떤 조건이 맞았는지 켜 둔 조건만 적어요.
  function why(j, config, from) {
    const more = `${((j.close / j.vwap - 1) * 100).toFixed(2)}%`;
    const parts = {
      vwap: () => ["가격이 ", term("vwap", "오늘 평균가", from), `보다 ${more} 높고`], trend: () => [term("trend", "최근 흐름", from), "이 오르고"],
      volume: () => [term("volume", "거래량", from), `이 평소의 ${j.multiple.toFixed(1)}배이고`], breakout: () => [term("breakout", "오전 고점", from), "을 넘었고"],
      rsi: () => [term("rsi", "RSI", from), `가 ${Math.round(j.rsi)}이고`], gap: () => [term("gapRate", "평균가와 거리", from), `가 ${more}이고`], time: () => ["정한 ", term("hours", "사는 시간", from), "이고"]
    };
    const keys = Object.keys(j.checks);
    return keys.length ? ["조건: ", ...keys.flatMap((k, i) => [i ? ", " : "", ...parts[k]()]), "… 모두 맞았어요."] : ["켜 둔 조건이 없어서 바로 샀어요."];
  }

  /* 결과 */
  function show() {
    $("empty").hidden = true;
    $("result").hidden = false;
    showVerdict();
    showChart();
    showTimeline();
    $("dayRules").replaceChildren(ruleTable([run.result]));
    $("verdict").focus({ preventScroll: true });
    const top = $("verdict").getBoundingClientRect().top;
    if (top < 0 || top > innerHeight / 2) $("verdict").scrollIntoView();
  }

  function showVerdict() {
    const r = run.result, p = run.plain;
    const buys = r.trades.filter((x) => x.side === "BUY").length;
    const pnl = Math.round(r.pnl), other = Math.round(p.pnl);
    const title = el("h2");
    if (r.status === "UNCLEAR") title.append("데이터가 빠져서 다 팔지 못하고 끝났어요");
    else if (!buys) title.append(r.missing.length ? "데이터가 빠져서 사지 않았어요" : "이날은 한 번도 사지 않았어요");
    else title.append(`${buys}번 사고팔아 `, el("span", { className: pnl >= 0 ? "up" : "down", textContent: won(Math.abs(pnl)) }), pnl >= 0 ? "을 벌었어요" : "을 잃었어요");
    const nodes = [title, el("p", { textContent: `${run.name} · ${dayName(run.day)} · 1,000만원으로 시작 · ${ruleText(r.config)}` })];
    if (r.missing.length) {
      $("verdict").replaceChildren(...nodes, el("p", {}, term("gap", "데이터 누락"),
        "을 발견하면 봇은 그날 새로 사지 않아요. 빠진 데이터를 다시 받은 뒤 돌려보세요."));
      return;
    }
    const row = (name, value) => el("tr", {}, el("th", { scope: "row" }, ...name),
      el("td", { className: value > 0 ? "up" : value < 0 ? "down" : "", textContent: signed(value) }));
    $("verdict").replaceChildren(...nodes, el("table", {}, el("tbody", {},
      row(["이 봇"], pnl),
      row([term("hold", "그냥 보유"), "했다면"], Math.round(run.hold.pnl)),
      row([term("conditions", "사는 조건"), " 없이 샀다면"], other))));
  }

  function showTimeline() {
    const r = run.result, items = [];
    const add = (t, ...content) => items.push([t, el("li", {}, el("time", { textContent: clock(t) }), el("p", {}, ...content))]);
    if (r.missing.length) add(r.missing[0], term("gap", "데이터"), `가 ${r.missing.length}분 빠졌어요. 이때부터 새로 사지 않아요.`);
    r.trades.forEach((x, i) => {
      if (x.side === "BUY") {
        add(x.t, el("strong", { textContent: `${x.shares}주를 ${won(x.price)}에 샀어요. ` }), ...why(x.judgment, r.config));
      } else {
        const buy = r.trades[i - 1];
        const net = x.amount - x.fee - x.tax - buy.amount - buy.fee;
        add(x.t, el("strong", { textContent: `${won(x.price)}에 모두 팔았어요. ` }), "이유는 ",
          terms[x.reason] ? term(terms[x.reason], x.reason) : x.reason, "이에요. ",
          term("cost", "비용"), "까지 빼면 ", el("strong", { className: net >= 0 ? "up" : "down", textContent: signed(net) }), "이에요.");
      }
    });
    if (r.locked && r.locked.reason === "하루 손실 한도") add(r.locked.t, term("lock", "하루 손실 한도"), "에 닿아서 그 뒤로는 사지 않았어요.");
    if (!r.trades.length && !r.missing.length) {
      const n = r.judgments.length, names = { vwap: "vwap", trend: "trend", volume: "volume", breakout: "breakout", rsi: "rsi", gap: "gapRate", time: "hours" };
      add(105, `14:55까지 5분마다 ${n}번 확인했어요. 조건이 맞은 횟수는 `,
        ...Object.keys(r.judgments[0].checks).flatMap((k, i) => [i ? ", " : "", term(names[k], cards[names[k]].title), ` ${r.judgments.filter((j) => j.checks[k]).length}번`]),
        "이에요. 한꺼번에 모두 맞은 적은 없어서 사지 않았어요.");
    }
    items.sort((a, b) => a[0] - b[0]);
    $("timeline").replaceChildren(...items.map((x) => x[1]));
  }

  // 규칙 숫자는 엔진 설정에서 바로 가져와서, 화면과 실제 계산이 어긋나지 않아요.
  function ruleTable(results, live) {
    const c = results[0].config, trades = results.flatMap((r) => r.trades), many = results.length > 1;
    const sold = (reason) => `${trades.filter((x) => x.reason === reason).length}번`;
    const locked = (reason) => {
      const n = results.filter((r) => r.locked && r.locked.reason === reason).length;
      return many ? `${n}종목` : n ? "걸렸어요" : "안 걸림";
    };
    const rules = [
      ["판단 시각", "10:45부터 14:55까지 5분마다 확인해요.", `${Math.max(...results.map((r) => r.judgments.length))}번`],
      [term("conditions", "사는 조건", live), conditions(c).length ? `${conditions(c).join(" · ")}. 모두 맞아야 사요.` : "켜 둔 조건이 없어서 바로 사요.", `${trades.filter((x) => x.side === "BUY").length}번`],
      ["사는 양", `한 번에 가진 돈의 ${pct(c.maxPosition)}까지, 한 종목은 하루 ${c.maxEntries}번까지 사요.`, `최대 ${Math.max(...results.map((r) => r.trades.filter((x) => x.side === "BUY").length))}번`],
      [term("stop", "손절", live), `산 가격보다 ${pct(c.stopLoss)} 떨어지면 다음 1분에 모두 팔고, ${c.reentryBan}분 동안 다시 사지 않아요.`, sold("손절")],
      c.target ? [term("target", "익절", live), `산 가격보다 ${pct(c.target)} 오르면 다음 1분에 모두 팔아요.`, sold("익절")] : null,
      c.trail ? [term("trail", "추적 손절", live), `산 뒤 가장 높은 가격에서 ${pct(c.trail)} 내려오면 다음 1분에 모두 팔아요.`, sold("추적 손절")] : null,
      c.maxHold ? [term("timeExit", "시간 청산", live), `산 지 ${c.maxHold}분이 지나면 다음 1분에 모두 팔아요.`, sold("시간 청산")] : null,
      [term("close", "15:10 청산", live), "15:10에는 이익이든 손해든 모두 팔아요.", sold("15:10 청산")],
      [term("lock", "하루 손실 한도", live), `하루에 ${pct(c.dailyLossLimit)}를 잃은 종목은 그날 더 사지 않아요.`, locked("하루 손실 한도")],
      [term("gap", "데이터 누락", live), "1분 시세가 하나라도 빠진 종목은 그날 새로 사지 않아요.", locked("데이터 누락")],
      [term("cost", "비용", live), `수수료는 살 때와 팔 때 ${(c.buyFee * 100).toFixed(3)}%씩, 세금은 팔 때 ${(c.sellTax * 100).toFixed(2)}%로 계산해요. 체결 가격도 ${(c.slippage * 100).toFixed(3)}% 불리하게 잡아요.`,
        won(trades.reduce((t, x) => t + x.fee + x.tax, 0))]
    ].filter(Boolean);
    return el("table", {},
      el("thead", {}, el("tr", {}, ...["규칙", "내용", live ? "오늘" : "이날"].map((h) => el("th", { scope: "col", textContent: h })))),
      el("tbody", {}, ...rules.map(([name, text, today]) => el("tr", {}, el("th", { scope: "row" }, name), el("td", { textContent: text }), el("td", { textContent: today })))));
  }

  function showChart() {
    const r = run.result, bars = run.bars, W = Math.max(300, $("chart").clientWidth), H = 300, L = 12, R = 60, T = 34, B = 34;
    const closes = bars.map((b) => (b ? b[3] : null));
    const values = closes.concat(r.vwapLine, r.trades.map((x) => x.price)).filter((v) => v !== null);
    const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
    const x = (t) => L + (t / 370) * (W - L - R), y = (v) => T + ((max - v) / span) * (H - T - B);
    const path = (list) => {
      let d = "", pen = false;
      list.forEach((v, t) => {
        if (v === null) { pen = false; return; }
        d += `${pen ? "L" : "M"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`;
        pen = true;
      });
      return d;
    };
    const lastAt = (list) => { for (let i = list.length - 1; i >= 0; i -= 1) if (list[i] !== null) return [i, list[i]]; };
    const [, lastPrice] = lastAt(closes), vwapEnd = lastAt(r.vwapLine);
    let priceY = y(lastPrice) + 5, vwapY = y(vwapEnd[1]) + 5;
    const fullVwap = vwapEnd[0] > 360;
    if (fullVwap && Math.abs(priceY - vwapY) < 20) { if (priceY <= vwapY) vwapY = priceY + 20; else priceY = vwapY + 20; }
    const marks = r.trades.map((m) =>
      `<circle cx="${x(m.t)}" cy="${y(m.price)}" r="7" fill="var(--${m.side === "BUY" ? "up" : "down"})" stroke="#fff" stroke-width="2"/>`).join("");
    const gap = r.missing.length
      ? `<rect x="${x(r.missing[0])}" y="${T}" width="${x(r.missing.length) - x(0)}" height="${H - T - B}" fill="#ffe45c"/><text x="${x(r.missing[0] + r.missing.length / 2)}" y="${T - 10}" text-anchor="middle">데이터 없음</text>` : "";
    const hours = (W < 560 ? [0, 120, 240, 360] : [0, 60, 120, 180, 240, 300, 360]).map((t) =>
      `<line x1="${x(t)}" x2="${x(t)}" y1="${T}" y2="${H - B}" stroke="#e6e9ed"/><text x="${x(t)}" y="${H - 10}" text-anchor="${t ? "middle" : "start"}">${9 + t / 60}시</text>`).join("");
    $("chart").innerHTML = `<p id="readout">차트 위로 움직이면 그 시각의 가격이 나와요.</p>
      ${r.trades.length ? '<p class="key"><span class="up">●</span> 산 때 <span class="down">●</span> 판 때</p>' : ""}
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="하루 가격. 가장 낮은 값 ${won(min)}, 가장 높은 값 ${won(max)}">
      ${hours}${gap}
      <path d="${path(r.vwapLine)}" fill="none" stroke="#7a8492" stroke-width="2" stroke-dasharray="6 5"/>
      <path d="${path(closes)}" fill="none" stroke="var(--ink)" stroke-width="2"/>
      <text x="${W - R + 8}" y="${priceY}" style="fill:var(--ink);font-weight:700">가격</text>
      ${fullVwap ? `<text x="${W - R + 8}" y="${vwapY}">평균가</text>` : ""}
      ${marks}<line id="cursor" y1="${T}" y2="${H - B}" stroke="var(--ink)" visibility="hidden"/></svg>`;
    const svg = $("chart").querySelector("svg");
    svg.addEventListener("pointermove", (event) => {
      const box = svg.getBoundingClientRect();
      const t = Math.max(0, Math.min(370, Math.round((((event.clientX - box.left) / box.width) * W - L) / (W - L - R) * 370)));
      $("cursor").setAttribute("x1", x(t)); $("cursor").setAttribute("x2", x(t));
      $("cursor").setAttribute("visibility", "visible");
      $("readout").textContent = closes[t] === null ? `${clock(t)} 데이터 없음`
        : `${clock(t)} 가격 ${won(closes[t])}` + (r.vwapLine[t] === null ? "" : ` · 오늘 평균가 ${won(r.vwapLine[t])}`);
    });
  }

  /* 탭 */
  const tabs = ["lab", "replay", "live", "report"];
  function openTab(name, focus) {
    tabs.forEach((id) => {
      const on = id === name;
      $(id).hidden = !on;
      $(`tab-${id}`).setAttribute("aria-selected", on);
      $(`tab-${id}`).tabIndex = on ? 0 : -1;
      if (on && focus) $(`tab-${id}`).focus();
    });
    try { history.replaceState(null, "", `#${name}`); } catch { /* 주소를 못 바꿔도 괜찮아요 */ }
    if (name === "replay") $("dayRule").textContent = ruleText(state.rule);
    document.dispatchEvent(new CustomEvent("tab", { detail: name }));
  }
  tabs.forEach((id, i) => {
    $(`tab-${id}`).addEventListener("click", () => openTab(id));
    $(`tab-${id}`).addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (step) openTab(tabs[(i + step + tabs.length) % tabs.length], true);
    });
  });
  $("toLab").addEventListener("click", () => openTab("lab", true));
  // 스크립트가 모두 준비된 뒤에 주소의 탭을 열어요.
  addEventListener("DOMContentLoaded", () => { const name = location.hash.slice(1); openTab(tabs.includes(name) ? name : "lab"); });

  // 주소의 #탭이름 때문에 제목이 가려지지 않게 맨 위로 올려요.
  addEventListener("load", () => setTimeout(() => scrollTo(0, 0), 0));

  window.AppUI = { el, signed, term, why, ruleTable, openTab, state, data };
})();
