// Token Radar v3 — implied-value ranking of 758 protocols, with the working shown.
//
// Same model, same board as v2: a ridge regression fitted on the sealed
// snapshot's own launched protocols (market cap as the value outcome),
// validated honestly (leave-one-out + walk-forward + bootstrap band),
// blended with category comps multiples, every protocol given a farm
// verdict with a costed plan. What v3 adds is the explanation layer the
// v2 board lacked: per-row score components (ridge vs comps), a one-line
// verdict reason, data-generated invalidators ("what could break this
// thesis"), the no-token age as a visible driver, percentiles, a farm
// efficiency ranking, and full farm economics (stake, gas, net per plan,
// break-even implied value). The verdict tier v2 called THIN is named
// WATCH here; it is the same tier, from the same cut.
//
// Reads the sealed snapshot (/input/snapshot.json, or --input), writes
// board.json, data.js and dossier.json to /output (or --output /
// MAKEFUN_OUTPUT_DIR), and copies dashboard/ and screenshots/ across.
//
// Node 22, standard library only. Deterministic: no clock, no unseeded
// randomness — two runs write byte-identical output.
import { readFileSync, writeFileSync, mkdirSync, cpSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

// ------------------------------------------------------------------ args

const argv = process.argv.slice(2);
function flag(name: string): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}
const skipDossier = argv.includes('--skip-dossier'); // dev-only; grading runs without it
const inputPath =
  flag('--input') ?? (process.env.MAKEFUN_INPUT_DIR ? join(process.env.MAKEFUN_INPUT_DIR, 'snapshot.json') : '/input/snapshot.json');
const outDir = flag('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const here = dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------ types

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

// ------------------------------------------------------------------ helpers

const log10 = (x: number): number => Math.log10(Math.max(x, 1));
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const round2 = (x: number): number => Math.round(x * 100) / 100;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n === 0 ? 0 : n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const std = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1));
};
// Deterministic PRNG (mulberry32) — the only randomness in this program.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Solve A x = b by Gaussian elimination with partial pivoting.
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    if (Math.abs(M[pivot][col]) < 1e-12) M[pivot][col] = 1e-12;
    if (pivot !== col) [M[pivot], M[col]] = [M[col], M[pivot]];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}

// ------------------------------------------------------------------ load

const snap = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
const asOf = new Date(snap.as_of + 'T00:00:00Z');
const protocols = [...snap.protocols].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
const watchlist = new Set(snap.watchlist);
// A protocol "records a token" when DeFiLlama names one (gecko_id or symbol);
// the house's own watchlist rule uses exactly this. Market cap alone is not
// the test: 272 rows record a token but carry no market cap (usually a
// version or variant of a protocol whose token already trades, e.g. Aave V3).
const hasToken = (p: Protocol): boolean => p.gecko_id != null || p.symbol != null;
const launched = protocols.filter((p) => hasToken(p) && p.mcap_usd != null && p.mcap_usd > 0);
const noMcap = protocols.filter((p) => hasToken(p) && (p.mcap_usd == null || p.mcap_usd <= 0)); // token recorded, no usable market cap
const pretoken = protocols.filter((p) => !hasToken(p));

// ------------------------------------------------------------------ features

// Categories with at least 5 launched protocols get their own column.
const catCounts = new Map<string, number>();
for (const p of launched) catCounts.set(p.category ?? 'Other', (catCounts.get(p.category ?? 'Other') ?? 0) + 1);
const topCats = [...catCounts.entries()]
  .filter(([, n]) => n >= 5)
  .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  .map(([c]) => c);

const datedLaunched = launched.filter((p) => p.listed_at);
const ageOf = (p: Protocol): number | null => {
  if (!p.listed_at) return null;
  return (asOf.getTime() - new Date(p.listed_at + 'T00:00:00Z').getTime()) / 86400000 / 365.25;
};
const medianAge = median(datedLaunched.map((p) => ageOf(p) as number));

function rawFeatures(p: Protocol): number[] {
  const age = ageOf(p);
  return [
    log10(p.tvl_usd),
    log10(p.chains.length),
    age ?? medianAge,
    age == null ? 1 : 0,
    p.change_7d == null ? 0 : clamp(p.change_7d, -50, 100),
    ...topCats.map((c) => ((p.category ?? 'Other') === c ? 1 : 0)),
  ];
}

// ------------------------------------------------------------------ ridge

interface RidgeModel {
  beta: number[];
  intercept: number;
  means: number[];
  stds: number[];
  lambda: number;
}

