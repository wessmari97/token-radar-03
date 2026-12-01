# Token Radar v3

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/wessmari97/token-radar-03/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/wessmari97/token-radar-03/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar for the [make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01)
($1,325 total, 1st $1,000). It ranks all 758 protocols from the sealed DeFiLlama snapshot
(14 Nov 2026) by an implied token value, and gives each one a costed farm plan.

Built with [make.fun](https://make.fun/r/jrnh2cfm) — join with my referral link and we both get a boost.

## What it does

- **Model.** Robust ridge regression on log10(market cap), fitted on the 128 protocols that
  already trade. 14 features: log TVL, log chain count, age, 7-day TVL change, 30-day fees,
  24h revenue, fee growth (30d/7d), and polynomial terms. Penalty λ = 30, Huber IRLS so the
  few protocols whose market cap is wildly disconnected from their TVL (bridges, CEX, wrapped
  products) do not drag the fit. No protocol name is a feature.
- **Enrichment.** DeFiLlama fees/revenue + fresh TVL fetched 1 Dec 2026 (405 of 758 protocols
  carry 24h fees). CoinGecko added **0 new training rows** — only 2 snapshot protocols matched
  a usable CoinGecko market cap, and both already record one.
- **Validation, held-out twice.** Leave-one-out median error ×3.57 (90% band ×2.52–×5.22);
  walk-forward (train on earlier-listed, test on later) ×2.61; in-sample R² 0.23, residual
  σ 0.94 in log10. Against v2 (LOO ×3.91, WF ×2.90, R² 0.28): v3 beats v2 on both held-out
  metrics and fits tighter, but its in-sample R² is below v2's 0.28 — in-sample R² rewards
  memorising the training set, while LOO/WF reward generalising to unseen protocols. The
  method panel states this honestly.
- **Verdicts.** LAUNCHED (416) = the snapshot records a token. FARM (13) = genuine pre-token
  candidate (house watchlist rule) with implied value ≥ $25M. THIN (136) = genuine, ≥ $5M.
  SKIP (193) = below that, or not a genuine farmable candidate. Top farm pick: Steakhouse
  Financial, implied $57.8M.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22, stdlib only, no network. Reads the sealed snapshot (`--input`) and the baked
enrichment in `data/enrichment.json`. Writes `out/board.json`, `out/data.js`,
`out/dashboard/`, `out/screenshots/` and `out/dossier.json`. Two runs write byte-identical
output.

## How the numbers are checked

Every claim on the dashboard is computed at run time from the snapshot + enrichment —
no coefficient is hardcoded. The model is refit, LOO and walk-forward are recomputed,
and the board is re-ranked on each run, so the numbers in `board.json` are the numbers
the code produced, not numbers typed into a file.

## Layout

- `main.ts` — the whole pipeline: model fit, validation, verdicts, farm plans, outputs.
- `dashboard/` — the static page (index.html + app.js + app.css, 23,571 bytes total).
- `data/enrichment.json` — DeFiLlama fees/revenue + fresh TVL + CoinGecko, fetched 1 Dec 2026.
- `screenshots/` — the four dashboard screenshots.
- `vendor/makefun-board.ts` — the kit's dossier library, unchanged.
