/* 리포트예요. 서버가 켜져 있으면 output/app-report.jsonl에, 아니면 이 브라우저에만 쌓아요. */
(function () {
  const { el } = AppUI;
  const $ = (id) => document.getElementById(id);
  const KEY = "bot-check-report", server = location.protocol.startsWith("http");
  // 표마다 [제목, 기록에서 꺼낼 값]이에요.
  const TRADES = [["시각", "when"], ["종류", "kind"], ["규칙", "rule"], ["결과", "result"], ["메모", "note"]];
  const QUIZZES = [["시각", "when"], ["규칙", "rule"], ["처음", "first"], ["다시", "second"], ["처음에 틀린 용어", "missed"], ["본 카드", "cards"], ["내 말 설명", "explain"], ["결정", "decision"], ["이유", "why"]];
  const isQuiz = (x) => x.kind === "퀴즈", isLive = (x) => x.kind === "모의매매" || x.kind === "3개월 평가";
  const TABLES = {
    testTable: { columns: TRADES, has: (x) => !isQuiz(x) && !isLive(x) },
    paperTable: { columns: TRADES, has: isLive },
    quizTable: { columns: QUIZZES, has: isQuiz }
  };
  let rows = [];
  const PAGE_SIZE = 5;
  const pages = { testTable: 0, paperTable: 0, quizTable: 0 };

  const local = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
  const now = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace("T", " ");

  async function save(item) {
    const row = { when: now(), note: "", ...item };
    if (server) {
      try {
        const response = await fetch("/api/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(row) });
        if (response.ok) return true;
      } catch { /* 아래에서 이 브라우저에 남겨요 */ }
    }
    try { localStorage.setItem(KEY, JSON.stringify([row, ...local().filter((x) => x.id !== row.id)])); return true; } catch { return false; }
  }

  // 칸을 나누기 전에 남긴 퀴즈 기록도 같은 표에 보이게 풀어 써요.
  function split(x) {
    if (!isQuiz(x) || x.first) return x;
    const score = /처음 (\d\/3)(?: → 다시 (\d\/3))?/.exec(x.result) || [], [seen, decision, ...why] = (x.note || "").split(" · ");
    return { ...x, first: score[1], second: score[2], cards: seen.replace("퀴즈 전 카드", "풀기 전"), decision, why: why.join(" · ") };
  }

  async function show() {
    let shared = [], connected = false;
    if (server) {
      try {
        const response = await fetch("/api/report", { cache: "no-store" });
        if (response.ok) { shared = await response.json(); connected = true; }
      } catch { /* 이 브라우저 기록만 보여줘요 */ }
    }
    const ids = new Set(shared.map((x) => x.id));
    rows = shared.concat(local().filter((x) => !ids.has(x.id))).sort((a, b) => (a.when < b.when ? 1 : -1)).map(split);
    const count = (kind) => rows.filter((x) => x.kind === kind).length;
    const coached = count("AI 코치") + count("AI 추천"); // 예전 이름도 같이 세요.
    const quizzes = rows.filter(isQuiz), again = quizzes.filter((x) => x.second);
    const mean = (key) => (again.reduce((t, x) => t + parseInt(x[key], 10), 0) / again.length).toFixed(1);
    const missed = {};
    quizzes.forEach((x) => (x.missed || "").split(", ").filter(Boolean).forEach((name) => { missed[name] = (missed[name] || 0) + 1; }));
    const most = Object.entries(missed).sort((a, b) => b[1] - a[1])[0];
    $("testSummary").textContent = count("60일 테스트") + coached
      ? `규칙 ${count("60일 테스트")}개를 테스트했고, AI 피드백을 ${coached}번 받았어요.` : "아직 없어요. 60일 테스트를 돌리면 여기에 쌓여요.";
    $("paperSummary").textContent = rows.some(isLive)
      ? `하루 결과가 ${rows.filter(isLive).length}건 쌓였어요.` : "아직 없어요. 15:10이 지난 뒤 오늘 모의매매 탭을 열면 여기에 쌓여요.";
    $("quizSummary").textContent = !quizzes.length ? "아직 없어요. 60일 테스트에서 퀴즈를 풀면 여기에 쌓여요."
      : `퀴즈를 ${quizzes.length}번 풀었어요.` + (again.length ? ` 다시 푼 ${again.length}번은 3문제 중 평균 ${mean("first")}개에서 ${mean("second")}개로 바뀌었어요.` : "")
        + (most ? ` 가장 많이 틀린 용어는 '${most[0]}'예요(${most[1]}번).` : "");
    Object.entries(TABLES).forEach(([id, t]) => draw(id, t.columns, rows.filter(t.has), pages[id]));
    $("reportWhere").textContent = connected ? "프로젝트의 output/app-report.jsonl에 저장해요. 시세는 넣지 않아요." : "서버가 꺼져 있어서 이 브라우저에만 남아요.";
  }

  function draw(id, columns, list, page) {
    const maxPage = Math.max(0, Math.ceil(list.length / PAGE_SIZE) - 1);
    const current = Math.min(Math.max(page, 0), maxPage);
    pages[id] = current;
    const start = current * PAGE_SIZE;
    const pageRows = list.slice(start, start + PAGE_SIZE);
    const nodes = [];
    if (pageRows.length) {
      const scroll = el("div", { className: "scroll" });
      scroll.append(el("table", {},
        el("thead", {}, el("tr", {}, ...columns.map(([name]) => el("th", { scope: "col", textContent: name })))),
        el("tbody", {}, ...pageRows.map((x) => el("tr", {}, ...columns.map(([, key]) => el("td", { textContent: x[key] || "-" })))))));
      nodes.push(scroll);
    }
    if (list.length >= PAGE_SIZE) {
      const label = el("span", { textContent: `${current + 1} / ${maxPage + 1}페이지 · ${start + 1}-${Math.min(start + PAGE_SIZE, list.length)}/${list.length}` });
      const prev = el("button", { type: "button", className: "plain", textContent: "이전" });
      const next = el("button", { type: "button", className: "plain", textContent: "다음" });
      prev.disabled = current === 0;
      next.disabled = current === maxPage;
      prev.addEventListener("click", () => draw(id, columns, list, current - 1));
      next.addEventListener("click", () => draw(id, columns, list, current + 1));
      nodes.push(el("div", { className: "pager", role: "group", "aria-label": "페이지 이동" }, prev, label, next));
    }
    $(id).replaceChildren(...nodes);
  }

  
  document.addEventListener("tab", (event) => { if (event.detail === "report") show(); });

  // 예전 화면에서 이 브라우저에 남긴 퀴즈 기록을 한 번만 옮겨요. 예전 기록은 지우지 않아요.
  (async () => {
    try {
      const old = JSON.parse(localStorage.getItem("bot-check-records")) || [];
      if (!old.length || localStorage.getItem("bot-check-moved")) return;
      for (const [i, x] of old.entries()) {
        await save({ id: `old|${i}|${x.when}|${x.what}`, kind: "퀴즈", rule: x.what, result: `처음 ${x.first}/3${x.second === null ? "" : ` → 다시 ${x.second}/3`}`, first: `${x.first}/3`, second: x.second === null ? "" : `${x.second}/3`, cards: `풀기 전 ${x.cards}번, 다시 풀기 전 ${x.between || 0}번`, decision: x.decision, why: [x.why, `예전 하루 퀴즈(${x.when})`].filter(Boolean).join(" · ") });
      }
      localStorage.setItem("bot-check-moved", "1");
    } catch { /* 옮기지 못해도 앱은 그대로 써요 */ }
  })();

  window.Report = { save, show };
})();
