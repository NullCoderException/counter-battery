# Playtest baseline (December 2026)

Issue: #121 (roadmap #58). Measured on 2026-12-23 on `main` at `8c4b344` plus the playtest suite this file ships with. No game rule, AI behaviour or constant changed.

This is the "before" for the v2 core loop: how v1 plays when two Fair AIs face each other, what shape its matches have, and which matches are the most miserable.

## Against the AI-vs-AI targets

#122 will gate on these. **v1 meets all of them.** One only just does.

| Target | Measured | |
|---|---|---|
| Recruit mirror: each side wins 45 to 55% | North 49.5%, opening side 50.5% | met |
| Standard mirror: each side wins 45 to 55% | North 51.7%, opening side 50.5% | met |
| Veteran mirror: each side wins 45 to 55% | North 50.2%, **opening side 45.3%** | met, at the edge |
| Standard beats Recruit 60% or more | 82.3% | met |
| Veteran beats Standard 60% or more | 69.4% | met |

With 800 matches a win rate is good to about ±3.5 points (95%).

- **Going first is a small handicap once a Veteran is playing.** The opening side won 45.3% of Veteran mirrors and 44.9% of Veteran vs Standard. Each is more than 2.5 standard errors below 50%, and the two agree. A gate cell on the Veteran opener will sit on its lower limit, so #122 should give it a large sample or a wider band.
- **The end of the Battlefield does not matter.** North won between 49.5 and 52.3% in every matchup.

## What the averages hide

