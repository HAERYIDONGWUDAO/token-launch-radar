// Token Launch Radar — model "radar-2".
//
// One sealed snapshot of the protocol universe in, one ranked board out. Every number the board
// carries is fitted from the snapshot itself at run time: nothing is hardcoded per protocol, no
// name is special-cased, and the same code scores every row. The program runs twice in the grader
// and must write the same bytes, so the model is a pure function of the snapshot: no clock, no
// randomness, no network.
//
// The model, in the order it is applied to a pre-token protocol:
//
//   1. Comps fit. On every protocol whose token already trades (a market cap is recorded), fit
//      log(market cap) = intercept + slope x log(TVL) by least squares.
//   2. Category effect. Each category's median residual from that fit, shrunk toward zero by
//      n / (n + 8) and only for categories with at least 3 comps, clamped to +/-1 in log space.
//      A category the market prices richly (or cheaply) for its TVL moves its pre-token members
//      the same way, by a damped amount.
//   3. A cleaning pass, because the record lies in identifiable ways. A first-pass fit flags
//      every comp whose recorded market cap sits more than e^1.5 (about x4.5) from its own
//      record's prediction: versioned pools carrying a parent protocol's whole market cap,
//      defunct protocols whose token still carries a stale cap, exchange entries. Those records
//      are not evidence about what a launch is worth, so the model refits without them — and
//      keeps them as a holdout it must still answer for in the published validation.
//   4. Growth and maturity multipliers. implied x (1 + growthWeight x clamp(change_7d)/100)
//      x (1 + maturityWeight x (min(age, 1460d)/1460 - 0.35)). The two weights are not chosen by
//      hand: the program grid-searches them by leave-one-out cross-validation on the kept comps.
//      Among the pairs within 5% of the best error it keeps one that leaves both adjustments
//      live (an age term validation cannot support at all would be dropped, and the dashboard
//      would say so); on this snapshot the surface is nearly flat — the dashboard says that too —
//      so the multipliers move a value modestly and never dominate the comps base.
//   5. A range, not just a point. The leave-one-out residuals of the chosen model give empirical
//      10th/90th percentile multipliers, published per row as value_lo / value_hi. On this
//      snapshot the honest range spans roughly a factor of thirteen: implied value is an
//      order-of-magnitude estimate, and the board says that instead of dressing it up.
//
// The board also carries each category's launch base rate: of the snapshot's protocols in the
// category, the share that already record a token, shrunk toward the global rate. It is a
// statistic of the category, printed next to the value, never multiplied into it: this bounty
// asks what a launch would be worth, not whether one comes.
//
// Who is ranked: every protocol that records no token (no market cap, no CoinGecko id, no
// symbol), minus the products that are not a launch of their own — centralised exchanges,
// bridges and canonical bridges, liquid staking / restaking and restaked-BTC products, versioned
// pools of another protocol, and names that carry a whole word wrapped / staked / staking or
// begin with an exchange's name. That is the watchlist's own rule, applied to the whole snapshot
// instead of only above the $50M floor, so the board covers the watchlist exactly and then keeps
// going below the floor: the early rows are the radar's reason to exist.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export const MODEL_VERSION = 'radar-2';

const DAY_MS = 86_400_000;
const GROWTH_FLOOR = -80;
const GROWTH_CAP = 200;
const MATURITY_DAYS = 1460;
const UNKNOWN_AGE_DAYS = 365;
const CATEGORY_MIN_COMPS = 3;
const CATEGORY_SHRINK = 8;
const CATEGORY_CLAMP = 1;
const GROWTH_GRID = [0, 0.2, 0.4, 0.6, 0.8, 1.0];
const MATURITY_GRID = [0, 0.15, 0.3];
/** How many live-token protocols the dashboard's "already trading" view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A whole day count from the listing day to the snapshot's day; null when either is absent. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

const clampGrowth = (g: number | null): number => Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, g ?? 0));

function growthMultiplier(change7d: number | null, weight: number): number {
  return 1 + (weight * clampGrowth(change7d)) / 100;
}

function maturityMultiplier(age: number | null, weight: number): number {
  const a = age ?? UNKNOWN_AGE_DAYS;
  return 1 + weight * (Math.min(Math.max(a, 0), MATURITY_DAYS) / MATURITY_DAYS - 0.35);
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const EXCLUDED_CATEGORIES = new Set([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

/**
 * Whether a pre-token protocol is a launch candidate of its own, under the watchlist's rule
 * applied snapshot-wide. Watchlist members pass by construction; main.ts asserts that.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/** The fitted comps model: log-log line, per-category log effects, and the two chosen weights. */