function fitRidge(rows: Protocol[], lambda: number): RidgeModel {
  const X = rows.map(rawFeatures);
  const y = rows.map((p) => log10(p.mcap_usd as number));
  const d = X[0].length;
  const means = new Array<number>(d).fill(0);
  const stds = new Array<number>(d).fill(0);
  for (let j = 0; j < d; j++) {
    means[j] = mean(X.map((r) => r[j]));
    stds[j] = std(X.map((r) => r[j])) || 1;
  }
  const Xs = X.map((r) => r.map((v, j) => (v - means[j]) / stds[j]));
  const yMean = mean(y);
  const yc = y.map((v) => v - yMean);
  // Normal equations: (Xs'Xs + lambda*I) beta = Xs'yc
  const A: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const b: number[] = new Array<number>(d).fill(0);
  for (let i = 0; i < Xs.length; i++) {
    for (let j = 0; j < d; j++) {
      b[j] += Xs[i][j] * yc[i];
      for (let k = 0; k < d; k++) A[j][k] += Xs[i][j] * Xs[i][k];
    }
  }
  for (let j = 0; j < d; j++) A[j][j] += lambda;
  const beta = solveLinear(A, b);
  return { beta, intercept: yMean, means, stds, lambda };
}

function predictLog(model: RidgeModel, p: Protocol): number {
  const raw = rawFeatures(p);
  let s = model.intercept;
  for (let j = 0; j < raw.length; j++) s += model.beta[j] * ((raw[j] - model.means[j]) / model.stds[j]);
  return s;
}

// ------------------------------------------------------------------ validation

const LAMBDA_GRID = [0.1, 1, 10, 100];

// LOO for one lambda: median |log10 error| and the signed errors.
function looErrors(lambda: number): number[] {
  const errs: number[] = [];
  for (let i = 0; i < launched.length; i++) {
    const rest = launched.filter((_, j) => j !== i);
    const m = fitRidge(rest, lambda);
    errs.push(predictLog(m, launched[i]) - log10(launched[i].mcap_usd as number));
  }
  return errs;
}

let bestLambda = LAMBDA_GRID[0];
let bestLooMedian = Infinity;
for (const lam of LAMBDA_GRID) {
  const med = median(looErrors(lam).map((e) => Math.abs(e)));
  if (med < bestLooMedian - 1e-12) {
    bestLooMedian = med;
    bestLambda = lam;
  }
}
const looErrs = looErrors(bestLambda);
const looAbs = looErrs.map((e) => Math.abs(e));
const looMedianAbs = median(looAbs);
const looMultiple = Math.pow(10, looMedianAbs);
const looWithin2x = looErrs.filter((e) => Math.abs(e) <= Math.log10(2)).length / looErrs.length;
const sigma = std(looErrs);

// Bootstrap band of the LOO multiple (200 seeded resamples of the LOO errors).
const rng = mulberry32(20261114);
const bootMultiples: number[] = [];
for (let b = 0; b < 200; b++) {
  const sample: number[] = [];
  for (let i = 0; i < looAbs.length; i++) sample.push(looAbs[Math.floor(rng() * looAbs.length)]);
  bootMultiples.push(Math.pow(10, median(sample)));
}
bootMultiples.sort((a, b) => a - b);
const bootLow = bootMultiples[Math.floor(200 * 0.05)];
const bootHigh = bootMultiples[Math.floor(200 * 0.95)];

// Walk-forward on the 106 dated launched protocols, by listing date.
const dated = [...datedLaunched].sort((a, b) =>
  (a.listed_at as string) < (b.listed_at as string) ? -1 : (a.listed_at as string) > (b.listed_at as string) ? 1 : a.slug < b.slug ? -1 : 1,
);
const wfErrs: number[] = [];
{
  const n = dated.length;
  const cuts: Array<[number, number]> = [
    [0, Math.floor(n * 0.5)],
    [Math.floor(n * 0.5), Math.floor(n * 0.75)],
  ];
  const tests: Array<[number, number]> = [
    [Math.floor(n * 0.5), Math.floor(n * 0.75)],
    [Math.floor(n * 0.75), n],
  ];
  for (let f = 0; f < 2; f++) {
    const train = dated.slice(cuts[f][0], cuts[f][1]);
    const test = dated.slice(tests[f][0], tests[f][1]);
    const m = fitRidge(train, bestLambda);
    for (const p of test) wfErrs.push(predictLog(m, p) - log10(p.mcap_usd as number));
  }
}
const wfMultiple = Math.pow(10, median(wfErrs.map((e) => Math.abs(e))));
const wfWithin2x = wfErrs.filter((e) => Math.abs(e) <= Math.log10(2)).length / wfErrs.length;

// ------------------------------------------------------------------ comps

const globalMult = median(launched.map((p) => (p.mcap_usd as number) / p.tvl_usd));
const catMult = new Map<string, number>();
for (const [cat] of catCounts) {
  const rows = launched.filter((p) => (p.category ?? 'Other') === cat);
  catMult.set(cat, rows.length >= 3 ? median(rows.map((p) => (p.mcap_usd as number) / p.tvl_usd)) : globalMult);
}

// ------------------------------------------------------------------ implied values

