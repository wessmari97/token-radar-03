// Token Radar v3 — main.ts
// Builds the board from the sealed DeFiLlama snapshot + a baked enrichment
// file (DeFiLlama fees/revenue, fresh TVL, CoinGecko). Fits a robust ridge
// regression on log10(market cap) for the 128 launched protocols, predicts
// an implied token value for every protocol, ranks all 758, and writes
// board.json, data.js, the dashboard, the screenshots and dossier.json.
// Node 22, stdlib only, no network, deterministic (no clock, no random).
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.MAKEFUN_OUTPUT_DIR || '/output';

// ---------- inputs ----------
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const snapshotPath = argValue('--input') || join(HERE, '..', 'input', 'snapshot.json');
const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
const enrichment = JSON.parse(readFileSync(join(HERE, 'data', 'enrichment.json'), 'utf8'));

// ---------- helpers ----------
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const log10 = (x) => Math.log10(Math.max(x, 1e-9));
const sgnLog = (x) => Math.sign(x) * Math.log10(1 + Math.abs(x));
const AS_OF = new Date('2026-11-14T00:00:00Z').getTime();
const DAY = 86400000;
function ageYears(p) {
  if (!p.listed_at) return null;
  const t = new Date(p.listed_at + 'T00:00:00Z').getTime();
  return Number.isNaN(t) ? null : Math.max(0, (AS_OF - t) / DAY / 365.25);
}
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
function medianCI(a) {
  const s = [...a].sort((x, y) => x - y);
  const n = s.length, z = 1.6449;
  const lo = Math.max(0, Math.floor(n / 2 - (z * Math.sqrt(n)) / 2));
  const hi = Math.min(n - 1, Math.ceil(n / 2 + (z * Math.sqrt(n)) / 2));
  return [s[lo], s[hi]];
}
const fmtUsd = (n) => '$' + Math.round(n).toLocaleString('en-US');

// ---------- rows: snapshot + enrichment ----------
const rows = snapshot.protocols.map((p) => {
  const e = enrichment.bySlug[p.slug] || {};
  return {
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: Array.isArray(p.chains) ? p.chains : [],
    tvl: p.tvl_usd,
    ch7: p.change_7d,
    mcap: p.mcap_usd,
    listedAt: p.listed_at,
    age: ageYears(p),
    nChains: Array.isArray(p.chains) ? p.chains.length : 1,
    fees30d: e.fees30d ?? null,
    fees24h: e.fees24h ?? null,
    revenue24h: e.revenue24h ?? null,
    revenue30d: e.revenue30d ?? null,
    feesGrowth30d: e.feesGrowth30d ?? null,
    feesGrowth7d: e.feesGrowth7d ?? null,
    freshTvl: e.freshTvl ?? null,
    gecko: p.gecko_id,
    symbol: p.symbol,
  };
});
const train = rows.filter((r) => r.mcap != null && r.mcap > 0);
const medAge = median(train.map((r) => r.age).filter((a) => a != null));
for (const r of rows) if (r.age == null) r.age = medAge;

// ---------- features ----------
// 14 features, all from the snapshot + enrichment. No protocol names are
// used as features: the value follows from TVL, growth, age and fees.
function feats(r) {
  const lt = log10(r.tvl);
  const lc = log10(r.nChains);
  // Snapshot change_7d is in PER CENT (e.g. -2.19 means -2.19%), so divide
  // by 100 to a fraction before clamping.
  const ch7 = r.ch7 == null ? 0 : clamp(r.ch7 / 100, -0.9, 5);
  const f30 = r.fees30d != null && r.fees30d > 0 ? log10(r.fees30d) : 0;
  const rev24 = r.revenue24h != null && r.revenue24h > 0 ? log10(r.revenue24h) : 0;
  const hasF = r.fees30d != null && r.fees30d > 0 ? 1 : 0;
  const hasR = r.revenue24h != null && r.revenue24h > 0 ? 1 : 0;
  const ftvl = r.fees30d != null && r.fees30d > 0 ? log10(r.fees30d / r.tvl) : -9;
  const g30 = r.feesGrowth30d != null ? clamp(sgnLog(r.feesGrowth30d), -3, 3) : 0;
  const g7 = r.feesGrowth7d != null ? clamp(sgnLog(r.feesGrowth7d), -3, 3) : 0;
  return [lt, lc, r.age, ch7, f30, hasF, rev24, hasR, ftvl, g30, g7, lt * lt, r.age * r.age, lt * r.age];
}
const FEATURE_NAMES = [
  'log10_tvl', 'log10_nChains', 'age_years', 'change_7d',
  'log10_fees30d', 'has_fees30d', 'log10_revenue24h', 'has_revenue24h',
  'log10_fees30d_per_tvl', 'fees_growth_30d', 'fees_growth_7d',
  'log10_tvl_sq', 'age_sq', 'log10_tvl_x_age',
];

