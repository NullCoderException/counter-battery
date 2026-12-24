# Command Pips and Manual Reload (December 2026)

Issue: #111 (roadmap #58). Measured on 2026-12-24 on the branch for this ticket. "v1" is [playtest-baseline-2026-12.md](./playtest-baseline-2026-12.md) (#121): the same seeds, the rules before this change. "First version" is Command Pips as first built on this branch, where a Manual Reload only filled the rack. The reasons for the rules are in [ADR-0006](../adr/0006-battery-command-pips.md).

## The short version

- **The MLRS fires about half of all shots again.** In the first version a Salvo cost two Pips and left none to get clear with, so the MLRS took 33% of the Standard AI's shots. The owner found it too expensive and picked a cheaper rule: **a Manual Reload before firing includes a free Scoot**.
- **Silent turns are nearly gone.** On Standard 1% of turns pass without a shot (v1 17%, first version 15%). The goal was 12%.
- **All 30 gate targets pass**, on the gate's seeds and on 17,000 matches nobody tuned on.
- **One goal is still missed**: the median quiet run on Standard is 4 rounds (goal 3).
- **Mixing the guns earns nothing.** Using only the Howitzer, only the MLRS, or whichever suits the target wins equally often on Standard. No gun is a trap, but choosing between them is not yet a skill. That is the first thing to look at in later tuning.

## How each gun gets used

Fire Actions per match, balanced play (`shoot-and-scoot`) against each preset. The v1 columns are the `always-scoot` bot, which was the balanced way to play then:

| Difficulty | Side | v1: howitzer / mlrs | v1 MLRS share | First version | Now: howitzer / mlrs | MLRS share now |
|---|---|--:|--:|--:|--:|--:|
| Recruit | player bot | 10.0 / 8.2 | 45% | | 7.2 / 7.0 | 49% |
| Recruit | Fair AI | 11.7 / 5.4 | 32% | 24% | 8.3 / 6.6 | 44% |
| Standard | player bot | 9.7 / 11.1 | 53% | 30% | 8.9 / 9.7 | 52% |
| Standard | Fair AI | 10.6 / 9.7 | 48% | 33% | 9.3 / 9.2 | 50% |
| Veteran | player bot | 5.6 / 9.4 | 63% | | 10.3 / 8.1 | 44% |
| Veteran | Fair AI | 8.9 / 7.6 | 46% | 24% | 6.8 / 11.7 | 63% |

The first version's Fair AI shares were measured against `always-scoot`.

Win rate of keeping to one gun while it lives, against picking the gun that suits the target:

| Difficulty | Suited gun | `howitzer-only` | `mlrs-only` |
|---|--:|--:|--:|
| Recruit | 78% | 72% | 84% |
| Standard | 41% | 42% | 42% |
| Veteran | 20% | 24% | 15% |

Standard is 800 and 600 matches (±4 points), the others 200 per one-gun bot (±7). On other Standard seeds `mlrs-only` won 45% of 600 matches (balanced play 40%) and 41% of 800 (balanced play 41%), so if it has an edge, it is a small one. Tried and rejected for the balanced bot: other limits for what counts as a tight fix (no better), and resting a gun that is half destroyed (36%).

## Targets

| Target | v1 | Now | |
|---|--:|--:|---|
| Standard, median rounds: 15 to 25 | 22 | 18 | met |
| Recruit win rate: 60% or more | 71% | 78% | met |
| Standard win rate: 35 to 45% | 32% | 41% | met |
| Veteran win rate: 25% or less | 23% | 20% | met |
| Standard, median quiet run: 3 or less | 5 | 4 | **missed** |
| Standard, p90 quiet run: 11 or less | 15 | 8 | met |
| Standard, no-fire turns: 12% or less | 17% | 1% | met |
| Mirrors, each end of the Battlefield: 45 to 55% | 49.5 to 51.7% | 48.0 to 51.9% | met |
| Mirrors, opening side: 45 to 55% | 45.3 to 50.5% | 45.8 to 52.8% | met |
| Standard beats Recruit: 60% or more | 82.3% | 78.8% | met |
| Veteran beats Standard: 60% or more | 69.4% | 69.5% | met |
| `never-scoot` still loses (Recruit / Standard / Veteran) | 37 / 1 / 1% | 21 / 4 / 0% | met |
| No exploit bot beats balanced play | | one-gun play is level with it on Standard (above). `double-scoot-kiter` wins 17%, `double-salvo-greedy` 11% | level |
| No exploit bot stretches quiet runs past target | | `double-scoot-kiter`: 7 (median) and 13 (p90) on Standard | **missed** |