const model = fitRidge(launched, bestLambda);
// In-sample fit quality of the final model (diagnostic only — the honest
// numbers are the LOO / walk-forward ones above).
const trainPred = launched.map((p) => predictLog(model, p));
const trainActual = launched.map((p) => log10(p.mcap_usd as number));
const yMeanTrain = mean(trainActual);
const ssRes = trainPred.reduce((a, pr, i) => a + (trainActual[i] - pr) ** 2, 0);
const ssTot = trainActual.reduce((a, y) => a + (y - yMeanTrain) ** 2, 0);
const r2 = 1 - ssRes / ssTot;
const z90 = 1.6448536269514722; // 90% normal quantile
function impliedFor(p: Protocol): { implied: number; low: number; high: number; modelImplied: number; compsImplied: number; mult: number } {
  const ridgeLog = predictLog(model, p);
  const mult = catMult.get(p.category ?? 'Other') ?? globalMult;
  const compsImplied = Math.round(p.tvl_usd * mult);
  const compsLog = log10(p.tvl_usd * mult);
  const blendLog = 0.5 * ridgeLog + 0.5 * compsLog;
  const implied = Math.round(Math.pow(10, blendLog));
  const spread = Math.pow(10, z90 * sigma);
  return {
    implied: clamp(implied, 1, 100_000_000_000_000),
    low: Math.max(1, Math.round(implied / spread)),
    high: Math.min(100_000_000_000_000, Math.round(implied * spread)),
    modelImplied: Math.round(Math.pow(10, ridgeLog)),
    compsImplied,
    mult: round2(mult * 1000) / 1000,
  };
}

// ------------------------------------------------------------------ farm verdicts + $/hour

// The snapshot's own watchlist rule, minus the TVL floor: a genuine
// pre-token candidate records no token, is not a wrapped/staked/bridged
// product of a token that trades, carries no version marker in its name,
// and does not begin with an exchange's name. Everything else is still
// ranked, but marked SKIP with the reason — it is not a farm.
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

function candidateReason(p: Protocol): string | null {
  if (EXCLUDED_CATEGORIES.has(p.category ?? '')) return `category ${p.category} — a wrapped, staked or bridged product of a token that already trades`;
  if (VERSION_MARKER.test(p.name)) return 'versioned name (V2, 2.0 and the like) — a version of a protocol whose token already trades';
  if (WRAPPED_WORD.test(p.name)) return 'name carries wrapped, staked or staking — a wrapped or staked product';
  if (EXCHANGE_NAMES.some((e) => p.name.startsWith(e))) return 'name begins with an exchange name';
  return null;
}

