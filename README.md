# Token Radar v3 — every pre-token protocol, ranked by what its token would be worth, with the working shown

![Token Radar](https://make.fun/badge/token-radar-01.svg)
![Rank](https://make.fun/badge/token-radar-01/wessmari97/token-radar-03/rank.svg)
![Reward](https://make.fun/badge/token-radar-01/wessmari97/token-radar-03/reward.svg)

Built for the [token-radar-01 bounty on make.fun](https://make.fun/bounty/token-radar-01) — find the protocols whose token does not exist yet, rank them by implied value, and show a reader how to farm each one.

A token launch radar over a DeFiLlama snapshot: 758 protocols, a ridge value
model fitted on the 128 that already launched, and a dashboard that shows its
work — the score's two halves, the reason for every verdict, and what could
prove each call wrong.

## The model (unchanged from v2 — it was never the problem)

- Ridge regression on log market cap (λ = 0.1, chosen by leave-one-out over a
  grid), features: log TVL, log chain count, years without a token, 7-day TVL
  change, category.
- Implied value blends the ridge prediction with the category comps multiple
  (median mcap/TVL of launched peers), 50/50 in log space.
- Validation, measured on this snapshot: **leave-one-out ×3.91** (28% within
  ×2; bootstrap 90% band ×3.01–×4.68), **walk-forward ×2.90** on 48 later
  launches (31% within ×2). The leave-one-out residual spread sets every
  row's 90% range.

## What v3 adds — the explanation layer

- **Hero + KPI cards + validation metric cards**: the proof is on the cover,
  not buried in a paragraph.
- **Two rankings**: Launch Potential (implied value) and Farm Efficiency
  ($/hour), each row with its verdict and a one-line reason.
- **FARM / WATCH / SKIP verdicts** — same tiers as v2 (WATCH is v2's THIN
  tier, renamed), now each carrying the reason it earned the label.
- **Research-terminal detail view**: "Why this ranks here" (ridge vs comps
  component bars + the 90% range band), the drivers (TVL percentile, labeled
  momentum, years without a token, chain count), and "What could invalidate
  this thesis?" — generated per row from that row's own data.
- **Farm economics per candidate**: stake, gas total, net low/base/high per
  12-week plan, and the break-even implied value, with the assumptions
  stated on the page.
- **Two-protocol comparison** and a dedicated step-by-step farm plan view.

## Run

```sh
npm run build   # reads the kit snapshot, writes out/ (board.json, data.js, dashboard, dossier)
```

`main.ts` reads `/input/snapshot.json` (or `--input <path>`), writes
`/output/board.json`, `/output/data.js`, copies `dashboard/` and
`screenshots/` into `/output`, and writes the dossier via
`vendor/makefun-board.ts`. Fully offline; the dashboard makes no network
requests.
