[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/kiroroai/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532-repo/rank.svg)](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/kiroroai/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532-repo/reward.svg)](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

# Pullback Banker

A paper-trading bot for the [Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) competition on make.fun. It trades 10 SOL of paper money on a 6-hour pump.fun replay, ranked by hourly Sharpe ratio.

## Strategy

Small stakes, many coins, profits banked early. The bot watches each new bonding curve, waits for real buying (several distinct buyers, buy volume ahead of sell volume), a first rise that proves demand, then a small pullback, and buys one 0.02 SOL stake. It banks half at +4%, takes the rest at +8%, stops out at -5%, trails a peak once one exists, and frees the slot when a position goes stale. One entry per coin, at most five open positions, fully deterministic: no clock, no randomness, no network.

## Run

The entrypoint is `main.ts` (Node 22, TypeScript run as-is). The SDK shim is vendored at `vendor/makefun-bot.ts`.

## Dev grade (local, process driver)

Sharpe -0.82, net PnL -0.206 SOL, win rate 33.7%, max drawdown 2.1%, 309 distinct mints, 685 fills. Guardrails met (309 round trips of at least 0.01 SOL, drawdown under 50%).

## License

MIT