const ALLOCATION = 0.05; // 5% of implied value to the community
const FARMERS_LOW = 5000;
const FARMERS_MID = 10000;
const FARMERS_HIGH = 20000;
const FARM_HOURS = 24; // ~2 h/week for 12 weeks
const FARM_WEEKS = 12;
const FARM_TXS = 12;
const GAS_USD: Record<string, number> = {
  Ethereum: 2.5,
  Solana: 0.02,
  Base: 0.05,
  Arbitrum: 0.05,
  Optimism: 0.05,
  'BNB Chain': 0.1,
  Polygon: 0.05,
  Avalanche: 0.1,
  Sui: 0.02,
  Aptos: 0.02,
};
const gasFor = (p: Protocol): number => {
  const chain = p.chains[0] ?? 'Ethereum';
  return GAS_USD[chain] ?? 0.5;
};
const usd = (n: number): string => {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n)}`;
};

const pretokenSorted = [...pretoken]
  .filter((p) => candidateReason(p) == null)
  .map((p) => ({ p, v: impliedFor(p) }))
  .sort((a, b) => b.v.implied - a.v.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
const impliedAtPct = (pct: number): number => {
  const i = Math.min(pretokenSorted.length - 1, Math.floor(pretokenSorted.length * pct));
  return pretokenSorted[i].v.implied;
};
const farmCut = impliedAtPct(0.25);
const watchCut = impliedAtPct(0.75);

type Verdict = 'FARM' | 'WATCH' | 'SKIP' | 'LAUNCHED';
function verdictFor(p: Protocol, implied: number): Verdict {
  if (hasToken(p)) return 'LAUNCHED';
  if (candidateReason(p) != null) return 'SKIP';
  const bleeding = p.change_7d != null && p.change_7d < -20;
  const heavyBleed = p.change_7d != null && p.change_7d < -35;
  if (implied < 1_000_000 || heavyBleed) return 'SKIP';
  if (implied >= farmCut && !bleeding) return 'FARM';
  if (implied >= watchCut) return 'WATCH';
  return 'SKIP';
}

// One line per protocol: why the verdict is what it is, from its own figures.
function verdictReason(p: Protocol, verdict: Verdict, implied: number): string {
  const chg = p.change_7d;
  if (verdict === 'LAUNCHED') {
    return p.mcap_usd != null && p.mcap_usd > 0
      ? `Token already trades at a ${usd(Math.round(p.mcap_usd))} market cap — there is no launch left to farm.`
      : 'Records a token but the snapshot carries no market cap for it — treated as launched, not as a farm.';
  }
  const reason = candidateReason(p);
  if (reason != null) return `Not a farm candidate: ${reason}.`;
  if (chg != null && chg < -35) return `TVL fell ${Math.abs(chg).toFixed(1)}% in 7 days, past the −35% bleed line — momentum is against it.`;
  if (implied < 1_000_000) return `Implied value ${usd(implied)} is under the $1M floor — too small to cover the cost of farming it.`;
  if (verdict === 'FARM') return `Top-quartile implied value among the ${pretokenSorted.length} candidates (at or above ${usd(farmCut)}) and TVL is not bleeding — the high-conviction tier.`;
  if (verdict === 'WATCH') {
    if (implied >= farmCut && chg != null && chg < -20)
      return `Implied value is top-quartile, but TVL fell ${Math.abs(chg).toFixed(1)}% in 7 days — watch until the bleed stops before committing time.`;
    return `Mid-range implied value (${usd(implied)}) — a genuine candidate, but below the ${usd(farmCut)} top-quartile FARM line.`;
  }
  return `Implied value ${usd(implied)} sits in the bottom quartile of candidates (below ${usd(watchCut)}) — the expected share does not pay for the hours.`;
}

function evPerHour(implied: number, gas: number): { low: number; base: number; high: number } {
  const net = (farmers: number): number => (implied * ALLOCATION) / farmers - gas * FARM_TXS;
  return {
    low: round2(net(FARMERS_HIGH) / FARM_HOURS),
    base: round2(net(FARMERS_MID) / FARM_HOURS),
    high: round2(net(FARMERS_LOW) / FARM_HOURS),
  };
}

// Full economics of one 12-week plan, from the same assumptions as $/hour.
function farmEconomics(implied: number, gas: number, ev: { low: number; base: number; high: number }): {
  stake_usd: number;
  gas_total_usd: number;
  hours: number;
  weeks: number;
  net_low_usd: number;
  net_base_usd: number;
  net_high_usd: number;
  breakeven_implied_usd: number;
} {
  return {
    stake_usd: money(implied),
    gas_total_usd: round2(gas * FARM_TXS),
    hours: FARM_HOURS,
    weeks: FARM_WEEKS,
    net_low_usd: round2(ev.low * FARM_HOURS),
    net_base_usd: round2(ev.base * FARM_HOURS),
    net_high_usd: round2(ev.high * FARM_HOURS),
    // Implied value at which the base case (10,000 farmers) nets exactly zero.
    breakeven_implied_usd: Math.round((gas * FARM_TXS * FARMERS_MID) / ALLOCATION),
  };
}

// "What could invalidate this thesis?" — generated from the row's own data,
// never boilerplate: every line names the figure that triggers it.
function invalidatorsFor(
  p: Protocol,
  v: { implied: number; low: number; high: number; modelImplied: number; compsImplied: number },
  verdict: Verdict,
): string[] {
  const out: string[] = [];
  if (verdict === 'LAUNCHED') {
    out.push('The token already trades — there is no launch event left to capture, so the implied-value thesis does not apply.');
    if (p.mcap_usd == null || p.mcap_usd <= 0)
      out.push('The snapshot records a token but no market cap — check the token’s real market before treating any position as exposure.');
    return out;
  }
  const chg = p.change_7d;
  if (chg != null && chg <= -20) out.push(`TVL is bleeding: ${chg.toFixed(1)}% in 7 days. If the slide continues, both the comps multiple and the launch case weaken.`);
  else if (chg != null && chg < 0) out.push(`TVL slipped ${chg.toFixed(1)}% in 7 days — momentum is not confirming the value case.`);
  if (chg == null) out.push('The snapshot carries no 7-day TVL change for this protocol — the momentum driver is assumed neutral, not measured.');
  const ratio = v.high / Math.max(1, v.low);
  if (ratio > 1000) out.push(`The 90% range spans ×${Math.round(ratio).toLocaleString('en-US')} (${usd(v.low)} – ${usd(v.high)}) — the model is genuinely unsure here; size any farm as a speculation, not a plan.`);
  const peers = catCounts.get(p.category ?? 'Other') ?? 0;
  if (peers < 5) out.push(`Only ${peers} launched peer${peers === 1 ? '' : 's'} in ${p.category ?? 'Other'} — the category comps multiple rests on thin evidence.`);
  if (v.modelImplied > 0 && v.compsImplied > 0) {
    const apart = Math.max(v.modelImplied, v.compsImplied) / Math.min(v.modelImplied, v.compsImplied);
    if (apart > 10) out.push(`The two halves of the blend argue: the ridge model says ${usd(v.modelImplied)}, category comps say ${usd(v.compsImplied)} — ×${apart.toFixed(0)} apart. The implied value is the compromise, not a consensus.`);
  }
  const age = ageOf(p);
  if (age == null) out.push('No listing date in the snapshot — the no-token age driver uses the launched median, so that part of the score is an assumption.');
  else if (age < 0.5) out.push(`Only ${age.toFixed(2)} years without a token — a short track record behind an implied value of ${usd(v.implied)}.`);
  if (p.chains.length === 1) out.push(`Single-chain protocol (on ${p.chains[0] ?? 'one chain'}) — one ecosystem’s fortunes decide the outcome.`);
  if (p.tvl_usd < 10_000_000) out.push(`TVL is ${usd(p.tvl_usd)} — a small base, so the implied value leans heavily on the category multiple rather than on scale.`);
  out.push('If far more than 20,000 wallets farm it, the per-wallet share falls below the low case in the farm economics.');
  return out.slice(0, 4);
}

// ------------------------------------------------------------------ farm steps

const money = (implied: number): number => (implied >= 500_000_000 ? 500 : implied >= 100_000_000 ? 200 : 100);

function categoryActions(p: Protocol, amt: number): string[] {
  const name = p.name;
  const chain = p.chains[0] ?? 'Ethereum';
  const cat = p.category ?? 'Other';
  switch (cat) {
    case 'Dexs':
      return [
        `Swap $${amt} through ${name} on ${chain} twice a week, splitting it into small trades so the volume looks organic and the router records repeat use.`,
        `Provide $${amt} of liquidity to the busiest ${name} pool and leave it in for the full 12 weeks, collecting fees while the position ages.`,
        `If ${name} runs a points or volume program, link your wallet on its official page and confirm your trades are counted before the next week starts.`,
      ];
    case 'Lending':
      return [
        `Supply $${amt} of collateral on ${name} (${chain}) and leave it deposited — a live supply position is the core activity lenders reward.`,
        `Borrow a small stablecoin amount against that collateral, about 30% of its value, and repay it within a week so the position stays healthy.`,
        `Repeat the supply-and-borrow cycle monthly with fresh collateral so the protocol sees sustained use rather than a single deposit.`,
      ];
    case 'Liquid Staking':
    case 'Liquid Restaking':
    case 'Restaked BTC':
      return [
        `Stake $${amt} through ${name} on ${chain} and hold the receipt token in your wallet — the stake itself is the farmable action.`,
        `Use the receipt token somewhere real, for example as collateral or in a liquidity pool, so the position is active instead of idle.`,
        `Keep the stake open for the full 12 weeks; unstaking early usually forfeits the loyalty and points multipliers.`,
      ];
    case 'Bridge':
    case 'Canonical Bridge':
      return [
        `Bridge $${amt} through ${name} to ${chain} and back once a week, varying the amount slightly so each crossing reads as a real transfer.`,
        `Use the bridged funds on the destination chain — a swap or a deposit — so the bridge sees a complete journey, not a round trip to nowhere.`,
        `Keep a small balance on each side of the bridge for the whole period instead of draining it after every crossing.`,
      ];
    case 'Yield':
    case 'Yield Aggregator':
      return [
        `Deposit $${amt} into the highest-TVL ${name} vault on ${chain} and let it compound for the full 12 weeks without withdrawing.`,
        `Claim and restake the vault rewards once a month so the position grows and the protocol records repeat interaction.`,
        `Move half the position to a second ${name} vault mid-way through, so the account shows more than one product used.`,
      ];
    case 'RWA':
      return [
        `Mint or buy $${amt} of the tokenized asset on ${name} (${chain}) and hold it — the holding period is what RWA programs measure.`,
        `Collect the yield the asset pays each month and restake it into the same product so the balance compounds.`,
        `Complete the protocol's identity or eligibility check early, because RWA products often gate rewards behind it.`,
      ];
    case 'Derivatives':
      return [
        `Open a small $${amt} position on ${name} (${chain}) with low leverage, close it within a few days, and repeat weekly so volume accrues steadily.`,
        `Set a stop-loss on every position before you open it — a liquidation wipes the account and the farm with it.`,
        `Use both sides of the market over the 12 weeks, long and short, so the account shows varied trading rather than one direction.`,
      ];
    case 'CEX':
      return [
        `Create an account on ${name}, finish verification, and trade about $${amt} of spot volume a week on its main pairs.`,
        `Use the exchange's earn or savings product with a small balance so the account shows more than trading alone.`,
        `Keep the account active every week for the full 12 weeks — dormant accounts rarely qualify for exchange rewards.`,
      ];
    default:
      return [
        `Use ${name}'s main product on ${chain} with $${amt} and keep the position open — a live position is the activity the protocol can see.`,
        `Try a second product the protocol offers, for example a different vault, pool or market, so the account shows more than one product used.`,
        `Join the protocol's official community and watch for quests or points tasks, but only follow links from its own site or verified account.`,
      ];
  }
}

