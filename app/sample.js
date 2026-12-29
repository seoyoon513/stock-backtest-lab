/* 공개 주소에서 쓰는 연습용 가상 자료예요. 실제 종목이나 실제 시세가 아니에요. */
(function (root) {
  function day(seed, base, path) {
    let s = seed;
    const random = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    const bars = [];
    let previous = base;
    for (let t = 0; t <= 370; t += 1) {
      let i = 0;
      while (i < path.length - 2 && t > path[i + 1][0]) i += 1;
      const [t0, r0] = path[i], [t1, r1, busy] = path[i + 1];
      const level = base * (1 + (r0 + (r1 - r0) * (t - t0) / (t1 - t0)) / 100);
      const close = Math.round((level + (random() - 0.5) * base * 0.0012) / 100) * 100;
      const high = Math.max(previous, close) + (random() > 0.6 ? 100 : 0);
      const low = Math.min(previous, close) - (random() > 0.6 ? 100 : 0);
      bars.push([previous, high, low, close, Math.round((800 + random() * 500) * (busy || 1))]);
      previous = close;
    }
    return bars;
  }
  // [분, 시작가 대비 %, 그 구간의 거래량 배수]
  const data = {
    source: "연습용 가상 자료",
    sample: true,
    stocks: {
      A: { name: "연습 종목 A", days: {
        "연습일 1": day(11, 120000, [[0, 0], [110, 0.1], [135, 0.9, 2.6], [190, -0.9], [370, -0.6]]),
        "연습일 2": day(12, 121000, [[0, 0], [150, -0.2], [180, 0.7, 2.4], [260, 2.8], [370, 2.2]]) } },
      B: { name: "연습 종목 B", days: {
        "연습일 1": day(21, 84000, [[0, 0], [120, -0.1], [150, 0.8, 2.5], [230, 3.0], [370, 2.4]]),
        "연습일 2": day(22, 86000, [[0, 0], [370, -2.2]]) } },
      C: { name: "연습 종목 C", days: {
        "연습일 1": day(31, 56000, [[0, 0], [180, -1.0], [370, -1.8]]),
        "연습일 2": day(32, 55000, [[0, 0], [200, 0.1], [225, 0.7, 2.5], [370, 0.9]]) } }
    }
  };
  if (typeof module !== "undefined") module.exports = data;
  else root.SAMPLE_DATA = data;
})(this);