Seeds 21..820 for balanced play, 21..420 for mirrors and reference bots, 21..220 for the other matchups and the exploit bots. Win rates are good to about ±3.5 points (800 matches), ±5 (400) or ±7 (200).

### The scooting profile is now a different bot

The scripted targets used to be measured with `always-scoot`, a reference bot that must never change how it plays. It fires, scoots, and reloads only in a turn it has nothing loaded for, so it never uses the free Scoot of a Manual Reload. Under these rules that is a weak way to play: it wins **56 / 20 / 8%**. The AI does use the free Scoot, so tuning it down to that bot would make it too easy for any player who has read the Reload button.

The targets are therefore measured with `shoot-and-scoot`, which reloads, fires and gets clear. Merging accepts that. The reference bots are unchanged and still play in the nightly run.

### What the misses are

- **The median quiet run** is no longer about silent turns. Both sides shoot nearly every turn, and shots miss: 27% of the player's connect on Standard. The Radar Truck (#112), which improves aim, acts on this directly.
- **Kiting stretches a match but does not win it.** `double-scoot-kiter` fires on half its turns, its matches run 31 rounds, and it wins 17% on Standard. A player can choose to be boring; nothing rewards it.

## The presets

| Knob | Recruit | Standard | Veteran |
|---|---|---|---|
| Wind compensation | 0.55 (was 0.4) | 0.85 | unchanged |
| Aim spread | 20 m (was 26) | 18 m (was 6) | 2.5 m |
| Scoot prediction | no | **yes** (was no) | yes |
| `mlrsFocus` (new) | no | no | yes |
| `exposureAversion` (new) | 0.2 | 0.55 | 0.9 |
| `planNoise` (new) | 0.35 | 0.2 | 0.04 |
| `scootDistanceWeight` (new) | 1 | 1 | 6 |

- **`crossTurnActivationDeduction` is replaced** by `commandPipDeduction`. It reasoned that a Unit which did not act had not moved. Now two Fresh Origin Zones mean both Pips went on firing, so nobody scooted.
- **`howitzerFocus` is removed, and `mlrsFocus` takes its place.** It existed because the MLRS fired every other turn. Now the MLRS can fire every turn too, with fewer hit points and a tighter Origin Zone, so it is the quicker kill. Averaged over three seed sets, Veteran beats Standard about 70% of the time going for the MLRS first, 66% with no preference, and only 57% (one set) going for the Howitzer first.
- **Veteran's Scoot prediction is kept and adapted.** It allows for a Unit that bought a second leg, up to 36 m for a Howitzer and 56 m for an MLRS.
- **`scootDistanceWeight` has Veteran drive further** from where it fired, which makes its Scoots harder to predict.
- **Standard now predicts too.** Without it, Standard shot at where a scooting player used to be and its matches dragged. Tight aim on top of prediction made it too strong, so it aims loosely.
- **The Scoot chances after firing are gone.** `exposureAversion` prices each Unit left in the open, and the AI picks the most valuable whole turn.
- **Veteran's avoidance of predictable tracks is softened, not removed.** It has Veteran avoid scooting along the line of its last Scoot, so that a human cannot read its path. That costs it wins against scripted bots, which never try to.
- **Recruit aims better.** With the 26 m spread, a player who never scooted won 62% on Recruit in the first version and learned the wrong lesson. Now it is 21%.

**Turns got less varied.** Standard plays `Fire + Scoot` on 51% of its turns and `Reload + Fire` (with the free Scoot) on 37%: 1.58 bits of action entropy. Veteran splits 40 / 57% between the same two (1.15 bits). `Fire + Fire` is rare above Recruit, because getting clear is nearly always possible.

**Standard is still kinder than v1 to a player who scoots half the time** (16%, v1 6%), because it aims more loosely.