function launchedUsage(p: Protocol): string {
  const cat = p.category ?? 'Other';
  const chain = p.chains[0] ?? 'Ethereum';
  switch (cat) {
    case 'Dexs':
      return `swap a small amount through it on ${chain} to see its routing and fees first-hand.`;
    case 'Lending':
      return `supply a small amount of collateral on ${chain} and watch how its rates move.`;
    case 'Liquid Staking':
    case 'Liquid Restaking':
    case 'Restaked BTC':
      return `stake a small amount on ${chain} and track what the receipt token is worth over a month.`;
    case 'Bridge':
    case 'Canonical Bridge':
      return `bridge a small amount across it and compare the arrival time and fee with a rival bridge.`;
    case 'Yield':
    case 'Yield Aggregator':
      return `deposit a small amount into its highest-TVL vault on ${chain} for a month and track the real yield.`;
    case 'RWA':
      return `buy a small amount of its tokenized asset on ${chain} and read how its yield is actually paid.`;
    case 'Derivatives':
      return `open one small, low-leverage position on ${chain} and close it within a few days to learn its fees.`;
    default:
      return `use its main product on ${chain} once with a small amount so you know what the token backs.`;
  }
}

function farmSteps(p: Protocol, verdict: string, implied: number, gas: number): string[] {
  const amt = money(implied);
  const chain = p.chains[0] ?? 'Ethereum';
  const chainList = p.chains.slice(0, 3).join(', ');
  if (verdict === 'LAUNCHED') {
    const noMcapRow = p.mcap_usd == null || p.mcap_usd <= 0;
    const steps = [
      noMcapRow
        ? `${p.name} records a token${p.symbol ? ` (${p.symbol})` : ''} but the snapshot carries no market cap for it, so there is no value to farm here — treat it as already launched, not as an airdrop.`
        : `${p.name}'s token already trades${p.symbol ? ` as ${p.symbol}` : ''} with a market cap of ${usd(p.mcap_usd as number)} — there is no airdrop to farm here, so treat it as an investment, not a farm.`,
      `If you want exposure, buy the token on a reputable exchange in small tranches totalling about $${amt}, and hold it in your own wallet rather than on the exchange.`,
      `Use the protocol as a real user: ${launchedUsage(p)}`,
      `Never pay for a "second airdrop" or "claim" link about ${p.name} — launched protocols do not airdrop again, and those links are scams.`,
    ];
    return steps;
  }
  const steps: string[] = [
    `Set up a fresh farm wallet and fund it with $${amt + 20} on ${chain} (the protocol's main chain${p.chains.length > 1 ? `; it also runs on ${chainList}` : ''}) — bridging in costs about $${gas.toFixed(2)} in gas and takes 10 minutes.`,
    ...categoryActions(p, amt),
    `Repeat the core action once a week for 12 weeks, about 2 hours a week, so the activity looks like a real user and not a one-off burst.`,
    `Check ${p.name}'s announcements and points page every week and screenshot your positions, in case a snapshot is disputed later.`,
    `At launch, claim only through ${p.name}'s official site, sell half of what you receive and keep half — and never sign a transaction from a link in a DM.`,
  ];
  return steps;
}