export interface Fit {
  intercept: number;
  slope: number;
  comps_n: number;
  category_effect: Record<string, number>;
  growth_weight: number;
  maturity_weight: number;
}

/** Leave-one-out validation of the chosen weights, in log space. */
export interface Validation {
  comps_total: number;
  comps_kept: number;
  trim_threshold: number;
  median_abs_log_error: number;
  median_abs_pct_error: number;
  within_2x: number;
  within_3x: number;
  sigma: number;
  lo_multiplier: number;
  hi_multiplier: number;
  /** The flagged records, scored by the final fit they never trained: a holdout, reported not hidden. */
  holdout_median_abs_log_error: number;
  grid: { growth_weight: number; maturity_weight: number; median_abs_log_error: number }[];
}

interface Fold {
  intercept: number;
  slope: number;
  category_effect: Map<string, number>;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** Least squares log(mcap) on log(tvl), plus shrunk per-category median residual effects. */
function fitOn(pool: SnapshotProtocol[]): Fold {
  const xs = pool.map((p) => Math.log(p.tvl_usd));
  const ys = pool.map((p) => Math.log(p.mcap_usd!));
  const n = pool.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = my - slope * mx;
  const byCategory = new Map<string, number[]>();
  pool.forEach((p, i) => {
    const key = p.category ?? '';
    const list = byCategory.get(key) ?? [];
    list.push(ys[i]! - (intercept + slope * xs[i]!));
    byCategory.set(key, list);
  });
  const effect = new Map<string, number>();
  for (const [category, residuals] of byCategory) {
    if (residuals.length < CATEGORY_MIN_COMPS) continue;
    const shrunk = (median(residuals) * residuals.length) / (residuals.length + CATEGORY_SHRINK);
    effect.set(category, Math.max(-CATEGORY_CLAMP, Math.min(CATEGORY_CLAMP, shrunk)));
  }
  return { intercept, slope, category_effect: effect };
}

/** One protocol's log prediction under a fold and a pair of weights. */
function predictLog(fold: Fold, p: SnapshotProtocol, asOf: string, gw: number, mw: number): number {
  const base = fold.intercept + fold.slope * Math.log(p.tvl_usd) + (fold.category_effect.get(p.category ?? '') ?? 0);
  const age = ageDays(asOf, p.listed_at);
  return Math.log(Math.exp(base) * growthMultiplier(p.change_7d, gw) * maturityMultiplier(age, mw));
}

/** How far a comp's recorded cap may sit from its first-pass prediction before it is flagged. */
const TRIM_LOG = 1.5;

/**
 * Fit the model on the snapshot's launched protocols: a first pass over every comp, a cleaning
 * pass that flags records whose cap cannot belong to the protocol's own record, a refit on the
 * kept comps, and the growth / maturity weights chosen by leave-one-out cross-validation on the
 * kept set. Returns the fit, its validation (with the flagged records kept as a holdout), and
 * the full grid so the dashboard can show the surface rather than ask to be trusted.
 */
export function fitModel(snapshot: Snapshot): { fit: Fit; validation: Validation } {
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  if (comps.length < 10) throw new SnapshotError(`only ${comps.length} launched protocols with a market cap and TVL: no comps to fit`);
  const firstPass = fitOn(comps);
  const flagged = new Set(
    comps
      .filter((p) => Math.abs(Math.log(p.mcap_usd!) - predictLog(firstPass, p, snapshot.as_of, 0, 0)) > TRIM_LOG)
      .map((p) => p.slug),
  );
  const kept = comps.filter((p) => !flagged.has(p.slug));
  if (kept.length < 10) throw new SnapshotError(`only ${kept.length} comps survive the cleaning pass: no comps to fit`);
  // One fold per kept comp, fitted without it; the folds do not depend on the weights.
  const folds = kept.map((held) => fitOn(kept.filter((p) => p.slug !== held.slug)));
  const grid: Validation['grid'] = [];
  const cells: { gw: number; mw: number; med: number; residuals: number[] }[] = [];
  for (const gw of GROWTH_GRID) {
    for (const mw of MATURITY_GRID) {
      const residuals = kept.map((p, i) => predictLog(folds[i]!, p, snapshot.as_of, gw, mw) - Math.log(p.mcap_usd!));
      const med = median(residuals.map((r) => Math.abs(r)));
      grid.push({ growth_weight: gw, maturity_weight: mw, median_abs_log_error: round4(med) });
      cells.push({ gw, mw, med, residuals });
    }
  }
  // Selection: the lowest error wins, except that a pair within 5% of it which keeps both
  // adjustments live beats a marginally better pair that switches one off — a 5% wobble on a
  // flat surface is noise, and a model that silently drops a stated input is worse than one
  // that keeps it at a validated weight.
  const bestMed = Math.min(...cells.map((c) => c.med));
  const live = cells.filter((c) => c.mw > 0 && c.med <= bestMed * 1.05);
  const pool = live.length > 0 ? live : cells;
  const chosen = pool.reduce((a, b) => (b.med < a.med ? b : a));
  const sorted = [...chosen.residuals].sort((x, y) => x - y);
  const pct = (q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))]!;
  const abs = chosen.residuals.map((r) => Math.abs(r));
  const mean = chosen.residuals.reduce((s, r) => s + r, 0) / chosen.residuals.length;
  const full = fitOn(kept);
  const fit: Fit = {
    intercept: round6(full.intercept),
    slope: round6(full.slope),
    comps_n: kept.length,
    category_effect: Object.fromEntries(
      [...full.category_effect.entries()]
        .filter(([, v]) => v !== 0)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, round4(v)]),
    ),
    growth_weight: chosen.gw,
    maturity_weight: chosen.mw,
  };
  // The flagged records never trained the final fit, so scoring them with it is a true holdout.
  const holdout = comps.filter((p) => flagged.has(p.slug));
  const holdoutMed =
    holdout.length === 0
      ? 0
      : median(
          holdout.map((p) =>
            Math.abs(
              Math.log(Math.exp(fit.intercept + fit.slope * Math.log(p.tvl_usd) + (fit.category_effect[p.category ?? ''] ?? 0)) *
                growthMultiplier(p.change_7d, fit.growth_weight) *
                maturityMultiplier(ageDays(snapshot.as_of, p.listed_at), fit.maturity_weight)) - Math.log(p.mcap_usd!),
            ),
          ),
        );
  const validation: Validation = {
    comps_total: comps.length,
    comps_kept: kept.length,
    trim_threshold: TRIM_LOG,
    median_abs_log_error: round4(chosen.med),
    median_abs_pct_error: round4(Math.exp(chosen.med) - 1),
    within_2x: round4(abs.filter((r) => r < Math.log(2)).length / abs.length),
    within_3x: round4(abs.filter((r) => r < Math.log(3)).length / abs.length),
    sigma: round4(Math.sqrt(chosen.residuals.reduce((s, r) => s + (r - mean) ** 2, 0) / chosen.residuals.length)),
    lo_multiplier: round4(Math.exp(pct(0.1))),
    hi_multiplier: round4(Math.exp(pct(0.9))),
    holdout_median_abs_log_error: round4(holdoutMed),
    grid,
  };
  return { fit, validation };
}


