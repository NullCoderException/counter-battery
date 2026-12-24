# Command Pips and Manual Reload (December 2026)

Issue: #111 (roadmap #58). Measured on 2026-12-24 on the branch for this ticket. "v1" is [playtest-baseline-2026-12.md](./playtest-baseline-2026-12.md) (#121): the same seeds, the same reference bots, the rules before this change. The reasons for the rules are in [ADR-0006](../adr/0006-battery-command-pips.md).

## The short version

- **All 29 gate targets pass**, on the gate's seeds and on seeds nobody tuned on.
- **Standard now meets its 35 to 45% win-rate goal** (36%, v1 32%) and its p90 quiet-run goal (10 rounds, v1 15).
- **The worst match in the game is fixed.** Standard against Standard took 32 rounds in the median match and now takes 17. Its quiet runs fell from 10 to 3 (median) and 31 to 8 (p90).
- **Two goals are still missed on Standard**: the median quiet run is 5 rounds (goal 3) and 15% of turns pass without a shot (goal 12%).
- **The MLRS fires far less than it did.** See the next section. It needs an owner decision, not a fix here.

## For the owner: the MLRS takes a much smaller share of Fire Actions

A Salvo now costs two Pips, one to fire and one to reload. The reload used to be free. The Fair AI's MLRS share fell by a quarter to a half, the scripted player's by more than half. Fire Actions per match, scooting profile:

| Difficulty | Side | v1: howitzer / mlrs | v1 MLRS share | Now: howitzer / mlrs | MLRS share now |
|---|---|--:|--:|--:|--:|
| Recruit | player bot | 10.0 / 8.2 | 45% | 12.5 / 2.7 | 18% |
| Recruit | Fair AI | 11.7 / 5.4 | 32% | 13.3 / 4.1 | 24% |
| Standard | player bot | 9.7 / 11.1 | 53% | 15.1 / 4.3 | 22% |
| Standard | Fair AI | 10.6 / 9.7 | 48% | 13.7 / 6.6 | 33% |
| Veteran | player bot | 5.6 / 9.4 | 63% | 13.3 / 5.8 | 30% |
| Veteran | Fair AI | 8.9 / 7.6 | 46% | 15.4 / 4.8 | 24% |

- The player bot is a fixed script that fires the Howitzer whenever it can, so its share shows the price of a Salvo, not a judgement about it. The new `shoot-and-scoot` bot, which reloads when that is worth it, reaches 30% on Standard. The Fair AI weighs both and reaches 33%.
- **The MLRS is not obsolete.** `howitzer-only`, which leaves it parked until the Howitzer is gone, wins 33% on Standard, against 36% for the reference and 41% for `shoot-and-scoot`.
- The levers named in #111 are a third Pip, or a Reload bundled into a Scoot. Neither was tried here, because the cost is the owner's call.

## Targets

| Target | v1 | Now | |
|---|--:|--:|---|
| Standard, median rounds: 15 to 25 | 22 | 22 | met |
| Recruit win rate: 60% or more | 71% | 76% | met |
| Standard win rate: 35 to 45% | 32% | 36% | met |
| Veteran win rate: 25% or less | 23% | 24% | met |
| Standard, median quiet run: 3 or less | 5 | 5 | **missed** |
| Standard, p90 quiet run: 11 or less | 15 | 10 | met |
| Standard, no-fire turns: 12% or less | 17% | 15% | **missed** |
| Mirrors, each end of the Battlefield: 45 to 55% | 49.5 to 51.7% | 50.0 to 53.8% | met |
| Mirrors, opening side: 45 to 55% | 45.3 to 50.5% | 45.5 to 53.6% | met |
| Standard beats Recruit: 60% or more | 82.3% | 79.6% | met |
| Veteran beats Standard: 60% or more | 69.4% | 65.5% | met |
| `never-scoot` still loses (Recruit / Standard / Veteran) | 37 / 1 / 1% | 37 / 9 / 2% | met |
| No exploit bot beats balanced play | | best of them, `howitzer-only`: 67 / 33 / 23%, against 78 / 41 / 22% for `shoot-and-scoot` | met, level on Veteran |
| No exploit bot stretches quiet runs past target | | `double-scoot-kiter`: 8 (median) and 16 (p90) on Standard | **missed** |