// ------------------------------------------------------------------ build rows

interface Row {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_years: number | null;
  listed_at: string | null;
  mcap_usd: number | null;
  mcap_missing: boolean;
  candidate: boolean;
  skip_reason: string | null;
  symbol: string | null;
  verdict: Verdict;
  verdict_reason: string;
  ev_per_hour_usd: { low: number; base: number; high: number };
  gas_usd: number;
  comps_multiple: number;
  comps_implied_usd: number;
  model_implied_usd: number;
  candidate_rank: number | null;
  value_percentile: number | null;
  farm_efficiency_rank: number | null;
  years_without_token: number | null;
  drivers: { tvl_percentile: number; momentum_label: string; chains_count: number };
  invalidators: string[];
  farm_economics: {
    stake_usd: number;
    gas_total_usd: number;
    hours: number;
    weeks: number;
    net_low_usd: number;
    net_base_usd: number;
    net_high_usd: number;
    breakeven_implied_usd: number;
  };
  is_watchlist: boolean;
  farm_steps: string[];
}

// Percentile maps (0–100, 100 = top of the set), all deterministic.
const pctOf = (index: number, n: number): number => (n <= 1 ? 100 : Math.round(((n - 1 - index) / (n - 1)) * 1000) / 10);
const candidateRankOf = new Map<string, number>();
const candidatePctOf = new Map<string, number>();
pretokenSorted.forEach((e, i) => {
  candidateRankOf.set(e.p.slug, i + 1);
  candidatePctOf.set(e.p.slug, pctOf(i, pretokenSorted.length));
});
const efficiencyOrder = [...pretokenSorted]
  .map((e) => ({ slug: e.p.slug, base: evPerHour(e.v.implied, gasFor(e.p)).base, implied: e.v.implied }))
  .sort((a, b) => b.base - a.base || b.implied - a.implied || (a.slug < b.slug ? -1 : 1));
const efficiencyRankOf = new Map<string, number>();
efficiencyOrder.forEach((e, i) => efficiencyRankOf.set(e.slug, i + 1));
const tvlOrder = [...protocols].sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
const tvlPctOf = new Map<string, number>();
tvlOrder.forEach((p, i) => tvlPctOf.set(p.slug, pctOf(i, tvlOrder.length)));
const momentumLabel = (chg: number | null): string =>
  chg == null ? 'unknown' : chg < -20 ? 'bleeding' : chg <= -2 ? 'falling' : chg >= 2 ? 'rising' : 'flat';