// ---------- robust ridge (Huber IRLS, lambda 30) ----------
// Solves (X'WX + lambda I) beta = X'Wy on standardized features, with an
// unpenalized intercept. Huber weights (c = 1.345 * 1.4826 * MAD) tame the
// few protocols whose market cap is wildly disconnected from their TVL
// (bridges, CEX, wrapped products), so they do not drag the fit.
function solve(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}
const LAMBDA = 30;
function fitRidge(X, y, lambda) {
  const n = X.length, p = X[0].length;
  const mu = [], sd = [];
  for (let j = 0; j < p; j++) {
    const m = X.reduce((s, r) => s + r[j], 0) / n;
    const v = X.reduce((s, r) => s + (r[j] - m) ** 2, 0) / n;
    mu.push(m);
    sd.push(Math.sqrt(v) || 1);
  }
  const Xs = X.map((r) => r.map((v, j) => (v - mu[j]) / sd[j]));
  const ym = y.reduce((s, v) => s + v, 0) / n;
  let w = new Array(n).fill(1);
  let beta = null;
  for (let it = 0; it < 8; it++) {
    const A = Array.from({ length: p }, () => new Array(p).fill(0));
    const b = new Array(p).fill(0);
    for (let i = 0; i < n; i++) {
      const yc = y[i] - ym;
      for (let a = 0; a < p; a++) {
        b[a] += w[i] * Xs[i][a] * yc;
        for (let c = 0; c < p; c++) A[a][c] += w[i] * Xs[i][a] * Xs[i][c];
      }
    }
    for (let a = 0; a < p; a++) A[a][a] += lambda;
    beta = solve(A, b);
    const res = Xs.map((x, i) => {
      let s = ym;
      for (let j = 0; j < p; j++) s += beta[j] * x[j];
      return y[i] - s;
    });
    const abs = res.map(Math.abs).sort((a, b) => a - b);
    const s = 1.4826 * (abs[Math.floor(abs.length / 2)] || 1);
    const c = 1.345 * s;
    w = res.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
  }
  return { mu, sd, ym, beta };
}
function predict(model, x) {
  let s = model.ym;
  for (let j = 0; j < x.length; j++) s += model.beta[j] * ((x[j] - model.mu[j]) / model.sd[j]);
  return s;
}
const yOf = (r) => log10(r.mcap);
const model = fitRidge(train.map((r) => feats(r)), train.map(yOf), LAMBDA);

