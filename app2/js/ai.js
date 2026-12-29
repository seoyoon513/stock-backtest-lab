(function (global) {
  "use strict";

  async function post(path, payload) {
    try {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 12000);
      var r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!r.ok) return null;
      return await r.json();
    } catch (e) {
      return null;
    }
  }

  function pickTerms(terms) {
    var out = [];
    (terms || []).forEach(function (t) {
      if (global.App2Learn && global.App2Learn.GLOSSARY[t] && out.indexOf(t) < 0) out.push(t);
    });
    return out.slice(0, 3);
  }

  // 코치는 app과 같은 Upstage AI만 써요. 실패하면 지어낸 답 대신 이유를 알려줘요.
  async function coach(payload) {
    if (!location.protocol.startsWith("http")) throw new Error("AI는 서버로 열었을 때만 쓸 수 있어요. 터미널에서 app2/server.py를 켜 주세요.");
    var response, answer;
    try {
      response = await fetch("/api/ai/coach", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      answer = await response.json();
    } catch (e) { throw new Error("서버가 답하지 않아요. 터미널에서 app2/server.py가 켜져 있는지 확인해 주세요."); }
    if (response.status === 404) throw new Error("서버가 예전 버전이에요. app2/server.py를 껐다가 다시 켜 주세요.");
    if (!response.ok) throw new Error(answer.error || "AI가 답하지 못했어요. 다시 눌러 주세요.");
    return answer;
  }

  function fallbackQuiz(terms) {
    var glossary = (global.App2Learn && global.App2Learn.GLOSSARY) || {};
    var list = pickTerms(terms);
    if (list.length < 3) {
      ["vwap", "rsi", "stop", "target", "trail", "timeExit"].forEach(function (t) {
        if (list.length >= 3) return;
        if (glossary[t] && list.indexOf(t) < 0) list.push(t);
      });
    }
    var allTerms = Object.keys(glossary);
    return list.slice(0, 3).map(function (term, i) {
      var item = glossary[term];
      var distractors = allTerms.filter(function (t) { return t !== term; })
        .map(function (t) { return glossary[t].short; })
        .filter(function (v, idx, arr) { return arr.indexOf(v) === idx; })
        .slice(0, 3);
      var options = [item.short].concat(distractors);
      while (options.length < 4) options.push("보기 " + (options.length + 1));
      return {
        term: term,
        question: item.name + "은 무엇을 뜻하나요?",
        options: options,
        answer: 0,
        explanation: item.meaning + " 헷갈리기 쉬운 점: " + item.confusion
      };
    });
  }

  async function quiz(payload) {
    var r = await post("/api/ai/quiz", payload);
    if (r && Array.isArray(r.questions) && r.questions.length) return r;
    return { questions: fallbackQuiz(payload.terms), model: "app2-fallback" };
  }

  function fallbackExplain(payload) {
    var term = payload.term || "";
    var item = global.App2Learn && global.App2Learn.GLOSSARY[term];
    var text = payload.studentExplanation || "";
    var understanding = text.trim().length > 20 ? 3 : text.trim().length > 0 ? 2 : 1;
    return {
      model: "app2-fallback",
      understanding: understanding,
      feedback: understanding >= 3
        ? "자기 말로 핵심을 설명했어요. 헷갈리기 점만 한 번 더 확인해 봐요."
        : "핵심은 잡았어요. ‘무엇과 무엇을 비교하는지’를 한 문장 더 넣어 보면 좋아요.",
      questions: item
        ? [item.confusion, "이 지표를 다른 상황에 쓰면 무엇이 달라질까요?", "이 지표만으로는 알 수 없는 것은 무엇일까요?"]
        : ["이 개념을 한 문장으로 다시 말해 볼까요?"]
    };
  }

  async function explain(payload) {
    var r = await post("/api/ai/explain", payload);
    if (r && typeof r.feedback === "string") return r;
    return fallbackExplain(payload);
  }

  global.App2AI = { coach: coach, quiz: quiz, explain: explain };
})(window);