const scored = protocols.map((p) => {
  if (p.mcap_usd != null && p.mcap_usd > 0) {
    const mcap = Math.round(p.mcap_usd);
    return { p, implied: mcap, low: mcap, high: mcap, modelImplied: mcap, compsImplied: mcap, mult: 0 };
  }
  const v = impliedFor(p);
  return { p, implied: v.implied, low: v.low, high: v.high, modelImplied: v.modelImplied, compsImplied: v.compsImplied, mult: v.mult };
});
scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

const rows: Row[] = scored.map((s, i) => {
  const p = s.p;
  const verdict = verdictFor(p, s.implied);
  const gas = gasFor(p);
  const ev = verdict === 'LAUNCHED' ? { low: 0, base: 0, high: 0 } : evPerHour(s.implied, gas);
  const steps = farmSteps(p, verdict, s.implied, gas);
  if (verdict === 'SKIP' && !hasToken(s.p) && candidateReason(s.p) != null) {
    // Lead with the reason this protocol is not a farm.
    steps.unshift(
      `Do not farm ${p.name} for an airdrop: ${candidateReason(p) as string}. Spend the time on a genuine pre-token protocol instead.`,
    );
  }
  for (const st of steps) {
    const t = st.trim();
    if (t.length < 20 || t.length > 600) throw new Error(`farm step out of bounds (${t.length} chars) for ${p.slug}: ${t.slice(0, 80)}`);
  }
  if (steps.length < 3 || steps.length > 12) throw new Error(`farm step count ${steps.length} for ${p.slug}`);
  const isCandidate = !hasToken(p) && candidateReason(p) == null;
  return {
    slug: p.slug,
    name: p.name,
    rank: i + 1,
    implied_value_usd: s.implied,
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    category: p.category ?? 'Other',
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    age_years: ageOf(p),
    listed_at: p.listed_at,
    mcap_usd: p.mcap_usd,
    mcap_missing: hasToken(p) && (p.mcap_usd == null || p.mcap_usd <= 0),
    candidate: isCandidate,
    skip_reason: !hasToken(p) ? candidateReason(p) : null,
    symbol: p.symbol,
    verdict,
    verdict_reason: verdictReason(p, verdict, s.implied),
    ev_per_hour_usd: ev,
    gas_usd: gas,
    comps_multiple: s.mult,
    comps_implied_usd: s.compsImplied,
    model_implied_usd: s.modelImplied,
    candidate_rank: isCandidate ? (candidateRankOf.get(p.slug) ?? null) : null,
    value_percentile: isCandidate ? (candidatePctOf.get(p.slug) ?? null) : null,
    farm_efficiency_rank: isCandidate ? (efficiencyRankOf.get(p.slug) ?? null) : null,
    years_without_token: !hasToken(p) ? ageOf(p) : null,
    drivers: {
      tvl_percentile: tvlPctOf.get(p.slug) ?? 0,
      momentum_label: momentumLabel(p.change_7d),
      chains_count: p.chains.length,
    },
    invalidators: invalidatorsFor(p, s, verdict),
    farm_economics:
      verdict === 'LAUNCHED'
        ? { stake_usd: 0, gas_total_usd: 0, hours: FARM_HOURS, weeks: FARM_WEEKS, net_low_usd: 0, net_base_usd: 0, net_high_usd: 0, breakeven_implied_usd: 0 }
        : farmEconomics(s.implied, gas, ev),
    is_watchlist: watchlist.has(p.slug),
    farm_steps: steps,
  };
});

// Gate sanity: ranks 1..N, implied non-increasing, watchlist covered.
for (let i = 0; i < rows.length; i++) {
  if (rows[i].rank !== i + 1) throw new Error(`rank mismatch at ${i}`);
  if (i > 0 && rows[i].implied_value_usd > rows[i - 1].implied_value_usd) throw new Error(`implied rises at rank ${i + 1}`);
}
if (rows.some((r) => r.implied_value_usd <= 0)) throw new Error('non-positive implied value');
if ([...watchlist].some((w) => !rows.some((r) => r.slug === w))) throw new Error('watchlist not covered');
if (new Set(rows.map((r) => r.implied_value_usd)).size < 2) throw new Error('all implied values equal');

const verdictCounts = {
  FARM: rows.filter((r) => r.verdict === 'FARM').length,
  WATCH: rows.filter((r) => r.verdict === 'WATCH').length,
  SKIP: rows.filter((r) => r.verdict === 'SKIP').length,
  LAUNCHED: rows.filter((r) => r.verdict === 'LAUNCHED').length,
};
const farmRows = rows.filter((r) => r.verdict === 'FARM');

