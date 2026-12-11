# Pump.fun 6h Paper Sprint

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/albertbuilds123-hub/makefun-pumpfun-sprint-dec11/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/albertbuilds123-hub/makefun-pumpfun-sprint-dec11/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A fresh-curve momentum bot for the Pump.fun 6h paper sprint. It buys only curves whose recent tape shows broad, accelerating buy pressure, sizes the first buy small, and exits on a stop-loss, a trailing stop, a fade, or a time limit. A probe mechanism keeps the run above the guardrail (a round trip of at least 0.01 SOL on at least 20 coins) with tiny, fast buy-and-sell pairs on the most liquid curves when momentum entries lag pace. One small buy per curve, at most one momentum position open at a time. Deterministic: no clock, no randomness; slot numbers are the only time. Entry for [Pump.fun 6h Paper Sprint](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on [make.fun](https://make.fun).

Dev-window result, stated plainly: the bot is valid on the local grade, but its net PnL on the dev window is about −0.123 SOL, below the 0 SOL prize bar — a long shot.

## Run

The grader runs `node /bot/main.ts` with this directory mounted at `/bot`. `vendor/makefun-bot.ts` is a byte-identical copy of the kit's `sdk/ts/makefun-bot.ts`.

Referral code: `t6bk768d`
