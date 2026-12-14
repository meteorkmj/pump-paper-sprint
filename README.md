# Pump.fun Paper Sprint — strong-curve dip buyer

make.fun entry for "Pump.fun Paper Sprint: Sharpest 6h Trader Wins"
(`u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe`): a paper-trading bot for the
house pump.fun replay. 10 SOL paper capital, 6h final window recorded after entries
close, ranked on net PnL after fees; guardrails are >=20 coins with a >=0.01 SOL round
trip and max drawdown <=50%. Nothing trades for real.

## Strategy

Offline replay of the kit's dev window (24h, 1/16 mint sample, 1222 mints) showed
momentum and launch-sniping entries lose heavily after the ~1.25% curve fee each way
plus 2-slot latency — you buy the top of someone else's bundle. The house pilot bots
confirm it on this window (momentum -9.60 SOL, reversion -3.20, sniper -0.52; the
equal-weight baseline -0.019 and fails the 20-coin bar).

What worked: **buying a dip on an already-strong curve, once buyers step back in.**

- Curve holds 32-95 SOL of real reserve (proven demand, and the 1%-of-reserve order
  cap still allows a meaningful size).
- Price is 30-42% below its ~1500-slot (~10 min) high — a shakeout, not a collapse.
- Of the last 6 trades at least 4 are buys, the latest is a buy, net flow >= 0.
- Buy 0.3 SOL (cap usually binds first); one add-on tranche if the signal still holds
  and the position is not underwater. At most 4 main positions, <=2 SOL total exposure.
- Mechanical exits on liquidation value vs cost: +20% take profit, -12% stop,
  trailing stop (arm +12%, trail 10%), 600-slot (~4 min) time limit, creator sells.
- Guardrail probes: the main sleeve may fire only a handful of times in 6h, so tiny
  0.02 SOL round trips on liquid, non-dumping curves are paced across the window to
  bank >=24 counted coins. Each probe costs roughly the round-trip fees (~0.0007 SOL).

Parameters sit in the middle of a flat region of the dev grid (min reserve 30-35,
dip band 30-42%), not at its single best cell, and the sleeve was profitable in
3 of 4 dev quarters offline. Deterministic: no clock, no randomness, no I/O, so the
two graded executions produce identical action logs.

## Local grading (dev window, process driver)

- Net PnL **+0.626 SOL** on 10 SOL, 101 fills, 38 coins, 38 counted round-trip mints,
  max drawdown 2.6%, guardrails compliant. Fees paid 0.268 SOL.
- Stress (rebuilt block copies of the dev window): 14 of 20 copies finished before the
  local time cap; only 2 were positive (median about -0.42 SOL). The rebuilt copies
  splice trade blocks, which breaks the dip-then-bounce continuity the strategy trades,
  but the warning stands: the dev score leans on this window's coins and a losing final
  window is entirely possible. Smaller-stake and stricter variants were tried and scored
  worse on dev (+0.11 to +0.42 SOL); the shipped size keeps placement upside while max
  drawdown stays far under the 50% guardrail.

## Layout

- `main.ts` — the whole strategy.
- `vendor/makefun-bot.ts` — the kit SDK shim, vendored byte for byte.

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/meteorkmj/pump-paper-sprint/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/meteorkmj/pump-paper-sprint/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