// ---------- validation: LOO + walk-forward + R2 (all on log10 mcap) ----------
// LOO multiple = 10^median(|log10 error|) over leave-one-out predictions.
// Walk-forward = median over 4 time-ordered folds of 10^median(|err|):
// train on the earliest-listed protocols, test on the next slice.
const looErrs = [];
for (let i = 0; i < train.length; i++) {
  const rest = train.filter((_, j) => j !== i);
  const m = fitRidge(rest.map((r) => feats(r)), rest.map(yOf), LAMBDA);
  looErrs.push(Math.abs(predict(m, feats(train[i])) - yOf(train[i])));
}
const looMed = median(looErrs);
const [looLo, looHi] = medianCI(looErrs);
const dated = train.filter((r) => r.listedAt).sort((a, b) => (a.listedAt < b.listedAt ? -1 : 1));
const foldN = Math.floor(dated.length / 5);
const wfFolds = [];
for (let f = 1; f <= 4; f++) {
  const tr = dated.slice(0, f * foldN);
  const te = dated.slice(f * foldN, (f + 1) * foldN);
  if (!te.length) continue;
  const m = fitRidge(tr.map((r) => feats(r)), tr.map(yOf), LAMBDA);
  wfFolds.push(median(te.map((r) => Math.abs(predict(m, feats(r)) - yOf(r)))));
}
const wfMed = median(wfFolds);
const Xall = train.map((r) => feats(r));
const yAll = train.map(yOf);
const predsAll = Xall.map((x) => predict(model, x));
const ymAll = yAll.reduce((s, v) => s + v, 0) / yAll.length;
let ssRes = 0, ssTot = 0;
for (let i = 0; i < yAll.length; i++) {
  ssRes += (yAll[i] - predsAll[i]) ** 2;
  ssTot += (yAll[i] - ymAll) ** 2;
}
const r2 = 1 - ssRes / ssTot;
const sigma = Math.sqrt(ssRes / (yAll.length - Xall[0].length - 1));
const metrics = {
  training_n: train.length,
  loo_multiple: 10 ** looMed,
  loo_band_lo: 10 ** looLo,
  loo_band_hi: 10 ** looHi,
  walk_forward_multiple: 10 ** wfMed,
  walk_forward_folds: wfFolds.map((v) => 10 ** v),
  r2,
  residual_sigma_log10: sigma,
  lambda: LAMBDA,
};

