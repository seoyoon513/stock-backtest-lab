/* '60일 테스트' 탭이에요. 규칙 고르기 → 테스트 → AI 코치 → 퀴즈 → 결정 순서예요. */
(function () {
  const { KNOBS, BASE, FREE, clean, text, same, changes, period, backtest, hold, analyze } = Rules;
  const { cards, split, basicQuestion, shuffle, won } = Learn;
  const { el, signed, term, openTab, state, data } = AppUI;
  const $ = (id) => document.getElementById(id);
  const p = period(data), holding = hold(p), rest = p.count - p.split;
  const color = (n) => (n > 0 ? "up" : n < 0 ? "down" : "");
  const percent = (x) => `${x > 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;
  const day = (key) => { const m = /^\d{4}-(\d\d)-(\d\d)$/.exec(key); return m ? `${Number(m[1])}월 ${Number(m[2])}일` : key; };
  const times = (n) => `${n.toLocaleString("ko-KR")}번`;
  let lab = null, serial = 0;

  /* 규칙 고르기 */
  const about = { result: { config: BASE } }; // 규칙 이름을 누르면 용어 카드가 나와요.
  [...new Set(KNOBS.map((k) => k.group))].forEach((group) => $("knobList").append(el("fieldset", {}, el("legend", { textContent: group }),
    ...KNOBS.filter((k) => k.group === group).map((k) => {
      const select = el("select", { name: k.key }, ...k.choices.map((v) => el("option", { value: v, textContent: k.show(v), selected: v === BASE[k.key] })));
      select.setAttribute("aria-label", k.name);
      select.addEventListener("change", paint);
      return el("div", { className: "knob" }, term(k.term, k.name, about), select);
    }))));
  const field = (k) => document.querySelector(`#knobs [name=${k.key}]`);
  const picked = () => clean(Object.fromEntries(KNOBS.map((k) => [k.key, field(k).value])));
  // 기본 규칙과 다르게 고른 칸은 색칠해요.
  function paint() { KNOBS.forEach((k) => field(k).parentNode.classList.toggle("changed", Number(field(k).value) !== BASE[k.key])); }
  const pick = (rule) => { KNOBS.forEach((k) => { field(k).value = rule[k.key]; }); paint(); };
  $("stockNames").textContent = p.names.join(", ");
  $("labSource").textContent = data.sample ? `지금은 연습용 가상 자료 ${p.count}일치예요. 실제 시세가 아니에요.`
    : `토스증권 1분봉, ${day(p.dates[0])}~${day(p.dates[p.count - 1])} ${p.count}거래일이에요.`;

  // 규칙을 직접 바꾸면 코치와 하던 이야기는 새로 시작해요.
  $("knobs").addEventListener("submit", (event) => { event.preventDefault(); const rule = picked(); pick(rule); clearRounds(); test(rule); });
  $("resetRule").addEventListener("click", () => pick(BASE));

  /* 60일 테스트 */
  function test(rule) {
    serial += 1;
    state.rule = rule;
    const r = backtest(p, rule), base = same(rule, BASE) ? r : backtest(p, BASE);
    lab = { rule, r, base, free: backtest(p, { ...rule, ...FREE }), plain: backtest(p, { ...rule, requireConditions: false }), a: analyze(p, r), before: 0, between: 0, first: null, second: null, missed: [], explained: "", decision: "", why: "" };
    show();
    Report.save({ id: `test|${text(rule)}|${p.dates[0]}|${p.count}`, kind: "60일 테스트", rule: text(rule),
      result: `전체 ${percent(r.all)} (앞 ${p.split}일 ${percent(r.train)}, 뒤 ${rest}일 ${percent(r.test)}), ${r.count}번 사고팖`,
      note: data.sample ? "연습용 가상 자료" : `그냥 보유는 전체 ${percent(holding.all)}, 뒤 ${rest}일 ${percent(holding.test)}` });
  }

  // 카드에는 고른 규칙의 숫자만 필요해요. 퀴즈 전후로 카드를 몇 번 봤는지 세요.
  const word = (key, name) => term(key, name, { result: { config: lab.rule }, onOpen: () => { if (lab.first === null) lab.before += 1; else if (lab.second === null) lab.between += 1; } });

  function conclusionLine() {
    const { r, holding } = lab;
    const testDeals = r.deals.filter((d) => d.i >= p.split).length;
    if (!testDeals) return `뒤 ${rest}일에는 거래가 없어서 판단을 못 해요. 조건을 하나 줄이거나 시간대를 넓혀 보세요.`;
    const diff = r.test - holding.test;
    let stance;
    if (testDeals < 10) stance = "거래가 적어 결론을 미루는 게 좋아요";
    else if (r.test > 0 && diff > 0) stance = "지금은 '맡겨볼 만하다' 쪽이에요";
    else if (r.test > holding.test) stance = "보유보다는 낫지만 아직 손실이라 '더 확인하자' 쪽이에요";
    else if (r.test > 0) stance = "이익이지만 보유보다는 낮아서 '더 확인하자' 쪽이에요";
    else if (Math.abs(diff) < 5e-5) stance = "보유와 비슷해서 '더 확인하자' 쪽이에요";
    else stance = "보유보다 못 해서 '더 확인하자'나 '맡기지 말자' 쪽이에요";
    return `뒤 ${rest}일 ${percent(r.test)} vs 그냥 보유 ${percent(holding.test)} (뒤 ${rest}일 ${testDeals}건) → ${stance}. 한 번의 확인 기간 표본이라 참고만 하세요.`;
  }

  function show() {
    const { rule, r, base, free, plain } = lab; const pnl = Math.round(r.pnl);
    $("labStart").hidden = true;
    $("labResult").hidden = false;
    $("labTitle").replaceChildren(...(r.count ? [`${p.count}일 동안 `, el("span", { className: color(pnl), textContent: won(Math.abs(pnl)) }), pnl >= 0 ? "을 벌었어요" : "을 잃었어요"] : [`${p.count}일 동안 한 번도 사지 않았어요`]));
    $("labRule").textContent = text(rule);
    const row = (name, x, count) => el("tr", {}, el("th", { scope: "row" }, ...name), ...[x.train, x.test, x.all].map((v) => el("td", { className: color(v), textContent: percent(v) })), el("td", { textContent: count }));
    $("labTable").replaceChildren(el("table", {},
      el("thead", {}, el("tr", {}, ...["", `앞 ${p.split}일`, word("check", `뒤 ${rest}일 (확인)`), "전체", "사고판 횟수"].map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {},
        row(["이 규칙"], r, times(r.count)),
        same(rule, BASE) ? null : row(["기본 규칙"], base, times(base.count)),
        row([word("hold", "그냥 보유")], holding, "사기만 1번씩"),
        row([word("conditions", "사는 조건"), " 없이 사기"], plain, times(plain.count)),
        row(["이 규칙, ", word("cost", "비용"), "을 안 냈다면"], free, times(free.count)))));
    const than = (x) => (Math.abs(r.test - x) < 5e-5 ? "비슷해요" : r.test > x ? "나아요" : "못해요");
    $("labVerdict").textContent = `규칙을 고를 때 쓰지 않은 뒤 ${rest}일에는 ${percent(r.test)}예요. `
      + (same(rule, BASE) ? "" : `기본 규칙(${percent(base.test)})보다 ${than(base.test)}. `) + `그냥 보유(${percent(holding.test)})보다 ${than(holding.test)}.`
      + (r.test < 0 && r.test > base.test ? " 덜 잃는 규칙이지, 버는 규칙은 아니에요." : "");
    $("applyRule").textContent = "오늘 모의매매에 적용하기";
    chart();
    showStocks();
    showFacts();
    $("conclusionLine").textContent = conclusionLine();
    startQuiz();
    $("labTitle").focus({ preventScroll: true });
  }

  const cell = (v, format = percent) => el("td", { className: color(v), textContent: format(v) });
  const table = (head, rows) => el("table", {}, el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col" }, h)))), el("tbody", {}, ...rows));

  function showStocks() {
    const rows = [...lab.r.stocks].sort((a, b) => b.all - a.all).map((s) => el("tr", {}, el("th", { scope: "row", textContent: s.name }),
      cell(s.all), cell(Math.round(s.pnl), signed), el("td", { textContent: times(s.count) }), el("td", { textContent: s.count ? `${Math.round((s.wins / s.count) * 100)}%` : "-" }), cell(s.hold)));
    $("stockTable").replaceChildren(table(["종목", "이 규칙", "번 돈", "사고판 횟수", word("winRate", "승률"), word("hold", "그냥 보유")], rows));
  }

  /* 거래 분석. 여기 나온 숫자를 그대로 AI 코치에게 보내요. */
  const flat = (x) => `${(x * 100).toFixed(2)}%`;
  function factLines() {
    const a = lab.a;
    if (!a.count) return [`앞 ${a.days}일 동안 한 번도 사지 않았어요. 사는 조건이 너무 많거나 까다로워요.`];
    return [
      `앞 ${a.days}일 동안 ${a.count}번 사고팔아 승률은 ${flat(a.winRate)}예요.`,
      a.payoff ? `이긴 거래는 평균 ${flat(a.averageWin)}, 진 거래는 평균 ${flat(a.averageLoss)}라서 손익비는 ${a.payoff.toFixed(2)}예요.` : null,
      a.stops ? `손절 ${a.stops}건 중 ${a.stopsBack}건은 판 뒤 산 가격 위로 돌아왔어요. 휩쏘일 수 있어요.` : null,
      a.losses ? `진 거래 ${a.losses}건 중 ${a.lossesOnceUp}건은 한때 0.7% 넘게 올랐어요.` : null,
      `수수료와 세금으로 낸 비용은 ${won(a.cost)}이에요.`
    ].filter(Boolean);
  }
  const report = () => [`앞 ${lab.a.days}일 수익률 ${percent(lab.r.train)}`, ...factLines(),
    ...lab.a.groups.map((g) => `${g.name}: ${g.rows.map((x) => `${x.key} ${x.count}건 승률 ${flat(x.win)} 평균 ${flat(x.rate)}`).join(" / ")}`)].join("\n");
  // 글에 나온 용어를 카드로 이어요. 같은 글에서는 처음 한 번만요.
  function linked(sentence) {
    const seen = new Set();
    return split(sentence).map((x) => { if (!x.key || seen.has(x.key)) return x.text; seen.add(x.key); return word(x.key, x.text); });
  }
  function showFacts() {
    $("facts").replaceChildren(...factLines().map((line) => el("li", {}, ...linked(line))));
    $("analysis").replaceChildren(...lab.a.groups.map((g) => table([g.name, "거래", "승률", "거래당 평균", "번 돈"],
      g.rows.map((x) => el("tr", {}, el("th", { scope: "row", textContent: x.key.replace(/^\d\) /, "") }), el("td", { textContent: `${x.count}건` }), el("td", { textContent: `${Math.round(x.win * 100)}%` }), cell(x.rate), cell(Math.round(x.net), signed))))));
  }

  function chart() {
    const W = Math.max(300, $("labChart").clientWidth), H = 300, L = 8, R = 92, T = 30, B = 34;
    const lines = [{ name: "그냥 보유", v: holding.equity, style: 'stroke="#8a6100" stroke-width="2"', fill: "#8a6100" }];
    if (!same(lab.rule, BASE)) lines.push({ name: "기본 규칙", v: lab.base.equity, style: 'stroke="#7a8492" stroke-width="2" stroke-dasharray="6 5"', fill: "#555e6b" });
    lines.push({ name: "이 규칙", v: lab.r.equity, style: 'stroke="var(--ink)" stroke-width="3"', fill: "var(--ink)" });
    const start = holding.equity[0], all = lines.flatMap((x) => x.v), min = Math.min(...all), max = Math.max(...all), span = max - min || 1;
    const x = (i) => L + (i / p.count) * (W - L - R), y = (v) => T + ((max - v) / span) * (H - T - B);
    // 줄 끝 이름이 겹치지 않게 20px씩 벌려요.
    const labels = lines.map((l) => ({ ...l, y: y(l.v[p.count]) + 5 })).sort((a, b) => a.y - b.y);
    labels.forEach((l, i) => { if (i && l.y < labels[i - 1].y + 20) l.y = labels[i - 1].y + 20; });
    const over = Math.max(0, labels[labels.length - 1].y - (H - B)); labels.forEach((l) => { l.y -= over; });
    $("labChart").innerHTML = `<p class="hint">가운데 선은 처음 1억원이에요. 색칠한 곳이 확인용 뒤 ${rest}일이에요.</p><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${lines.map((l) => `${l.name} ${percent(l.v[p.count] / start - 1)}`).join(", ")}">
      <rect x="${x(p.split)}" y="${T}" width="${x(p.count) - x(p.split)}" height="${H - T - B}" fill="var(--ground)"/>
      <text x="${(x(p.split) + x(p.count)) / 2}" y="${T - 10}" text-anchor="middle">뒤 ${rest}일</text>
      <line x1="${L}" x2="${x(p.count)}" y1="${y(start)}" y2="${y(start)}" stroke="#aab2bd"/>
      ${lines.map((l) => `<path d="${l.v.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("")}" fill="none" ${l.style}/>`).join("")}
      ${labels.map((l) => `<text x="${x(p.count) + 8}" y="${l.y}" style="fill:${l.fill};font-weight:700">${l.name}</text>`).join("")}
      <text x="${L}" y="${H - 10}">${day(p.dates[0])}</text><text x="${x(p.count)}" y="${H - 10}" text-anchor="end">${day(p.dates[p.count - 1])}</text></svg>`;
  }

  /* AI 부르기 */
  async function ai(path, body) {
    if (!location.protocol.startsWith("http")) throw new Error("AI는 서버로 열었을 때만 쓸 수 있어요. 터미널에서 python3 live_server.py를 켜고 http://127.0.0.1:8765/app/ 을 열어 주세요.");
    let response, answer;
    try {
      response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      answer = await response.json();
    } catch { throw new Error("서버가 답하지 않아요. 터미널에서 python3 live_server.py가 켜져 있는지 확인해 주세요."); }
    if (!response.ok) throw new Error(answer.error || "AI가 답하지 못했어요. 다시 눌러 주세요.");
    return answer;
  }

  /* AI 코치: 진단 → 가설 → 고친 규칙 → 앱이 시험. 결과를 다시 보여주며 이어 가요. */
  let rounds = [], tries = [], ready = null; // ready는 미리 만들어 두는 퀴즈예요.
  function clearRounds() {
    rounds = []; tries = []; ready = null;
    $("rounds").replaceChildren();
    $("coachStatus").replaceChildren();
    $("askCoach").textContent = "지금 규칙 피드백 받기";
  }
  const tryLine = () => `${text(lab.rule)} → 앞 ${p.split}일 ${percent(lab.r.train)}, ${lab.r.trainCount}번 사고팖`;

  $("askCoach").addEventListener("click", async () => {
    const button = $("askCoach"), started = Date.now(), rule = picked();
    if (!lab || !same(lab.rule, rule)) { clearRounds(); pick(rule); test(rule); }
    if (!lab.a.count) { $("coachStatus").replaceChildren(el("p", { textContent: "앞 40일에 거래가 없어서 볼 기록이 없어요. 사는 조건을 줄여 주세요." })); return; }
    if (!tries.length) tries.push(tryLine());
    const mine = serial, before = lab;
    button.disabled = true;
    const tick = () => { $("coachStatus").replaceChildren(el("p", { textContent: `AI가 앞 ${p.split}일의 거래 ${before.a.count}건을 분석하고 있어요. 보통 30초쯤 걸려요. (${Math.round((Date.now() - started) / 1000)}초)` })); };
    tick();
    const timer = setInterval(tick, 1000);
    try {
      const answer = await ai("/api/ai/coach", { rule: before.rule, report: report(), tries, wish: $("wish").value.trim() });
      if (mine !== serial) { $("coachStatus").replaceChildren(el("p", { textContent: "그사이 규칙을 바꿔서 답을 쓰지 않았어요. 다시 눌러 주세요." })); return; }
      const next = clean(answer.rule), changed = changes(before.rule, next);
      pick(next);
      test(next);
      tries.push(tryLine());
      rounds.push({ answer, changed, before, after: lab });
      showRound(rounds.length);
      $("coachStatus").replaceChildren();
      button.textContent = "이 결과로 한 번 더 피드백 받기";
      Report.save({ id: `ai|${Date.now()}`, kind: "AI 코치", rule: text(next), result: `앞 ${p.split}일 ${percent(before.r.train)} → ${percent(lab.r.train)}, 뒤 ${rest}일 ${percent(before.r.test)} → ${percent(lab.r.test)}`, note: answer.hypothesis });
      startQuiz();
    } catch (error) {
      $("coachStatus").replaceChildren(el("p", {}, el("strong", { textContent: "피드백을 받지 못했어요. " }), error.message));
    } finally {
      clearInterval(timer);
      button.disabled = false;
    }
  });

  function showRound(n) {
    const { answer, changed, before, after } = rounds[n - 1], better = after.r.train > before.r.train, few = after.r.trainCount < 40;
    const box = el("article", { className: "round" }, el("h3", { tabIndex: -1, textContent: `${n}번째 피드백` }), el("dl", {},
      el("dt", { textContent: "왜 잃었나" }), ...answer.findings.map((f) => el("dd", {}, ...linked(f.what), el("span", { className: "proof" }, "근거: ", ...linked(f.evidence)))),
      el("dt", { textContent: "가설" }), el("dd", {}, ...linked(answer.hypothesis)),
      el("dt", { textContent: "바꾼 규칙" }), ...changed.map((c) => el("dd", {}, word(c.knob.term, c.knob.name), `: ${c.from} → `, el("strong", { textContent: c.to }))),
      el("dt", { textContent: "틀릴 수 있는 이유" }), el("dd", {}, ...linked(answer.watch))),
    el("p", { className: "today" }, el("strong", { textContent: "앱이 시험한 결과: " }),
      `앞 ${p.split}일은 ${percent(before.r.train)}에서 ${percent(after.r.train)}로 ${better ? "나아졌고" : "나아지지 않았고"}, AI가 못 본 뒤 ${rest}일은 ${percent(before.r.test)}에서 ${percent(after.r.test)}가 됐어요.`,
      few ? ` 앞 ${p.split}일에 ${after.r.trainCount}번만 사고팔아서 우연일 수 있어요.` : ""));
    if (n === 1) box.append(el("p", { className: "hint", textContent: `Upstage ${answer.model}가 썼어요. 거래 분석표만 보내고 시세는 보내지 않았어요. 근거의 숫자는 분석표에 있는 것만 보여줘요.` }));
    $("rounds").append(box);
    box.querySelector("h3").focus({ preventScroll: true });
    box.scrollIntoView({ block: "nearest" });
  }

  /* 오늘 모의매매에 적용 */
  $("applyRule").addEventListener("click", () => {
    LiveRule.set(lab.rule);
    openTab("live", true);
    scrollTo(0, 0);
  });

  /* 퀴즈. 마지막 피드백에 나온 용어로 내요. 피드백이 없으면 위의 분석에 나온 용어로 내요. */
  function lesson() {
    const last = rounds[rounds.length - 1], coached = last && last.after === lab;
    const lines = coached ? [...last.answer.findings.flatMap((f) => [f.what, f.evidence]), `가설: ${last.answer.hypothesis}`, `바꾼 규칙: ${last.changed.map((c) => `${c.knob.name} ${c.from} → ${c.to}`).join(", ")}`,
      `조심할 점: ${last.answer.watch}`, `앱이 시험한 결과: 앞 ${p.split}일 ${percent(last.before.r.train)} → ${percent(lab.r.train)} (${lab.r.trainCount}번 사고팖), 규칙을 고를 때 쓰지 않은 뒤 ${rest}일 ${percent(lab.r.test)}`] : factLines();
    const found = [...(coached ? last.changed.map((c) => c.knob.term) : []), ...lines.flatMap(split).map((x) => x.key).filter(Boolean)];
    // 규칙 이름보다 판단에 쓰는 말을 먼저 물어요.
    const first = ["whipsaw", "payoff", "overfit", "sample", "trail", "timeExit", "breakout", "rsi", "gapRate"];
    const rank = (k) => (first.includes(k) ? first.indexOf(k) : 99);
    const keys = [...new Set([...found, "winRate", "cost", "check"])].sort((a, b) => rank(a) - rank(b)).slice(0, 5);
    return { coached, feedback: lines.join("\n"), keys };
  }
  const makeQuiz = ({ feedback, keys }) => ai("/api/ai/quiz", { feedback, terms: keys.map((id) => ({ id, title: cards[id].title, meaning: cards[id].meaning({ config: lab.rule }), care: cards[id].care })) });

  function startQuiz() {
    const plan = lesson(), button = el("button", { type: "button", className: "ai", textContent: "퀴즈 풀기" });
    // 코치 답을 읽는 동안 문제를 미리 만들어요.
    ready = plan.coached ? makeQuiz(plan).catch((error) => error) : null;
    $("explainTerm").replaceChildren(...plan.keys.map((k) => el("option", { value: k, textContent: cards[k].title })));
    $("explain").reset();
    $("explainResult").replaceChildren();
    button.addEventListener("click", async () => {
      const mine = serial, waiting = ready || makeQuiz(plan).catch((error) => error);
      button.disabled = true;
      button.textContent = "AI가 문제를 만들고 다시 풀어 보며 확인하고 있어요…";
      const answer = await waiting;
      if (mine !== serial) return;
      const failed = answer instanceof Error, made = failed ? [] : answer.questions;
      round({ made, plan }, 0, failed ? `${answer.message} 지금은 용어 카드로 만든 기본 문제예요.`
        : `Upstage ${answer.model}가 ${plan.coached ? "방금 피드백" : "위의 분석"}으로 문제를 냈어요. AI가 정답을 모르고 다시 풀어서 답이 맞은 문제만 남겼어요(${answer.made}개 중 ${made.length}개).`);
    });
    $("quiz").replaceChildren(el("p", {}, plan.coached ? "방금 받은 피드백에 나온 용어예요: " : "위의 분석에 나온 용어예요: ", ...plan.keys.flatMap((k, i) => [i ? ", " : "", word(k, cards[k].title)])),
      el("p", { textContent: "3문제를 풀고, 틀리면 카드를 본 뒤 같은 용어의 다른 문제로 다시 풀어요." }), button);
  }

  // 용어가 겹치지 않게 3문제를 골라요. 다시 풀 때는 같은 용어의 다른 문제를, 없으면 카드로 만든 문제를 써요.
  function questions(set, n) {
    if (n === 0) {
      const terms = [...new Set([...set.made.map((q) => q.term), ...set.plan.keys])].slice(0, 3);
      set.first = terms.map((k) => set.made.find((q) => q.term === k) || basicQuestion(k, 0, lab.rule));
      return set.first;
    }
    return set.first.map((q) => set.made.find((x) => x.term === q.term && x !== q) || basicQuestion(q.term, 1, lab.rule));
  }

  function round(set, n, notice) {
    const quiz = questions(set, n), form = el("form", { noValidate: true });
    const blocks = quiz.map((q, i) => {
      const feedback = el("p", { className: "feedback" });
      form.append(el("fieldset", { className: "question" }, el("legend", { textContent: `${i + 1}. ${q.question}` }),
        el("div", { className: "choices answers" }, ...shuffle([q.answer, ...q.wrong]).map((option) => el("label", {}, el("input", { type: "radio", name: `q${i}`, value: option }), el("span", { textContent: option })))), feedback));
      return { q, feedback };
    });
    const submit = el("button", { className: "primary", type: "submit", textContent: "채점하기" }), status = el("div", { role: "status" });
    form.append(submit, status);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const chosen = quiz.map((_, i) => form.querySelector(`[name=q${i}]:checked`)), empty = chosen.findIndex((c) => !c);
      if (empty >= 0) {
        status.replaceChildren(el("p", { className: "feedback", textContent: `${empty + 1}번 답을 골라 주세요.` }));
        form.querySelector(`[name=q${empty}]`).focus();
        return;
      }
      let score = 0;
      blocks.forEach(({ q, feedback }, i) => {
        const right = chosen[i].value === q.answer;
        if (right) score += 1; else if (n === 0) lab.missed.push(cards[q.term].title);
        feedback.className = "feedback" + (right ? " right" : "");
        if (right) feedback.textContent = `맞았어요. ${q.explain}`;
        else if (n === 0) feedback.replaceChildren("아쉬워요. ", word(q.term, `${cards[q.term].title} 카드`), "를 보고 다시 풀어 보세요.");
        else feedback.textContent = `정답은 '${q.answer}'예요. ${q.explain}`;
      });
      form.querySelectorAll("input").forEach((input) => { input.disabled = true; });
      submit.remove();
      if (n === 0) lab.first = score; else lab.second = score;
      status.replaceChildren(el("p", { className: "score", textContent: n ? `처음 ${lab.first}문제 → 다시 풀어 ${score}문제 맞았어요.` : `3문제 중 ${score}문제 맞았어요.` }));
      if (n === 0 && score < 3) {
        const again = el("button", { type: "button", className: "primary", textContent: "다른 문제로 다시 풀기" });
        again.addEventListener("click", () => { round(set, 1, notice); $("quiz").querySelector("input").focus(); });
        status.append(again);
      }
      saveQuiz();
    });
    $("quiz").replaceChildren(el("p", { className: "hint", textContent: notice }), form);
  }

  function saveQuiz() {
    lab.id = lab.id || `quiz|${Date.now()}`;
    return Report.save({ id: lab.id, kind: "퀴즈", rule: text(lab.rule), result: `처음 ${lab.first}/3${lab.second === null ? "" : ` → 다시 ${lab.second}/3`}`,
      first: `${lab.first}/3`, second: lab.second === null ? "" : `${lab.second}/3`, missed: lab.missed.join(", "),
      cards: `풀기 전 ${lab.before}번, 다시 풀기 전 ${lab.between}번`, explain: lab.explained, decision: lab.decision, why: lab.why });
  }

  /* 내 말로 설명하기 */
  $("explain").addEventListener("submit", async (event) => {
    event.preventDefault();
    const key = $("explainTerm").value, mine = lab, button = event.target.querySelector("button"), box = $("explainResult");
    const say = $("explainText").value.trim();
    if (!say) { box.replaceChildren(el("p", { textContent: "먼저 내 설명을 적어 주세요." })); $("explainText").focus(); return; }
    button.disabled = true;
    box.replaceChildren(el("p", { textContent: "AI가 읽고 있어요…" }));
    try {
      const answer = await ai("/api/ai/explain", { term: { title: cards[key].title, meaning: cards[key].meaning({ config: lab.rule }), care: cards[key].care }, text: say });
      if (mine !== lab) return;
      box.replaceChildren(el("p", { className: "score", textContent: answer.verdict }), el("p", { textContent: answer.feedback }), el("p", {}, el("strong", { textContent: "더 생각해 보기: " }), answer.next),
        el("p", {}, word(key, `${cards[key].title} 카드 보기`)));
      lab.explained = `${cards[key].title}: ${answer.verdict} ("${say.slice(0, 100)}")`;
      if (lab.first !== null) saveQuiz();
    } catch (error) { box.replaceChildren(el("p", { textContent: error.message })); } finally { button.disabled = false; }
  });

  

  document.addEventListener("tab", (event) => { if (event.detail === "lab" && lab) chart(); });
})();