## Balanced play: seeds 21..820, 150-round cap

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | shoot-and-scoot+wind | 78% | 0% | 22% | 0% | 13 | 23 | 41% | 24% | 11.18 | 7.00 | 7% | 7% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 4% | 7.2 / 7.0 | 8.3 / 6.6 |
| standard | shoot-and-scoot+wind | 41% | 0% | 59% | 0% | 18 | 29 | 27% | 28% | 7.10 | 7.50 | 1% | 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 8.9 / 9.7 | 9.3 / 9.2 |
| veteran | shoot-and-scoot+wind | 20% | 0% | 80% | 0% | 18 | 30 | 21% | 30% | 5.07 | 8.24 | 1% | 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 10.3 / 8.1 | 6.8 / 11.7 |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload |
|---|--:|--:|--:|--:|---|
| recruit vs shoot-and-scoot+wind | 2 | 2 | 8 | 18 | player: 50% / 49% / 1% / 92% / 42%; AI: 61% / 49% / 7% / 61% / 43% |
| standard vs shoot-and-scoot+wind | 2 | 5 | 10 | 20 | player: 47% / 52% / 1% / 96% / 47%; AI: 50% / 50% / 1% / 87% / 46% |
| veteran vs shoot-and-scoot+wind | 2 | 5 | 10 | 20 | player: 55% / 43% / 1% / 97% / 38%; AI: 36% / 63% / 1% / 95% / 58% |

| Pip spends per turn | Who | Action entropy, bits | Fire + Scoot | Scoot + Fire | Fire + Fire | Fire + Reload | Reload + Fire | Reload + Scoot | Scoot + Reload | Scoot + Scoot | Fire | Reload | Scoot | none | other |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs shoot-and-scoot+wind | player | 1.25 | 54% | 0% | 0% | 0% | 42% | 0% | 0% | 0% | 3% | 0% | 0% | 1% | 0% |
| recruit vs shoot-and-scoot+wind | AI | 2.47 | 30% | 0% | 17% | 15% | 21% | 0% | 0% | 0% | 10% | 7% | 0% | 0% | 0% |
| standard vs shoot-and-scoot+wind | player | 1.16 | 52% | 0% | 0% | 0% | 46% | 0% | 0% | 0% | 1% | 0% | 0% | 0% | 0% |
| standard vs shoot-and-scoot+wind | AI | 1.58 | 51% | 0% | 1% | 8% | 37% | 0% | 0% | 0% | 2% | 1% | 0% | 0% | 0% |
| veteran vs shoot-and-scoot+wind | player | 1.13 | 60% | 0% | 0% | 0% | 38% | 0% | 0% | 0% | 1% | 0% | 0% | 1% | 0% |
| veteran vs shoot-and-scoot+wind | AI | 1.15 | 40% | 0% | 0% | 0% | 57% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% |

Action entropy is over the mix of whole turns: 0 bits means every turn is the same, and 2 bits is about four equally common turns. `Reload + Fire` includes the free Scoot, if the Unit took it.