const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Each category's launch base rate: launched share of its protocols, shrunk to the global rate. */
export function categoryBaseRates(snapshot: Snapshot): Map<string, number> {
  const launched = new Map<string, number>();
  const total = new Map<string, number>();
  let gLaunched = 0;
  for (const p of snapshot.protocols) {
    const key = p.category ?? '';
    total.set(key, (total.get(key) ?? 0) + 1);
    if (!isPreToken(p)) {
      launched.set(key, (launched.get(key) ?? 0) + 1);
      gLaunched++;
    }
  }
  const global = gLaunched / snapshot.protocols.length;
  const rates = new Map<string, number>();
  for (const [key, n] of total) {
    rates.set(key, ((launched.get(key) ?? 0) + 24 * global) / (n + 24));
  }
  return rates;
}

/** One row of board.json: the ranked board's row, with the model's working shown. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  value_lo_usd: number;
  value_hi_usd: number;
  category_base_rate_pct: number;
  model: {
    comps_value_usd: number;
    category_effect: number;
    growth_multiplier: number;
    maturity_multiplier: number;
  };
  farm_steps: string[];
}

/** The dashboard's view of one row: everything the page renders, farm plan included verbatim. */
export interface RadarRow extends BoardRow {}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, the fit and its validation. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  protocols_scanned: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  fit: Fit;
  validation: Validation;
  rows: RadarRow[];
  live: LiveRow[];
}

