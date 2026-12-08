# pumpfun-6h-ridge-runner

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/loneboy1/pumpfun-6h-ridge-runner/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/loneboy1/pumpfun-6h-ridge-runner/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Ridge Runner: a deterministic paper-trading bot for the pump.fun 6H sprint. It buys only coins that survived their launch burst and are still grinding up toward completion (200+ slots old, 20-30 SOL real reserves, 1.5x+ from create, several distinct buyers, positive net flow, creator hasn't sold), pyramids into strength (+10% steps, up to 1 SOL per coin), and rides winners with a trailing stop until they complete or fade. A paced probe leg keeps the run above the 20-coin guardrail. Paper money only; nothing is traded for real.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 on stdin/stdout; the grader runs it as `node /bot/main.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=rrgyqrdf&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