### The reference bots (seeds 21..420) and the exploit bots (21..220)

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | always-scoot+wind | 56% | 0% | 44% | 0% | 17 | 28 | 41% | 25% | 8.29 | 6.96 | 13% | 12% / 0% | 0% | 0% / 0% / 0% | 3 | 9 | 14% | 11.8 / 3.5 | 10.1 / 8.0 |
| standard | always-scoot+wind | 20% | 0% | 80% | 0% | 19 | 32 | 28% | 30% | 5.40 | 7.84 | 3% | 3% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 11% | 12.6 / 4.1 | 10.2 / 9.6 |
| veteran | always-scoot+wind | 8% | 0% | 92% | 0% | 17 | 29 | 20% | 34% | 4.12 | 9.00 | 3% | 3% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 9% | 12.3 / 3.3 | 5.5 / 12.2 |
| recruit | half-scoot+wind | 41% | 0% | 59% | 0% | 12 | 20 | 43% | 38% | 11.10 | 11.45 | 7% | 6% / 0% | 0% | 0% / 0% / 0% | 2 | 5 | 6% | 7.3 / 4.7 | 7.6 / 6.3 |
| standard | half-scoot+wind | 16% | 0% | 84% | 0% | 13 | 21 | 30% | 43% | 7.48 | 11.88 | 1% | 0% / 0% | 0% | 0% / 0% / 0% | 2 | 5 | 3% | 7.7 / 5.2 | 7.8 / 6.0 |
| veteran | half-scoot+wind | 4% | 0% | 96% | 0% | 11 | 18 | 23% | 48% | 5.51 | 14.77 | 0% | 0% / 0% | 0% | 0% / 0% / 0% | 2 | 5 | 1% | 7.7 / 3.5 | 4.3 / 7.0 |
| recruit | never-scoot+wind | 21% | 0% | 80% | 0% | 9 | 14 | 46% | 54% | 13.38 | 17.07 | 2% | 2% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 1% | 5.8 / 3.4 | 6.6 / 4.5 |
| standard | never-scoot+wind | 4% | 0% | 97% | 0% | 8 | 12 | 31% | 69% | 8.28 | 19.65 | 0% | 0% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 0% | 5.2 / 3.3 | 5.1 / 3.9 |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 5 | 7 | 25% | 87% | 6.82 | 31.94 | 0% | 0% / 0% | 0% | 0% / 0% / 0% | 0 | 1 | 0% | 3.3 / 2.0 | 2.0 / 3.3 |
| recruit | howitzer-only+wind | 72% | 0% | 28% | 0% | 16 | 24 | 41% | 25% | 9.66 | 7.33 | 8% | 7% / 0% | 1% | 0% / 1% / 0% | 3 | 6 | 5% | 11.7 / 4.4 | 9.3 / 8.0 |
| standard | howitzer-only+wind | 46% | 0% | 54% | 0% | 19 | 31 | 28% | 28% | 6.61 | 7.35 | 1% | 1% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 11.2 / 8.7 | 9.9 / 9.9 |
| veteran | howitzer-only+wind | 24% | 0% | 77% | 0% | 16 | 27 | 23% | 34% | 5.21 | 9.36 | 1% | 0% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 1% | 9.4 / 7.5 | 6.5 / 10.4 |
| recruit | mlrs-only+wind | 84% | 0% | 16% | 0% | 12 | 23 | 39% | 21% | 11.39 | 5.90 | 9% | 8% / 0% | 1% | 0% / 0% / 0% | 3 | 7 | 6% | 5.1 / 8.8 | 7.8 / 6.6 |
| standard | mlrs-only+wind | 44% | 0% | 56% | 0% | 19 | 32 | 25% | 25% | 6.76 | 6.47 | 2% | 1% / 0% | 1% | 0% / 0% / 0% | 4 | 9 | 2% | 8.2 / 11.4 | 9.7 / 9.9 |
| veteran | mlrs-only+wind | 15% | 0% | 85% | 0% | 17 | 29 | 19% | 31% | 4.59 | 8.47 | 1% | 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 8.9 / 9.3 | 5.9 / 12.4 |
| recruit | double-scoot-kiter+wind | 46% | 0% | 55% | 0% | 27 | 48 | 35% | 18% | 4.63 | 4.82 | 14% | 13% / 0% | 1% | 0% / 0% / 0% | 6 | 14 | 32% | 9.2 / 5.8 | 17.7 / 12.9 |
| standard | double-scoot-kiter+wind | 17% | 0% | 83% | 0% | 31 | 53 | 22% | 19% | 2.88 | 5.07 | 4% | 3% / 0% | 1% | 0% / 0% / 0% | 7 | 13 | 27% | 7.6 / 8.9 | 14.7 / 16.9 |
| veteran | double-scoot-kiter+wind | 10% | 0% | 91% | 0% | 29 | 49 | 17% | 21% | 2.33 | 5.51 | 4% | 3% / 0% | 0% | 0% / 0% / 0% | 7 | 15 | 27% | 7.5 / 7.7 | 8.9 / 19.8 |
| recruit | double-salvo-greedy+wind | 28% | 0% | 73% | 0% | 8 | 13 | 44% | 56% | 14.88 | 18.05 | 2% | 2% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 1% | 7.8 / 3.3 | 5.3 / 4.8 |
| standard | double-salvo-greedy+wind | 11% | 0% | 90% | 0% | 8 | 12 | 36% | 69% | 11.67 | 20.66 | 0% | 0% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 0% | 7.6 / 2.8 | 4.8 / 4.1 |
| veteran | double-salvo-greedy+wind | 1% | 0% | 100% | 0% | 4 | 6 | 24% | 96% | 7.06 | 37.35 | 0% | 0% / 0% | 0% | 0% / 0% / 0% | 0 | 1 | 0% | 4.5 / 1.3 | 1.1 / 3.5 |

v1 for the reference bots, seeds 21..820 for `always-scoot` and 21..420 (on `bd304fd`) for the rest:

| Difficulty | Profile | Win | Median rds | Median quiet run | p90 quiet run | No-fire turns |
|---|---|--:|--:|--:|--:|--:|
| recruit | always-scoot+wind | 71% | 18 | 4 | 9 | 9% |
| standard | always-scoot+wind | 32% | 22 | 5 | 15 | 17% |
| veteran | always-scoot+wind | 23% | 17 | 4 | 10 | 17% |
| recruit | never-scoot+wind | 37% | 14 | 2 | 5 | 9% |
| standard | never-scoot+wind | 1% | 6 | 1 | 1 | 2% |
| veteran | never-scoot+wind | 1% | 6 | 1 | 2 | 5% |
| recruit | half-scoot+wind | 56% | 17 | 3 | 8 | 8% |
| standard | half-scoot+wind | 6% | 10 | 2 | 5 | 6% |
| veteran | half-scoot+wind | 7% | 11 | 2 | 6 | 11% |

