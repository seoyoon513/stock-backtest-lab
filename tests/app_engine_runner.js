// 표준 입력의 {days, cases}를 앱 엔진으로 돌려 결과를 JSON으로 내보내요.
const { runDay, holdDay } = require("../app/engine.js");
const { days, cases } = JSON.parse(require("fs").readFileSync(0, "utf8"));
console.log(JSON.stringify(cases.map(([index, stopLoss, requireConditions, gap, until, rule]) => {
  const bars = days[index].map((bar, t) => (gap && t >= gap[0] && t < gap[1] ? null : bar));
  const r = runDay(bars, { stopLoss, requireConditions, until: until ?? undefined, ...rule });
  return [r.status, r.finalAsset, r.trades.map((x) => [x.side, x.t, x.price, x.shares, x.fee, x.tax, x.reason]), holdDay(bars).pnl];
})));
