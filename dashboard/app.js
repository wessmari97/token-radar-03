// Token Radar v3 dashboard — renders window.RADAR_DATA, no network.
// Views: board (Launch Potential / Farm Efficiency tabs), detail (research
// terminal), farm (plan + economics), compare (two protocols side by side).
// URL params for deep links and screenshot staging:
//   ?tab=eff  ?verdict=FARM  ?cat=Dexs  ?view=detail&slug=…  ?view=farm&slug=…
//   ?view=compare&slug=…&slug2=…
(function () {
  var D = window.RADAR_DATA;
  if (!D) { document.body.innerHTML = '<p style="padding:40px">No radar data loaded.</p>'; return; }
  var meta = D.meta, rows = D.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function usd(n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function usd2(n) { return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2); }
  function pct(n) {
    if (n == null) return '—';
    return '<span class="' + (n >= 0 ? 'pos' : 'neg') + '">' + (n >= 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  }
  function $(id) { return document.getElementById(id); }
  function badge(v) { return '<span class="badge ' + v + '">' + v + '</span>'; }

  // ---- integrity strip
  $('integrity').innerHTML =
    '<b>Data:</b> DeFiLlama snapshot ' + esc(meta.as_of) +
    '<br><b>Coverage:</b> ' + meta.total_protocols + '/' + meta.total_protocols + ' protocols · watchlist ' +
    meta.watchlist_covered + '/' + meta.watchlist_total +
    '<br><b>Training:</b> ' + meta.training_n + ' launched · <b>Missing:</b> ' +
    meta.missing_change_7d + ' change_7d, ' + meta.missing_listed_at + ' dates';

  // ---- validation strip: the proof, as metric cards
  $('validation').innerHTML =
    vcard('Leave-one-out', '×' + meta.loo_multiple.toFixed(2),
      (meta.loo_within_2x * 100).toFixed(0) + '% of the ' + meta.training_n + ' launches predicted within ×2 · 90% band ×' +
      meta.bootstrap_loo_multiple_low.toFixed(2) + '–×' + meta.bootstrap_loo_multiple_high.toFixed(2)) +
    vcard('Walk-forward', '×' + meta.wf_multiple.toFixed(2),
      'Trained on earlier listings only, tested on ' + meta.wf_test_n + ' later ones · ' +
      (meta.wf_within_2x * 100).toFixed(0) + '% within ×2') +
    vcard('Model', 'ridge, λ = ' + meta.lambda,
      'λ chosen by leave-one-out over the grid · R² ' + meta.r2_log10_mcap.toFixed(2) + ' on log market cap · residual σ ' +
      meta.loo_sigma_log10.toFixed(2)) +
    vcard('Blend', '50 / 50',
      'Ridge prediction blended with the category comps multiple (median ×' + meta.global_comps_multiple.toFixed(2) +
      ' of TVL) in log space — both halves shown on every row');
  function vcard(k, v, s) {
    return '<div class="vcard"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + s + '</div></div>';
  }

  // ---- KPI stats
  var vc = meta.verdict_counts;
  $('stats').innerHTML =
    stat('Protocols analysed', meta.total_protocols) +
    stat('Pre-token candidates', meta.candidates) +
    stat('Watchlist covered', meta.watchlist_covered + '/' + meta.watchlist_total) +
    stat('FARM — high conviction', vc.FARM) +
    stat('WATCH', vc.WATCH) +
    stat('FARM implied, total', usd(meta.farm_implied_total_usd)) +
    stat('FARM net, base case', usd(Math.round(meta.farm_net_base_total_usd)) + ' <small>per 12-week plan, all FARM rows</small>');
  function stat(k, v) { return '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>'; }

  // ---- category options
  var cats = [];
  rows.forEach(function (r) { if (cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort();
  $('cat').innerHTML = '<option value="">All categories</option>' +
    cats.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');

  // ---- board
  var tab = 'launch';
  var sel = null;
  function filtered() {
    var q = $('q').value.trim().toLowerCase();
    var view = $('view').value, verdict = $('verdict').value, cat = $('cat').value;
    var list = rows.filter(function (r) {
      if (view === 'pretoken' && !r.candidate) return false;
      if (view === 'allpretoken' && r.verdict === 'LAUNCHED') return false;
      if (view === 'launched' && r.verdict !== 'LAUNCHED') return false;
      if (verdict && r.verdict !== verdict) return false;
      if (cat && r.category !== cat) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + r.category).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    if (tab === 'eff') {
      list.sort(function (a, b) {
        var ar = a.farm_efficiency_rank, br = b.farm_efficiency_rank;
        if (ar == null && br == null) return b.implied_value_usd - a.implied_value_usd;
        if (ar == null) return 1;
        if (br == null) return -1;
        return ar - br;
      });
    }
    return list;
  }
  function renderBoard() {
    var list = filtered();
    var head, html;
    if (tab === 'launch') {
      $('board-head').innerHTML = '<tr><th>#</th><th>Protocol</th><th>Category</th><th class="num">TVL</th>' +
        '<th class="num">7-day TVL</th><th class="num">Implied value</th><th>Verdict — and why</th><th class="num">$/hour</th></tr>';
      html = list.slice(0, 400).map(function (r) {
        return '<tr data-slug="' + esc(r.slug) + '"' + (sel === r.slug ? ' class="sel"' : '') + '>' +
          '<td>' + (r.candidate_rank != null ? r.candidate_rank : '—') + '</td>' +
          '<td><span class="name">' + esc(r.name) + '</span> ' + (r.is_watchlist ? '<span class="star" title="On the watchlist">★</span>' : '') +
          '<br><span class="slug">' + esc(r.slug) + '</span></td>' +
          '<td>' + esc(r.category) + '</td>' +
          '<td class="num">' + usd(r.tvl_usd) + '</td>' +
          '<td class="num">' + pct(r.change_7d) + '</td>' +
          '<td class="num">' + usd(r.implied_value_usd) +
          (r.verdict === 'LAUNCHED' && !r.mcap_missing ? '<span class="range">realized mcap</span>'
            : '<span class="range">' + usd(r.implied_low_usd) + ' – ' + usd(r.implied_high_usd) + '</span>') +
          (r.value_percentile != null ? '<span class="pct">p' + r.value_percentile.toFixed(0) + ' of candidates</span>' : '') + '</td>' +
          '<td>' + badge(r.verdict) + '<span class="reason">' + esc(r.verdict_reason) + '</span></td>' +
          '<td class="num">' + (r.verdict === 'LAUNCHED' ? '—' : usd2(r.ev_per_hour_usd.base)) + '</td></tr>';
      }).join('');
    } else {
      $('board-head').innerHTML = '<tr><th>Eff. #</th><th>Protocol</th><th>Verdict</th>' +
        '<th class="num">$/hour low</th><th class="num">$/hour base</th><th class="num">$/hour high</th>' +
        '<th class="num">Net per plan (base)</th><th class="num">Gas, 12 txs</th><th class="num">Break-even implied</th><th class="num">Implied</th></tr>';
      html = list.slice(0, 400).map(function (r) {
        var e = r.farm_economics, ev = r.ev_per_hour_usd;
        return '<tr data-slug="' + esc(r.slug) + '"' + (sel === r.slug ? ' class="sel"' : '') + '>' +
          '<td>' + (r.farm_efficiency_rank != null ? r.farm_efficiency_rank : '—') + '</td>' +
          '<td><span class="name">' + esc(r.name) + '</span> ' + (r.is_watchlist ? '<span class="star">★</span>' : '') +
          '<br><span class="slug">' + esc(r.slug) + ' · ' + esc(r.category) + '</span></td>' +
          '<td>' + badge(r.verdict) + '</td>' +
          '<td class="num">' + (r.verdict === 'LAUNCHED' ? '—' : usd2(ev.low)) + '</td>' +
          '<td class="num"><b>' + (r.verdict === 'LAUNCHED' ? '—' : usd2(ev.base)) + '</b></td>' +
          '<td class="num">' + (r.verdict === 'LAUNCHED' ? '—' : usd2(ev.high)) + '</td>' +
          '<td class="num">' + (r.verdict === 'LAUNCHED' ? '—' : usd(Math.round(e.net_base_usd))) + '</td>' +
          '<td class="num">' + (r.verdict === 'LAUNCHED' ? '—' : usd2(e.gas_total_usd)) + '</td>' +
          '<td class="num">' + (r.verdict === 'LAUNCHED' ? '—' : usd(e.breakeven_implied_usd)) + '</td>' +
          '<td class="num">' + usd(r.implied_value_usd) + '</td></tr>';
      }).join('');
    }
    $('rows').innerHTML = html || '<tr><td colspan="10">No protocols match this filter.</td></tr>';
    $('count').textContent = 'Showing ' + Math.min(list.length, 400) + ' of ' + list.length +
      ' matching protocols · full board: ' + rows.length + ' rows · ★ = on the snapshot watchlist · click a row for the full research view';
    document.querySelectorAll('#rows tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { showDetail(tr.getAttribute('data-slug')); });
    });
  }

  // ---- page switching
  function showPage(name) {
    $('board-main').hidden = name !== 'board';
    $('controls').hidden = name !== 'board';
    $('detail').hidden = name !== 'detail';
    $('farm').hidden = name !== 'farm';
    $('compare').hidden = name !== 'compare';
    $('method').hidden = name === 'farm';
    window.scrollTo(0, 0);
  }

  // ---- detail: the research terminal
  function logPos(v, lo, hi) {
    var a = Math.log10(Math.max(lo, 1)), b = Math.log10(Math.max(hi, 1)), x = Math.log10(Math.max(v, 1));
    if (b <= a) return 50;
    return Math.max(1.5, Math.min(100, ((x - a) / (b - a)) * 100));
  }
  function barRow(lab, val, lo, hi, cls) {
    return '<div class="bar-row"><span class="lab">' + lab + '</span>' +
      '<span class="bar-track"><span class="bar-fill ' + cls + '" style="display:block;width:' + logPos(val, lo, hi).toFixed(1) + '%"></span></span>' +
      '<span class="val">' + usd(val) + '</span></div>';
  }
  function showDetail(slug) {
    var r = bySlug[slug];
    if (!r) return;
    sel = slug;
    var e = r.farm_economics, ev = r.ev_per_hour_usd;
    var lo = Math.min(r.implied_low_usd, r.model_implied_usd, r.comps_implied_usd || r.implied_low_usd);
    var hi = Math.max(r.implied_high_usd, r.model_implied_usd, r.comps_implied_usd || 0);
    var margin = e.breakeven_implied_usd > 0 ? (r.implied_value_usd / e.breakeven_implied_usd) : 0;
    var html =
      '<button class="backlink" id="bk1" type="button">← Back to the board</button>' +
      '<h2>' + esc(r.name) + ' ' + badge(r.verdict) + '</h2>' +
      '<p class="sub">' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) + ' · board rank #' + r.rank + ' of ' + rows.length +
      (r.candidate_rank != null ? ' · candidate #' + r.candidate_rank + ' of ' + meta.candidates + ' (p' + r.value_percentile.toFixed(0) + ')' : '') +
      (r.farm_efficiency_rank != null ? ' · farm efficiency #' + r.farm_efficiency_rank : '') +
      (r.is_watchlist ? ' · <span class="star">★ on the snapshot watchlist</span>' : '') + '</p>' +
      '<p class="sub" style="max-width:900px"><b>Verdict:</b> ' + esc(r.verdict_reason) + '</p>' +
      '<div class="cols"><div>' +
      '<div class="card"><h3>Why this ranks here — the two halves of the score</h3>' +
      barRow('Ridge model', r.model_implied_usd, lo, hi, 'model') +
      barRow('Category comps', r.comps_implied_usd, lo, hi, 'comps') +
      barRow('Blended implied', r.implied_value_usd, lo, hi, 'blend') +
      '<div class="band"><div class="track"><span class="dot" style="left:calc(' + logPos(r.implied_value_usd, r.implied_low_usd, r.implied_high_usd).toFixed(1) + '% - 8px)"></span></div>' +
      '<div class="ends"><span>90% low ' + usd(r.implied_low_usd) + '</span><span>implied ' + usd(r.implied_value_usd) + '</span><span>90% high ' + usd(r.implied_high_usd) + '</span></div></div>' +
      '<p style="color:var(--mut);font-size:12.5px;margin:8px 0 0">Bars are on the log scale of the 90% range. The blend is the geometric mean of the two halves; where they argue, the invalidators on the right say so.</p></div>' +
      '<div class="card"><h3>Drivers — the snapshot’s own figures</h3><div class="kv">' +
      kv('TVL', usd(r.tvl_usd) + ' (p' + r.drivers.tvl_percentile.toFixed(0) + ' of all protocols)') +
      kv('7-day TVL momentum', (r.change_7d == null ? 'not in snapshot' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + ' — ' + r.drivers.momentum_label) +
      kv('Years without a token', r.years_without_token == null ? (r.verdict === 'LAUNCHED' ? 'token already out' : 'no listing date') : r.years_without_token.toFixed(2) + ' years') +
      kv('Chains', String(r.drivers.chains_count) + ' (' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? '…' : '') + ')') +
      kv('Category comps multiple', '×' + r.comps_multiple.toFixed(3) + ' of TVL') +
      kv('Gas per transaction', usd2(r.gas_usd) + ' on ' + esc(r.chains[0] || 'Ethereum')) +
      '</div></div></div><div>' +
      '<div class="card"><h3>What could invalidate this thesis?</h3><ul class="inv">' +
      r.invalidators.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul></div>' +
      (r.verdict === 'LAUNCHED'
        ? '<div class="note">No farm economics — the token already trades. Any position here is an investment, not an airdrop farm; the plan on the farm page explains how to treat it.</div>'
        : '<div class="card"><h3>Farm economics — base case</h3><div class="kv">' +
          kv('Stake the plan uses', usd(e.stake_usd)) +
          kv('Gas, ' + e.weeks + ' weeks (' + 12 + ' txs)', usd2(e.gas_total_usd)) +
          kv('Net per plan — low / base / high', usd(Math.round(e.net_low_usd)) + ' / ' + usd(Math.round(e.net_base_usd)) + ' / ' + usd(Math.round(e.net_high_usd))) +
          kv('Base $/hour (' + e.hours + ' hours)', usd2(ev.base)) +
          kv('Break-even implied value', usd(e.breakeven_implied_usd)) +
          kv('Margin of safety', '×' + margin.toFixed(1) + ' (implied ÷ break-even)') +
          '</div></div>') +
      '<div class="btnrow">' +
      '<button class="btn" id="gofarm" type="button">See the step-by-step farm plan →</button>' +
      '<button class="btn" id="gocmp" type="button">Compare with another protocol →</button>' +
      '</div></div></div>';
    $('detail').innerHTML = html;
    showPage('detail');
    $('bk1').addEventListener('click', function () { showPage('board'); renderBoard(); });
    $('gofarm').addEventListener('click', function () { showFarm(r.slug); });
    $('gocmp').addEventListener('click', function () { showCompare(r.slug, null); });
  }
  function kv(k, v) { return '<span class="k">' + k + '</span><span class="v">' + v + '</span>'; }

  // ---- farm plan page
  function showFarm(slug) {
    var r = bySlug[slug];
    if (!r) return;
    var e = r.farm_economics, ev = r.ev_per_hour_usd;
    var margin = e.breakeven_implied_usd > 0 ? (r.implied_value_usd / e.breakeven_implied_usd) : 0;
    var html =
      '<button class="backlink" id="bk2" type="button">← Back to ' + esc(r.name) + '</button>' +
      '<h2>Farm plan — ' + esc(r.name) + ' ' + badge(r.verdict) + '</h2>' +
      '<p class="sub">' + esc(r.verdict_reason) + '</p>';
    if (r.verdict !== 'LAUNCHED') {
      html += '<div class="econ">' +
        ecell('Implied value', usd(r.implied_value_usd), '90% range ' + usd(r.implied_low_usd) + ' – ' + usd(r.implied_high_usd)) +
        ecell('Break-even implied', usd(e.breakeven_implied_usd), 'below this, the base case loses money') +
        ecell('Margin of safety', '×' + margin.toFixed(1), 'implied ÷ break-even') +
        ecell('Stake the plan uses', usd(e.stake_usd), 'position size in the steps below') +
        ecell('Gas, total', usd2(e.gas_total_usd), '12 transactions on ' + esc(r.chains[0] || 'Ethereum')) +
        ecell('Time', e.hours + ' hours', 'about 2 h/week for ' + e.weeks + ' weeks') +
        ecell('Net per plan — base', usd(Math.round(e.net_base_usd)), 'at 10,000 farmers sharing 5% of implied value') +
        ecell('Net range', usd(Math.round(e.net_low_usd)) + ' – ' + usd(Math.round(e.net_high_usd)), usd2(ev.base) + '/hour base · ' + usd2(ev.low) + ' low · ' + usd2(ev.high) + ' high') +
        '</div>';
    }
    html += '<div class="card"><h3 class="plain">The plan, step by step</h3><ol class="steps">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol></div>' +
      '<div class="note"><b>Assumptions, stated:</b> ' + esc(meta.assumptions.note) +
      ' Farmer counts: low case 20,000, base 10,000, high 5,000. Break-even is the implied value at which the base case nets exactly zero after gas.</div>';
    $('farm').innerHTML = html;
    showPage('farm');
    $('bk2').addEventListener('click', function () { showDetail(r.slug); });
  }
  function ecell(k, v, s) {
    return '<div class="cell"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + s + '</div></div>';
  }

  // ---- compare page
  function options(selected) {
    return rows.filter(function (r) { return r.candidate; }).map(function (r) {
      return '<option value="' + esc(r.slug) + '"' + (r.slug === selected ? ' selected' : '') + '>#' +
        r.candidate_rank + ' ' + esc(r.name) + ' — ' + usd(r.implied_value_usd) + '</option>';
    }).join('');
  }
  function showCompare(slugA, slugB) {
    var cand = rows.filter(function (r) { return r.candidate; });
    var a = bySlug[slugA] || cand[0];
    var b = bySlug[slugB] || cand.filter(function (r) { return r.slug !== a.slug; })[0];
    function cell(r, f, better) {
      var v = f(r);
      return '<td' + (better ? ' style="font-weight:700;color:var(--teal)"' : '') + '>' + v + '</td>';
    }
    function rowLine(label, f, betterF) {
      var ba = betterF ? betterF(a, b) : false, bb = betterF ? betterF(b, a) : false;
      return '<tr><td>' + label + '</td>' + cell(a, f, ba) + cell(b, f, bb) + '</tr>';
    }
    var hi = function (x, y) { return x > y; };
    var html =
      '<button class="backlink" id="bk3" type="button">← Back to the board</button>' +
      '<h2>Compare two candidates</h2>' +
      '<p class="sub">Same model, same assumptions — the numbers that separate them, side by side. Teal bold marks the stronger figure on the rows where one exists.</p>' +
      '<div style="display:flex;gap:10px;margin-bottom:12px;flex-wrap:wrap">' +
      '<select class="pick" id="cmpA">' + options(a.slug) + '</select>' +
      '<select class="pick" id="cmpB">' + options(b.slug) + '</select></div>' +
      '<table class="cmp"><tbody>' +
      rowLine('Verdict', function (r) { return r.verdict + ' — ' + esc(r.verdict_reason); }, null) +
      rowLine('Implied value', function (r) { return usd(r.implied_value_usd); }, function (x, y) { return hi(x.implied_value_usd, y.implied_value_usd); }) +
      rowLine('90% range', function (r) { return usd(r.implied_low_usd) + ' – ' + usd(r.implied_high_usd); }, null) +
      rowLine('Ridge model half', function (r) { return usd(r.model_implied_usd); }, null) +
      rowLine('Category comps half', function (r) { return usd(r.comps_implied_usd); }, null) +
      rowLine('TVL (percentile)', function (r) { return usd(r.tvl_usd) + ' (p' + r.drivers.tvl_percentile.toFixed(0) + ')'; }, function (x, y) { return hi(x.tvl_usd, y.tvl_usd); }) +
      rowLine('7-day TVL change', function (r) { return r.change_7d == null ? 'not in snapshot' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '% (' + r.drivers.momentum_label + ')'; }, function (x, y) { return hi(x.change_7d || -999, y.change_7d || -999); }) +
      rowLine('Years without a token', function (r) { return r.years_without_token == null ? 'no listing date' : r.years_without_token.toFixed(2); }, function (x, y) { return hi(x.years_without_token || 0, y.years_without_token || 0); }) +
      rowLine('Value percentile (candidates)', function (r) { return 'p' + r.value_percentile.toFixed(0); }, function (x, y) { return hi(x.value_percentile, y.value_percentile); }) +
      rowLine('$/hour, base case', function (r) { return usd2(r.ev_per_hour_usd.base); }, function (x, y) { return hi(x.ev_per_hour_usd.base, y.ev_per_hour_usd.base); }) +
      rowLine('Net per 12-week plan, base', function (r) { return usd(Math.round(r.farm_economics.net_base_usd)); }, function (x, y) { return hi(x.farm_economics.net_base_usd, y.farm_economics.net_base_usd); }) +
      rowLine('Break-even implied', function (r) { return usd(r.farm_economics.breakeven_implied_usd); }, function (x, y) { return x.farm_economics.breakeven_implied_usd < y.farm_economics.breakeven_implied_usd; }) +
      rowLine('Farm efficiency rank', function (r) { return '#' + r.farm_efficiency_rank + ' of ' + meta.candidates; }, function (x, y) { return x.farm_efficiency_rank < y.farm_efficiency_rank; }) +
      '</tbody></table>';
    $('compare').innerHTML = html;
    showPage('compare');
    $('bk3').addEventListener('click', function () { showPage('board'); renderBoard(); });
    $('cmpA').addEventListener('change', function () { showCompare($('cmpA').value, $('cmpB').value); });
    $('cmpB').addEventListener('change', function () { showCompare($('cmpA').value, $('cmpB').value); });
  }

  // ---- method panel
  $('method-grid').innerHTML =
    box('Value model', 'Ridge regression on log market cap, fitted on the ' + meta.training_n +
      ' launched protocols in this snapshot. Features: log TVL, log chain count, years without a token, 7-day TVL change, category. Implied value blends the ridge prediction with the category comps multiple (median mcap/TVL), 50/50 in log space. Both halves are printed on every row — no number without its working.') +
    box('Leave-one-out', 'Each launched protocol is predicted by a model that never saw it: median error ×' + meta.loo_multiple.toFixed(2) +
      ' (' + (meta.loo_within_2x * 100).toFixed(0) + '% within ×2). A 200-resample bootstrap puts the 90% band at ×' +
      meta.bootstrap_loo_multiple_low.toFixed(2) + '–×' + meta.bootstrap_loo_multiple_high.toFixed(2) + '; the residual spread σ = ' +
      meta.loo_sigma_log10.toFixed(2) + ' sets every row’s 90% range.') +
    box('Walk-forward', 'Trained on earlier listings only and tested on ' + meta.wf_test_n +
      ' later launches, in two expanding windows: median error ×' + meta.wf_multiple.toFixed(2) +
      ' (' + (meta.wf_within_2x * 100).toFixed(0) + '% within ×2). The model is graded on the future, not on its own homework.') +
    box('Verdicts & economics', 'FARM = top-quartile implied value, TVL not bleeding. WATCH = genuine candidate below that line, or bleeding. SKIP = bottom quartile, heavy bleed, under $1M, or not a candidate at all (wrapped/staked/version/exchange rows, each with its reason). Every verdict carries its one-line reason, and every plan its stake, gas, net range and break-even.');
  $('fine').textContent =
    'Implied values are estimates from a model fitted on ' + meta.training_n + ' launched protocols; a prediction within ×' + meta.loo_multiple.toFixed(2) +
    ' is the honest expectation, not a promise. A protocol that records no token may still have one its DeFiLlama record does not carry. Not financial advice.';
  function box(h, p) { return '<div class="box"><h3>' + h + '</h3><p>' + p + '</p></div>'; }

  // ---- wiring + URL params
  ['q', 'view', 'verdict', 'cat'].forEach(function (id) {
    $(id).addEventListener('input', renderBoard);
    $(id).addEventListener('change', renderBoard);
  });
  $('tab-launch').addEventListener('click', function () { setTab('launch'); });
  $('tab-eff').addEventListener('click', function () { setTab('eff'); });
  function setTab(t) {
    tab = t;
    $('tab-launch').className = 'tab' + (t === 'launch' ? ' on' : '');
    $('tab-eff').className = 'tab' + (t === 'eff' ? ' on' : '');
    renderBoard();
  }
  var params = new URLSearchParams(location.search);
  if (params.get('tab') === 'eff') setTab('eff');
  if (params.get('view') && $('view').querySelector('option[value="' + params.get('view') + '"]')) $('view').value = params.get('view');
  if (params.get('verdict')) $('verdict').value = params.get('verdict');
  if (params.get('cat')) $('cat').value = params.get('cat');
  renderBoard();
  var v = params.get('view'), s1 = params.get('slug'), s2 = params.get('slug2');
  if (v === 'detail' && s1) showDetail(s1);
  else if (v === 'farm' && s1) showFarm(s1);
  else if (v === 'compare') showCompare(s1, s2);
  else if (s1 && !v) showDetail(s1);
})();