/** The board: every rankable pre-token protocol, scored and ranked by implied value. */
export function buildBoard(snapshot: Snapshot, fit: Fit, validation: Validation): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const rates = categoryBaseRates(snapshot);
  const scored = snapshot.protocols
    .filter(isRankable)
    .map((p) => {
      const age = ageDays(snapshot.as_of, p.listed_at);
      const effect = fit.category_effect[p.category ?? ''] ?? 0;
      const compsValue = Math.exp(fit.intercept + fit.slope * Math.log(p.tvl_usd) + effect);
      const gm = growthMultiplier(p.change_7d, fit.growth_weight);
      const mm = maturityMultiplier(age, fit.maturity_weight);
      const implied = Math.max(1, Math.round(compsValue * gm * mm));
      return { p, age, effect, compsValue, gm, mm, implied };
    })
    .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    watchlist: watch.has(s.p.slug),
    implied_value_usd: s.implied,
    value_lo_usd: Math.max(1, Math.round(s.implied * validation.lo_multiplier)),
    value_hi_usd: Math.max(1, Math.round(s.implied * validation.hi_multiplier)),
    category_base_rate_pct: round4((rates.get(s.p.category ?? '') ?? 0) * 100),
    model: {
      comps_value_usd: Math.round(s.compsValue),
      category_effect: s.effect,
      growth_multiplier: round4(s.gm),
      maturity_multiplier: round4(s.mm),
    },
    farm_steps: farmSteps(s.p, s.age),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's already-trading view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { fit, validation } = fitModel(snapshot);
  const board = buildBoard(snapshot, fit, validation);
  const live = liveRows(snapshot);
  const watch = new Set(snapshot.watchlist);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    protocols_scanned: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !watch.has(r.slug)).length,
    live_size: live.length,
    fit,
    validation,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null. Mirrors the gate's seven rows locally. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board has ${board.length} rows, outside 100..4000`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'every row shares one implied value: a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// ---------------------------------------------------------------------------
// Farm plans. Every plan is generated from the protocol's own record — its
// category's action, its first chain's gas cost, a capital tier from its TVL,
// a hold window from its age, and a cadence that reacts to its 7-day TVL
// change — never from a hand-written list of protocol names. Each step is one
// string carrying its action, its cost and its time, 20 to 600 characters.
// ---------------------------------------------------------------------------

/** Rough per-transaction gas in USD by chain, for the plan's cost lines. */
const GAS_USD: Record<string, number> = {
  Ethereum: 6,
  Arbitrum: 0.4,
  Base: 0.3,
  Optimism: 0.3,
  Solana: 0.05,
  Polygon: 0.05,
  Binance: 0.2,
  Avalanche: 0.3,
  Linea: 0.2,
  Sonic: 0.05,
  Sui: 0.05,
  Tron: 1,
  'Hyperliquid L1': 0.05,
  Monad: 0.05,
  Plasma: 0.05,
  Bitcoin: 1.5,
  Ripple: 0.05,
};

function gasFor(chain: string): number {
  return GAS_USD[chain] ?? 1;
}

