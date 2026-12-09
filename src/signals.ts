/**
 * Technical signals computed in code from OHLCV candles, so the agent cites them instead of estimating.
 * Candles are [time, open, high, low, close, volume] with time in seconds, any order.
 */
export type Candle = [number, number, number, number, number, number];

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b === 0 ? null : r2(((a - b) / b) * 100));
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

export interface Signals {
  timeframe: "day" | "hour";
  bars: number;
  from: string;
  to: string;
  last_close: number;
  change_pct: { last_bar: number | null; over_7_bars: number | null; over_all_bars: number | null };
  high_all_bars: number;
  low_all_bars: number;
  pct_below_high: number | null;
  pct_above_low: number | null;
  sma_7: number | null;
  sma_20: number | null;
  trend: "up" | "down" | "sideways" | "too_little_data";
  volatility_pct_per_bar: number | null; // stdev of bar-to-bar % returns
  max_drawdown_pct: number | null;
  volume_trend_pct: number | null; // avg volume of last 3 bars vs the bars before
}

export function computeSignals(raw: Candle[], timeframe: "day" | "hour"): Signals | null {
  const c = raw.filter((x) => x.length >= 6 && x.every(Number.isFinite)).sort((a, b) => a[0] - b[0]);
  if (c.length < 2) return null;
  const close = c.map((x) => x[4]);
  const vol = c.map((x) => x[5]);
  const last = close.at(-1)!;
  const high = Math.max(...c.map((x) => x[2]));
  const low = Math.min(...c.map((x) => x[3]));
  const sma = (n: number) => (close.length >= n ? mean(close.slice(-n)) : null);
  const sma7 = sma(7);
  const sma20 = sma(20);

  let trend: Signals["trend"] = "too_little_data";
  if (sma7 !== null) {
    const ref = sma20 ?? mean(close);
    const gap = (sma7 - ref) / ref;
    trend = last > sma7 && gap > 0.03 ? "up" : last < sma7 && gap < -0.03 ? "down" : "sideways";
  }

  const rets = close.slice(1).map((x, i) => (x - close[i]) / close[i]);
  const sd = rets.length >= 2 ? Math.sqrt(mean(rets.map((r) => (r - mean(rets)) ** 2))) : null;

  let peak = close[0];
  let dd = 0;
  for (const x of close) {
    peak = Math.max(peak, x);
    dd = Math.min(dd, (x - peak) / peak);
  }

  const recent = vol.slice(-3);
  const before = vol.slice(0, -3);
  const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, timeframe === "day" ? 10 : 16);

  return {
    timeframe,
    bars: c.length,
    from: iso(c[0][0]),
    to: iso(c.at(-1)![0]),
    last_close: last,
    change_pct: {
      last_bar: pct(last, close.at(-2)!),
      over_7_bars: close.length > 7 ? pct(last, close.at(-8)!) : null,
      over_all_bars: pct(last, close[0]),
    },
    high_all_bars: high,
    low_all_bars: low,
    pct_below_high: pct(last, high) === null ? null : r2(Math.abs(Math.min(0, pct(last, high)!))),
    pct_above_low: pct(last, low),
    sma_7: sma7,
    sma_20: sma20,
    trend,
    volatility_pct_per_bar: sd === null ? null : r2(sd * 100),
    max_drawdown_pct: r2(dd * 100),
    volume_trend_pct: before.length && mean(before) > 0 ? pct(mean(recent), mean(before)) : null,
  };
}
