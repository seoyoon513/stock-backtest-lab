/* 용어 카드와 퀴즈예요. 설명은 V2_2_RULES.md와 work/glossary.md의 규칙을 따라요. */
(function (root) {
  const won = (n) => Math.round(n).toLocaleString("ko-KR") + "원";
  const pct = (x) => (x * 100).toFixed(1).replace(/\.0$/, "") + "%";
  const clock = (t) => `${String(9 + Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;

  // today는 방금 돌린 결과에서 예를 찾아요. 없으면 null이에요.
  const find = (r, reason) => {
    const i = r.trades.findIndex((x) => x.reason === reason);
    return i > 0 ? { buy: r.trades[i - 1], sell: r.trades[i] } : null;
  };
  // words는 AI 글에서 이 용어를 찾을 때 써요.
  const cards = {
    stop: {
      title: "손절",
      words: ["손절"],
      meaning: (r) => `산 가격보다 정한 만큼 떨어지면 더 잃기 전에 파는 규칙이에요. 지금 고른 기준은 ${pct(r.config.stopLoss)}예요.`,
      today: (r) => {
        const x = find(r, "손절");
        return x && `${won(x.buy.price)}에 샀으니 ${won(x.buy.price * (1 - r.config.stopLoss))}이 손절선이에요. 여기에 닿아서 ${clock(x.sell.t)}에 ${won(x.sell.price)}에 팔았어요.`;
      },
      care: "손절선에 닿은 순간이 아니라 다음 1분에 팔아요. 그래서 판 가격이 손절선과 조금 달라요."
    },
    target: {
      title: "익절",
      words: ["익절"],
      meaning: (r) => `산 가격보다 정한 만큼 오르면 이익을 챙기고 파는 규칙이에요. ${r.config.target ? `지금 고른 기준은 ${pct(r.config.target)}예요.` : "지금은 쓰지 않아요."}`,
      today: (r) => {
        const x = find(r, "익절");
        return x && `${won(x.buy.price)}에 샀으니 ${won(x.buy.price * (1 + r.config.target))}이 목표였어요. 여기에 닿아서 ${clock(x.sell.t)}에 팔았어요.`;
      },
      care: "판 뒤에 가격이 더 올라도 그 이익은 못 가져가요."
    },
    close: {
      title: "15:10 청산",
      words: ["15:10 청산"],
      meaning: () => "하루가 끝나기 전에 가진 주식을 모두 파는 규칙이에요. 밤사이 가격이 크게 바뀌는 위험을 피해요.",
      today: (r) => {
        const x = find(r, "15:10 청산");
        return x && `손절선에도 목표에도 닿지 않아서 15:10에 ${won(x.sell.price)}에 팔았어요.`;
      },
      care: "이익이든 손해든 상관없이 팔아요."
    },
    vwap: {
      title: "오늘 평균가 (VWAP)",
      words: ["오늘 평균가", "VWAP", "평균가"],
      meaning: () => "오늘 사람들이 실제로 사고판 가격의 평균이에요. 많이 거래된 가격일수록 더 크게 반영해요.",
      today: (r) => {
        const buy = r.trades.find((x) => x.side === "BUY");
        return buy && `${clock(buy.t)}의 평균가는 ${won(buy.judgment.vwap)}, 당시 가격은 ${won(buy.judgment.close)}이었어요.`;
      },
      care: "가격이 평균가보다 높다고 앞으로 더 오른다는 뜻은 아니에요."
    },
    trend: {
      title: "최근 흐름",
      words: ["최근 흐름"],
      meaning: () => "최근 25분의 평균 가격이 최근 100분의 평균보다 높으면 오르는 흐름으로 봐요.",
      today: (r) => {
        const buy = r.trades.find((x) => x.side === "BUY");
        return buy && `${clock(buy.t)}에 25분 평균은 ${won(buy.judgment.avg5)}, 100분 평균은 ${won(buy.judgment.avg20)}이었어요.`;
      },
      care: "이미 지나간 가격으로 계산해서 방향이 바뀌면 늦게 알아차려요."
    },
    volume: {
      title: "거래량",
      words: ["거래량"],
      meaning: (r) => `사고판 주식 수예요. ${r.config.volumeMultiple ? `봇은 최근 5분 거래량이 그전 평균의 ${r.config.volumeMultiple}배 이상일 때만 사요.` : "지금은 거래량을 보지 않고 사요."}`,
      today: (r) => {
        const buy = r.trades.find((x) => x.side === "BUY");
        return buy && `${clock(buy.t)}의 거래량은 평소의 ${buy.judgment.multiple.toFixed(1)}배였어요.`;
      },
      care: "거래가 많다는 것만으로 가격이 오를지 내릴지는 알 수 없어요."
    },
    cost: {
      title: "사고파는 비용",
      words: ["비용", "수수료"],
      meaning: () => "살 때와 팔 때 수수료를 내고, 팔 때 세금도 내요. 원하는 가격보다 조금 불리하게 체결되는 것까지 더하면 한 번 사고팔 때 약 0.36%가 들어요.",
      today: (r) => {
        const fees = r.trades.reduce((s, x) => s + x.fee + x.tax, 0);
        return fees > 0 && `수수료와 세금으로 ${won(fees)}을 냈어요.`;
      },
      care: "같은 가격에 사고팔아도 비용만큼 손해예요. 자주 사고팔수록 커져요."
    },
    gap: {
      title: "데이터 누락",
      words: ["데이터 누락"],
      meaning: () => "1분 단위 가격이 빠진 상태예요. 잘못 계산한 값으로 사지 않도록 그날은 새로 사지 않아요.",
      today: (r) => r.missing.length > 0 && `${clock(r.missing[0])}부터 ${r.missing.length}분이 빠졌어요.`,
      care: "나중에 데이터가 다시 들어와도 그날은 계속 사지 않아요."
    },
    lock: {
      title: "하루 손실 한도",
      words: ["하루 손실 한도"],
      meaning: () => "그날 시작한 돈의 1%를 잃으면 새로 사지 않는 규칙이에요.",
      today: (r) => r.locked && r.locked.reason === "하루 손실 한도" && `${clock(r.locked.t)}에 한도에 닿아서 그 뒤로는 사지 않았어요.`,
      care: "이미 가진 주식을 바로 파는 규칙은 아니에요."
    },
    hold: {
      title: "그냥 보유",
      words: ["그냥 보유"],
      meaning: () => "아침 9시에 가진 돈의 40%로 주식을 사서 아무것도 하지 않고 들고 있는 방법이에요. 봇이 바쁘게 사고판 보람이 있었는지 볼 때 기준으로 삼아요.",
      today: (r, hold) => `${won(hold.buy)}에 ${hold.shares}주를 사서 마지막 가격 ${won(hold.last)}으로 계산했어요.`,
      care: "아직 팔지 않은 상태라 팔 때 드는 비용은 빠져 있어요."
    },
    entries: {
      title: "하루에 사는 횟수",
      words: ["하루 횟수"],
      meaning: (r) => `한 종목을 하루에 ${r.config.maxEntries}번까지만 사요. 그 뒤에는 조건이 맞아도 사지 않아요.`,
      today: () => null,
      care: "적게 사면 비용은 줄지만, 오를 기회도 같이 줄어요."
    },
    check: {
      title: "뒤 20일로 확인하기",
      words: ["뒤 20일"],
      meaning: () => "규칙을 고를 때는 앞 40일만 봐요. 그다음 한 번도 보지 않은 뒤 20일에서도 통하는지 확인해요. 시험 문제를 미리 보지 않고 푸는 것과 같아요.",
      today: () => null,
      care: "규칙을 자꾸 바꿔 가며 뒤 20일을 여러 번 보면, 뒤 20일에도 우연히 맞는 규칙이 나와요."
    },
    conditions: {
      title: "사는 조건",
      words: ["사는 조건"],
      meaning: (r) => { const list = root.Rules.conditions(r.config); return list.length ? `켜 둔 조건이 모두 맞을 때만 사요. 지금은 ${list.join(", ")}이에요.` : "지금은 켜 둔 조건이 없어서 5분마다 바로 사요."; },
      today: (r) => r.judgments.length > 0 && `${r.judgments.length}번 확인해서 조건이 모두 맞은 건 ${r.judgments.filter((j) => j.pass).length}번이에요.`,
      care: "조건을 많이 켜면 덜 사고, 하나라도 어긋나면 사지 않아요."
    },
    breakout: {
      title: "오전 고점 돌파",
      words: ["오전 고점 돌파", "오전 고점"],
      meaning: () => "아침 9시부터 10시까지의 가장 높은 가격을 넘어섰을 때 사는 방법이에요. 사려는 힘이 세졌다고 보는 거예요.",
      care: "잠깐 넘었다가 바로 내려오는 가짜 돌파도 자주 있어요."
    },
    rsi: {
      title: "RSI",
      words: ["RSI", "과열"],
      meaning: () => "최근 움직임 가운데 오른 폭이 얼마나 되는지 0에서 100으로 나타낸 숫자예요. 여기서는 5분 간격 움직임 14번을 봐요. 보통 70을 넘으면 많이 올랐다고 봐요.",
      care: "RSI가 높다고 꼭 내리는 것은 아니에요. 강하게 오르는 날에는 계속 높아요."
    },
    gapRate: {
      title: "평균가와 거리",
      words: ["평균가와 거리", "평균가와의 거리"],
      meaning: () => "지금 가격이 오늘 평균가보다 몇 % 비싼지예요. 너무 멀면 이미 많이 오른 뒤에 뒤쫓아 사는 것일 수 있어요.",
      care: "가까울 때만 사면, 크게 오르는 날에는 아예 못 살 수 있어요."
    },
    hours: {
      title: "사는 시간",
      words: ["사기 시작", "사기 끝"],
      meaning: () => "하루 중 언제부터 언제까지 살지 정하는 규칙이에요. 시간대마다 거래가 몰리는 정도와 가격 움직임이 달라요.",
      care: "지난 자료에서 좋았던 시간대가 앞으로도 좋다는 보장은 없어요."
    },
    trail: {
      title: "추적 손절",
      words: ["추적 손절"],
      meaning: () => "산 뒤에 찍은 가장 높은 가격에서 정한 만큼 내려오면 파는 규칙이에요. 가격이 오르면 파는 기준도 따라 올라가서 번 것을 지켜요.",
      care: "폭이 좁으면 잠깐 내려왔을 때도 팔려서, 더 오를 기회를 놓쳐요."
    },
    timeExit: {
      title: "시간 청산",
      words: ["시간 청산"],
      meaning: () => "산 지 정한 시간이 지나면 이익이든 손해든 파는 규칙이에요. 오르지 않는 주식을 오래 붙잡지 않으려고 써요.",
      care: "천천히 오르는 주식도 중간에 팔게 돼요."
    },
    winRate: {
      title: "승률",
      words: ["승률"],
      meaning: () => "사고판 거래 가운데 비용을 빼고도 돈을 번 거래의 비율이에요.",
      care: "승률이 높아도 한 번 잃을 때 크게 잃으면 전체로는 손해예요. 손익비와 같이 봐야 해요."
    },
    payoff: {
      title: "손익비",
      words: ["손익비"],
      meaning: () => "이긴 거래의 평균 이익을 진 거래의 평균 손실로 나눈 값이에요. 2라면 한 번 이길 때 두 번 질 만큼 벌어요.",
      care: "손익비가 1이면 승률이 50%를 넘을 때 벌고, 50%보다 낮으면 잃어요. 승률이 낮은 규칙일수록 손익비가 커야 해요."
    },
    whipsaw: {
      title: "휩쏘",
      words: ["휩쏘"],
      meaning: () => "가격이 잠깐 내려가 손절된 뒤 다시 오르는 일이에요. 방향은 맞았는데 흔들림 때문에 잃은 거예요.",
      care: "손절을 넓히면 휩쏘는 줄지만, 정말 떨어질 때 더 크게 잃어요."
    },
    sample: {
      title: "표본",
      words: ["표본"],
      meaning: () => "판단에 쓴 거래의 수예요. 거래가 적으면 운으로 좋거나 나쁘게 나올 수 있어서 결과를 믿기 어려워요.",
      care: "수익률이 좋아 보여도 몇 번 사고판 결과인지 먼저 봐요."
    },
    overfit: {
      title: "과최적화",
      words: ["과최적화", "과적합"],
      meaning: () => "지난 자료에 지나치게 맞춘 규칙이라 새 자료에서는 통하지 않는 상태예요. 지난 시험 답을 외운 것과 같아요.",
      care: "규칙을 여러 번 고칠수록 생기기 쉬워요. 고를 때 쓰지 않은 자료로 확인해야 알 수 있어요."
    }
  };

  const terms = { "손절": "stop", "익절": "target", "15:10 청산": "close", "추적 손절": "trail", "시간 청산": "timeExit" };
  function shuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  // 글에 나온 용어를 찾아 [글, 용어, 글, …]로 나눠요. 긴 말부터 찾아서 '추적 손절'을 '손절'로 읽지 않아요.
  const lookup = new Map(Object.entries(cards).flatMap(([key, card]) => card.words.map((word) => [word, key])));
  const finder = new RegExp(`(${[...lookup.keys()].sort((a, b) => b.length - a.length).join("|")})`);
  const split = (text) => text.split(finder).filter(Boolean).map((part) => ({ text: part, key: lookup.get(part) || null }));

  // AI를 못 쓸 때 카드만으로 내는 문제예요. n이 1이면 거꾸로 물어요.
  function basicQuestion(key, n, config) {
    const name = (k) => cards[k].title, meaning = (k) => cards[k].meaning({ config });
    const others = shuffle(Object.keys(cards).filter((k) => k !== key && k !== "conditions")).slice(0, 3);
    return n ? { term: key, question: `'${name(key)}'에 맞는 설명은 무엇일까요?`, answer: meaning(key), wrong: others.map(meaning), explain: cards[key].care }
      : { term: key, question: `이 설명은 어떤 용어일까요? "${meaning(key)}"`, answer: name(key), wrong: others.map(name), explain: cards[key].care };
  }
  root.Learn = { cards, terms, split, basicQuestion, shuffle, won, pct, clock };
})(this);