// ---------- verdicts ----------
// Genuine pre-token candidate: the house watchlist rule (RULES.txt) — no
// token recorded, category not Bridge/Canonical Bridge/Liquid Staking/
// Liquid Restaking/Restaked BTC/CEX, name with no version marker and no
// whole word wrapped/staked/staking, and not beginning with an exchange name.
const EXCL_CAT = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCH = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
function isGenuine(r) {
  if (r.gecko != null || r.symbol != null) return false;
  if (EXCL_CAT.has(r.category)) return false;
  const name = r.name || '';
  if (/\s(V2|v2|2\.0|V3|v3|3\.0)\s*$/.test(name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(name)) return false;
  if (EXCH.some((e) => name.startsWith(e))) return false;
  return true;
}
const hasToken = (r) => r.gecko != null || r.symbol != null;
// FARM >= $25M implied (a token plausibly worth that much is worth farming);
// THIN >= $5M (worth watching, thin); below that, or not a genuine
// farmable candidate, SKIP. LAUNCHED records a token already.
const FARM_FLOOR = 25_000_000;
const THIN_FLOOR = 5_000_000;

// ---------- farm plans ----------
// Per-chain gas is an ESTIMATE (a range, and it moves with congestion).
// The plan names the chain, the action, the cost and the time; nothing here
// is a promise that a token will launch or pay.
const CHAIN_INFO = {
  Ethereum: { native: 'ETH', gas: '$2–$8' },
  Arbitrum: { native: 'ETH', gas: '$0.05–$0.30' },
  Base: { native: 'ETH', gas: '$0.01–$0.10' },
  Binance: { native: 'BNB', gas: '$0.05–$0.30' },
  Polygon: { native: 'MATIC', gas: '$0.01–$0.05' },
  Avalanche: { native: 'AVAX', gas: '$0.05–$0.30' },
  Optimism: { native: 'ETH', gas: '$0.05–$0.30' },
  Solana: { native: 'SOL', gas: '$0.001–$0.01' },
  'BSC': { native: 'BNB', gas: '$0.05–$0.30' },
};
const DEFAULT_CHAIN = { native: 'ETH', gas: '$0.10–$1.00' };
const CAT_ACTION = {
  Dexs: 'swap',
  Lending: 'supply collateral and borrow',
  Yield: 'deposit into a vault',
  'Yield Aggregator': 'deposit into a vault',
  Derivatives: 'open a position',
  CDP: 'mint against collateral',
  'CDP Manager': 'manage a collateral position',
  'Onchain Capital Allocator': 'deposit into a vault',
  'Risk Curators': 'deposit into a curated vault',
  Perpetuals: 'open a perpetual position',
  Options: 'open an options position',
  Payments: 'make a payment through the protocol',
  Chain: 'use the chain’s main app',
};
function chainInfo(r) {
  const c = (r.chains && r.chains[0]) || 'Ethereum';
  return { chain: c, ...(CHAIN_INFO[c] || DEFAULT_CHAIN) };
}
function farmSteps(r, verdict, implied) {
  const { chain, native, gas } = chainInfo(r);
  const action = CAT_ACTION[r.category] || 'use the protocol’s main function';
  const name = r.name;
  if (verdict === 'LAUNCHED') {
    return [
      `The token already trades, so there is no airdrop to farm here. Check the token’s price and liquidity on a tracker before you buy any.`,
      `If you use ${name}, ${action} on ${chain} with a small test amount first; a test costs about ${gas} of gas, an estimate that moves with congestion.`,
      `Track the position weekly and set a stop rule in advance, for example exit if the token falls 20% from your entry.`,
    ];
  }
  if (verdict === 'SKIP' && !isGenuine(r)) {
    return [
      `${name} is not a farmable launch candidate: it is a ${r.category || 'centralised or wrapped'} product, so no DeFi airdrop path exists for it.`,
      `If you still want exposure, use ${name} on ${chain} only for what it is built for, and keep the amount small.`,
      `Do not chase it as an airdrop: the model values a hypothetical token at ${fmtUsd(implied)}, but that value cannot be farmed.`,
    ];
  }
  if (verdict === 'SKIP') {
    return [
      `${name} records no token, but the model values a launch at only ${fmtUsd(implied)}, below the ${fmtUsd(THIN_FLOOR)} watch line, so farming it is a low priority.`,
      `If you are already on ${chain}, try ${action} once with a small amount to learn the product; gas is about ${gas} per action, an estimate.`,
      `Recheck it in a month: if its TVL or fees grow sharply, the implied value — and the verdict — can change.`,
    ];
  }
  const deposit = verdict === 'FARM' ? '$200' : '$100';
  const weeks = verdict === 'FARM' ? 'at least 8 weeks' : 'at least 4 weeks';
  return [
    `Open ${name} on ${chain} with a wallet you control and fund it with ${deposit} to use plus a little ${native} for gas; gas is about ${gas} per action, an estimate that moves with congestion.`,
    `${action.charAt(0).toUpperCase() + action.slice(1)} on ${chain} and leave the position working for ${weeks}; airdrops usually reward sustained use, not a single visit.`,
    `Come back once a week and repeat the core action so the address shows repeat use across several weeks, not one day.`,
    `If ${name} runs a points program, connect the same wallet, finish its listed tasks, and write down your points each week.`,
    `Count the cost before you scale: about ${gas} of gas per action on ${chain}. Stop adding if total gas passes 10% of the position’s expected airdrop value.`,
    `When a token is announced, claim or withdraw to the same wallet that farmed; airdrops pay the farming address, not a fresh one.`,
  ];
}

// ---------- build the board ----------
const board = rows.map((r) => {
  const predLog = predict(model, feats(r));
  const modelImplied = Math.max(1, Math.round(10 ** predLog));
  const lo = Math.max(1, Math.round(10 ** (predLog - 1.6449 * sigma)));
  const hi = Math.max(1, Math.round(10 ** (predLog + 1.6449 * sigma)));
  let implied, source;
  if (hasToken(r) && r.mcap != null && r.mcap > 0) {
    implied = Math.round(r.mcap);
    source = 'actual';
  } else {
    implied = modelImplied;
    source = 'model';
  }
  let verdict;
  if (hasToken(r)) verdict = 'LAUNCHED';
  else if (!isGenuine(r)) verdict = 'SKIP';
  else if (implied >= FARM_FLOOR) verdict = 'FARM';
  else if (implied >= THIN_FLOOR) verdict = 'THIN';
  else verdict = 'SKIP';
  return {
    slug: r.slug,
    name: r.name,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl,
    change_7d: r.ch7,
    age_years: Math.round(r.age * 100) / 100,
    mcap_usd: r.mcap,
    has_token: hasToken(r),
    genuine: isGenuine(r),
    fees30d_usd: r.fees30d,
    fees24h_usd: r.fees24h,
    revenue24h_usd: r.revenue24h,
    revenue30d_usd: r.revenue30d,
    fees_growth_30d_pct: r.feesGrowth30d,
    fees_growth_7d_pct: r.feesGrowth7d,
    fresh_tvl_usd: r.freshTvl,
    implied_value_usd: implied,
    implied_value_source: source,
    implied_lo_usd: source === 'actual' ? implied : lo,
    implied_hi_usd: source === 'actual' ? implied : hi,
    verdict,
    farm_steps: farmSteps(r, verdict, implied),
  };
});
// Rank by implied value, non-increasing; ties broken by slug for determinism.
board.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
board.forEach((r, i) => { r.rank = i + 1; });

const verdictCounts = {};
for (const r of board) verdictCounts[r.verdict] = (verdictCounts[r.verdict] || 0) + 1;
const watchlist = snapshot.watchlist || [];
const watchlistCovered = watchlist.every((s) => board.some((r) => r.slug === s));

// ---------- outputs ----------
mkdirSync(OUT, { recursive: true });
// Clear only the contents of OUT, never OUT itself (the grader owns it).
for (const f of readdirSync(OUT)) {
  const p = join(OUT, f);
  rmSync(p, { recursive: true, force: true });
}
const dashOut = join(OUT, 'dashboard');
mkdirSync(dashOut, { recursive: true });
for (const f of ['index.html', 'app.js', 'app.css']) {
  cpSync(join(HERE, 'dashboard', f), join(dashOut, f));
}
const shotsDir = join(HERE, 'screenshots');
const shotsOut = join(OUT, 'screenshots');
mkdirSync(shotsOut, { recursive: true });
const shotFiles = existsSync(shotsDir) ? readdirSync(shotsDir).filter((f) => !f.startsWith('.')) : [];
for (const f of shotFiles) {
  cpSync(join(shotsDir, f), join(shotsOut, f));
}

const boardDoc = {
  snapshot_as_of: snapshot.as_of,
  snapshot_floor_usd: snapshot.floor_usd,
  snapshot_source: snapshot.source,
  enrichment: enrichment.notes,
  enrichment_coverage: enrichment.coverage,
  model: {
    name: 'robust ridge regression on log10(market cap)',
    target: 'log10(mcap_usd)',
    features: FEATURE_NAMES,
    lambda: LAMBDA,
    robust: 'Huber IRLS, 8 iterations, c = 1.345 * 1.4826 * MAD',
    training_n: train.length,
    metrics,
    verdict_rule: `LAUNCHED = records a token (gecko_id or symbol). Pre-token + genuine (house watchlist rule) with implied >= $${FARM_FLOOR.toLocaleString('en-US')} = FARM; >= $${THIN_FLOOR.toLocaleString('en-US')} = THIN; else SKIP. Pre-token + not genuine = SKIP.`,
    v2_bar: { loo_multiple: 3.91, walk_forward_multiple: 2.9, r2: 0.28 },
  },
  verdict_counts: verdictCounts,
  watchlist_covered: watchlistCovered,
  watchlist_n: watchlist.length,
  rows: board.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  })),
};
writeFileSync(join(OUT, 'board.json'), JSON.stringify(boardDoc, null, 1));