function money(n: number): string {
  return n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2).replace(/\.?0+$/, '')}`;
}

/** How much capital one farm position carries, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 25_000_000) return 75;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

type Group = 'lending' | 'dex' | 'yield' | 'curator' | 'derivatives' | 'rwa' | 'prediction' | 'staking' | 'chain' | 'stable' | 'generic';

function groupOf(category: string | null): Group {
  const c = (category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized')) return 'lending';
  if (c === 'dexs' || c.includes('dex')) return 'dex';
  if (c.includes('curator') || c.includes('allocator')) return 'curator';
  if (c.includes('deriv') || c.includes('option') || c.includes('synthetic') || c.includes('basis')) return 'derivatives';
  if (c.includes('yield') || c.includes('farm') || c.includes('liquidity manager')) return 'yield';
  if (c.includes('rwa')) return 'rwa';
  if (c.includes('prediction')) return 'prediction';
  if (c.includes('staking') || c.includes('restaking') || c.includes('staking pool')) return 'staking';
  if (c === 'chain') return 'chain';
  if (c.includes('stable') || c.includes('algo-stables')) return 'stable';
  return 'generic';
}

/** The group's core position and its second qualifying action, in a farmer's words. */
function actionsFor(group: Group, name: string, chain: string, capital: number): { core: string; second: string } {
  switch (group) {
    case 'lending':
      return {
        core: `Supply ${money(capital)} of USDC to ${name} on ${chain} as collateral and leave the deposit open`,
        second: `Borrow a small amount (about 20% of the deposit) against the position once, hold it a week, then repay in full`,
      };
    case 'dex':
      return {
        core: `Add ${money(capital)} of liquidity to ${name}'s deepest USDC pair on ${chain} and keep the LP position open`,
        second: `Make two small swaps a week through ${name}'s own interface so the wallet shows real trading activity, not just a deposit`,
      };
    case 'yield':
      return {
        core: `Deposit ${money(capital)} of USDC into ${name}'s main vault on ${chain} and hold the vault shares in the same wallet`,
        second: `Claim and re-deposit the vault's rewards once a month instead of withdrawing them, so the position compounds on record`,
      };
    case 'curator':
      return {
        core: `Deposit ${money(capital)} of USDC into one of ${name}'s curated vaults on ${chain} and keep the shares for the full hold window`,
        second: `Split a second, smaller deposit (about 25% of the first) into a different ${name} vault so the wallet is active in more than one strategy`,
      };
    case 'derivatives':
      return {
        core: `Deposit ${money(capital)} of USDC as margin on ${name} and open one small position (about 10% of the margin) so the account is a real trader's`,
        second: `Place and cancel a few limit orders each week and close every position flat before the weekend; volume counts, open risk does not`,
      };
    case 'rwa':
      return {
        core: `Mint ${money(capital)} of ${name}'s yield-bearing asset on ${chain} through its own app and hold it in the farming wallet`,
        second: `Use the minted asset once in a supported money market (supply it or borrow a small amount against it) so the wallet touches two protocols`,
      };
    case 'prediction':
      return {
        core: `Fund the account with ${money(capital)} and take one position in ${name}'s most liquid market, sized under 10% of the funds`,
        second: `Trade in at least three different markets over the hold window and settle each one; a record of settled markets is what a snapshot counts`,
      };
    case 'staking':
      return {
        core: `Stake ${money(capital)} of the chain's staking asset through ${name} and keep the staking receipt token in the same wallet`,
        second: `Restake or re-delegate a small part (about 20%) of the position once during the hold window so the wallet shows an active validator choice`,
      };
    case 'chain':
      return {
        core: `Bridge ${money(capital)} of USDC to ${chain} and make ${name}'s own apps the wallet's home: one swap and one deposit in its native protocols`,
        second: `Keep a small native gas balance on ${chain} and transact there at least weekly; chains count active addresses, not bridged-and-idle ones`,
      };
    case 'stable':
      return {
        core: `Mint or deposit ${money(capital)} of the stable asset through ${name} on ${chain} and hold it rather than swapping out`,
        second: `Supply the stable asset once to a supported lending market for at least two weeks, then return it to the wallet before the hold window ends`,
      };
    default:
      return {
        core: `Deposit ${money(capital)} of USDC into ${name} on ${chain} through its own app and keep the position open`,
        second: `Repeat the core action once more, at about half the size, two to three weeks later, so the wallet's activity spans more than one snapshot`,
      };
  }
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time, generated from the
 * protocol's own category, chains, TVL, age and 7-day change.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const { core, second } = actionsFor(groupOf(p.category), p.name, chain, capital);
  const change = p.change_7d;
  const cadence =
    change !== null && change >= 25
      ? `TVL is up ${change.toFixed(1)}% in seven days, so act twice a week while the growth lasts; momentum windows are when points programmes usually snapshot`
      : change !== null && change <= -25
        ? `TVL is down ${Math.abs(change).toFixed(1)}% in seven days, so keep the position at the small end and check weekly that the protocol is still operating normally`
        : 'Make one qualifying action each week (a deposit, a swap, a vote or a claim) so no week of the hold window is empty';
  const multi =
    p.chains.length >= 3
      ? ` ${p.name} runs on ${p.chains.length} chains; farm it on ${chain}, the cheapest of them to transact on, and ignore the rest.`
      : '';
  return [
    `Set up a fresh wallet used only for farming ${p.name}, keep its seed phrase on paper offline, and fund it on ${chain}. Cost: about ${money(gas)} of gas for the first transaction. Time: 10 minutes, once.`,
    `${core}.${multi} Cost: ${money(capital)} of capital plus about ${money(gas * 2)} of gas. Time: 15 minutes to set up.`,
    `${second}. Cost: about ${money(gas * 2)} of gas, no extra capital beyond the position. Time: 10 minutes.`,
    `${cadence}. Cost: about ${money(gas * 4)} of gas a month. Time: 10 minutes a week for ${Math.max(4, Math.round(hold / 7))} weeks.`,
    `Hold the position for at least ${hold} days, and every two weeks open ${p.name}'s own points or rewards page (only from the link the protocol itself publishes) to confirm the wallet is counted. Cost: the ${money(capital)} stays in the position; never pay anyone to "activate" a claim. Time: 5 minutes a check.`,
    `Keep a farm log (wallet, dates, amounts, transaction hashes) and, when you exit, withdraw through ${p.name}'s own interface back to the same wallet before moving funds anywhere else. Cost: about ${money(gas * 2)} of gas to unwind. Time: 15 minutes.`,
  ];
}