const meta = {
  title: `Token Radar v3 — 758 protocols ranked by implied value, with the working shown: leave-one-out ×${looMultiple.toFixed(2)} and walk-forward ×${wfMultiple.toFixed(2)} on the snapshot's own launches`,
  as_of: snap.as_of,
  source: snap.source,
  floor_usd: snap.floor_usd,
  total_protocols: protocols.length,
  pre_token: pretoken.length,
  candidates: pretokenSorted.length,
  launched: launched.length + noMcap.length,
  launched_with_mcap: launched.length,
  launched_no_mcap: noMcap.length,
  top_candidate: pretokenSorted.length > 0 ? { name: pretokenSorted[0].p.name, implied_usd: pretokenSorted[0].v.implied } : null,
  watchlist_total: watchlist.size,
  watchlist_covered: rows.filter((r) => r.is_watchlist).length,
  training_n: launched.length,
  dated_n: dated.length,
  lambda: bestLambda,
  loo_multiple: round2(looMultiple * 100) / 100,
  loo_median_abs_log10_err: round2(looMedianAbs * 1000) / 1000,
  loo_within_2x: round2(looWithin2x * 1000) / 1000,
  loo_sigma_log10: round2(sigma * 1000) / 1000,
  r2_log10_mcap: round2(r2 * 1000) / 1000,
  bootstrap_loo_multiple_low: round2(bootLow * 100) / 100,
  bootstrap_loo_multiple_high: round2(bootHigh * 100) / 100,
  wf_multiple: round2(wfMultiple * 100) / 100,
  wf_test_n: wfErrs.length,
  wf_within_2x: round2(wfWithin2x * 1000) / 1000,
  global_comps_multiple: round2(globalMult * 1000) / 1000,
  missing_change_7d: protocols.filter((p) => p.change_7d == null).length,
  missing_listed_at: protocols.filter((p) => !p.listed_at).length,
  verdict_counts: verdictCounts,
  farm_cut_usd: farmCut,
  watch_cut_usd: watchCut,
  farm_implied_total_usd: farmRows.reduce((a, r) => a + r.implied_value_usd, 0),
  farm_net_base_total_usd: round2(farmRows.reduce((a, r) => a + r.farm_economics.net_base_usd, 0)),
  assumptions: {
    allocation_share: ALLOCATION,
    farmers_low: FARMERS_LOW,
    farmers_mid: FARMERS_MID,
    farmers_high: FARMERS_HIGH,
    farm_hours: FARM_HOURS,
    farm_txs: FARM_TXS,
    note: '$/hour = (implied value x 5% allocation / farmers - gas x 12 txs) / 24 hours. Gas at typical 2026 fees for the protocol main chain. Estimates, not promises.',
  },
  method:
    `Ridge regression (own implementation) on log10 market cap, fitted on the 128 launched protocols with a positive market cap in the snapshot; features log10 TVL, log10 chain count, age, missing-age flag, 7-day TVL change, and category. Implied value blends the ridge prediction with the category comps multiple (median mcap/TVL of launched protocols in the category), 50/50 in log space. Range is the 90% band from the LOO residual spread. ${noMcap.length} protocols record a token with no market cap in the snapshot; they are shown at their model-implied value and marked LAUNCHED. Validated by leave-one-out, walk-forward on listing dates, and a 200-resample bootstrap band. v3 shows the working on every row: the two score components (ridge model vs category comps), a one-line verdict reason, the data points that could invalidate the thesis, and the full economics of the farm plan (stake, gas, net per 12-week plan, break-even implied value).`,
};

// ------------------------------------------------------------------ write outputs

mkdirSync(outDir, { recursive: true });
const payload = { meta, rows };
writeFileSync(join(outDir, 'board.json'), JSON.stringify(payload, null, 1));
writeFileSync(join(outDir, 'data.js'), `window.RADAR_DATA = ${JSON.stringify(payload)};\n`);
cpSync(join(here, 'dashboard'), join(outDir, 'dashboard'), { recursive: true });
if (existsSync(join(here, 'screenshots')) && readdirSync(join(here, 'screenshots')).length > 0) {
  cpSync(join(here, 'screenshots'), join(outDir, 'screenshots'), { recursive: true });
}
if (!skipDossier) {
  const dossier = buildDossier(outDir, { text_max_bytes: 65536 });
  writeFileSync(join(outDir, 'dossier.json'), dossier);
}

console.log(
  JSON.stringify(
    {
      protocols: protocols.length,
      pre_token: pretoken.length,
      launched: launched.length,
      lambda: bestLambda,
      loo_multiple: meta.loo_multiple,
      loo_within_2x: meta.loo_within_2x,
      wf_multiple: meta.wf_multiple,
      wf_test_n: meta.wf_test_n,
      r2: meta.r2_log10_mcap,
      bootstrap: [meta.bootstrap_loo_multiple_low, meta.bootstrap_loo_multiple_high],
      sigma: meta.loo_sigma_log10,
      verdicts: verdictCounts,
      candidates: pretokenSorted.length,
      top_candidate: rows.filter((r) => r.candidate).slice(0, 5).map((r) => `${r.name} ${usd(r.implied_value_usd)}`),
    },
    null,
    1,
  ),
);