## AI against AI: seeds 21..420 (mirrors) and 21..220 (the rest), sides swapped

| A vs B | Matches | A win | B win | Draw | Unfin. | North win | South win | Opening side win | Median rds | p90 rds | A contact/shot | B contact/shot | A dmg/turn | B dmg/turn | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | 800 | n/a | n/a | 0.0% | 0.0% | 50.7% | 49.3% | 52.8% | 12 | 20 | 36% | 36% | 10.95 | 11.17 | 2 | 6 | 5% |
| standard vs standard | 800 | n/a | n/a | 0.1% | 0.0% | 48.0% | 51.9% | 45.8% | 16 | 26 | 30% | 31% | 8.23 | 8.29 | 3 | 7 | 1% |
| veteran vs veteran | 800 | n/a | n/a | 0.0% | 0.0% | 51.9% | 48.1% | 49.4% | 16 | 27 | 28% | 28% | 7.69 | 7.31 | 3 | 7 | 1% |
| standard vs recruit | 800 | 78.8% | 21.1% | 0.1% | 0.0% | 50.7% | 49.1% | 52.6% | 13 | 23 | 41% | 27% | 11.61 | 7.68 | 3 | 6 | 4% |
| veteran vs standard | 800 | 69.5% | 30.5% | 0.0% | 0.0% | 49.8% | 50.2% | 51.7% | 16 | 27 | 31% | 25% | 8.65 | 6.39 | 4 | 7 | 0% |
| veteran vs recruit | 800 | 93.6% | 6.4% | 0.0% | 0.0% | 49.4% | 50.6% | 50.4% | 10 | 18 | 47% | 22% | 14.89 | 6.37 | 2 | 5 | 1% |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload |
|---|--:|--:|--:|--:|---|
| recruit vs recruit | 1 | 2 | 7 | 16 | both: 61% / 53% / 5% / 60% / 47% |
| standard vs standard | 2 | 4 | 8 | 18 | both: 50% / 51% / 1% / 87% / 46% |
| veteran vs veteran | 1 | 5 | 9 | 18 | both: 48% / 51% / 1% / 96% / 46% |
| standard vs recruit | 1 | 3 | 8 | 18 | standard: 58% / 47% / 0% / 81% / 40%; recruit: 60% / 49% / 7% / 62% / 44% |
| veteran vs standard | 1 | 5 | 9 | 18 | veteran: 38% / 61% / 0% / 96% / 56%; standard: 72% / 29% / 0% / 87% / 25% |
| veteran vs recruit | 1 | 2 | 6 | 15 | veteran: 40% / 61% / 0% / 91% / 52%; recruit: 87% / 27% / 2% / 61% / 19% |

| Pip spends per turn | Who | Action entropy, bits | Fire + Scoot | Scoot + Fire | Fire + Fire | Fire + Reload | Reload + Fire | Reload + Scoot | Scoot + Reload | Scoot + Scoot | Fire | Reload | Scoot | none | other |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | both | 2.45 | 24% | 0% | 20% | 18% | 24% | 0% | 0% | 0% | 9% | 5% | 0% | 0% | 0% |
| standard vs standard | both | 1.59 | 50% | 0% | 2% | 8% | 38% | 0% | 0% | 0% | 2% | 1% | 0% | 0% | 0% |
| veteran vs veteran | both | 1.16 | 52% | 0% | 0% | 0% | 45% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% |
| standard vs recruit | standard | 1.79 | 50% | 0% | 5% | 10% | 31% | 0% | 0% | 0% | 4% | 0% | 0% | 0% | 0% |
| standard vs recruit | recruit | 2.46 | 30% | 0% | 17% | 15% | 22% | 0% | 0% | 0% | 10% | 7% | 0% | 0% | 0% |
| veteran vs standard | veteran | 1.15 | 42% | 0% | 0% | 0% | 55% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% |
| veteran vs standard | standard | 1.33 | 71% | 0% | 1% | 9% | 16% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% |
| veteran vs recruit | veteran | 1.25 | 44% | 0% | 1% | 0% | 52% | 0% | 0% | 0% | 4% | 0% | 0% | 0% | 0% |
| veteran vs recruit | recruit | 2.09 | 47% | 0% | 16% | 10% | 7% | 0% | 0% | 0% | 18% | 2% | 0% | 0% | 0% |