Seeds 21..820 for the scooting profile, 21..420 for mirrors and other bots, 21..220 for the other matchups and the exploit bots. Win rates are good to about ±3.5 points (800 matches), ±5 (400) or ±7 (200).

### What the misses are

- **The median quiet run and the no-fire share are now one thing: a lone MLRS.** It is no longer forced to skip a turn, because `Reload + Fire` is always legal. But both the bot and the AI judge that sitting still is worse than waiting, so they play `Fire + Scoot`, then `Reload`, and shoot every other turn. In the audit below, both sides are down to an MLRS from round 19 on and fire on exactly half their turns. The Radar Truck (#112) adds a third Unit and better aim, which acts on this directly.
- **Kiting stretches a match but does not win it.** `double-scoot-kiter` fires on only half its turns and moves on nearly all of them. It wins 24% on Standard, well below balanced play, and its matches run 34 rounds. A player can choose to be boring; nothing rewards it.

## What came from the rules and what from the AI

The Fair AI was rewritten in the same ticket, so AI-vs-AI numbers mix the two. The three scooting bots never change how they play, which separates most of it. The middle column has the new rules and the AI's new whole-turn planner, but Standard still aims as it did in v1 (6 m spread, no Scoot prediction). Standard, seeds 21..420 for the middle column:

| Bot | Metric | v1 | New rules, v1 aim | Shipped |
|---|---|--:|--:|--:|
| `always-scoot` | win rate | 32% | 34% | 36% |
| `always-scoot` | median rounds | 22 | 26 | 22 |
| `always-scoot` | p90 quiet run | 15 | 14 | 10 |
| `always-scoot` | no-fire turns | 17% | 22% | 15% |
| `half-scoot` | win rate | 6% | 10% | 29% |
| `never-scoot` | win rate | 1% | 1% | 9% |

- **The rules alone made pacing worse against a scooting player.** Matches ran past 25 rounds and more turns were silent, because a Salvo now costs a turn's worth of Pips. The AI's aim is what brought both back.
- **The retuned Standard is kinder to a player who scoots only half the time** (29%, v1 6%). That comes from its looser aim, not from the rules. It is the price of making it predict Scoots without becoming too strong, and it gives a learner on Standard a gentler slope. `never-scoot` still loses 9 matches in 10.

## The presets

| Knob | Recruit | Standard | Veteran |
|---|---|---|---|
| Wind compensation | 0.55 (was 0.4) | 0.85 | unchanged |
| Aim spread | 20 m (was 26) | 18 m (was 6) | 2.5 m |
| Scoot prediction | no | **yes** (was no) | yes |
| `howitzerFocus` | no | no | yes |
| `exposureAversion` (new) | 0.2 | 0.5 | 0.9 |
| `planNoise` (new) | 0.35 | 0.2 | 0.04 |

- **`crossTurnActivationDeduction` is replaced** by `commandPipDeduction`. It reasoned that a Unit which did not act had not moved. Now two Fresh Origin Zones mean both Pips went on firing, so nobody scooted.
- **`howitzerFocus` is kept for a new reason.** It existed because the MLRS fired every other turn. The Howitzer is now the cheaper gun, one Pip a shot against two, so destroying it first still removes most of the incoming fire.
- **Veteran's Scoot prediction is kept and adapted.** It allows for a Unit that bought a second leg, up to 36 m for a Howitzer and 56 m for an MLRS.
- **Standard now predicts too.** Without it, Standard shot at where a scooting player used to be and its matches dragged. Tight aim on top of prediction made it too strong (24% for the player), so it aims loosely.
- **The Scoot chances after firing are gone.** `exposureAversion` prices each Unit left in the open, and the AI picks the most valuable whole turn.
- **Veteran's avoidance of predictable tracks is softened, not removed.** It has Veteran avoid scooting along the line of its last Scoot, so that a human cannot read its path. That costs it wins against scripted bots, which never try to.
- **Recruit aims better.** With the 26 m spread, a player who never scooted won 62% on Recruit and learned the wrong lesson. Sharper aim punishes sitting still and hardly touches a player who scoots (76%).

**Veteran's turns are the least varied.** It plays `Fire + Scoot` 80% of the time (0.86 bits of action entropy, against 1.61 for Standard and 2.19 for Recruit). That is the right play against a bot that punishes exposure, but it is worth watching in real play.

## Scripted bots: seeds 21..820, 150-round cap

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | always-scoot+wind | 76% | 0% | 24% | 0% | 16 | 27 | 44% | 24% | 9.23 | 6.22 | 7% | 7% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 9% | 12.5 / 2.7 | 13.3 / 4.1 |
| standard | always-scoot+wind | 36% | 0% | 64% | 0% | 22 | 36 | 29% | 29% | 5.66 | 6.36 | 14% | 14% / 0% | 0% | 0% / 0% / 0% | 5 | 10 | 15% | 15.1 / 4.3 | 13.7 / 6.6 |
| veteran | always-scoot+wind | 24% | 0% | 76% | 0% | 23 | 36 | 23% | 32% | 4.32 | 6.43 | 16% | 16% / 0% | 0% | 0% / 0% / 0% | 5 | 10 | 19% | 13.3 / 5.8 | 15.4 / 4.8 |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload |
|---|--:|--:|--:|--:|---|
| recruit vs always-scoot+wind | 2 | 2 | 10 | 21 | player: 73% / 16% / 11% / 84% / 11%; AI: 81% / 25% / 7% / 50% / 22% |
| standard vs always-scoot+wind | 2 | 4 | 12 | 27 | player: 65% / 19% / 16% / 82% / 15%; AI: 60% / 29% / 14% / 68% / 26% |
| veteran vs always-scoot+wind | 2 | 5 | 11 | 24 | player: 54% / 24% / 22% / 77% / 21%; AI: 64% / 20% / 16% / 80% / 16% |

| Pip spends per turn | Who | Action entropy, bits | Fire + Scoot | Scoot + Fire | Fire + Fire | Fire + Reload | Reload + Fire | Reload + Scoot | Scoot + Reload | Scoot + Scoot | Fire | Reload | Scoot | none | other |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs always-scoot+wind | player | 0.80 | 84% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 4% | 11% | 0% | 1% | 0% |
| recruit vs always-scoot+wind | AI | 2.19 | 48% | 0% | 13% | 13% | 2% | 2% | 0% | 0% | 16% | 5% | 0% | 0% | 0% |
| standard vs always-scoot+wind | player | 0.80 | 82% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 2% | 15% | 0% | 1% | 0% |
| standard vs always-scoot+wind | AI | 1.61 | 67% | 0% | 3% | 11% | 1% | 1% | 0% | 0% | 3% | 13% | 0% | 0% | 0% |
| veteran vs always-scoot+wind | player | 0.87 | 77% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 1% | 21% | 0% | 0% | 0% |
| veteran vs always-scoot+wind | AI | 0.86 | 80% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 3% | 16% | 0% | 0% | 0% |

Action entropy is over the mix of whole turns: 0 bits means every turn is the same, and 2 bits is about four equally common turns.

### The other bots: seeds 21..420, and 21..220 for the exploit bots

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot+wind | 37% | 0% | 64% | 0% | 9 | 14 | 47% | 55% | 13.35 | 15.57 | 3% | 3% / 0% | 0% | 0% / 0% / 0% | 1 | 3 | 2% | 6.0 / 3.5 | 8.4 / 2.2 |
| recruit | half-scoot+wind | 61% | 0% | 39% | 0% | 12 | 21 | 46% | 37% | 11.77 | 10.20 | 4% | 4% / 0% | 0% | 0% / 0% / 0% | 2 | 5 | 4% | 7.6 / 4.6 | 10.5 / 2.8 |
| recruit | shoot-and-scoot+wind | 78% | 0% | 22% | 0% | 15 | 25 | 45% | 25% | 9.97 | 6.66 | 6% | 6% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 8% | 10.3 / 4.1 | 12.8 / 3.3 |
| standard | never-scoot+wind | 9% | 0% | 92% | 0% | 9 | 13 | 36% | 69% | 9.55 | 18.05 | 4% | 4% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 2% | 5.9 / 3.2 | 7.0 / 2.6 |
| veteran | never-scoot+wind | 2% | 0% | 99% | 0% | 6 | 8 | 24% | 87% | 6.50 | 25.53 | 4% | 4% / 0% | 0% | 0% / 0% / 0% | 1 | 1 | 2% | 4.4 / 2.2 | 5.1 / 1.2 |
| standard | half-scoot+wind | 29% | 0% | 71% | 0% | 14 | 21 | 33% | 44% | 8.40 | 10.91 | 7% | 7% / 0% | 0% | 0% / 0% / 0% | 2 | 5 | 6% | 8.5 / 5.0 | 9.8 / 3.7 |
| veteran | half-scoot+wind | 16% | 0% | 84% | 0% | 14 | 23 | 25% | 47% | 5.79 | 11.05 | 12% | 12% / 0% | 0% | 0% / 0% / 0% | 3 | 6 | 11% | 6.6 / 6.5 | 10.1 / 2.6 |
| standard | shoot-and-scoot+wind | 41% | 0% | 60% | 0% | 20 | 32 | 30% | 31% | 6.27 | 6.81 | 12% | 12% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 13% | 12.6 / 5.4 | 13.1 / 5.6 |
| veteran | shoot-and-scoot+wind | 22% | 0% | 78% | 0% | 22 | 36 | 24% | 34% | 4.50 | 6.88 | 16% | 16% / 0% | 0% | 0% / 0% / 0% | 5 | 10 | 20% | 10.6 / 6.8 | 14.3 / 4.5 |
| recruit | double-salvo-greedy+wind | 41% | 0% | 59% | 0% | 8 | 13 | 48% | 57% | 15.59 | 16.77 | 3% | 3% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 2% | 7.8 / 3.4 | 7.1 / 2.3 |
| recruit | howitzer-only+wind | 67% | 0% | 33% | 0% | 15 | 27 | 44% | 27% | 9.16 | 7.01 | 6% | 6% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 11% | 11.2 / 2.8 | 13.0 / 4.2 |
| recruit | double-scoot-kiter+wind | 50% | 0% | 50% | 0% | 26 | 43 | 38% | 20% | 5.04 | 5.15 | 13% | 12% / 0% | 0% | 0% / 0% / 0% | 6 | 11 | 31% | 8.7 / 5.6 | 19.0 / 9.9 |
| standard | double-salvo-greedy+wind | 14% | 0% | 87% | 0% | 8 | 12 | 38% | 70% | 11.96 | 18.71 | 4% | 4% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 2% | 8.2 / 2.8 | 6.9 / 2.3 |
| standard | howitzer-only+wind | 33% | 0% | 67% | 0% | 20 | 36 | 29% | 29% | 5.30 | 6.56 | 11% | 11% / 0% | 0% | 0% / 0% / 0% | 5 | 10 | 16% | 12.7 / 5.1 | 14.2 / 6.3 |
| standard | double-scoot-kiter+wind | 24% | 1% | 76% | 0% | 34 | 59 | 24% | 20% | 3.14 | 4.44 | 14% | 13% / 0% | 1% | 0% / 0% / 0% | 8 | 16 | 32% | 9.6 / 8.3 | 20.5 / 11.0 |
| veteran | double-salvo-greedy+wind | 9% | 0% | 91% | 0% | 6 | 8 | 30% | 93% | 10.86 | 28.71 | 5% | 4% / 0% | 0% | 0% / 0% / 0% | 0 | 1 | 3% | 4.7 / 3.2 | 4.3 / 1.3 |
| veteran | howitzer-only+wind | 23% | 1% | 77% | 0% | 22 | 36 | 22% | 33% | 4.09 | 6.65 | 13% | 12% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 17% | 13.7 / 5.1 | 16.5 / 4.0 |
| veteran | double-scoot-kiter+wind | 20% | 0% | 81% | 0% | 35 | 54 | 19% | 23% | 2.50 | 4.44 | 13% | 12% / 0% | 0% | 0% / 0% / 0% | 7 | 14 | 31% | 9.9 / 8.4 | 26.0 / 5.5 |

v1 for the two reference bots not in the baseline tables, measured for this report on `bd304fd`, seeds 21..420:

| Difficulty | Profile | Win | Median rds | Median quiet run | p90 quiet run | No-fire turns |
|---|---|--:|--:|--:|--:|--:|
| recruit | never-scoot+wind | 37% | 14 | 2 | 5 | 9% |
| standard | never-scoot+wind | 1% | 6 | 1 | 1 | 2% |
| veteran | never-scoot+wind | 1% | 6 | 1 | 2 | 5% |
| recruit | half-scoot+wind | 56% | 17 | 3 | 8 | 8% |
| standard | half-scoot+wind | 6% | 10 | 2 | 5 | 6% |
| veteran | half-scoot+wind | 7% | 11 | 2 | 6 | 11% |

## AI against AI: seeds 21..420 (mirrors) and 21..220 (the rest), sides swapped

| A vs B | Matches | A win | B win | Draw | Unfin. | North win | South win | Opening side win | Median rds | p90 rds | A contact/shot | B contact/shot | A dmg/turn | B dmg/turn | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | 800 | n/a | n/a | 0.0% | 0.0% | 50.0% | 50.0% | 50.7% | 12 | 20 | 38% | 38% | 10.57 | 10.76 | 2 | 5 | 7% |
| standard vs standard | 800 | n/a | n/a | 0.0% | 0.0% | 52.1% | 47.9% | 53.6% | 17 | 28 | 33% | 33% | 7.71 | 7.61 | 3 | 8 | 12% |
| veteran vs veteran | 800 | n/a | n/a | 0.0% | 0.0% | 53.8% | 46.3% | 45.5% | 19 | 32 | 33% | 32% | 6.63 | 6.32 | 4 | 9 | 22% |
| standard vs recruit | 800 | 79.6% | 20.4% | 0.0% | 0.0% | 49.9% | 50.1% | 53.1% | 13 | 21 | 46% | 29% | 11.63 | 7.67 | 2 | 6 | 8% |
| veteran vs standard | 800 | 65.5% | 34.5% | 0.0% | 0.0% | 49.0% | 51.0% | 49.0% | 17 | 29 | 37% | 29% | 7.90 | 6.22 | 4 | 9 | 18% |
| veteran vs recruit | 800 | 83.6% | 16.4% | 0.0% | 0.0% | 49.1% | 50.9% | 50.6% | 13 | 22 | 48% | 24% | 11.54 | 6.13 | 3 | 7 | 15% |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload |
|---|--:|--:|--:|--:|---|
| recruit vs recruit | 1 | 2 | 7 | 16 | both: 75% / 35% / 7% / 44% / 29% |
| standard vs standard | 1 | 3 | 10 | 20 | both: 63% / 29% / 12% / 69% / 25% |
| veteran vs veteran | 1 | 3 | 9 | 21 | both: 52% / 26% / 22% / 75% / 22% |
| standard vs recruit | 1 | 2 | 8 | 17 | standard: 70% / 29% / 8% / 66% / 23%; recruit: 77% / 30% / 8% / 48% / 25% |
| veteran vs standard | 1 | 3 | 10 | 20 | veteran: 67% / 19% / 14% / 82% / 14%; standard: 43% / 37% / 22% / 63% / 34% |
| veteran vs recruit | 1 | 2 | 8 | 17 | veteran: 71% / 18% / 11% / 83% / 12%; recruit: 51% / 43% / 19% / 46% / 38% |

| Pip spends per turn | Who | Action entropy, bits | Fire + Scoot | Scoot + Fire | Fire + Fire | Fire + Reload | Reload + Fire | Reload + Scoot | Scoot + Reload | Scoot + Scoot | Fire | Reload | Scoot | none | other |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | both | 2.36 | 40% | 0% | 17% | 17% | 5% | 3% | 0% | 0% | 13% | 4% | 0% | 0% | 0% |
| standard vs standard | both | 1.61 | 68% | 0% | 4% | 12% | 1% | 1% | 0% | 0% | 3% | 11% | 0% | 0% | 0% |
| veteran vs veteran | both | 0.95 | 75% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 2% | 22% | 0% | 0% | 0% |
| standard vs recruit | standard | 1.81 | 64% | 0% | 7% | 13% | 2% | 2% | 0% | 0% | 6% | 6% | 0% | 0% | 0% |
| standard vs recruit | recruit | 2.25 | 46% | 0% | 14% | 14% | 3% | 3% | 0% | 0% | 15% | 5% | 0% | 0% | 0% |
| veteran vs standard | veteran | 0.84 | 82% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 4% | 14% | 0% | 0% | 0% |
| veteran vs standard | standard | 1.74 | 61% | 0% | 3% | 10% | 2% | 2% | 0% | 0% | 2% | 20% | 0% | 0% | 0% |
| veteran vs recruit | veteran | 0.96 | 82% | 0% | 0% | 0% | 1% | 1% | 0% | 0% | 6% | 10% | 0% | 0% | 0% |
| veteran vs recruit | recruit | 2.47 | 40% | 0% | 12% | 15% | 5% | 5% | 0% | 0% | 9% | 13% | 0% | 0% | 0% |

## Seeds nobody tuned on

The presets were picked on seeds from 21 up. The same cells on seeds 10001 and up, three times the gate's sample:

| Cell | Metric | Gate seeds | Fresh seeds |
|---|---|--:|--:|
| Recruit, scooter | win rate | 75.3% | 70.3% |
| Recruit, never-scoot | win rate | 36.5% | 34.7% |
| Standard, scooter | win rate | 36.1% | 37.0% |
| Standard, scooter | median and p90 quiet run | 5 and 10 | 4 and 10 |
| Standard, scooter | no-fire turns | 15.0% | 14.6% |
| Veteran, scooter | win rate | 22.5% | 19.5% |
| Veteran, scooter | no-fire turns | 19.5% | 18.9% |
| Standard vs Recruit | win rate | 81.3% | 76.7% |
| Veteran vs Standard | win rate | 64.7% | 63.9% |
| Standard mirror | opening side | 55.3% | 50.9% |

## Sample audit: the longest quiet run on Standard

Worst seeds of the scooting profile on Standard: quiet run 713 (41 rounds), 90 (32), 722 (31). Length 713 (86), 172 (71), 722 (70). Endgame drag 713 (74), 772 (56), 722 (53). In the Standard mirror the longest quiet run is 28 rounds (seed 96), against 100 in v1.

```
seed 713: player loss, 86 rounds, quiet run 41, first blood r3, endgame drag 74
  start     N H100 M70 | S H100 M70
  r1-r2     quiet: N fired on 2 of 2 turns, S fired on 2 of 2 turns
  r3        N H100 M70 | S H83 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r4        quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r5        N H92 M70 | S H83 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r6        N H92 M70 | S H35 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r7        N H72 M70 | S H27 M70  (N: fire howitzer + scoot; S: fire howitzer + reload mlrs)
  r8-r10    quiet: N fired on 3 of 3 turns, S fired on 3 of 3 turns
  r11       N H51 M70 | S H27 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r12       N H41 M70 | S H-- M70  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r13-r14   quiet: N fired on 2 of 2 turns, S fired on 1 of 2 turns
  r15       N H18 M70 | S H-- M49  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r16-r18   quiet: N fired on 3 of 3 turns, S fired on 1 of 3 turns
  r19       N H-- M70 | S H-- M32  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r20-r60   quiet: N fired on 20 of 41 turns, S fired on 20 of 41 turns
  r61       N H-- M61 | S H-- M32  (N: fire mlrs + scoot; S: fire mlrs + scoot)
  r62       quiet: N fired on 0 of 1 turns, S fired on 0 of 1 turns
  r63       N H-- M23 | S H-- M32  (N: fire mlrs + scoot; S: fire mlrs + scoot)
  r64       quiet: N fired on 0 of 1 turns, S fired on 1 of 1 turns
  r65       N H-- M23 | S H-- M26  (N: fire mlrs + scoot; S: reload mlrs + scoot)
  r66-r85   quiet: N fired on 10 of 20 turns, S fired on 10 of 20 turns
  r86       N H-- M-- | S H-- M26  (N: reload mlrs; S: fire mlrs)
```

Open one with `?seed=713`: same Battlefield, spawns and Turn 1 wind.

## How to reproduce

```sh
npm run balance:check -- --audit --report balance-report/gate.md
npm run balance -- --bot always-scoot --wind on --seed 21 --max-rounds 150 --matches 800 --audit
npm run balance -- --bot never-scoot,half-scoot,shoot-and-scoot --wind on --seed 21 --max-rounds 150 --matches 400
npm run balance -- --bot double-salvo-greedy,howitzer-only,double-scoot-kiter --wind on --seed 21 --max-rounds 150 --matches 200
npm run balance -- --mode ai-vs-ai --swap-sides --seed 21 --max-rounds 150 --matches 400 \
  --matchup recruit:recruit,standard:standard,veteran:veteran
npm run balance -- --mode ai-vs-ai --swap-sides --seed 21 --max-rounds 150 --matches 200 \
  --matchup standard:recruit,veteran:standard,veteran:recruit
```
