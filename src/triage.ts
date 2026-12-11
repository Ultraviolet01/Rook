import type { Candidate } from "./feeds.js";

/**
 * Triage: plain rules, no AI. Decides which sightings are worth a full research pass.
 * Every decision keeps the reasons, so a judge (or the user) can see why a token was or wasn't researched.
 */
export interface TriageRules {
  minLiquidityUsd: number; // below this, prices are too easy to move
  minAgeHours: number; // let launch chaos settle before judging
  maxNewAgeHours: number; // a "new launch" is younger than this
  minTxH1: number;
  minBuyersH1: number;
  /** Trades per distinct buyer in 1h above this look like wash trading (a few wallets trading with themselves). */
  maxTradesPerBuyer: number;
  minVolumeH1Usd: number; // traction floor for older tokens
  minSpikeRatio: number; // last hour's volume vs the 24h hourly average
  cooldownHours: number; // don't re-research a token this soon
  maxResearchPerHour: number;
}

export const DEFAULT_RULES: TriageRules = {
  minLiquidityUsd: 15_000,
  minAgeHours: 0.5,
  maxNewAgeHours: 72,
  minTxH1: 40,
  minBuyersH1: 15,
  maxTradesPerBuyer: 40,
  minVolumeH1Usd: 20_000,
  minSpikeRatio: 3,
  cooldownHours: 24,
  maxResearchPerHour: 6,
};

export type Trigger = "new_launch" | "traction";

export interface Decision {
  candidate: Candidate;
  trigger: Trigger | null;
  passed: boolean;
  score: number;
  reasons: string[]; // why it passed or which rules failed
  selected: boolean; // passed AND within the hourly research budget
}

export interface TriageContext {
  /** Hours since this mint was last researched, or null if never. */
  hoursSinceResearch: (mint: string) => number | null;
  researchedLastHour: number;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** Last hour's volume relative to the average hour of the last 24h. */
export function spikeRatio(c: Candidate): number | null {
  if (c.volumeH24 <= 0) return null;
  return c.volumeH1 / (c.volumeH24 / 24);
}

export function evaluate(c: Candidate, rules: TriageRules, ctx: TriageContext): Omit<Decision, "selected"> {
  const fails: string[] = [];
  const passes: string[] = [];
  const check = (ok: boolean, pass: string, fail: string) => (ok ? passes : fails).push(ok ? pass : fail);

  const isNew = c.ageHours !== null && c.ageHours <= rules.maxNewAgeHours;
  const spike = spikeRatio(c);
  let trigger: Trigger | null = null;

  if (isNew) {
    trigger = "new_launch";
    check(c.ageHours! >= rules.minAgeHours, `pool age ${c.ageHours!.toFixed(1)}h`, `too new (${c.ageHours!.toFixed(1)}h < ${rules.minAgeHours}h)`);
  } else {
    // Older tokens need real, recent traction to be worth a look.
    trigger = "traction";
    const trending = c.source === "trending_pools";
    const spiking = spike !== null && spike >= rules.minSpikeRatio;
    check(trending || spiking, trending ? "on CoinGecko trending (1h)" : `volume spike ${spike!.toFixed(1)}x`, `no traction (spike ${spike === null ? "n/a" : spike.toFixed(1) + "x"}, not trending)`);
    check(c.volumeH1 >= rules.minVolumeH1Usd, `1h volume ${usd(c.volumeH1)}`, `1h volume ${usd(c.volumeH1)} < ${usd(rules.minVolumeH1Usd)}`);
  }

  check(c.liquidityUsd >= rules.minLiquidityUsd, `liquidity ${usd(c.liquidityUsd)}`, `liquidity ${usd(c.liquidityUsd)} < ${usd(rules.minLiquidityUsd)}`);
  check(c.txH1 >= rules.minTxH1, `${c.txH1} trades in 1h`, `only ${c.txH1} trades in 1h`);
  // No buyer count means the buyer and wash-trading checks can't run: don't spend research on it.
  if (c.buyersH1 === null) check(false, "", "buyer count unavailable (can't rule out wash trading)");
  else check(c.buyersH1 >= rules.minBuyersH1, `${c.buyersH1} buyers in 1h`, `only ${c.buyersH1} buyers in 1h`);
  if (c.buyersH1 !== null && c.buyersH1 > 0) {
    const perBuyer = Math.round((c.txH1 / c.buyersH1) * 10) / 10;
    check(perBuyer <= rules.maxTradesPerBuyer, `${perBuyer} trades per buyer`, `${perBuyer} trades per buyer in 1h looks like wash trading`);
  }

  const since = ctx.hoursSinceResearch(c.mint);
  check(since === null || since >= rules.cooldownHours, since === null ? "not researched before" : `last researched ${since.toFixed(1)}h ago`, `researched ${since?.toFixed(1)}h ago (cooldown ${rules.cooldownHours}h)`);

  const passed = fails.length === 0;
  // Score orders the queue: deep liquidity, many distinct buyers, sharp volume spike.
  const score =
    Math.log10(Math.max(c.liquidityUsd, 1)) +
    Math.log10(Math.max(c.buyersH1 ?? c.txH1 / 2, 1)) +
    Math.log2(Math.max(spike ?? 1, 1));
  return { candidate: c, trigger, passed, score: Math.round(score * 100) / 100, reasons: passed ? passes : fails };
}

/** Evaluate all sightings, keep one per mint (best score), and select up to the hourly budget. */
export function triage(cands: Candidate[], rules: TriageRules, ctx: TriageContext): Decision[] {
  const best = new Map<string, Omit<Decision, "selected">>();
  for (const c of cands) {
    const d = evaluate(c, rules, ctx);
    const prev = best.get(c.mint);
    // Prefer a passing evaluation, then the higher score.
    if (!prev || (d.passed && !prev.passed) || (d.passed === prev.passed && d.score > prev.score)) best.set(c.mint, d);
  }
  let budget = Math.max(0, rules.maxResearchPerHour - ctx.researchedLastHour);
  const ranked = [...best.values()].sort((a, b) => Number(b.passed) - Number(a.passed) || b.score - a.score);
  // Reserve one slot for the best older token that is rising before it trends: move it to the front.
  const rising = ranked.findIndex((d) => d.passed && d.candidate.source === "rising_pools");
  if (rising > 0) ranked.unshift(...ranked.splice(rising, 1));
  return ranked
    .map((d) => {
      const selected = d.passed && budget > 0;
      if (selected) budget--;
      return { ...d, selected, reasons: d.passed && !selected ? [...d.reasons, "hourly research budget used"] : d.reasons };
    });
}