In v1 the Standard mirror took 32 rounds in the median match, with quiet runs of 10 (median) and 31 (p90) rounds. It now takes 16, with 3 and 7.

## Seeds nobody tuned on

The gate's cells on seeds 10001 and up, three times the gate's sample:

| Cell | Metric | Gate seeds | Fresh seeds |
|---|---|--:|--:|
| Recruit, scooter | win rate | 78.5% | 77.8% |
| Recruit, never-scoot | win rate | 20.5% | 20.0% |
| Standard, scooter | win rate | 41.1% | 40.3% |
| Standard, scooter | median and p90 quiet run | 4 and 8 | 4 and 8 |
| Standard, scooter | no-fire turns | 0.9% | 1.0% |
| Veteran, scooter | win rate | 21.5% | 18.7% |
| Standard, howitzer-only | win rate | 41.8% | 41.5% |
| Standard, mlrs-only | win rate | 42.2% | 44.8% |
| Standard vs Recruit | win rate | 77.2% | 79.4% |
| Veteran vs Standard | win rate | 69.4% | 70.3% |
| Standard mirror | opening side | 45.8% | 51.8% |

## Sample audit: the longest quiet run on Standard

Worst seeds of balanced play on Standard: quiet run 151 (26 rounds), 482 (17), 328 (16). Length 49 (48), 490 (43), 166 (42). Endgame drag 208 (39), 490 (37), 338 (35). In the Standard mirror the longest quiet run on the gate's seeds is 19 rounds (seed 127), against 100 in v1.

```
seed 151: player win, 40 rounds, quiet run 26, first blood r2, endgame drag 3
  start     N H100 M70 | S H100 M70
  r1        quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r2        N H100 M62 | S H100 M70  (N: fire mlrs + scoot; S: fire mlrs + scoot)
  r3-r28    quiet: N fired on 26 of 26 turns, S fired on 24 of 26 turns
  r29       N H100 M62 | S H92 M70  (N: reload mlrs + fire mlrs + scoot (free); S: fire howitzer + scoot)
  r30       N H85 M62 | S H81 M70  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r31       N H85 M62 | S H65 M70  (N: fire howitzer + scoot; S: fire howitzer + reload mlrs)
  r32       N H85 M62 | S H41 M70  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r33       N H62 M62 | S H41 M70  (N: fire howitzer + scoot; S: fire mlrs + scoot)
  r34       N H52 M62 | S H41 M70  (N: reload mlrs + fire mlrs + scoot (free); S: reload mlrs + fire mlrs + scoot (free))
  r35       N H21 M49 | S H41 M70  (N: reload mlrs + fire howitzer; S: fire howitzer + reload mlrs)
  r36       N H11 M49 | S H41 M70  (N: fire mlrs + scoot; S: fire howitzer + scoot)
  r37       N H4 M49 | S H-- M70  (N: reload mlrs + fire mlrs + scoot (free); S: fire mlrs + scoot)
  r38       N H-- M49 | S H-- M70  (N: reload mlrs + fire mlrs + scoot (free); S: reload mlrs + fire mlrs + scoot (free))
  r39       quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r40       N H-- M49 | S H-- M--  (N: reload mlrs + fire mlrs)
```

Open one with `?seed=151`: same Battlefield, spawns and Turn 1 wind.

## How to reproduce

```sh
npm run balance:check -- --audit --report balance-report/gate.md
npm run balance -- --bot shoot-and-scoot --wind on --seed 21 --max-rounds 150 --matches 800
npm run balance -- --bot always-scoot,half-scoot,never-scoot --wind on --seed 21 --max-rounds 150 --matches 400
npm run balance -- --bot howitzer-only,mlrs-only,double-scoot-kiter,double-salvo-greedy --wind on --seed 21 --max-rounds 150 --matches 200
npm run balance -- --mode ai-vs-ai --swap-sides --seed 21 --max-rounds 150 --matches 400 \
  --matchup recruit:recruit,standard:standard,veteran:veteran
npm run balance -- --mode ai-vs-ai --swap-sides --seed 21 --max-rounds 150 --matches 200 \
  --matchup standard:recruit,veteran:standard,veteran:recruit
```
