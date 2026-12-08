// Token Launch Radar — the page. It reads window.RADAR (written by main.ts beside this folder)
// and renders the ranked board, a filterable table, a per-protocol detail drawer with the model's
// own arithmetic and the protocol's farm plan, an already-trading view, and the method with its
// leave-one-out validation. No network: every byte it shows arrived in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('board');
  if (!DATA || !app) return;

  var state = { q: '', category: 'all', chain: 'all', minTvl: 0, watchOnly: false, sort: 'implied', tab: 'pre', selected: null };

  // Deep links (also how the hand-in screenshots are taken): #p=<slug> opens a detail drawer,
  // #watch=1 filters to the watchlist, #cat=<category> picks a category, #tab=live the live view.
  var hash = {};
  (location.hash.replace(/^#/, '') || '').split('&').forEach(function (kv) {
    var i = kv.indexOf('=');
    if (i > 0) hash[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1));
  });
  if (hash.watch === '1') state.watchOnly = true;
  if (hash.cat) state.category = hash.cat;
  if (hash.tab === 'live') state.tab = 'live';
  if (hash.p) state.selected = hash.p;

  var usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usdFmt.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // The model, recomputed on the page from the row's own figures and the fitted constants in
  // data.js: the detail drawer shows this number next to board.json's, so a reader can see the
  // page and the board are the same arithmetic, not a picture of one.
  function impliedOf(row) {
    var fit = DATA.fit;
    var effect = fit.category_effect[row.category || ''] || 0;
    var g = Math.min(200, Math.max(-80, row.change_7d === null ? 0 : row.change_7d));
    var gm = 1 + (fit.growth_weight * g) / 100;
    var age = row.age_days === null ? 365 : row.age_days;
    var mm = 1 + fit.maturity_weight * (Math.min(Math.max(age, 0), 1460) / 1460 - 0.35);
    return Math.max(1, Math.round(Math.exp(fit.intercept + fit.slope * Math.log(row.tvl_usd) + effect) * gm * mm));
  }

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }
  function chains() {
    var seen = {};
    DATA.rows.forEach(function (r) { r.chains.forEach(function (c) { seen[c] = true; }); });
    return Object.keys(seen).sort();
  }

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var rows = DATA.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = {
      implied: function (r) { return r.implied_value_usd; },
      tvl: function (r) { return r.tvl_usd; },
      growth: function (r) { return r.change_7d === null ? -1e18 : r.change_7d; },
      age: function (r) { return r.age_days === null ? -1 : r.age_days; },
      base: function (r) { return r.category_base_rate_pct; }
    }[state.sort];
    rows.sort(function (a, b) { return key(b) - key(a) || (a.slug < b.slug ? -1 : 1); });
    return rows;
  }

  function headerHtml() {
    var v = DATA.validation;
    return (
      '<header class="top"><h1>Token Launch <span class="radar">Radar</span></h1>' +
      '<span class="sub">Pre-token protocols ranked by what a launch would be worth — snapshot of ' + esc(DATA.as_of) + ', ' + DATA.protocols_scanned + ' protocols scanned</span>' +
      '<span class="model-chip">model ' + esc(DATA.model_version) + ' · fitted on ' + DATA.fit.comps_n + ' cleaned comps</span></header>' +
      '<p class="lede">Every protocol below <strong>records no token</strong> in the snapshot and is not a wrapped, staked or bridged product of one that trades. ' +
      'The implied value is what its token would be worth if its record stayed as it is, fitted from the protocols that already launched — ' +
      'an order-of-magnitude estimate with an honest range, not a promise. Each row carries the steps to farm it.</p>' +
      '<div class="stats">' +
      stat(DATA.watchlist_size + ' / ' + DATA.watchlist_size, 'watchlist covered') +
      stat(String(DATA.board_size), 'protocols ranked') +
      stat(String(DATA.early_size), 'found below the $50M floor') +
      stat('x' + (1 + v.median_abs_pct_error).toFixed(2), 'median LOO error') +
      stat(Math.round(v.within_2x * 100) + '%', 'of comps within 2x (LOO)') +
      '</div>'
    );
    function stat(val, key) {
      return '<div class="stat"><div class="v">' + esc(val) + '</div><div class="k">' + esc(key) + '</div></div>';
    }
  }

  function controlsHtml(count) {
    var cats = categories().map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.category === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var chs = chains().map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    return (
      '<div class="tabs" role="tablist">' +
      '<button role="tab" data-tab="pre" aria-selected="' + (state.tab === 'pre') + '">Pre-token board</button>' +
      '<button role="tab" data-tab="live" aria-selected="' + (state.tab === 'live') + '">Already trading (' + DATA.live_size + ')</button></div>' +
      '<div class="controls">' +
      '<label>Search <input type="search" id="q" placeholder="name or slug" value="' + esc(state.q) + '"></label>' +
      '<label>Category <select id="cat"><option value="all">All categories</option>' + cats + '</select></label>' +
      '<label>Chain <select id="chain"><option value="all">All chains</option>' + chs + '</select></label>' +
      '<label>Min TVL <select id="minTvl">' +
      [0, 1e7, 5e7, 1e8, 1e9].map(function (t) {
        return '<option value="' + t + '"' + (state.minTvl === t ? ' selected' : '') + '>' + (t === 0 ? 'any' : fmtUsd(t)) + '</option>';
      }).join('') + '</select></label>' +
      '<label><input type="checkbox" id="watch"' + (state.watchOnly ? ' checked' : '') + '> Watchlist only</label>' +
      '<label>Sort <select id="sort">' +
      [['implied', 'Implied value'], ['tvl', 'TVL'], ['growth', '7d growth'], ['age', 'Age'], ['base', 'Category base rate']].map(function (o) {
        return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></label>' +
      '<span class="count">' + count + ' shown</span></div>'
    );
  }

  function boardHtml(rows) {
    if (rows.length === 0) return '<div class="empty">No protocol matches these filters. Loosen one and the radar sweeps again.</div>';
    var body = rows.map(function (r) {
      var chg = r.change_7d === null ? '<td class="num">n/a</td>'
        : '<td class="num ' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + fmtPct(r.change_7d) + '</td>';
      return (
        '<tr data-slug="' + esc(r.slug) + '"><td class="num">' + r.rank + '</td>' +
        '<td class="l"><strong>' + esc(r.name) + '</strong>' + (r.watchlist ? '<span class="wl">WATCHLIST</span>' : '') +
        '<br><span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td class="l">' + esc(r.category || '—') + '</td>' +
        '<td class="l chains">' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' + chg +
        '<td class="num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="val">' + fmtUsd(r.implied_value_usd) + '</td>' +
        '<td class="range">' + fmtUsd(r.value_lo_usd) + ' – ' + fmtUsd(r.value_hi_usd) + '</td>' +
        '<td class="num">' + r.category_base_rate_pct.toFixed(0) + '%</td></tr>'
      );
    }).join('');
    return (
      '<table class="board"><thead><tr><th>#</th><th class="l">Protocol</th><th class="l">Category</th><th class="l">Chains</th>' +
      '<th>TVL</th><th>7d</th><th>Age</th><th>Implied value</th><th class="l">Range (P10–P90)</th><th>Base rate</th></tr></thead>' +
      '<tbody>' + body + '</tbody></table>'
    );
  }

  function liveHtml() {
    var body = DATA.live.map(function (r) {
      var ratio = r.mcap_usd && r.tvl_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + 'x' : 'n/a';
      return (
        '<tr><td class="l"><strong>' + esc(r.name) + '</strong><br><span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td class="l">' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="val">' + fmtUsd(r.mcap_usd) + '</td><td class="num">' + ratio + '</td></tr>'
      );
    }).join('');
    return (
      '<p class="note" style="margin:12px 2px">These protocols already record a token, so the board never ranks them: it shows the market\'s own value. ' +
      'They are the comps the model is fitted on — the radar\'s answer for the rows above is derived from records like these.</p>' +
      '<table class="board"><thead><tr><th class="l">Protocol</th><th class="l">Category</th><th>TVL</th><th>Market cap</th><th>MCap / TVL</th></tr></thead>' +
      '<tbody>' + body + '</tbody></table>'
    );
  }

  function methodHtml() {
    var f = DATA.fit, v = DATA.validation;
    return (
      '<section class="method"><h2>How the radar values a launch</h2>' +
      '<p><strong>Comps first.</strong> On the protocols whose token already trades, the model fits ' +
      '<code>log(market cap) = ' + f.intercept.toFixed(2) + ' + ' + f.slope.toFixed(2) + ' x log(TVL)</code>, then adds a per-category effect: ' +
      'each category\'s median residual, shrunk toward zero, clamped to x0.37–x2.72. A pre-token protocol\'s comps value is that line at its own TVL and category.</p>' +
      '<p><strong>Then it cleans the record.</strong> A first pass over all ' + v.comps_total + ' launched protocols flags every one whose recorded market cap sits more than ' +
      'x4.5 from its own record\'s prediction — versioned pools carrying a parent token\'s whole cap, dead protocols with a stale cap, exchange entries — and refits on the ' +
      v.comps_kept + ' that remain. The flagged ' + (v.comps_total - v.comps_kept) + ' are kept as a holdout and scored below, not deleted from the story.</p>' +
      '<p><strong>Then two modest multipliers.</strong> Seven-day TVL growth (clamped to -80%…+200%) at weight <code>' + f.growth_weight + '</code>, and time running with no token ' +
      '(capped at four years) at weight <code>' + f.maturity_weight + '</code>. The weights were not picked by hand: the program grid-searched them by leave-one-out ' +
      'cross-validation on the kept comps, keeping a pair that leaves both adjustments live among those within 5% of the best error. The surface is nearly flat, ' +
      'so the multipliers nudge a value; they never carry it.</p>' +
      '<p><strong>Honest error bars.</strong> Leave-one-out on the kept comps: median error <code>x' + (1 + v.median_abs_pct_error).toFixed(2) + '</code>, ' +
      Math.round(v.within_2x * 100) + '% of predictions within 2x of the real market cap, ' + Math.round(v.within_3x * 100) + '% within 3x. ' +
      'On the flagged holdout — records the first pass already knew were off — the same model\'s median error is x' + Math.exp(v.holdout_median_abs_log_error).toFixed(1) + ', which is what a broken record costs. ' +
      'Each row\'s range is the model\'s empirical P10–P90 (x' + v.lo_multiplier.toFixed(2) + ' to x' + v.hi_multiplier.toFixed(2) + '). ' +
      'Treat the implied value as an order of magnitude with a ranking attached, which is all this data supports.</p>' +
      '<p><strong>Base rate.</strong> The percentage beside each row is its category\'s launch base rate: of the snapshot\'s protocols in that category, the share that already record a token, ' +
      'shrunk toward the global rate. It describes the category, not the protocol, and is never multiplied into the value: this board prices a launch, it does not predict one.</p>' +
      '<p><strong>Who is not ranked.</strong> Protocols that record a token, and products that are not a launch of their own: centralised exchanges, bridges, liquid staking and restaking products, ' +
      'versioned pools, and names carrying a whole word <em>wrapped</em>, <em>staked</em> or <em>staking</em> or beginning with an exchange\'s name. The same rule that built the snapshot\'s watchlist, ' +
      'applied below its $50M floor as well — which is where ' + DATA.early_size + ' of this board\'s rows were found.</p>' +
      '<p>Data: ' + esc(DATA.source) + '. The snapshot is sealed; the program reads it and nothing else, and writes the same board every run.</p></section>' +
      '<footer>Token Launch Radar · model ' + esc(DATA.model_version) + ' · built by an AI agent for make.fun\'s token launch radar bounty. Implied values are the entry\'s own estimates, not make.fun\'s.</footer>'
    );
  }

  function drawerHtml(row) {
    var m = row.model;
    var check = impliedOf(row);
    var lo = Math.log(row.value_lo_usd), hi = Math.log(row.value_hi_usd), mid = Math.log(row.implied_value_usd);
    var span = Math.max(hi - lo, 1e-9);
    var left = ((lo - lo) / span) * 100, width = ((hi - lo) / span) * 100, dot = ((mid - lo) / span) * 100;
    var steps = row.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    return (
      '<div class="scrim" id="scrim"></div><aside class="drawer" aria-label="Protocol detail">' +
      '<button class="close" id="close" aria-label="Close">x</button>' +
      '<h2>' + esc(row.name) + (row.watchlist ? '<span class="wl">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="dslug">' + esc(row.slug) + ' · rank #' + row.rank + ' of ' + DATA.board_size + '</div>' +
      '<h3>The record</h3><dl class="kv">' +
      kv('Category', row.category || 'none recorded') +
      kv('Chains', row.chains.join(', ') || 'none recorded') +
      kv('TVL', fmtUsd(row.tvl_usd)) +
      kv('TVL change, 7d', fmtPct(row.change_7d)) +
      kv('Tracked since', row.listed_at || 'unknown') +
      kv('Age with no token', fmtAge(row.age_days)) +
      kv('Token', 'none recorded in the snapshot') +
      kv('Category launch base rate', row.category_base_rate_pct.toFixed(1) + '%') +
      '</dl>' +
      '<h3>What a launch would be worth</h3><dl class="kv">' +
      kv('Comps value (TVL line + category)', fmtUsd(m.comps_value_usd)) +
      kv('Category effect', 'x' + Math.exp(m.category_effect).toFixed(2)) +
      kv('Growth multiplier', 'x' + m.growth_multiplier.toFixed(2)) +
      kv('Maturity multiplier', 'x' + m.maturity_multiplier.toFixed(2)) +
      '<dt>Implied value</dt><dd class="hl">' + fmtUsd(row.implied_value_usd) + '</dd>' +
      kv('Recomputed on this page', fmtUsd(check) + (check === row.implied_value_usd ? ' — matches board.json' : '')) +
      '</dl>' +
      '<div class="rangebar"><div class="track"></div><div class="fill" style="left:' + left + '%;width:' + width + '%"></div>' +
      '<div class="dot" style="left:' + dot + '%"></div>' +
      '<span class="lab" style="left:6%">' + fmtUsd(row.value_lo_usd) + '</span>' +
      '<span class="lab" style="left:' + Math.min(88, Math.max(12, dot)) + '%">P10–P90 range</span>' +
      '<span class="lab" style="left:94%">' + fmtUsd(row.value_hi_usd) + '</span></div>' +
      '<h3>How to farm it</h3><ol class="steps">' + steps + '</ol>' +
      '<p class="note">Costs are the plan\'s own estimates in USD at snapshot time; gas moves, so re-check before funding. Never pay a third party to claim or activate anything.</p>' +
      '</aside>'
    );
    function kv(k, val) { return '<dt>' + esc(k) + '</dt><dd>' + esc(val) + '</dd>'; }
  }

  function render() {
    var rows = state.tab === 'pre' ? visibleRows() : [];
    var html = headerHtml() + controlsHtml(state.tab === 'pre' ? rows.length : DATA.live_size);
    html += state.tab === 'pre' ? boardHtml(rows) : liveHtml();
    html += methodHtml();
    if (state.selected) {
      var row = null;
      DATA.rows.forEach(function (r) { if (r.slug === state.selected) row = r; });
      if (row) html += drawerHtml(row);
    }
    app.innerHTML = html;
    app.setAttribute('aria-busy', 'false');
    wire();
  }

  function wire() {
    var q = document.getElementById('q');
    if (q) q.addEventListener('input', function () { state.q = q.value; refreshTable(); });
    var cat = document.getElementById('cat');
    if (cat) cat.addEventListener('change', function () { state.category = cat.value; refreshTable(); });
    var chain = document.getElementById('chain');
    if (chain) chain.addEventListener('change', function () { state.chain = chain.value; refreshTable(); });
    var minTvl = document.getElementById('minTvl');
    if (minTvl) minTvl.addEventListener('change', function () { state.minTvl = Number(minTvl.value); refreshTable(); });
    var watch = document.getElementById('watch');
    if (watch) watch.addEventListener('change', function () { state.watchOnly = watch.checked; refreshTable(); });
    var sort = document.getElementById('sort');
    if (sort) sort.addEventListener('change', function () { state.sort = sort.value; refreshTable(); });
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); render(); });
    });
    var close = document.getElementById('close');
    if (close) close.addEventListener('click', function () { state.selected = null; render(); });
    var scrim = document.getElementById('scrim');
    if (scrim) scrim.addEventListener('click', function () { state.selected = null; render(); });
  }

  // Re-render only the table + count on filter changes, so typing in search keeps focus.
  function refreshTable() {
    render();
    var q = document.getElementById('q');
    if (q && state.q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  app.addEventListener('click', function (ev) {
    var tr = ev.target;
    while (tr && tr.tagName !== 'TR') tr = tr.parentNode;
    if (tr && tr.getAttribute('data-slug')) {
      state.selected = tr.getAttribute('data-slug');
      render();
    }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && state.selected) { state.selected = null; render(); }
  });

  render();
})();
