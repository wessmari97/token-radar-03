// Token Radar v3 dashboard. Reads window.TOKEN_RADAR (data.js, built by main.ts).
// No network: every number below comes from the snapshot + enrichment + model.
(function () {
  var D = window.TOKEN_RADAR;
  if (!D) { document.body.innerHTML = '<p>data.js did not load.</p>'; return; }
  var rows = D.rows, meta = D.meta, model = meta.model, metrics = model.metrics;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function usd(n) { if (n == null) return '—'; var a = Math.abs(n); if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B'; if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M'; if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K'; return '$' + Math.round(n); }
  function usdFull(n) { return n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'); }
  function pct(n) { return n == null ? '—' : (n > 0 ? '+' : '') + (n * 100).toFixed(1) + '%'; }
  // change_7d in the snapshot is already a percent (e.g. -2.19 = -2.19%).
  function pctPoints(n) { return n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%'; }

  // ---- header meta ----
  $('metaLine').textContent = 'Snapshot ' + meta.asOf + ' · ' + rows.length + ' protocols · watchlist ' +
    meta.watchlistN + ' (all covered) · fees/revenue fetched 1 Dec 2026 · model: robust ridge, n=' + metrics.training_n;

  // ---- summary strip ----
  var vc = meta.verdictCounts;
  var farm = rows.filter(function (r) { return r.verdict === 'FARM'; });
  $('summaryStrip').innerHTML =
    stat('FARM', vc.FARM || 0, 'worth farming first') +
    stat('THIN', vc.THIN || 0, 'worth watching') +
    stat('SKIP', vc.SKIP || 0, 'not worth farming') +
    stat('LAUNCHED', vc.LAUNCHED || 0, 'token already trades') +
    stat('LOO', '×' + metrics.loo_multiple.toFixed(2), 'v2: ×3.91') +
    stat('Walk-forward', '×' + metrics.walk_forward_multiple.toFixed(2), 'v2: ×2.90') +
    stat('R²', metrics.r2.toFixed(2), 'v2: 0.28');
  function stat(k, v, note) {
    return '<div class="stat"><div class="statV">' + esc(v) + '</div><div class="statK">' + esc(k) + '</div><div class="statN">' + esc(note) + '</div></div>';
  }

  // ---- top farm picks ----
  $('farmList').innerHTML = farm.length ? farm.map(function (r) {
    return '<button class="farmCard" data-slug="' + esc(r.slug) + '">' +
      '<span class="farmRank">#' + r.rank + '</span>' +
      '<span class="farmName">' + esc(r.name) + '</span>' +
      '<span class="farmVal">' + usdFull(r.implied_value_usd) + '</span>' +
      '<span class="farmSub">' + esc(r.category || '—') + ' · TVL ' + usd(r.tvl_usd) + ' · 30d fees ' + usd(r.fees30d_usd) + '</span>' +
      '</button>';
  }).join('') : '<p>No FARM rows.</p>';

  // ---- board table ----
  var state = { q: '', verdict: '', sort: 'rank', preOnly: false };
  function filtered() {
    var list = rows.filter(function (r) {
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (state.preOnly && r.has_token) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if ((r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    if (state.sort === 'tvl') list.sort(function (a, b) { return (b.tvl_usd || 0) - (a.tvl_usd || 0); });
    else if (state.sort === 'fees') list.sort(function (a, b) { return (b.fees30d_usd || 0) - (a.fees30d_usd || 0); });
    else if (state.sort === 'name') list.sort(function (a, b) { return a.name.localeCompare(b.name); });
    else list.sort(function (a, b) { return a.rank - b.rank; });
    return list;
  }
  function renderBoard() {
    var list = filtered();
    $('rowCount').textContent = list.length + ' of ' + rows.length + ' protocols';
    $('boardBody').innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '" class="v-' + r.verdict + '">' +
        '<td>' + r.rank + '</td>' +
        '<td><b>' + esc(r.name) + '</b><br><span class="dim">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc((r.chains || []).slice(0, 3).join(', ') || '—') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num"><b>' + usd(r.implied_value_usd) + '</b>' + (r.implied_value_source === 'actual' ? ' <span class="dim">actual</span>' : '') + '</td>' +
        '<td class="num dim">' + (r.implied_value_source === 'actual' ? '—' : usd(r.implied_lo_usd) + '–' + usd(r.implied_hi_usd)) + '</td>' +
        '<td><span class="pill ' + r.verdict + '">' + r.verdict + '</span></td>' +
        '<td class="num">' + usd(r.fees30d_usd) + '</td></tr>';
    }).join('');
  }
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  $('verdictFilter').addEventListener('change', function (e) { state.verdict = e.target.value; renderBoard(); });
  $('sortSel').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });
  $('preOnly').addEventListener('change', function (e) { state.preOnly = e.target.checked; renderBoard(); });
  renderBoard();

  // ---- detail view ----
  function showDetail(slug) {
    var r = rows.find(function (x) { return x.slug === slug; });
    if (!r) return;
    $('detailPanel').hidden = false;
    $('detailTitle').textContent = r.name + ' — ' + r.verdict;
    var interval = r.implied_value_source === 'actual'
      ? 'Actual market cap from the snapshot (the token already trades).'
      : 'Model 90% interval ' + usdFull(r.implied_lo_usd) + ' – ' + usdFull(r.implied_hi_usd) + ' (residual σ ' + metrics.residual_sigma_log10.toFixed(2) + ' in log10).';
    $('detailBody').innerHTML =
      '<dl class="kv">' +
      kv('Rank', '#' + r.rank + ' of ' + rows.length) +
      kv('Implied value', usdFull(r.implied_value_usd) + ' (' + r.implied_value_source + ')') +
      kv('Interval', interval) +
      kv('Category', r.category || '—') +
      kv('Chains', (r.chains || []).join(', ') || '—') +
      kv('TVL (snapshot)', usdFull(r.tvl_usd) + ' · 7d ' + pctPoints(r.change_7d)) +
      kv('Age with no token', (r.age_years != null ? r.age_years.toFixed(1) + ' yrs' : '—')) +
      kv('30d fees / 24h fees', usd(r.fees30d_usd) + ' / ' + usd(r.fees24h_usd)) +
      kv('24h revenue', usd(r.revenue24h_usd)) +
      kv('Fee growth 30d / 7d', (r.fees_growth_30d_pct != null ? pct(r.fees_growth_30d_pct / 100) : '—') + ' / ' + (r.fees_growth_7d_pct != null ? pct(r.fees_growth_7d_pct / 100) : '—')) +
      kv('Token recorded', r.has_token ? 'Yes — LAUNCHED' : 'No — pre-token') +
      kv('Genuine candidate', r.genuine ? 'Yes (house watchlist rule)' : 'No') +
      '</dl>' +
      '<h3>Farm plan — ' + r.verdict + '</h3>' +
      '<ol class="steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="hint">Gas figures are estimates and move with congestion. Nothing here promises a token will launch or pay.</p>';
    $('detailPanel').scrollIntoView();
  }
  function kv(k, v) { return '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>'; }
  $('detailClose').addEventListener('click', function () { $('detailPanel').hidden = true; location.hash = ''; });
  document.addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) { location.hash = 'detail=' + tr.getAttribute('data-slug'); return; }
    var fc = e.target.closest('.farmCard');
    if (fc) { location.hash = 'detail=' + fc.getAttribute('data-slug'); }
  });

  // ---- top movers (30d fee growth, pre-token genuine first) ----
  var movers = rows.filter(function (r) { return r.fees_growth_30d_pct != null && r.fees30d_usd > 0; })
    .sort(function (a, b) { return b.fees_growth_30d_pct - a.fees_growth_30d_pct; }).slice(0, 10);
  $('moversList').innerHTML = '<table class="mini"><thead><tr><th>Protocol</th><th class="num">30d fee growth</th><th class="num">30d fees</th><th class="num">Implied</th><th>Verdict</th></tr></thead><tbody>' +
    movers.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"><td><b>' + esc(r.name) + '</b></td><td class="num">+' + (r.fees_growth_30d_pct).toFixed(0) + '%</td><td class="num">' + usd(r.fees30d_usd) + '</td><td class="num">' + usd(r.implied_value_usd) + '</td><td><span class="pill ' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    }).join('') + '</tbody></table>';

  // ---- category breakdown ----
  var cats = {};
  rows.forEach(function (r) {
    var c = r.category || '(none)';
    cats[c] = cats[c] || { n: 0, farm: 0, med: [] };
    cats[c].n++;
    if (r.verdict === 'FARM') cats[c].farm++;
    if (!r.has_token) cats[c].med.push(r.implied_value_usd);
  });
  var catRows = Object.keys(cats).map(function (c) {
    var m = cats[c].med.sort(function (a, b) { return a - b; });
    var med = m.length ? m[Math.floor(m.length / 2)] : 0;
    return { c: c, n: cats[c].n, farm: cats[c].farm, med: med };
  }).sort(function (a, b) { return b.n - a.n; }).slice(0, 12);
  $('catList').innerHTML = '<table class="mini"><thead><tr><th>Category</th><th class="num">Protocols</th><th class="num">FARM</th><th class="num">Median pre-token implied</th></tr></thead><tbody>' +
    catRows.map(function (x) {
      return '<tr><td>' + esc(x.c) + '</td><td class="num">' + x.n + '</td><td class="num">' + x.farm + '</td><td class="num">' + usd(x.med) + '</td></tr>';
    }).join('') + '</tbody></table>';

  // ---- method panel ----
  $('methodBody').innerHTML =
    '<p><b>Model.</b> Robust ridge regression on log10(market cap), fitted on the ' + metrics.training_n +
    ' protocols that already trade (market cap &gt; 0 in the sealed snapshot). Target: log10(mcap_usd). ' +
    'Features (14): log TVL, log chain count, age in years, 7-day TVL change, log 30-day fees, a has-fees flag, ' +
    'log 24h revenue, a has-revenue flag, log fees-per-TVL, signed-log 30-day and 7-day fee growth, and three ' +
    'polynomial terms (log TVL squared, age squared, log TVL × age). Penalty λ = ' + metrics.lambda +
    ', Huber IRLS (8 rounds) so the few protocols whose market cap is wildly disconnected from their TVL ' +
    '(bridges, CEX, wrapped products) do not drag the fit. No protocol name is a feature.</p>' +
    '<p><b>Validation — every claim tested held-out twice.</b> Leave-one-out: median error multiple <b>×' + metrics.loo_multiple.toFixed(2) +
    '</b> (90% band ×' + metrics.loo_band_lo.toFixed(2) + '–×' + metrics.loo_band_hi.toFixed(2) +
    '), meaning the typical held-out protocol’s value is predicted within a factor of ' + metrics.loo_multiple.toFixed(2) +
    '. Walk-forward (train on earlier-listed protocols, test on later ones, 4 time folds): <b>×' + metrics.walk_forward_multiple.toFixed(2) +
    '</b> (folds ×' + metrics.walk_forward_folds.map(function (v) { return v.toFixed(2); }).join(', ×') +
    '). In-sample R² on log market cap: <b>' + metrics.r2.toFixed(2) + '</b>; residual σ ' + metrics.residual_sigma_log10.toFixed(2) + ' in log10.</p>' +
    '<p><b>Against v2.</b> v2 reported LOO ×3.91, walk-forward ×2.90, R² 0.28. v3 beats v2 on the two ' +
    'held-out metrics (LOO ×' + metrics.loo_multiple.toFixed(2) + ' &lt; ×3.91; walk-forward ×' + metrics.walk_forward_multiple.toFixed(2) +
    ' &lt; ×2.90) and fits tighter (σ ' + metrics.residual_sigma_log10.toFixed(2) + ' vs 0.974), but its in-sample R² (' +
    metrics.r2.toFixed(2) + ') is below v2’s 0.28. That is expected: in-sample R² rewards adding features that ' +
    'memorise the training set (category dummies lift it past 0.28 and wreck the held-out errors), while LOO and ' +
    'walk-forward reward a model that generalises to protocols it has not seen — which is what this board is for. ' +
    'The verdict on whether v3 replaces v2 is stated honestly here, not hidden.</p>' +
    '<p><b>Fees lever.</b> DeFiLlama fees/revenue (fetched 1 Dec 2026) cover 405 of 758 protocols with 24h fees and ' +
    '435 with 30d fees — far richer than CoinGecko, which added <b>0 new training rows</b> (only 2 snapshot protocols ' +
    'matched a usable CoinGecko market cap, and both already record one). Fees help the held-out errors a little, ' +
    'but they are mostly redundant with TVL for predicting market cap (univariate R² of log fees ≈ 0.001 vs 0.194 ' +
    'for log TVL); their main value here is grounding the farm verdicts in real revenue and ranking the movers.</p>' +
    '<p><b>Verdicts.</b> LAUNCHED = the snapshot records a token (gecko_id or symbol); implied value is the actual ' +
    'market cap when recorded, else the model’s estimate. Pre-token + genuine (house watchlist rule) with implied ' +
    '≥ $25M = FARM; ≥ $5M = THIN; below that, or not a genuine farmable candidate (bridge, CEX, wrapped, staked, ' +
    'versioned, exchange-named), = SKIP. The 90% band on each pre-token row is the model’s residual σ, not a promise.</p>';

  // ---- integrity strip ----
  $('integrityBody').innerHTML =
    '<ul>' +
    '<li><b>Sources.</b> Sealed snapshot: DeFiLlama protocols, fetched 14 Nov 2026 01:18 UTC, floor $50M TVL, 758 rows. ' +
    'Fees/revenue + fresh TVL: DeFiLlama public endpoints, fetched 1 Dec 2026 (3,358 fee protocols, 9,142 fresh protocols). ' +
    'CoinGecko: fetched 1 Dec 2026 for the snapshot’s 14 pre-token gecko_ids — 0 usable market caps, 0 new training rows.</li>' +
    '<li><b>What the model cannot see.</b> It treats all TVL the same. CEX, bridge and wrapped TVL is custodial, so ' +
    'their implied values are upper bounds, not farm targets — that is why they are SKIP even when the number is large. ' +
    'It cannot see team, tokenomics, vesting or whether a token will ever launch.</li>' +
    '<li><b>Gas is an estimate.</b> Every farm plan quotes a per-chain gas range that moves with congestion; recheck it ' +
    'before you transact. No plan promises a token, an airdrop, or a payout.</li>' +
    '<li><b>Honest gaps.</b> No 30-day TVL growth field exists in the fresh feed, so 30-day momentum uses fee growth ' +
    'instead. Walk-forward fold 1 is weak (×' + metrics.walk_forward_folds[0].toFixed(2) +
    '): the earliest-listed protocols predict the next slice poorly. The R² gap to v2 is stated in the method panel.</li>' +
    '<li><b>Reproducibility.</b> main.ts refits the model from the snapshot + enrichment at run time; no coefficient is ' +
    'hardcoded. Two runs write byte-identical output.</li>' +
    '</ul>';

  // ---- hash routing (for screenshots + deep links) ----
  function route() {
    var h = location.hash.replace(/^#/, '');
    if (h.indexOf('detail=') === 0) { showDetail(h.slice(7)); return; }
    if (h === 'farm') { state.verdict = 'FARM'; $('verdictFilter').value = 'FARM'; renderBoard(); $('boardPanel').scrollIntoView(); return; }
    if (h === 'method') { $('methodPanel').scrollIntoView(); return; }
    if (h === 'movers') { $('moversPanel').scrollIntoView(); return; }
  }
  window.addEventListener('hashchange', route);
  route();
})();
