/* '오늘 모의매매' 탭이에요. live_server.py가 1분마다 받은 토스 시세로 계산해요. */
(function () {
  const { runDay, holdDay } = BotEngine;
  const { terms, won, clock } = Learn;
  const { el, signed, term, why, ruleTable, openTab } = AppUI;
  const $ = (id) => document.getElementById(id);
  const fromServer = location.protocol.startsWith("http");
  const color = (n) => (n > 0 ? "up" : n < 0 ? "down" : "");
  const rate = (now, base) => ((now / base - 1) * 100);
  const percent = (n) => `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  const { BASE, clean, text, same } = Rules;
  const KEY = "bot-live-rule";
  let drawn = "", latest = null, last = null, reported = "";

  /* 오늘 적용한 규칙이에요. 이 브라우저에 남아서 새로고침해도 그대로예요. */
  let applied = { rule: { ...BASE }, at: "" };
  try { const saved = JSON.parse(localStorage.getItem(KEY)); if (saved) applied = { rule: clean(saved.rule), at: String(saved.at || "") }; } catch { /* 기본 규칙을 써요 */ }
  window.LiveRule = {
    set(rule) {
      applied = { rule: clean(rule), at: new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 16).replace("T", " ") };
      try { localStorage.setItem(KEY, JSON.stringify(applied)); } catch { /* 이 화면에서만 써요 */ }
      if (last) draw(...last);
    }
  };

  function read(stock) {
    const bars = stock.bars, until = bars.length - 1;
    const result = runDay(bars, { ...applied.rule, until });
    return { basePnl: same(applied.rule, BASE) ? result.pnl : runDay(bars, { until }).pnl, name: stock.name, bars, until, result, hold: holdDay(bars), price: bars[until][3], judged: result.judgments[result.judgments.length - 1] };
  }

  function state(s) {
    const r = s.result, buy = r.trades[r.trades.length - 1];
    if (r.shares > 0) return s.until >= 370 ? "다 팔지 못했어요" : `${clock(buy.t)}에 ${r.shares}주 사서 들고 있어요`;
    if (r.locked) return r.locked.reason === "데이터 누락" ? "데이터가 빠져 오늘은 안 사요" : "손실 한도에 닿아 오늘은 안 사요";
    if (s.until < 105) return "10:45부터 판단해요";
    if (s.until >= 355) return "오늘 판단이 끝났어요";
    if (r.trades.filter((x) => x.side === "BUY").length >= r.config.maxEntries) return `하루 ${r.config.maxEntries}번을 다 사서 오늘은 안 사요`;
    return "살 때를 기다려요";
  }

  function draw(data, live) {
    last = [data, live];
    const all = Object.values(data.stocks).filter((s) => s.bars.length).map(read);
    const has = all.length > 0;
    $("liveStocks").hidden = $("liveTrades").hidden = $("liveRules").hidden = !has;
    if (!has) {
      $("liveTitle").textContent = data.error ? "시세를 받지 못했어요" : "아직 오늘 시세가 없어요";
      $("liveStatus").replaceChildren(data.error || "장이 열리는 평일 09:00부터 1분마다 받아요. 쉬는 날에는 나오지 않아요.");
      $("liveTotal").replaceChildren();
      $("liveRule").textContent = `적용한 규칙: ${text(applied.rule)}`;
      $("baseRule").hidden = same(applied.rule, BASE);
      return;
    }
    const until = Math.max(...all.map((s) => s.until));
    const sum = (f) => Math.round(all.reduce((t, s) => t + f(s), 0));
    const pnl = sum((s) => s.result.pnl), hold = sum((s) => s.hold.pnl);
    const own = !same(applied.rule, BASE), base = sum((s) => s.basePnl);
    const trades = all.flatMap((s) => s.result.trades.map((x, i) => ({ s, x, before: s.result.trades[i - 1] })));
    const buys = trades.filter((t) => t.x.side === "BUY").length;
    const holding = all.filter((s) => s.result.shares > 0).length;

    const done = until >= 370;
    $("liveTitle").replaceChildren(...(buys
      ? [`${clock(until)}까지 봇은 `, el("span", { className: color(pnl), textContent: won(Math.abs(pnl)) }),
        pnl === 0 ? "으로 본전이에요" : pnl > 0 ? (done ? "을 벌었어요" : "을 벌고 있어요") : (done ? "을 잃었어요" : "을 잃고 있어요")]
      : [until < 105 ? `${clock(until)} 시세예요. 봇은 10:45부터 판단해요` : `${clock(until)}까지 봇은 한 번도 사지 않았어요`]));

    const [, month, day] = data.date.split("-").map(Number);
    const status = [`${month}월 ${day}일 토스증권 1분봉 · 10종목에 1,000만원씩, 가상 1억원 · `];
    if (!live && !fromServer) {
      status.push(el("span", { className: "warn", style: "display:block;margin-top:10px" },
        `파일로 직접 열어서 새로 받지 못해요. 아래는 ${clock(until)}까지 받아 둔 자료예요. `,
        el("a", { href: "http://127.0.0.1:8765/app/#live", textContent: "실시간 화면 열기" }),
        " (열리지 않으면 터미널에서 ", el("code", { textContent: "python3 live_server.py" }), "를 먼저 켜 주세요)"));
    } else if (!live) status.push(el("strong", { textContent: "서버와 연결이 끊겨서 마지막으로 받은 자료를 보여줘요." }));
    else if (done) status.push("오늘 장이 끝났어요.");
    else status.push(`1분마다 새로 받아요. 마지막 ${data.updated.slice(11, 19)}`);
    const slow = live && !done && Date.now() - new Date(data.updated) > 150000;
    $("liveStatus").replaceChildren(...status);
    if (live && (data.error || slow)) {
      $("liveStatus").append(el("span", { className: "warn", style: "display:block;margin-top:10px",
        textContent: `새 시세를 받지 못하고 있어요. 아래는 ${clock(until)}까지의 자료예요. ${data.error || ""}` }));
    }

    const row = (name, value, style) => el("tr", {}, el("th", { scope: "row" }, ...name), el("td", { className: style || "", textContent: value }));
    const first = all[0];
    $("liveTotal").replaceChildren(el("table", {}, el("tbody", {},
      row([own ? "적용한 규칙" : "기본 규칙"], `${signed(pnl)} (${percent(pnl / all.length / 1e5)})`, color(pnl)),
      own ? row(["기본 규칙이었다면"], `${signed(base)} (${percent(base / all.length / 1e5)})`, color(base)) : null,
      row([term("hold", "그냥 보유", first), "했다면"], `${signed(hold)} (${percent(hold / all.length / 1e5)})`, color(hold)),
      row(["산 횟수와 판 횟수"], `${buys}번 사고 ${trades.length - buys}번 팔았어요`),
      row(["지금 들고 있는 종목"], `${holding}개`))));

    const head = ["종목", "지금 가격", "오늘 시작보다", term("vwap", "오늘 평균가", first), term("trend", "최근 흐름", first),
      term("volume", "거래량", first), term("rsi", "RSI", first), term("conditions", "맞은 조건", first), "봇은 지금", "봇 손익"];
    const rows = all.map((s) => {
      const r = s.result, j = s.judged, vwap = r.vwapLine.filter((v) => v !== null).pop();
      const change = rate(s.price, s.bars[0][0]), over = vwap ? rate(s.price, vwap) : null;
      const cell = (text, style) => el("td", { className: style || "", textContent: text });
      const p = Math.round(r.pnl);
      return el("tr", { className: r.shares > 0 ? "holding" : "" },
        el("th", { scope: "row", textContent: s.name }), cell(won(s.price)), cell(percent(change), color(change)),
        cell(over === null ? "계산 중" : percent(over)),
        cell(j ? (j.rising ? "오름" : "안 오름") : "10:45부터"),
        cell(j ? `평소의 ${j.multiple === null ? "-" : j.multiple.toFixed(1)}배` : "10:45부터"),
        cell(j ? String(Math.round(j.rsi)) : "10:45부터"),
        cell(j ? (j.pass ? "모두 ✓" : `${Object.values(j.checks).filter(Boolean).length}/${Object.keys(j.checks).length}`) : "10:45부터"),
        cell(state(s)), cell(r.trades.length ? signed(p) : "0원", color(p)));
    });
    $("liveTable").replaceChildren(el("table", {},
      el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col" }, h)))), el("tbody", {}, ...rows)));

    // 장중에 바꿔도 09:00부터 그 규칙이었다고 보고 다시 계산해요. 결과를 보고 고른 규칙일 수 있어서 시각을 같이 남겨요.
    const today = applied.at.startsWith(data.date), late = own && today && applied.at.slice(11) >= "10:45";
    $("liveRule").replaceChildren(el("strong", { textContent: `${own ? "적용한 규칙" : "기본 규칙"}: ` }), text(applied.rule),
      late ? el("span", { className: "hint", style: "display:block", textContent: `${applied.at.slice(11)}에 바꾼 규칙이에요. 09:00부터 이 규칙이었다고 보고 다시 계산했어요. 오늘 시세를 보고 고른 규칙일 수 있으니 참고만 하세요.` }) : "");
    $("baseRule").hidden = !own;
    const key = `${data.date}|${text(applied.rule)}|${pnl}|${applied.at}`;
    if (done && key !== reported) {
      reported = key;
      Report.save({ id: `live|${data.date}|${text(applied.rule)}`, when: `${data.date} 15:10`, kind: "모의매매", rule: text(applied.rule),
        result: `${percent(pnl / all.length / 1e5)}, ${buys}번 사고 ${trades.length - buys}번 팖`,
        note: `기본 규칙 ${percent(base / all.length / 1e5)}, 그냥 보유 ${percent(hold / all.length / 1e5)}${late ? ` · ${applied.at.slice(11)}에 바꾼 규칙이라 참고용` : applied.at > `${data.date} 24` ? " · 장이 끝난 뒤 고른 규칙이라 참고용" : ""}` });
    }
    $("ruleTable").replaceChildren(ruleTable(all.map((x) => x.result), all[0]));
    trades.sort((a, b) => b.x.t - a.x.t);
    $("liveList").replaceChildren(...(trades.length ? trades.map(({ s, x, before }) => {
      const text = el("p");
      if (x.side === "BUY") text.append(el("strong", { textContent: `${s.name} ${x.shares}주를 ${won(x.price)}에 샀어요. ` }), ...why(x.judgment, s.result.config, s));
      else {
        const net = x.amount - x.fee - x.tax - before.amount - before.fee;
        text.append(el("strong", { textContent: `${s.name} 주식을 ${won(x.price)}에 모두 팔았어요. ` }), "이유는 ",
          terms[x.reason] ? term(terms[x.reason], x.reason, s) : x.reason, "이고, 비용까지 빼면 ",
          el("strong", { className: color(net), textContent: signed(net) }), "이에요.");
      }
      return el("li", {}, el("time", { textContent: clock(x.t) }), text);
    }) : [el("li", {}, el("time", { textContent: clock(until) }), el("p", { textContent: "아직 사고판 기록이 없어요." }))]));
  }

  function offline() {
    const saved = latest || window.LIVE_SNAPSHOT;
    if (saved) { draw(saved, false); return; }
    $("liveTitle").textContent = "실시간 시세는 내 컴퓨터에서만 볼 수 있어요";
    $("liveStatus").replaceChildren("토스 시세는 다른 사람에게 공개할 수 없어서 이 주소에는 없어요. 프로젝트 폴더에서 ",
      el("code", { textContent: "python3 live_server.py" }), "를 켜고 나오는 주소를 열어 주세요.");
  }

  async function update() {
    try {
      const response = await fetch("/api/live", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!data.date) return; // 서버가 첫 시세를 받는 중이에요.
      // 표를 읽거나 누르는 중에 바뀌지 않게, 새 자료가 있을 때만 다시 그려요.
      const stamp = `${data.updated}|${data.error}|${Math.floor(Date.now() / 60000)}`;
      if (stamp !== drawn) { drawn = stamp; if (Object.keys(data.stocks).length) latest = data; draw(data, true); }
    } catch {
      if (drawn !== "offline") { drawn = "offline"; offline(); }
    }
  }
  $("changeRule").addEventListener("click", () => openTab("lab", true));
  $("baseRule").addEventListener("click", () => LiveRule.set(BASE));
  if (fromServer) { update(); setInterval(update, 10000); } else offline();
})();
