(function () {
  "use strict";

  var loadedH1 = document.querySelector("h1");
  if (loadedH1) loadedH1.textContent = "APP2 JS LOADED";

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    data: null,
    rules: null,
    lastTest: null,
    quiz: {
      questions: [],
      index: 0,
      first: 0,
      retry: 0,
      wrong: [],
      current: null,
      answered: false,
      done: false,
      explanation: "",
      cardViews: 0
    },
    live: null,
    liveTimer: null,
    glossaryViews: {}
  };

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function num(value) { return Number(value) || 0; }

  function pct(value, digits) {
    var n = Number(value) || 0;
    var d = digits == null ? 2 : digits;
    return (n > 0 ? "+" : "") + n.toFixed(d) + "%";
  }

  function pctClass(value) {
    var n = Number(value) || 0;
    return n > 0 ? "pos" : n < 0 ? "neg" : "muted-cell";
  }

  function won(value) {
    return Math.round(Number(value) || 0).toLocaleString("ko-KR") + "원";
  }

  function splitIndex(result) {
    return result && result.period ? result.period.splitIndex : 39;
  }

  function holdStats(hold, split) {
    var start = 100000000;
    var splitEq = hold.equityAtSplit != null ? hold.equityAtSplit : (hold.daily[split] ? hold.daily[split].equity : start);
    var finalEq = hold.finalCash != null ? hold.finalCash : (hold.daily[hold.daily.length - 1] ? hold.daily[hold.daily.length - 1].equity : start);
    return {
      learning: (splitEq / start - 1) * 100,
      confirmation: (finalEq / splitEq - 1) * 100,
      full: (finalEq / start - 1) * 100,
      trades: 0
    };
  }

  function scenarioStats(s) {
    return {
      learning: s.learningReturnPct,
      confirmation: s.confirmationReturnPct,
      full: s.returnPct,
      trades: s.trades
    };
  }

  function statsFor(s, isHold, split) {
    return isHold ? holdStats(s, split) : scenarioStats(s);
  }

  function setLoading(show) {
    var el = $("loading");
    if (!el) return;
    el.classList.toggle("is-active", Boolean(show));
  }

  function setStatus(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "status" + (kind ? " is-" + kind : "");
  }

  function toast(message) {
    var el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { el.hidden = true; }, 2600);
  }

  function showFatal(message) {
    var el = $("loading");
    if (!el) return;
    el.innerHTML = '<span class="status is-error">' + esc(message) + "</span>";
  }

  function activateTab(name) {
    var valid = ["test", "day", "live"].indexOf(name) >= 0 ? name : "test";
    document.title = "앱2 · " + valid;
    document.body.dataset.tab = valid;
    var h1 = document.querySelector("h1");
    if (h1) h1.textContent = "가상 매매 학습 (" + valid + ")";
    document.querySelectorAll(".tab").forEach(function (btn) {
      var on = btn.dataset.tab === valid;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll(".panel").forEach(function (panel) {
      var on = panel.id === "tab-" + valid;
      panel.classList.toggle("is-active", on);
      panel.hidden = !on;
    });
    if (valid === "live") loadLive();
    try { history.replaceState(null, "", "#" + valid); } catch (e) { /* ignore */ }
  }

  function bindTabs() {
    document.querySelectorAll(".tab").forEach(function (btn) {
      btn.addEventListener("click", function () { activateTab(btn.dataset.tab); });
      btn.addEventListener("keydown", function (event) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        var buttons = Array.prototype.slice.call(document.querySelectorAll(".tab"));
        var index = buttons.indexOf(btn);
        var next = event.key === "ArrowRight" ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
        buttons[next].focus();
        activateTab(buttons[next].dataset.tab);
      });
    });
    window.addEventListener("hashchange", function () {
      activateTab((location.hash || "").replace("#", ""));
    });
  }

  function loadData() {
    var raw = window.APP2_DATA || window.APP2_SAMPLE;
    if (!raw) throw new Error("시세 데이터가 없어요. build_data.py를 실행해 주세요.");
    state.data = App2Engine.normalizeData(raw);
    state.source = window.APP2_DATA ? "data.local.js" : "sample.js";
  }

  function renderDataInfo() {
    var el = $("dataInfo");
    if (!el) return;
    if (state.source === "sample.js") {
      el.innerHTML = "연습용 3종목/2일 자료예요. 60일 테스트는 데이터가 모자라 짧게 표시될 수 있어요.";
    } else {
      el.innerHTML = "60거래일 · 10종목 · 하루 371봉의 토스증권 1분봉 데이터예요. 실제 주문/자금은 없어요.";
    }
  }

  function optionLabel(rule, value) {
    if (rule.kind === "time") return value;
    if (rule.key === "volume") return Number(value) === 0 ? "끔" : Number(value) + "배";
    if (rule.key === "maxTrades") return value + "번";
    if (rule.key === "rsi" || rule.key === "distance" || rule.key === "trail" || rule.key === "timeExit") {
      return Number(value) === 0 ? "끔" : Number(value) + (rule.kind === "minutes" ? "분" : "%");
    }
    if (rule.kind === "percent") return Number(value) + "%";
    if (rule.kind === "minutes") return value + "분";
    return String(value);
  }

  function ruleControl(rule) {
    var value = state.rules[rule.key];
    if (rule.kind === "toggle") {
      return '<label class="toggle"><input type="checkbox" data-rule-toggle="' + rule.key + '"' + (value ? " checked" : "") + "> 켜짐</label>";
    }
    var options = rule.options.map(function (item) {
      var selected = String(value) === String(item) ? " selected" : "";
      return '<option value="' + esc(item) + '"' + selected + ">" + esc(optionLabel(rule, item)) + "</option>";
    }).join("");
    return '<select data-rule-select="' + rule.key + '">' + options + "</select>";
  }

  function ruleRow(rule) {
    var changed = JSON.stringify(state.rules[rule.key]) !== JSON.stringify(App2Rules.DEFAULTS[rule.key]);
    return '<div class="rule' + (changed ? " is-changed" : "") + '" data-rule-key="' + rule.key + '">' +
      '<div class="rule-main">' +
      '<button class="term-link" type="button" data-term="' + rule.key + '">' + esc(rule.label) + "</button>" +
      "<p>" + esc(rule.desc) + "</p>" +
      "</div>" +
      '<div class="rule-control">' + ruleControl(rule) + "</div>" +
      "</div>";
  }

  function renderRules() {
    var groups = { buy: [], sell: [] };
    App2Rules.RULES.forEach(function (rule) { groups[rule.group].push(rule); });
    var html = "";
    ["buy", "sell"].forEach(function (group) {
      var label = group === "buy" ? "언제 살까" : "언제 팔까";
      html += '<div class="group' + (group === "sell" ? " sell" : "") + '"><h3>' + label + " (" + groups[group].length + ")</h3>";
      groups[group].forEach(function (rule) { html += ruleRow(rule); });
      html += "</div>";
    });
    $("ruleGroups").innerHTML = html;
  }

  function markRuleChanged() {
    document.querySelectorAll("[data-rule-key]").forEach(function (row) {
      var key = row.dataset.ruleKey;
      var changed = JSON.stringify(state.rules[key]) !== JSON.stringify(App2Rules.DEFAULTS[key]);
      row.classList.toggle("is-changed", changed);
    });
  }

  function resetCoaching() {
    state.lastTest = null;
    clearRounds();
    state.quiz.done = false;
    state.quiz.questions = [];
    state.quiz.explanation = "";
    var result = $("testResult");
    if (result) {
      result.hidden = true;
      result.innerHTML = "";
    }
  }

  function bindRules() {
    $("ruleGroups").addEventListener("change", function (event) {
      var key = event.target.dataset.ruleToggle || event.target.dataset.ruleSelect;
      if (!key) return;
      var value = event.target.type === "checkbox" ? event.target.checked : event.target.value;
      state.rules[key] = value;
      state.rules = App2Rules.normalize(state.rules);
      if (event.target.dataset.ruleSelect) event.target.value = String(state.rules[key]);
      markRuleChanged();
      resetCoaching();
      setStatus($("testStatus"), "값을 바꿨어요. 코치와 하던 이야기는 새로 시작해요.");
    });
    $("resetRules").addEventListener("click", function () {
      state.rules = App2Rules.defaults();
      renderRules();
      resetCoaching();
      setStatus($("testStatus"), "기본 규칙으로 되돌렸어요.");
    });
  }

  function scenarioRow(label, stats, isHold, highlight) {
    return '<tr' + (highlight ? ' class="is-highlight"' : "") + ">" +
      "<td>" + esc(label) + (isHold ? ' <span class="badge">기준</span>' : "") + "</td>" +
      '<td class="num ' + pctClass(stats.learning) + '">' + pct(stats.learning) + "</td>" +
      '<td class="num ' + pctClass(stats.confirmation) + '">' + pct(stats.confirmation) + "</td>" +
      '<td class="num ' + pctClass(stats.full) + '">' + pct(stats.full) + "</td>" +
      '<td class="num">' + Math.round(stats.trades || 0) + "회</td>" +
      "</tr>";
  }

  function comparisonTable(result) {
    var split = splitIndex(result);
    var rows = [
      { label: "이 규칙", stats: statsFor(result.scenarios.rule, false, split), highlight: true },
      { label: "기본 규칙", stats: statsFor(result.scenarios.default, false, split) },
      { label: "그냥 보유", stats: holdStats(result.scenarios.hold, split), isHold: true },
      { label: "조건 없이 사기", stats: statsFor(result.scenarios.noConditions, false, split) },
      { label: "비용 안 냈다면", stats: statsFor(result.scenarios.noCost, false, split) }
    ];
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th>구분</th><th class="num">학습</th><th class="num">확인</th><th class="num">전체</th><th class="num">거래 수</th></tr></thead><tbody>' +
      rows.map(function (row) { return scenarioRow(row.label, row.stats, row.isHold, row.highlight); }).join("") +
      "</tbody></table></div>";
  }

  
    function priceChart(prepared, trades) {
    var bars = prepared.bars;
    if (!bars.length) return '<p class="muted">차트에 쓸 데이터가 없어요.</p>';
    var width = 800;
    var height = 260;
    var pad = 40;
    var prices = bars.map(function (b) { return b.c; });
    var min = Math.min.apply(null, prices);
    var max = Math.max.apply(null, prices);
    if (max === min) { max = min + 1; }
    var x = function (t) { return pad + ((t - bars[0].t) / (bars[bars.length - 1].t - bars[0].t || 1)) * (width - pad * 2); };
    var y = function (p) { return height - pad - ((p - min) / (max - min)) * (height - pad * 2); };
    var line = bars.map(function (b, i) { return (i ? "L" : "M") + x(b.t).toFixed(1) + "," + y(b.c).toFixed(1); }).join(" ");
    var markers = (trades || []).map(function (t) {
      var ex = x(t.entryMinute);
      var ey = y(t.entryPrice);
      return '<circle cx="' + ex.toFixed(1) + '" cy="' + ey.toFixed(1) + '" r="4" fill="#1d5bd6" stroke="#fff"><title>매수 ' + esc(fmtTime(t.entryMinute)) + "</title></circle>" +
        '<circle cx="' + x(t.exitMinute).toFixed(1) + '" cy="' + y(t.exitPrice).toFixed(1) + '" r="4" fill="#b3261e" stroke="#fff"><title>매도 ' + esc(fmtTime(t.exitMinute)) + "</title></circle>";
    }).join("");
    return '<svg viewBox="0 0 ' + width + " " + height + '" role="img" aria-label="가격 차트">' +
      '<line x1="' + pad + '" y1="' + (height - pad) + '" x2="' + (width - pad) + '" y2="' + (height - pad) + ' stroke="#cbd3de"/>' +
      '<path d="' + line + '" fill="none" stroke="#1d5bd6" stroke-width="2"/>' + markers +
      '<text x="' + pad + '" y="18" class="axis-label">' + esc(prepared.day.date) + "</text>" +
      '<text x="' + (width - pad) + '" y="18" text-anchor="end" class="axis-label">15:10</text>' +
      "</svg>";
  }

  function fmtTime(minutes) {
    var m = Number(minutes) || 0;
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }

  function perStockTable(result) {
    var rows = result.scenarios.rule.perStock.map(function (s) {
      return "<tr><td>" + esc(s.symbol) + "</td><td>" + esc(s.name) + "</td>" +
        '<td class="num ' + pctClass(s.returnPct) + '">' + pct(s.returnPct) + "</td>" +
        '<td class="num">' + Math.round(s.trades) + "회</td>" +
        '<td class="num">' + (s.winRate == null ? "-" : num(s.winRate).toFixed(1) + "%") + "</td>" +
        '<td class="num">' + won(s.finalCash) + "</td></tr>";
    }).join("");
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th>종목</th><th>이름</th><th class="num">전체 수익률</th><th class="num">거래</th><th class="num">승률</th><th class="num">최종 현금</th></tr></thead><tbody>' + rows + "</tbody></table></div>";
  }

  function hashString(value) {
    var hash = 0;
    String(value).split("").forEach(function (ch) { hash = (hash * 31 + ch.charCodeAt(0)) | 0; });
    return Math.abs(hash).toString(36);
  }

  function testRecord(result) {
    var split = splitIndex(result);
    function stats(s) { return statsFor(s, false, split); }
    return {
      id: "test-" + result.period.start + "-" + result.period.end + "-" + hashString(JSON.stringify(state.rules)),
      type: "test",
      title: "60일 테스트",
      rule: state.rules,
      ruleSummary: App2Rules.describe(state.rules),
      period: result.period,
      scenarios: {
        rule: stats(result.scenarios.rule),
        default: stats(result.scenarios.default),
        hold: holdStats(result.scenarios.hold, split),
        noConditions: stats(result.scenarios.noConditions),
        noCost: stats(result.scenarios.noCost)
      },
      verdict: result.verdict ? result.verdict.text : "",
      conclusion: result.conclusion || "",
      analysisCount: result.analysis.length
    };
  }

  function renderTestResult(result) {
    state.lastTest = result;
    var el = $("testResult");
    el.hidden = false;
    var rule = result.scenarios.rule;
    var full = rule.returnPct;
    var verdict = result.verdict || App2Engine.makeVerdict(result);
    var conclusion = result.conclusion || App2Engine.makeConclusion(result);
    var split = splitIndex(result);

    el.innerHTML =
      '<div class="hero">' +
        '<div class="card">' +
          "<h2>60일 테스트 결과</h2>" +
          '<div class="big ' + (full > 0 ? "positive" : full < 0 ? "negative" : "") + '">' + pct(full) + "</div>" +
          '<div class="muted">전체 수익률 · 거래 ' + Math.round(rule.trades) + "회 · 승률 " + num(rule.winRate).toFixed(1) + "%</div>" +
          '<div class="badges"><span class="badge">' + result.period.start + " ~ " + result.period.end + "</span>" +
          '<span class="badge">학습 ' + result.period.learningDays + "일</span>" +
          '<span class="badge">확인 ' + result.period.confirmationDays + "일</span></div>" +
          '<div class="verdict ' + esc(verdict.level) + '">' + esc(verdict.text) + "</div>" +
          '<div class="conclusion"><strong>한 줄 결론</strong>' + esc(conclusion) + "</div>" +
          '<div class="actions"><button id="applyLive" class="primary" type="button">오늘 모의매매에 적용하기</button></div>' +
        "</div>" +
        '<div class="card">' +
          "<h2>규칙 설명</h2>" +
          "<p>" + esc(App2Rules.describe(state.rules)) + "</p>" +
          '<div class="detail-grid">' +
            detailItem("학습 기간", pct(rule.learningReturnPct)) +
            detailItem("확인 기간", pct(rule.confirmationReturnPct)) +
            detailItem("전체", pct(full)) +
            detailItem("거래 수", Math.round(rule.trades) + "회") +
            detailItem("승률", num(rule.winRate).toFixed(1) + "%") +
            detailItem("최종 현금", won(rule.finalCash)) +
          "</div>" +
          '<p class="tiny muted">학습 ' + result.period.learningDays + "일 / 확인 " + result.period.confirmationDays + "일이에요. 판정은 확인 기간 비교와 표본 한계를 함께 봐요.</p>" +
        "</div>" +
      "</div>" +
      '<div class="card"><h2>비교표</h2>' + comparisonTable(result) + "</div>" +
      '<div class="card"><h2>종목별 결과</h2>' + perStockTable(result) + "</div>" +
      '<div class="card"><h2>퀴즈</h2><div id="quizBox"></div></div>' +
      '<div class="card"><h2>내 말로 설명하기</h2><div id="explainBox"></div></div>';

    var apply = $("applyLive");
    if (apply) apply.addEventListener("click", function () { applyRule(state.rules); });
    renderQuiz(result);
    renderExplain();
  }

  function quizTerms() {
    var preferred = ["vwap", "rsi", "stop", "target", "trail", "timeExit", "volume", "trend", "reentry", "dailyLoss"];
    return preferred.filter(function (term) { return term in App2Learn.GLOSSARY; });
  }

  function renderQuiz(result) {
    var box = $("quizBox");
    if (!box) return;
    box.innerHTML = '<p class="muted">피드백과 용어 설명으로 문제 3개를 만들어요. 틀리면 같은 용어의 다른 문제나 기본 문제로 다시 풀 수 있어요.</p>' +
      '<button id="startQuiz" class="primary" type="button">퀴즈 시작</button>';
    $("startQuiz").addEventListener("click", function () { startQuiz(result); });
  }

  function startQuiz(result) {
    App2AI.quiz({ terms: quizTerms(), context: App2Rules.describe(state.rules) }).then(function (response) {
      state.quiz.questions = (response.questions || []).slice(0, 3);
      state.quiz.index = 0;
      state.quiz.first = 0;
      state.quiz.retry = 0;
      state.quiz.wrong = [];
      state.quiz.done = false;
      state.quiz.answered = false;
      state.quiz.current = null;
      renderQuizQuestion();
    }).catch(function () {
      $("quizBox").innerHTML = '<p class="status is-error">퀴즈를 만들지 못했어요. 잠시 뒤 다시 시도해 보세요.</p>';
    });
  }

  function renderQuizQuestion() {
    var box = $("quizBox");
    if (!box) return;
    if (!state.quiz.questions.length) { finishQuiz(); return; }
    if (state.quiz.index >= state.quiz.questions.length) { finishQuiz(); return; }
    var q = state.quiz.questions[state.quiz.index];
    state.quiz.current = q;
    state.quiz.answered = false;
    var options = q.options.map(function (option, i) {
      return '<button type="button" class="quiz-option" data-opt="' + i + '">' + esc(option) + "</button>";
    }).join("");
    box.innerHTML = '<p class="muted">' + (state.quiz.index + 1) + " / " + state.quiz.questions.length + "</p>" +
      "<h3>" + esc(q.question) + "</h3>" +
      '<div class="actions">' + options + "</div>" +
      '<div id="quizFeedback"></div>';
    box.querySelectorAll("[data-opt]").forEach(function (btn) {
      btn.addEventListener("click", function () { answerQuestion(Number(btn.dataset.opt)); });
    });
  }

  function answerQuestion(index) {
    if (state.quiz.answered) return;
    state.quiz.answered = true;
    var q = state.quiz.current;
    if (!q) return;
    var correct = Number(q.answer) === index;
    if (correct) state.quiz.first += 1;
    else {
      state.quiz.retry += 1;
      if (state.quiz.wrong.indexOf(q.term) < 0) state.quiz.wrong.push(q.term);
    }
    var feedback = $("quizFeedback");
    if (!feedback) return;
    var html = '<p class="' + (correct ? "pos" : "neg") + '">' + (correct ? "정답이에요." : "아직 아니에요.") + " " + esc(q.explanation) + "</p>";
    var isLast = state.quiz.index === state.quiz.questions.length - 1;
    html += '<div class="actions">';
    if (!correct) html += '<button id="retrySame" class="ghost" type="button">같은 용어 다른 문제</button>';
    html += '<button id="nextQ" class="primary" type="button">' + (isLast ? "결과 보기" : "다음 문제") + "</button>";
    html += "</div>";
    feedback.innerHTML = html;
    var retry = $("retrySame");
    if (retry) retry.addEventListener("click", function () { regenerateSameTerm(q.term); });
    $("nextQ").addEventListener("click", function () {
      if (isLast) finishQuiz();
      else { state.quiz.index += 1; renderQuizQuestion(); }
    });
  }

  function regenerateSameTerm(term) {
    var others = state.quiz.questions.map(function (q) { return q.term; }).filter(function (t) { return t !== term; });
    App2AI.quiz({ terms: [term].concat(others), context: "같은 용어의 다른 문제" }).then(function (response) {
      state.quiz.questions = (response.questions || []).slice(0, 3);
      state.quiz.index = 0;
      renderQuizQuestion();
    });
  }

  function finishQuiz() {
    if (state.quiz.done) return;
    state.quiz.done = true;
    var box = $("quizBox");
    if (!box) return;
    var wrong = state.quiz.wrong.map(function (t) { return App2Learn.GLOSSARY[t] ? App2Learn.GLOSSARY[t].name : t; }).join(", ") || "없음";
    box.innerHTML = "<h3>퀴즈 결과</h3>" +
      "<p>첫 시도 정답 " + state.quiz.first + " / " + state.quiz.questions.length + ", 재시도 정답 " + state.quiz.retry + "</p>" +
      '<p class="muted">틀린 용어: ' + esc(wrong) + " · 카드 열람 " + state.quiz.cardViews + "회</p>" +
      '<div class="actions"><button id="retryQuiz" class="ghost" type="button">다시 풀기</button></div>';
    var retry = $("retryQuiz");
    if (retry) retry.addEventListener("click", function () { startQuiz(state.lastTest); });
    App2Report.add("quiz", {
      type: "quiz",
      title: "퀴즈 기록",
      firstScore: state.quiz.first,
      retryScore: state.quiz.retry,
      total: state.quiz.questions.length,
      wrongTerms: state.quiz.wrong.slice(),
      cardViews: state.quiz.cardViews,
      explanation: state.quiz.explanation || "",
      decisionReason: ""
    });
  }

  function renderExplain() {
    var box = $("explainBox");
    if (!box) return;
    var terms = Object.keys(App2Learn.GLOSSARY);
    box.innerHTML = '<div class="controls">' +
      "<label>용어 <select id=\"explainTerm\">" + terms.map(function (t) { return '<option value="' + esc(t) + '">' + esc(App2Learn.GLOSSARY[t].name) + "</option>"; }).join("") + "</select></label>" +
      "<label>내 말로 설명 <input id=\"explainText\" type=\"text\" placeholder=\"예를 들어 VWAP은 거래량을 반영한 평균가라고 생각해요\"></label>" +
      "</div>" +
      '<button id="explainSubmit" class="primary" type="button">설명 보내기</button>' +
      '<div id="explainResult" class="spaced"></div>';
    $("explainSubmit").addEventListener("click", function () {
      var term = $("explainTerm").value;
      var text = $("explainText").value;
      var item = App2Learn.GLOSSARY[term] || {};
      var resultBox = $("explainResult");
      resultBox.innerHTML = '<p class="muted">보내는 중이에요...</p>';
      App2AI.explain({ term: term, meaning: item.meaning, confusion: item.confusion, studentExplanation: text }).then(function (response) {
        resultBox.innerHTML = '<div class="verdict ' + (num(response.understanding) >= 3 ? "good" : "check") + '">' +
          "<strong>이해도 " + num(response.understanding) + "/3</strong><p>" + esc(response.feedback) + "</p></div>" +
          "<h4>더 생각할 질문</h4><ul>" + (response.questions || []).map(function (q) { return "<li>" + esc(q) + "</li>"; }).join("") + "</ul>";
        state.quiz.explanation = text;
        if (state.quiz.done) saveQuizExplanation();
      }).catch(function () {
        resultBox.innerHTML = '<p class="status is-error">설명 요청을 보내지 못했어요. 기본 설명으로 봐 주세요.</p>';
      });
    });
  }

  function saveQuizExplanation() {
    var reports = App2Report.all();
    if (!reports.quizzes.length) return;
    var latest = reports.quizzes[0];
    latest.explanation = state.quiz.explanation || "";
    App2Report.add("quiz", latest);
  }

  /* AI 코치. app의 lab.js와 같은 흐름이에요: 진단 → 가설 → 고친 규칙 → 앱이 시험. 결과를 다시 보여주며 이어 가요.
     분석표와 규칙 문구는 app의 rules.js(Rules)를, 용어 카드는 app의 learn.js(Learn)를 그대로 써요. */
  var coach = { rounds: 0, tries: [], serial: 0, period: null };
  function ratio(x) { return (x > 0 ? "+" : "") + (x * 100).toFixed(2) + "%"; }
  function flat(x) { return (x * 100).toFixed(2) + "%"; }

  function clearRounds() {
    coach.serial += 1;
    coach.rounds = 0;
    coach.tries = [];
    $("coachRounds").innerHTML = "";
    $("coachStatus").innerHTML = "";
    $("coachRun").textContent = "지금 규칙 피드백 받기";
  }

  function toApp1(rules) {
    return Rules.clean({
      useVwap: rules.vwap ? 1 : 0, useTrend: rules.trend ? 1 : 0, volumeMultiple: rules.volume, breakout: rules.morning ? 1 : 0,
      rsiMax: rules.rsi, maxGap: rules.distance / 100, buyFrom: App2Engine.toMinutes(rules.buyStart) - 540, buyUntil: App2Engine.toMinutes(rules.buyEnd) - 540,
      maxEntries: rules.maxTrades, stopLoss: -rules.stop / 100, target: rules.target / 100, trail: rules.trail / 100, maxHold: rules.timeExit
    });
  }

  function fromApp1(rule) {
    var percent = function (x) { return Number((x * 100).toFixed(3)); };
    return App2Rules.normalize({
      vwap: !!rule.useVwap, trend: !!rule.useTrend, volume: rule.volumeMultiple, morning: !!rule.breakout,
      rsi: rule.rsiMax, distance: percent(rule.maxGap), buyStart: Rules.at(rule.buyFrom), buyEnd: Rules.at(rule.buyUntil),
      maxTrades: rule.maxEntries, stop: -percent(rule.stopLoss), target: percent(rule.target), trail: percent(rule.trail), timeExit: rule.maxHold
    });
  }

  function coachPeriod() {
    if (coach.period) return coach.period;
    var data = state.data;
    coach.period = {
      stocks: data.stocks.map(function (stock) {
        return stock.days.map(function (day) {
          var bars = new Array(371).fill(null);
          day.bars.forEach(function (b) { if (b.t >= 540 && b.t <= 910) bars[b.t - 540] = [b.o, b.h, b.l, b.c, b.v]; });
          return bars;
        });
      }),
      names: data.stocks.map(function (stock) { return stock.name; }),
      dates: data.days, count: data.days.length, split: Math.round(data.days.length * 2 / 3)
    };
    return coach.period;
  }

  function coachLab(rules) {
    var p = coachPeriod(), rule = toApp1(rules), r = Rules.backtest(p, rule);
    return { p: p, rule: rule, r: r, a: Rules.analyze(p, r) };
  }

  // 여기 나온 숫자를 그대로 AI 코치에게 보내요.
  function coachReport(lab) {
    var a = lab.a;
    return ["앞 " + a.days + "일 수익률 " + ratio(lab.r.train),
      "앞 " + a.days + "일 동안 " + a.count + "번 사고팔아 승률은 " + flat(a.winRate) + "예요.",
      a.payoff ? "이긴 거래는 평균 " + flat(a.averageWin) + ", 진 거래는 평균 " + flat(a.averageLoss) + "라서 손익비는 " + a.payoff.toFixed(2) + "예요." : null,
      a.stops ? "손절 " + a.stops + "건 중 " + a.stopsBack + "건은 판 뒤 산 가격 위로 돌아왔어요. 휩쏘일 수 있어요." : null,
      a.losses ? "진 거래 " + a.losses + "건 중 " + a.lossesOnceUp + "건은 한때 0.7% 넘게 올랐어요." : null,
      "수수료와 세금으로 낸 비용은 " + Learn.won(a.cost) + "이에요."
    ].filter(Boolean).concat(a.groups.map(function (g) {
      return g.name + ": " + g.rows.map(function (x) { return x.key + " " + x.count + "건 승률 " + flat(x.win) + " 평균 " + flat(x.rate); }).join(" / ");
    })).join("\n");
  }

  function tryLine(lab) {
    return Rules.text(lab.rule) + " → 앞 " + lab.p.split + "일 " + ratio(lab.r.train) + ", " + lab.r.trainCount + "번 사고팖";
  }

  function card(key, name) { return '<button type="button" class="link" data-card="' + esc(key) + '">' + esc(name) + "</button>"; }

  // 글에 나온 용어를 카드로 이어요. 같은 글에서는 처음 한 번만요.
  function linked(sentence) {
    var seen = {};
    return Learn.split(sentence).map(function (x) {
      if (!x.key || seen[x.key]) return esc(x.text);
      seen[x.key] = true;
      return card(x.key, x.text);
    }).join("");
  }

  function bindCoach() {
    $("coachRun").addEventListener("click", runCoach);
  }

  // 서버가 꺼져 있을 때 연 화면이면 app의 파일이 빠져 있어요. 버튼을 누를 때 빠진 것만 다시 불러와요.
  async function loadCoachFiles() {
    var files = [["BotEngine", "engine"], ["Rules", "rules"], ["Learn", "learn"]];
    for (var i = 0; i < files.length; i += 1) {
      if (window[files[i][0]]) continue;
      await new Promise(function (done) {
        var script = document.createElement("script");
        script.src = "app1/" + files[i][1] + ".js?t=" + Date.now();
        script.onload = script.onerror = done;
        document.head.appendChild(script);
      });
      if (!window[files[i][0]]) return false;
    }
    return true;
  }

  async function runCoach() {
    if (!state.data) return;
    var status = $("coachStatus"), button = $("coachRun"), started = Date.now();
    if (!(await loadCoachFiles())) {
      var here = location.protocol.startsWith("http") ? location.host + "은 AI 코치가 없는 예전 서버예요." : "파일로 직접 열어서 AI 코치를 쓸 수 없어요.";
      status.innerHTML = '<p class="status is-error">' + esc(here) + ' <a href="http://127.0.0.1:8766/">http://127.0.0.1:8766/</a> 에서 열어 주세요.</p>';
      return;
    }
    if (!state.lastTest) testNow();
    var before = coachLab(state.rules);
    if (!before.a.count) { status.innerHTML = "<p>앞 40일에 거래가 없어서 볼 기록이 없어요. 사는 조건을 줄여 주세요.</p>"; return; }
    if (!coach.tries.length) coach.tries.push(tryLine(before));
    var mine = coach.serial;
    button.disabled = true;
    var tick = function () { status.innerHTML = "<p>AI가 앞 " + before.p.split + "일의 거래 " + before.a.count + "건을 분석하고 있어요. 보통 30초쯤 걸려요. (" + Math.round((Date.now() - started) / 1000) + "초)</p>"; };
    tick();
    var timer = setInterval(tick, 1000);
    try {
      var answer = await App2AI.coach({ rule: before.rule, report: coachReport(before), tries: coach.tries, wish: $("coachWish").value.trim() });
      if (mine !== coach.serial) { status.innerHTML = "<p>그사이 규칙을 바꿔서 답을 쓰지 않았어요. 다시 눌러 주세요.</p>"; return; }
      state.rules = fromApp1(Rules.clean(answer.rule));
      renderRules();
      markRuleChanged();
      testNow();
      var after = coachLab(state.rules);
      coach.tries.push(tryLine(after));
      coach.rounds += 1;
      showRound(answer, before, after);
      status.innerHTML = "";
      button.textContent = "이 결과로 한 번 더 피드백 받기";
      saveCoach(answer, before, after);
    } catch (error) {
      status.innerHTML = '<p class="status is-error"><strong>피드백을 받지 못했어요.</strong> ' + esc(error.message) + "</p>";
    } finally {
      clearInterval(timer);
      button.disabled = false;
    }
  }

  function showRound(answer, before, after) {
    var split = after.p.split, rest = after.p.count - split, better = after.r.train > before.r.train;
    var box = document.createElement("article");
    box.className = "coach-round";
    box.innerHTML = '<h3 tabindex="-1">' + coach.rounds + "번째 피드백</h3><dl>" +
      "<dt>왜 잃었나</dt>" + answer.findings.map(function (f) { return "<dd>" + linked(f.what) + '<span class="proof">근거: ' + linked(f.evidence) + "</span></dd>"; }).join("") +
      "<dt>가설</dt><dd>" + linked(answer.hypothesis) + "</dd>" +
      "<dt>바꾼 규칙</dt>" + Rules.changes(before.rule, after.rule).map(function (c) { return "<dd>" + card(c.knob.term, c.knob.name) + ": " + esc(c.from) + " → <strong>" + esc(c.to) + "</strong></dd>"; }).join("") +
      "<dt>틀릴 수 있는 이유</dt><dd>" + linked(answer.watch) + "</dd></dl>" +
      '<p class="conclusion"><strong>앱이 시험한 결과</strong>앞 ' + split + "일은 " + ratio(before.r.train) + "에서 " + ratio(after.r.train) + "로 " + (better ? "나아졌고" : "나아지지 않았고") +
      ", AI가 못 본 뒤 " + rest + "일은 " + ratio(before.r.test) + "에서 " + ratio(after.r.test) + "가 됐어요." +
      (after.r.trainCount < 40 ? " 앞 " + split + "일에 " + after.r.trainCount + "번만 사고팔아서 우연일 수 있어요." : "") + "</p>" +
      (coach.rounds === 1 ? '<p class="tiny muted">Upstage ' + esc(answer.model) + "가 썼어요. 거래 분석표만 보내고 시세는 보내지 않았어요. 근거의 숫자는 분석표에 있는 것만 보여줘요.</p>" : "");
    $("coachRounds").appendChild(box);
    box.querySelector("h3").focus({ preventScroll: true });
    box.scrollIntoView({ block: "nearest" });
  }

  function saveCoach(answer, before, after) {
    var stats = function (lab) { return { learning: lab.r.train * 100, confirmation: lab.r.test * 100, full: lab.r.all * 100, trades: lab.r.count }; };
    fetch("api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coaches: [{ id: "coach-" + Date.now(), type: "coach", title: "AI 코치", createdAt: new Date().toISOString(), rule: state.rules, ruleSummary: App2Rules.describe(state.rules), before: stats(before), after: stats(after), hypothesis: answer.hypothesis, model: answer.model }] })
    }).catch(function () { /* 기록을 못 남겨도 화면은 그대로 써요 */ });
  }

  function applyRule(rules) {
    state.rules = App2Rules.normalize(rules);
    renderRules();
    activateTab("live");
    loadLive(true);
    toast("규칙을 오늘 모의매매에 적용했어요.");
  }

  function saveTest(result) {
    var record = testRecord(result);
    App2Report.add("test", record);
    fetch("api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tests: [record] })
    }).catch(function () { /* local fallback */ });
  }

  function testNow() {
    var result = App2Engine.backtest(state.data, state.rules, {});
    result.verdict = App2Engine.makeVerdict(result);
    result.conclusion = App2Engine.makeConclusion(result);
    saveTest(result);
    renderTestResult(result);
  }

  function bindTestActions() {
    $("runTest").addEventListener("click", function () {
      if (!state.data) return;
      var button = $("runTest");
      button.disabled = true;
      clearRounds();
      setLoading(true);
      setStatus($("testStatus"), "60일 규칙을 돌리는 중이에요...", "ok");
      setTimeout(function () {
        try {
          testNow();
          setStatus($("testStatus"), "테스트를 마쳤어요. 결과를 아래에서 확인해 보세요.", "ok");
        } catch (error) {
          setStatus($("testStatus"), "테스트 중 문제가 생겼어요: " + error.message, "error");
        } finally {
          button.disabled = false;
          setLoading(false);
        }
      }, 30);
    });
  }

  function populateDay() {
    var stockSelect = $("dayStock");
    stockSelect.innerHTML = state.data.stocks.map(function (stock) {
      return '<option value="' + esc(stock.symbol) + '">' + esc(stock.name) + " (" + esc(stock.symbol) + ")</option>";
    }).join("");
    $("dayDate").max = state.data.days[state.data.days.length - 1];
    $("dayDate").value = state.data.days[state.data.days.length - 1];
  }

  function dayRecord(output, rules) {
    var result = output.result;
    return {
      type: "live",
      title: "하루 평가",
      date: output.prepared.day.date,
      source: "하루 실행",
      rule: rules,
      ruleSummary: App2Rules.describe(rules),
      total: result.equity,
      pnl: result.pnl,
      trades: result.trades.length,
      noConditions: output.noConditions.pnl,
      noCost: output.noCost.pnl,
      hold: output.hold.returnPct
    };
  }

  function runDay() {
    if (!state.data) return;
    var symbol = $("dayStock").value;
    var date = $("dayDate").value;
    var rules = $("dayRule").value === "default" ? App2Rules.defaults() : state.rules;
    var output = App2Engine.runDay(state.data, symbol, date, rules, {});
    App2Report.add("live", dayRecord(output, rules));
    renderDayResult(output, rules);
  }

  function renderDayResult(output, rules) {
    var result = output.result;
    var el = $("dayResult");
    el.innerHTML =
      '<div class="hero">' +
        '<div class="card">' +
          "<h2>" + esc(output.stock.name) + " · " + esc(output.prepared.day.date) + "</h2>" +
          '<div class="big ' + (result.pnl > 0 ? "positive" : result.pnl < 0 ? "negative" : "") + '">' + pct((result.pnl / 10000000) * 100) + "</div>" +
          '<div class="muted">손익 ' + won(result.pnl) + " · 최종 현금 " + won(result.finalCash) + "</div>" +
          '<div class="badges"><span class="badge">체결 ' + result.trades.length + "회</span>" +
          '<span class="badge">상태 ' + esc(result.status) + "</span>" +
          (result.partial ? '<span class="badge warn">' + esc(result.partial) + "</span>" : "") +
          "</div>" +
          (result.partial || result.prepared.gap ? '<p class="status is-warn">데이터가 빠진 구간은 새로 매수하지 않고, 보유 중이면 미청산으로 표시해요.</p>' : "") +
        "</div>" +
        '<div class="card"><h2>비교</h2>' +
          dayComparisonTable(output) +
        "</div>" +
      "</div>" +
      '<div class="card"><h2>가격 차트</h2><div class="chart-box">' + priceChart(output.prepared, result.trades) + "</div>" +
      '<div class="chart-legend"><span><span class="legend-swatch" style="background:#1d5bd6"></span>매수</span><span><span class="legend-swatch" style="background:#b3261e"></span>매도</span></div></div>' +
      '<div class="card"><h2>판정/손익 표</h2>' + dayTable(output) + "</div>" +
      '<div class="card"><h2>시간별 기록</h2>' + hourlyTable(output.hourly) + "</div>" +
      '<div class="card"><h2>체결 기록</h2>' + dayTradesTable(result.trades) + "</div>" +
      '<div class="card"><h2>규칙표</h2>' + ruleDetailTable(rules) + "</div>";
  }

  function dayComparisonTable(output) {
    var rows = [
      { label: "이 규칙", value: (output.result.pnl / 10000000) * 100, trades: output.result.trades.length },
      { label: "조건 없이 사기", value: (output.noConditions.pnl / 10000000) * 100, trades: output.noConditions.trades.length },
      { label: "비용 안 냈다면", value: (output.noCost.pnl / 10000000) * 100, trades: output.noCost.trades.length },
      { label: "그냥 보유", value: output.hold.returnPct, trades: 0 }
    ];
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th>구분</th><th class="num">손익률</th><th class="num">거래 수</th></tr></thead><tbody>' +
      rows.map(function (row) {
        return '<tr><td>' + esc(row.label) + '</td><td class="num ' + pctClass(row.value) + '">' + pct(row.value) + '</td><td class="num">' + row.trades + "회</td></tr>";
      }).join("") +
      "</tbody></table></div>";
  }

  function dayTable(output) {
    var result = output.result;
    return '<div class="detail-grid">' +
      detailItem("시작 현금", won(10000000)) +
      detailItem("최종 현금", won(result.finalCash)) +
      detailItem("손익", won(result.pnl)) +
      detailItem("체결 수", result.trades.length + "회") +
      detailItem("마지막 가격", won(result.endPrice)) +
      detailItem("상태", esc(result.status)) +
      "</div>";
  }

  function hourlyTable(hours) {
    if (!hours || !hours.length) return '<p class="muted">시간별 기록이 없어요.</p>';
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th>시간</th><th class="num">진입</th><th class="num">청산</th><th class="num">손익</th><th>이벤트</th></tr></thead><tbody>' +
      hours.map(function (h) {
        var events = h.events.map(function (e) { return e.type + (e.reason ? ":" + e.reason : ""); }).join(", ") || "-";
        return "<tr><td>" + esc(h.label) + "</td><td class=\"num\">" + h.entries + "</td><td class=\"num\">" + h.exits + "</td><td class=\"num " + pctClass(h.pnl) + "\">" + won(h.pnl) + "</td><td>" + esc(events) + "</td></tr>";
      }).join("") +
      "</tbody></table></div>";
  }

  function dayTradesTable(trades) {
    if (!trades.length) return '<p class="muted">체결이 없어요.</p>';
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th>진입</th><th>청산</th><th>수량</th><th>진입가</th><th>청산가</th><th>이유</th><th class="num">손익</th></tr></thead><tbody>' +
      trades.map(function (t) {
        return "<tr><td class=\"nowrap\">" + esc(fmtTime(t.entryMinute)) + "</td><td class=\"nowrap\">" + esc(fmtTime(t.exitMinute)) + "</td>" +
          "<td class=\"num\">" + t.shares + "</td><td class=\"num\">" + won(t.entryPrice) + "</td><td class=\"num\">" + won(t.exitPrice) + "</td>" +
          "<td>" + esc(t.exitReason) + '</td><td class="num ' + pctClass(t.pnl) + '">' + won(t.pnl) + "</td></tr>";
      }).join("") +
      "</tbody></table></div>";
  }

  function formatRuleValue(key, value) {
    if (key === "vwap" || key === "trend" || key === "morning") return value ? "켬" : "끔";
    if (key === "volume") return value + "배";
    if (key === "rsi") return Number(value) ? Number(value) + "% 이상 회피" : "끔";
    if (key === "distance") return Number(value) ? Number(value) + "% 초과 회피" : "끔";
    if (key === "stop") return value + "%";
    if (key === "target") return "+" + value + "%";
    if (key === "trail") return Number(value) ? value + "%" : "끔";
    if (key === "timeExit") return Number(value) ? value + "분" : "끔";
    if (key === "maxTrades") return value + "회";
    return String(value);
  }

  function ruleDetailTable(rules) {
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th>항목</th><th>값</th><th>설명</th></tr></thead><tbody>' +
      App2Rules.RULES.map(function (rule) {
        return "<tr><td>" + esc(rule.label) + "</td><td>" + esc(formatRuleValue(rule.key, rules[rule.key])) + "</td><td class=\"muted\">" + esc(rule.desc) + "</td></tr>";
      }).join("") +
      "</tbody></table></div>";
  }

  function detailItem(label, value) {
    return '<div class="detail-item"><div class="k">' + esc(label) + '</div><div class="v">' + esc(value) + "</div></div>";
  }

  function bindDay() {
    $("runDay").addEventListener("click", runDay);
  }

  function liveMini(snapshot) {
    var raw = {
      days: [snapshot.date],
      stocks: snapshot.stocks.map(function (stock) {
        return { symbol: stock.symbol, name: stock.name, days: [[snapshot.date, stock.bars]] };
      })
    };
    return App2Engine.normalizeData(raw);
  }

  function snapshotFromLatest() {
    if (window.APP2_LIVE_SNAPSHOT) return window.APP2_LIVE_SNAPSHOT;
    var last = state.data.days[state.data.days.length - 1];
    var stock = state.data.stocks[0];
    var day = stock.days[stock.days.length - 1];
    return {
      date: last,
      asOf: last + "T15:10:00+09:00",
      source: "토스증권 1분봉(최근 거래일)",
      stocks: state.data.stocks.map(function (s) {
        var d = s.days[s.days.length - 1];
        return { symbol: s.symbol, name: s.name, date: last, bars: d.bars.map(function (b) { return [b.t, b.o, b.h, b.l, b.c, b.v]; }) };
      })
    };
  }

  async function loadLive(force) {
    try {
      await loadLiveInner(force);
    } catch (error) {
      setStatus($("liveStatus"), "실시간 화면 오류: " + error.message, "error");
    }
  }

  async function loadLiveInner(force) {
    if (!state.data) return;
    setStatus($("liveStatus"), "실시간/저장 데이터를 불러오는 중이에요...");
    var snapshot = null;
    var source = "연습용 스냅샷";
    try {
      var response = await fetch("api/live?_=" + Date.now(), { cache: "no-store" });
      if (response.ok) {
        var data = await response.json();
        if (data && data.stocks && data.stocks.length) {
          snapshot = data;
          source = data.source || "서버";
        }
      }
    } catch (e) { /* offline fallback */ }
    if (!snapshot) snapshot = snapshotFromLatest();

    var mini = liveMini(snapshot);
    var results = App2Engine.liveSnapshots(mini, state.rules, 15 * 60 + 10);
    state.live = { snapshot: snapshot, mini: mini, results: results, source: source };
    renderLive();
    var isPractice = source === "practice-data";
    var isToss = source === "토스증권 1분봉" || source === "토스증권 1분봉(최근 거래일)";
    var isOffline = !isPractice && !isToss && source !== "서버" && source !== "local";
    var feedLive = snapshot.live !== false;
    var updatedTime = String(snapshot.asOf || snapshot.updated || "").slice(11, 16);
    var prefix = isOffline ? "서버/실데이터가 없어 " : isPractice ? "서버의 연습용 스냅샷 기준이에요. " : isToss ? "저장된 토스 스냅샷 기준이에요. " : "";
    var note = isOffline || isPractice ? "실시간 시세가 아니라 연습용 데이터예요." : isToss ? (feedLive ? "10초마다 최신 봉을 다시 계산해요." : "마지막 업데이트 " + (updatedTime || "-") + " 기준 스냅샷이에요.") : "10초마다 최신 봉을 다시 계산해요.";
    setStatus($("liveStatus"), prefix + snapshot.source + " 기준이에요. " + snapshot.date + " " + (updatedTime || String(snapshot.asOf || "").slice(11, 16)) + " · " + note, isOffline ? "is-error" : "ok");
    if (force) saveLive(false);
  }

  function renderLive() {
    if (!state.live) return;
    var results = state.live.results;
    var start = 100000000;
    var total = results.reduce(function (sum, item) { return sum + item.result.equity; }, 0);
    var pnl = total - start;
    var defaultResults = App2Engine.liveSnapshots(state.live.mini, App2Rules.defaults(), 15 * 60 + 10);
    var defaultTotal = defaultResults.reduce(function (sum, item) { return sum + item.result.equity; }, 0);
    var hold = App2Engine.runHold(state.live.mini, {});
    var trades = [];
    var fills = [];
    results.forEach(function (item) {
      item.result.trades.forEach(function (t) { trades.push(t); });
      (item.result.fills || []).forEach(function (f) { fills.push(f); });
    });

    $("liveRule").innerHTML = '<div class="rule-summary"><span>' + esc(App2Rules.describe(state.rules)) + "</span>" +
      '<span class="badge">종목 ' + results.length + "개</span></div>" +
      '<div class="detail-grid" style="margin-top:10px">' +
      detailItem("사기 시작", state.rules.buyStart) +
      detailItem("사기 끝", state.rules.buyEnd) +
      detailItem("하루 횟수", String(state.rules.maxTrades)) +
      detailItem("손절/익절", state.rules.stop + "% / +" + state.rules.target + "%") +
      detailItem("추적/시간 청산", (Number(state.rules.trail) ? state.rules.trail + "%" : "끔") + " / " + (Number(state.rules.timeExit) ? state.rules.timeExit + "분" : "끔")) +
      "</div>";

    $("liveSummary").innerHTML =
      '<div class="live-stat"><div class="k">총액</div><div class="v">' + won(total) + "</div></div>" +
      '<div class="live-stat"><div class="k">손익</div><div class="v ' + pctClass(pnl) + '">' + won(pnl) + "</div></div>" +
      '<div class="live-stat"><div class="k">기본 규칙 총액</div><div class="v">' + won(defaultTotal) + "</div></div>" +
      '<div class="live-stat"><div class="k">그냥 보유</div><div class="v">' + won(hold.finalCash) + "</div></div>" +
      '<div class="live-stat"><div class="k">체결(전체)</div><div class="v">' + fills.length + "회</div></div>";

    var rows = results.map(function (item, index) {
      var result = item.result;
      var prepared = item.prepared;
      var last = prepared.bins[prepared.bins.length - 1];
      var first = prepared.bars[0];
      var change = first ? ((result.currentPrice - first.o) / first.o) * 100 : 0;
      var volMult = last.volPrev20 ? last.v / last.volPrev20 : 0;
      var entries = result.events.filter(function (e) { return e.type === "entry"; });
      var lastEntry = entries.length ? entries[entries.length - 1] : null;
      var conditions = result.status === "보유" ? (lastEntry ? lastEntry.reason : "—") : "—";
      var stockPnl = result.pnl;
      return "<tr><td>" + esc(item.stock.name) + "<br><span class=\"tiny muted\">" + esc(item.stock.symbol) + "</span></td>" +
        '<td class="num">' + won(result.currentPrice) + "</td>" +
        '<td class="num ' + pctClass(change) + '">' + pct(change) + "</td>" +
        '<td class="num">' + won(last.vwap) + "</td>" +
        '<td class="num">' + (last.last5 > last.prev20 ? "상승" : "하락") + "</td>" +
        '<td class="num">' + volMult.toFixed(2) + "배</td>" +
        '<td class="num">' + num(last.rsi).toFixed(1) + "</td>" +
        "<td>" + esc(conditions) + "</td>" +
        "<td>" + esc(result.status) + "</td>" +
        '<td class="num ' + pctClass(stockPnl) + '">' + won(stockPnl) + "</td></tr>";
    }).join("");
    $("liveTable").innerHTML = rows || '<tr><td colspan="10" class="muted">표시할 종목이 없어요.</td></tr>';

    $("liveTrades").innerHTML = trades.length
      ? trades.slice(0, 20).map(function (t) {
          return '<div class="small-item"><strong>' + esc(t.name || t.symbol) + "</strong> " + esc(fmtTime(t.entryMinute)) + " → " + esc(fmtTime(t.exitMinute)) +
            " · " + won(t.pnl) + ' <span class="tiny muted">(' + esc(t.exitReason) + ")</span></div>";
        }).join("")
      : '<p class="muted">아직 체결이 없어요.</p>';

    $("liveDetail").innerHTML = '<div class="detail-grid">' +
      detailItem("VWAP 조건", state.rules.vwap ? "켬" : "끔") +
      detailItem("최근 흐름", state.rules.trend ? "켬" : "끔") +
      detailItem("거래량", String(state.rules.volume) + (Number(state.rules.volume) ? "배" : "")) +
      detailItem("오전 고점", state.rules.morning ? "켬" : "끔") +
      detailItem("RSI 회피", String(state.rules.rsi)) +
      detailItem("평균가 거리", String(state.rules.distance)) +
      detailItem("손절", state.rules.stop + "%") +
      detailItem("익절", "+" + state.rules.target + "%") +
      detailItem("추적 손절", Number(state.rules.trail) ? state.rules.trail + "%" : "끔") +
      detailItem("시간 청산", Number(state.rules.timeExit) ? state.rules.timeExit + "분" : "끔") +
      "</div>";

    renderLiveSummary();
  }

  function wonShort(value) {
    var n = Math.round(Number(value) || 0);
    var sign = n < 0 ? "-" : "";
    var abs = Math.abs(n);
    if (abs >= 100000000) {
      var eok = Math.floor(abs / 100000000);
      var rest = abs % 100000000;
      return sign + eok + "억" + (rest ? " " + won(rest) : "원");
    }
    return sign + won(n);
  }

  function signedWon(value) {
    var n = Number(value) || 0;
    return (n > 0 ? "+" : n < 0 ? "-" : "") + wonShort(Math.abs(n));
  }

  function liveSummaryNumbers() {
    if (!state.live) return null;
    var results = state.live.results;
    var start = 100000000;
    var total = results.reduce(function (sum, item) { return sum + item.result.equity; }, 0);
    var trades = [];
    var fills = [];
    var ranked = [];
    results.forEach(function (item) {
      item.result.trades.forEach(function (trade) { trades.push(trade); });
      (item.result.fills || []).forEach(function (fill) { fills.push(fill); });
      var pnl = item.result.pnl;
      if (pnl !== 0) ranked.push({ name: item.stock.name, pnl: pnl });
    });
    ranked.sort(function (a, b) { return b.pnl - a.pnl; });
    var lastMinute = results.length && results[0].prepared && results[0].prepared.bins.length
      ? results[0].prepared.bins[results[0].prepared.bins.length - 1].t
      : 0;
    return {
      results: results,
      total: total,
      pnl: total - start,
      trades: trades,
      fills: fills,
      buys: fills.filter(function (fill) { return fill.side === "BUY"; }).length,
      sells: fills.filter(function (fill) { return fill.side === "SELL"; }).length,
      ranked: ranked,
      holdings: results.filter(function (item) { return item.result.status === "보유"; }).length,
      partial: lastMinute > 0 && lastMinute < 910
    };
  }

  function liveSummaryText(numbers) {
    if (!numbers.results.length) return "지금은 모의매매에 쓸 종목 데이터가 없어요. 잠시 뒤 다시 새로고침해 주세요.";
    var direction = numbers.pnl > 0 ? "앞서 있어요" : numbers.pnl < 0 ? "뒤져 있어요" : "같아요";
    var amount = wonShort(Math.abs(numbers.pnl));
    var pctText = pct(numbers.pnl / 100000000 * 100);
    var base = "오늘은 10개 종목을 각각 1,000만원씩, 합계 1억원으로 모의매매했어요. 지금 총액은 " + wonShort(numbers.total) + "이라 시작보다 " + amount + "(" + pctText + ") " + direction + ".";
    var holding = numbers.holdings ? numbers.holdings + "개 종목은 아직 보유 중이에요." : "아직 보유 중인 종목은 없어요.";
    var fillText = numbers.fills.length
      ? "매수 " + numbers.buys + "번·매도 " + numbers.sells + "번(체결 " + numbers.fills.length + "회)"
      : "체결이 없었고";
    if (!numbers.trades.length) {
      if (numbers.holdings) {
        return base + " " + fillText + ", 완료 거래는 아직 없어요. " + holding + " 장이 끝나면 가격이 움직이는 만큼 결과가 달라질 수 있어요.";
      }
      return base + " " + fillText + ", 완료 거래도 없고 보유 중인 종목도 없어요. 장이 끝나면 가격이 움직이는 만큼 결과가 달라질 수 있어요.";
    }
    var best = numbers.ranked[0];
    var worst = numbers.ranked[numbers.ranked.length - 1];
    var picks = [];
    if (best && best.pnl > 0) picks.push("가장 앞선 종목은 " + best.name + "(" + signedWon(best.pnl) + ")");
    if (worst && worst.pnl < 0 && worst.name !== best.name) picks.push("가장 뒤진 종목은 " + worst.name + "(" + signedWon(worst.pnl) + ")");
    if (!picks.length && numbers.ranked.length) {
      picks.push("가장 눈에 띄는 종목은 " + numbers.ranked[0].name + "(" + signedWon(numbers.ranked[0].pnl) + ")");
    }
    var detail = picks.length ? picks.join(", ") + "예요." : "평가손익이 0원인 종목만 있어요.";
    var text = base + " " + fillText + ", 완료 거래 " + numbers.trades.length + "회였고, " + holding + " " + detail;
    if (numbers.partial) text += " 아직 장이 끝나지 않아서 보유 중인 종목의 평가손익은 마지막에 달라질 수 있어요.";
    return text;
  }

  function renderLiveSummary() {
    var box = $("liveTopSummary");
    if (!box || !state.live) return;
    var numbers = liveSummaryNumbers();
    if (!numbers) return;
    var snapshot = state.live.snapshot || {};
    var practice = state.live.source === "practice-data";
    var saved = snapshot.live === false;
    var sourceLabel = practice ? "연습용 스냅샷" : saved ? "저장된 스냅샷" : "실시간 시세";
    var asOf = String(snapshot.asOf || snapshot.updated || "").slice(11, 16);
    var meta = [snapshot.date || "-", asOf ? asOf + " 기준" : "", sourceLabel, "10종목"].filter(Boolean).join(" · ");
    $("liveTopMeta").textContent = meta;
    $("liveTopText").textContent = liveSummaryText(numbers);
    $("liveTopStats").innerHTML =
      '<div class="top-stat"><div class="k">총액</div><div class="v">' + wonShort(numbers.total) + "</div></div>" +
      '<div class="top-stat"><div class="k">손익</div><div class="v ' + pctClass(numbers.pnl) + '">' + signedWon(numbers.pnl) + "</div></div>" +
      '<div class="top-stat"><div class="k">매수/매도</div><div class="v">' + numbers.buys + " / " + numbers.sells + "</div></div>" +
      '<div class="top-stat"><div class="k">보유 중</div><div class="v">' + numbers.holdings + "종목</div></div>";
    box.hidden = false;
  }

  function saveLive(quiet) {
    if (!state.live) return;
    var snapshot = state.live.snapshot;
    var id = "live-" + snapshot.date + "-" + App2Rules.summarize(state.rules);
    var results = state.live.results;
    App2Report.add("live", {
      id: id,
      type: "live",
      title: "모의매매",
      date: snapshot.date,
      source: state.live.source,
      rule: state.rules,
      ruleSummary: App2Rules.describe(state.rules),
      total: results.reduce(function (sum, item) { return sum + item.result.equity; }, 0),
      pnl: results.reduce(function (sum, item) { return sum + item.result.pnl; }, 0),
      trades: results.reduce(function (sum, item) { return sum + item.result.trades.length; }, 0),
      stocks: results.map(function (item) {
        return { symbol: item.stock.symbol, name: item.stock.name, equity: item.result.equity, pnl: item.result.pnl, trades: item.result.trades.length };
      })
    });
    if (!quiet) toast("모의매매 결과를 저장했어요.");
  }

  function bindLive() {
    $("liveRefresh").addEventListener("click", function () { loadLive(true); });
    $("liveSave").addEventListener("click", function () { saveLive(false); });
    $("liveAuto").addEventListener("change", function () {
      if (state.liveTimer) clearInterval(state.liveTimer);
      if (this.checked) state.liveTimer = setInterval(function () { loadLive(false); }, 10000);
    });
  }

  function bindGlossary() {
    document.addEventListener("click", function (event) {
      var trigger = event.target.closest("[data-term]");
      if (trigger) {
        openGlossary(trigger.dataset.term);
        return;
      }
      var cardButton = event.target.closest("[data-card]");
      if (cardButton) {
        openCard(cardButton.dataset.card);
        return;
      }
      if (event.target.closest("#glossaryClose")) closeGlossary();
      if (event.target.id === "glossaryModal") closeGlossary();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !$("glossaryModal").hidden) closeGlossary();
    });
  }

  function openGlossary(term) {
    var item = App2Learn.GLOSSARY[term];
    if (!item) return;
    state.quiz.cardViews += 1;
    state.glossaryViews[term] = (state.glossaryViews[term] || 0) + 1;
    $("glossaryTerm").textContent = item.name;
    $("glossaryBody").innerHTML = "<dl>" +
      "<dt>짧은 뜻</dt><dd>" + esc(item.short) + "</dd>" +
      "<dt>뜻</dt><dd>" + esc(item.meaning) + "</dd>" +
      "<dt>헷갈리기 쉬운 점</dt><dd>" + esc(item.confusion) + "</dd>" +
      "<dt>오늘의 예</dt><dd>" + esc(item.example) + "</dd>" +
      "</dl>";
    $("glossaryModal").hidden = false;
  }

  // 코치 글의 용어는 app의 카드로 보여줘요.
  function openCard(key) {
    var item = Learn.cards[key];
    if (!item) return;
    state.quiz.cardViews += 1;
    $("glossaryTerm").textContent = item.title;
    $("glossaryBody").innerHTML = "<dl><dt>뜻</dt><dd>" + esc(item.meaning({ config: toApp1(state.rules) })) + "</dd><dt>헷갈리기 쉬운 점</dt><dd>" + esc(item.care) + "</dd></dl>";
    $("glossaryModal").hidden = false;
  }

  function closeGlossary() {
    $("glossaryModal").hidden = true;
  }

  function init() {
    document.title = "앱2 · init";
    var initH1 = document.querySelector("h1");
    if (initH1) initH1.textContent = "가상 매매 학습 (init)";
    window.addEventListener("error", function (event) {
      var h = document.querySelector("h1");
      if (h) h.textContent = "JS ERROR: " + event.message;
    });
    state.rules = App2Rules.defaults();
    bindTabs();
    bindRules();
    bindTestActions();
    bindCoach();
    bindDay();
    bindLive();
    bindGlossary();
    setLoading(true);

    App2Report.init();

    try {
      loadData();
    } catch (error) {
      setLoading(false);
      showFatal(error.message);
      return;
    }

    renderDataInfo();
    renderRules();
    try {
      populateDay();
    } catch (error) {
      setStatus($("testStatus"), "하루 탭을 준비하지 못했어요: " + error.message, "error");
    }
    setStatus($("testStatus"), "초기화 완료 · 탭 " + (location.hash || "test") + " · 종목 " + state.data.stocks.length);
    setLoading(false);

    try {
      var hash = (location.hash || "").replace("#", "");
      activateTab(hash || "test");
      if (hash !== "live") loadLive(false);
    } catch (error) {
      setStatus($("testStatus"), "탭을 열지 못했어요: " + error.message, "error");
    }

    if (state.liveTimer) clearInterval(state.liveTimer);
    state.liveTimer = setInterval(function () {
      if (!$("liveAuto").checked) return;
      if (document.querySelector(".tab.is-active") && document.querySelector(".tab.is-active").dataset.tab !== "live") return;
      loadLive(false);
    }, 10000);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
