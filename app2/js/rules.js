(function (global) {
  "use strict";

  var RULES = [
    {
      key: "vwap", group: "buy", label: "오늘 평균가(VWAP)", kind: "toggle", value: true,
      desc: "5분봉 종가가 당일 VWAP보다 높을 때",
      help: "당일 누적 평균가보다 위에서 사고 싶다는 뜻이에요."
    },
    {
      key: "trend", group: "buy", label: "최근 흐름", kind: "toggle", value: true,
      desc: "최근 5개 5분봉 평균이 20개 평균보다 높을 때",
      help: "짧은 흐름이 긴 흐름보다 위를 향하는지 봐요."
    },
    {
      key: "volume", group: "buy", label: "거래량", kind: "select", value: 1.5,
      options: [0, 1, 1.5, 2, 3], desc: "현재 거래량이 이전 20개 평균의 해당 배 이상",
      help: "0은 이 조건을 쓰지 않는다는 뜻이에요."
    },
    {
      key: "morning", group: "buy", label: "오전 고점 돌파", kind: "toggle", value: false,
      desc: "09:00~10:00 최고가보다 높을 때",
      help: "오전에는 오르지 않던 종목이 다시 오를 때 쓰는 조건이에요."
    },
    {
      key: "rsi", group: "buy", label: "과열 피하기(RSI)", kind: "select", value: 0,
      options: [0, 60, 70, 80], desc: "RSI가 해당 값 이상이면 사지 않음",
      help: "0은 끔, 60/70/80은 과열이 보일 때 피하는 기준이에요."
    },
    {
      key: "distance", group: "buy", label: "평균가와 거리", kind: "select", value: 0,
      options: [0, 0.5, 1, 2], desc: "VWAP보다 해당 비율 넘게 비싸면 사지 않음",
      help: "0은 끔, 0.5/1/2는 VWAP에서 그만큼 떨어지면 사지 않아요."
    },
    {
      key: "buyStart", group: "buy", label: "사기 시작", kind: "time", value: "10:45",
      options: ["10:45", "12:00", "13:00"], desc: "이 시각부터 매수 판단",
      help: "장 초반 급등을 피하려는 설정이에요."
    },
    {
      key: "buyEnd", group: "buy", label: "사기 끝", kind: "time", value: "14:55",
      options: ["14:55", "13:00", "12:00"], desc: "이 시각까지 매수 판단",
      help: "마감 전에 새 매수를 멈추는 시각이에요."
    },
    {
      key: "maxTrades", group: "buy", label: "하루 횟수", kind: "select", value: 3,
      options: [1, 2, 3], desc: "종목당 하루 최대 매수 횟수",
      help: "같은 날 같은 종목을 최대 몇 번 살지 정해요."
    },
    {
      key: "stop", group: "sell", label: "손절", kind: "percent", value: -1,
      options: [-0.5, -1, -1.5, -2, -3], desc: "다음 1분에 전량 매도",
      help: "진입가 대비 이만큼 내려오면 다음 1분 시가에 팔아요."
    },
    {
      key: "target", group: "sell", label: "익절", kind: "percent", value: 1.5,
      options: [0, 1, 1.5, 2, 3, 5], desc: "다음 1분에 전량 매도",
      help: "진입가 대비 이만큼 오르면 다음 1분 시가에 팔아요."
    },
    {
      key: "trail", group: "sell", label: "추적 손절", kind: "percent", value: 0,
      options: [0, 0.5, 1, 2], desc: "최고가에서 해당 폭 내려오면 매도",
      help: "0은 끔, 오르다 조정되면 최고점 기준으로 팔아요."
    },
    {
      key: "timeExit", group: "sell", label: "시간 청산", kind: "minutes", value: 0,
      options: [0, 30, 60, 120], desc: "산 지 해당 시간이 지나면 매도",
      help: "0은 끔, 30/60/120은 보유 시간 뒤 팔아요."
    }
  ];

  var DEFAULTS = {};
  RULES.forEach(function (r) { DEFAULTS[r.key] = r.value; });

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function defaults() {
    return clone(DEFAULTS);
  }

  function normalize(input) {
    var out = defaults();
    var src = input || {};
    RULES.forEach(function (r) {
      if (!Object.prototype.hasOwnProperty.call(src, r.key)) return;
      var v = src[r.key];
      if (r.kind === "toggle") {
        out[r.key] = !!v;
      } else if (r.kind === "percent" || r.kind === "minutes" || r.kind === "select") {
        var num = Number(v);
        out[r.key] = r.options.some(function (o) { return Math.abs(Number(o) - num) < 1e-9; }) ? num : r.value;
      } else if (r.kind === "time") {
        out[r.key] = r.options.indexOf(v) >= 0 ? v : r.value;
      }
    });
    if (out.buyStart > out.buyEnd) out.buyEnd = "14:55";
    return out;
  }

  function isDefault(rules) {
    return JSON.stringify(normalize(rules)) === JSON.stringify(DEFAULTS);
  }

  function summarize(rules) {
    var parts = [];
    if (rules.vwap) parts.push("VWAP 위");
    if (rules.trend) parts.push("상승 흐름");
    if (Number(rules.volume) > 0) parts.push("거래량 " + rules.volume + "배");
    if (rules.morning) parts.push("오전 고점 돌파");
    if (Number(rules.rsi) > 0) parts.push("RSI " + rules.rsi + " 미만");
    if (Number(rules.distance) > 0) parts.push("VWAP " + rules.distance + "% 이내");
    parts.push(rules.buyStart + "~" + rules.buyEnd);
    parts.push("최대 " + rules.maxTrades + "회");
    return parts.join(", ");
  }

  function describe(rules) {
    return "규칙: " + summarize(rules) + " · 손절 " + rules.stop + "% · 익절 " + rules.target + "%";
  }

  global.App2Rules = { RULES: RULES, DEFAULTS: DEFAULTS, defaults: defaults, normalize: normalize, isDefault: isDefault, summarize: summarize, describe: describe };
})(window);