- **Standard against Standard is the worst match in the game.** The median match runs 32 rounds and one in ten passes 77. The median match has a quiet run of 10 rounds, one in ten has 31 or more, and the worst had 100 rounds in a row without damage. The scripted bot sees half of that: 5 and 15 rounds on Standard.
- **The fight starts early and ends late.** First blood falls in round 1 or 2 in the median match of every cell, and by round 5 in nine of ten. The time from the first wreck to the end (endgame drag) has a median of 10 to 15 rounds in most cells, against matches of 17 to 22, and 24 of 32 rounds in the Standard mirror.
- **The long tails are two lone MLRS.** The three longest quiet runs all happen after both Howitzers are gone. Each side then fires every other turn and misses. This is the same cause that [quiet-run-baseline-2026-12.md](./quiet-run-baseline-2026-12.md) found, and it is much worse when both sides Scoot well. The MLRS Manual Reload (#111) and the Radar Truck (#112) both act on it.

## AI-vs-AI: seeds 21..420 (mirrors) and 21..220 (the rest), sides swapped, 150-round cap

A mirror plays each seed twice, once with each side opening. Any other matchup plays it four times, so that each difficulty also commands each side. Every row is 800 matches.

| A vs B | Matches | A win | B win | Draw | Unfin. | North win | South win | Opening side win | Median rds | p90 rds | A contact/shot | B contact/shot | A dmg/turn | B dmg/turn | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | 800 | n/a | n/a | 0.0% | 0.0% | 49.5% | 50.5% | 50.5% | 21 | 36 | 25% | 25% | 6.07 | 6.17 | 5 | 11 | 8% |
| standard vs standard | 800 | n/a | n/a | 0.3% | 0.4% | 51.7% | 47.6% | 50.5% | 32 | 77 | 20% | 20% | 3.59 | 3.43 | 10 | 31 | 30% |
| veteran vs veteran | 800 | n/a | n/a | 0.0% | 0.0% | 50.2% | 49.8% | 45.3% | 19 | 35 | 30% | 30% | 6.33 | 6.25 | 5 | 12 | 26% |
| standard vs recruit | 800 | 82.3% | 17.8% | 0.0% | 0.0% | 51.0% | 49.0% | 49.5% | 18 | 38 | 32% | 20% | 7.56 | 4.26 | 4 | 14 | 16% |
| veteran vs standard | 800 | 69.4% | 30.6% | 0.0% | 0.0% | 49.9% | 50.1% | 44.9% | 22 | 46 | 27% | 24% | 5.79 | 4.42 | 6 | 18 | 25% |
| veteran vs recruit | 800 | 83.3% | 16.8% | 0.0% | 0.0% | 52.3% | 47.8% | 48.8% | 17 | 33 | 32% | 21% | 8.50 | 4.49 | 4 | 11 | 18% |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot |
|---|--:|--:|--:|--:|---|
| recruit vs recruit | 2 | 3 | 13 | 27 | both: 57% / 35% / 8% / 77% |
| standard vs standard | 1 | 4 | 24 | 69 | both: 25% / 45% / 30% / 96% |
| veteran vs veteran | 1 | 3 | 13 | 28 | both: 27% / 47% / 26% / 97% |
| standard vs recruit | 1 | 3 | 11 | 32 | standard: 53% / 37% / 10% / 89%; recruit: 39% / 38% / 22% / 84% |
| veteran vs standard | 1 | 3 | 15 | 39 | veteran: 35% / 44% / 20% / 97%; standard: 23% / 46% / 30% / 96% |
| veteran vs recruit | 1 | 3 | 11 | 27 | veteran: 57% / 38% / 5% / 95%; recruit: 21% / 47% / 31% / 79% |

## Scripted bot: seeds 21..820, 150-round cap

**The scripted bots are the fixed reference.** #111 and #112 retune the Fair AI, so AI-vs-AI numbers from before and after them mix rule changes with AI changes. The bots do not change. Read the two side by side.

The first table is identical to the one in [quiet-run-baseline-2026-12.md](./quiet-run-baseline-2026-12.md), as it should be: neither #120 nor the bot registry changed how these matches play.

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | always-scoot+wind | 71% | 0% | 29% | 0% | 18 | 32 | 31% | 24% | 7.92 | 5.45 | 10% | 10% | 0% | 0% / 0% / 0% | 4 | 9 | 9% | 10.0 / 8.2 | 11.7 / 5.4 |
| standard | always-scoot+wind | 32% | 0% | 68% | 0% | 22 | 43 | 22% | 30% | 4.63 | 5.89 | 18% | 17% | 0% | 0% / 0% / 0% | 5 | 15 | 17% | 9.7 / 11.1 | 10.6 / 9.7 |
| veteran | always-scoot+wind | 23% | 0% | 77% | 0% | 17 | 30 | 24% | 35% | 5.14 | 8.04 | 13% | 13% | 0% | 0% / 0% / 0% | 4 | 10 | 17% | 5.6 / 9.4 | 8.9 / 7.6 |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot |
|---|--:|--:|--:|--:|---|
| recruit vs always-scoot+wind | 2 | 4 | 11 | 26 | player: 51% / 42% / 8% / 89%; AI: 62% / 28% / 10% / 79% |
| standard vs always-scoot+wind | 2 | 5 | 12 | 35 | player: 39% / 45% / 17% / 82%; AI: 43% / 39% / 18% / 92% |
| veteran vs always-scoot+wind | 2 | 4 | 10 | 22 | player: 29% / 49% / 22% / 77%; AI: 47% / 40% / 13% / 96% |

## Sample audit: Standard mirror

`--audit` lists the three worst matches of each cell by quiet run, length and endgame drag, then a digest of each. In a digest, `H` and `M` are the Howitzer's and MLRS's HP and `--` is a wreck. This is the top of the Standard mirror's:

- Longest quiet run (rounds): seed 288 (north opens): 100; seed 241 (south opens): 82; seed 112 (north opens): 73
- Longest match (rounds): seed 156 (south opens): 150; seed 185 (north opens): 150; seed 228 (south opens): 150
- Longest endgame drag (rounds): seed 241 (south opens): 134; seed 179 (north opens): 123; seed 282 (north opens): 121

```
seed 288 (north opens): standard (south) won, 127 rounds, quiet run 100, first blood r3, endgame drag 116
  start     N H100 M70 | S H100 M70
  r1-r2     quiet: N fired on 2 of 2 turns, S fired on 2 of 2 turns
  r3        N H61 M70 | S H76 M70  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r4        N H61 M70 | S H46 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r5        N H61 M70 | S H35 M70  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r6        N H61 M70 | S H16 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r7        quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r8        N H61 M61 | S H16 M70  (N: fire mlrs + scoot; S: fire howitzer + scoot)
  r9        N H61 M39 | S H16 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r10       quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r11       N H-- M39 | S H-- M70  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r12-r16   quiet: N fired on 3 of 5 turns, S fired on 2 of 5 turns
  r17       N H-- M32 | S H-- M70  (N: scoot; S: fire mlrs + scoot)
  r18-r24   quiet: N fired on 4 of 7 turns, S fired on 3 of 7 turns
  r25       N H-- M6 | S H-- M70  (N: scoot; S: fire mlrs + scoot)
  r26-r125  quiet: N fired on 48 of 100 turns, S fired on 50 of 100 turns
  r126      N H-- M6 | S H-- M33  (N: fire mlrs + scoot; S: scoot)
  r127      N H-- M-- | S H-- M33  (N: scoot; S: fire mlrs)
```

To look at one, open the game with `?seed=288`, or type the seed in the Match-Start dialog to pick the difficulty too. The Battlefield, the spawns and the Turn 1 wind are the same. The moves are not, because you are playing one side.

## What the columns mean

- **North / South / opening side win.** The share of all matches, draws and unfinished ones included, won by that side.
- **First blood.** The round in which either side first lost HP.
- **Endgame drag.** Rounds from the first Unit destroyed to the end of the match, 0 when both fall in the same round. An unfinished match has no value and sorts last.
- **Share of turns.** How many of a side's turns included that action. A turn can count under more than one, such as a fire and a Scoot.
- Quiet run, no-fire turns and the bot columns are explained in the quiet-run baseline.

## A side finding: a hidden enemy can block a Scoot

The scripted bot had 75 orders refused over the 2,400 matches above. The three that were traced were Scoots that the player's own view shows as reachable, refused because an undetected enemy Unit stood within 8 m of the destination. A refusal therefore tells the player that something is there, which ADR-0001 does not intend. It affects at most about 1 match in 30 and does not move any number here. It is a `src/sim` question, so this ticket leaves it alone.

## How to reproduce

```sh
npm run balance -- --mode ai-vs-ai --swap-sides --audit --seed 21 --max-rounds 150 \
  --matches 400 --matchup recruit:recruit,standard:standard,veteran:veteran
npm run balance -- --mode ai-vs-ai --swap-sides --audit --seed 21 --max-rounds 150 \
  --matches 200 --matchup standard:recruit,veteran:standard,veteran:recruit
npm run balance -- --scoot always --audit --seed 21 --max-rounds 150 --matches 800
```

Each takes 5 to 10 minutes. Running one `--matchup` or `--difficulty` per process gives the same rows sooner. Output is deterministic for the same arguments.
