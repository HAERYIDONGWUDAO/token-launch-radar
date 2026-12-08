# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/HAERYIDONGWUDAO/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/HAERYIDONGWUDAO/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

**Platform: [make.fun](https://make.fun) · Competition: "Build the best token launch radar" · Bounty page: https://make.fun/bounty/token-radar-01**

An entry for make.fun's token launch radar bounty. The program reads the competition's sealed DefiLlama snapshot (758 protocols at $5M+ TVL), finds the protocols that record no token yet and are not a wrapped, staked or bridged product of one that trades, and ranks them by implied value — what a launch would be worth if the protocol's record stayed as it is — each with a concrete plan for farming it.

The model ("radar-2") is fitted from the snapshot itself at run time, nothing hardcoded per protocol: a log-log comps line (market cap on TVL) over the launched protocols, shrunk per-category residual effects, a cleaning pass that flags records whose market cap cannot belong to the protocol's own record (versioned pools carrying a parent token's cap, stale caps) and refits without them, and growth / maturity multipliers whose weights are chosen by leave-one-out cross-validation. Every row carries the model's P10–P90 range and its category's launch base rate; the dashboard publishes the validation numbers, holdout included. On this snapshot: 198 protocols ranked, the full 40-protocol watchlist covered, leave-one-out median error ×2.00 on the kept comps, 51% of predictions within 2×.

The dashboard is a static page (board, per-protocol detail view with the model's arithmetic, filters, an already-trading view, and the method) that renders with no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

Node.js 22.18 or later, standard library only. `main.ts` reads the sealed snapshot, writes `board.json`, the dashboard's `data.js`, a copy of `dashboard/` and `screenshots/`, and `dossier.json` (built with the kit's `vendor/makefun-board.ts`) into the output directory. It runs offline and writes the same bytes every run.

---

<sub>Entered on [make.fun](https://make.fun/?ref=7yczkj7y&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