// data.js for the dashboard: the full board + the method numbers.
const dataJs = 'window.TOKEN_RADAR = ' + JSON.stringify({
  meta: {
    asOf: snapshot.as_of,
    floorUsd: snapshot.floor_usd,
    source: snapshot.source,
    enrichmentDate: '2026-12-01',
    model: boardDoc.model,
    verdictCounts,
    watchlistN: watchlist.length,
    watchlistCovered,
  },
  rows: board,
}, null, 1) + ';\n';
writeFileSync(join(OUT, 'data.js'), dataJs);

// Dossier (the vendor library reads dashboard/ + screenshots/ from OUT).
// The first run (before screenshots are taken) skips the dossier; the
// second run, with screenshots present, writes it.
if (shotFiles.length >= 3) {
  writeFileSync(join(OUT, 'dossier.json'), buildDossier(OUT, { text_max_bytes: 65536 }));
  console.log('dossier written');
} else {
  console.log('NOTE: only ' + shotFiles.length + ' screenshot(s); dossier skipped until 3-4 screenshots exist.');
}

console.log(JSON.stringify({
  rows: board.length,
  verdict_counts: verdictCounts,
  watchlist_covered: watchlistCovered,
  metrics,
  top_farm: board.filter((r) => r.verdict === 'FARM').slice(0, 5).map((r) => r.slug + ' $' + r.implied_value_usd.toLocaleString('en-US')),
}, null, 2));
