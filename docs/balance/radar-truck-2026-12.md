# The Radar Truck and Battery Silenced (December 2026)

Issue: #112 (roadmap #58). Measured on 2026-12-24 on the branch for this ticket. "Before" is [command-pips-2026-12.md](./command-pips-2026-12.md) (#111): the same seeds, bots and round cap, with two Units a side. The rules and their reasons are in [ADR-0007](../adr/0007-physical-counter-battery-radar.md).

## The short version

- **All 33 gate targets pass**, with every band unchanged. The Fair AI was retuned to get there.
- **The third Unit makes gun choice worse balanced, not better.** On Standard, using only the MLRS now beats picking the gun that suits the target by 4 points on the gate's seeds and by 10 on seeds nobody tuned on. Before, the three ways to play were level. The nightly run may report `mlrs-only` over its limit.
- **An Overclock is rarely worth its Command Pip.** The bot that uses it with care wins no more than the one that never does, and the one that uses it every turn wins half as often. No turn dies of it: an enemy Overclock does not make either side hold fire.
- **A silent Radar Truck is nearly safe, a loud one is not.** Balanced play destroys the AI's truck in 13 to 23% of matches.
- **Both trucks dead** makes Standard matches 4 rounds longer and quiet runs 2 rounds longer. That stays inside the match length target.
- **One goal is still missed**: the median quiet run on Standard is 4 rounds (goal 3).

## Targets

| Target | Before | Now | |
|---|--:|--:|---|
| Standard, median rounds: 15 to 25 | 18 | 19 | met |
| Recruit win rate: 60% or more | 78% | 82% | met |
| Standard win rate: 35 to 45% | 41% | 40% | met |
| Veteran win rate: 25% or less | 20% | 21% | met |
| Standard, median quiet run: 3 or less | 4 | 4 | **missed** |
| Standard, p90 quiet run: 11 or less | 8 | 9 | met |
| Standard, no-fire turns: 12% or less | 1% | 1% | met |
| Mirrors, each end of the Battlefield: 45 to 55% | 48.0 to 51.9% | 49.5 to 55.0% | met, Veteran at the edge |
| Mirrors, opening side: 45 to 55% | 45.8 to 52.8% | 48.3 to 56.8% | **missed by Recruit** |
| Standard beats Recruit: 60% or more | 78.8% | 80.9% | met |
| Veteran beats Standard: 60% or more | 69.5% | 64.6% | met |
| `never-scoot` still loses (Recruit / Standard / Veteran) | 21 / 4 / 0% | 29 / 5 / 0% | met |
| No exploit bot more than 7 points above balanced play | level | `mlrs-only` +4 here, **+10 on fresh seeds** | **at the limit** |

Seeds 21..820 for balanced play, 21..420 for mirrors and reference bots, 21..220 for other matchups and exploit bots, 21..620 for the one-gun bots on Standard. Win rates are good to about ±3.5 points (800 matches), ±4 (600), ±5 (400) or ±7 (200).

- **Recruit's opening side** wins 56.8% here and 54.3% of 1,000 matches on fresh seeds. With Overclocking switched off it is 53.4%, so going first is a small real advantage on Recruit and not the truck's doing. On the gate's own 400 matches it reads 57.3% against a limit of 58%. That is close, and another change that reshuffles the matches could cross it by luck.
- **Veteran's North end** wins 55.0% here and 50.0% on fresh seeds, so that is luck.

## MLRS or Howitzer?

Win rate of keeping to one gun while it lives, against picking the gun that suits the target:

| Difficulty | Suited gun, before | now | `howitzer-only`, before | now | `mlrs-only`, before | now |
|---|--:|--:|--:|--:|--:|--:|
| Recruit | 78% | 82% | 72% | 73% | 84% | 83% |
| Standard | 41% | 40% | 42% | 41% | 42% | 45% |
| Standard, seeds nobody tuned on | 40% | 38% | 42% | 40% | 45% | **48%** |
| Veteran | 20% | 21% | 24% | 21% | 15% | 21% |

The fresh row is 1,200 matches a cell now (±3 points). The gap of 10 points there is well outside noise, and the 4 points on the gate's seeds agree with it in direction.

**The likely reasons**: the MLRS always had the tighter Origin Zone (15 m against 36 m), and since #111 its Reload includes a Scoot, so firing it every turn costs the same two Pips as the Howitzer. The Standard AI also Overclocks more often against it (6% of turns against 3%), and each of those Overclocks costs the AI a Scoot. A bot that follows the "suited gun" rule gives up some Salvos for shells that do not earn as much.

### What could be done about it

None of this is in the ticket. The first three were tried on Standard, 400 matches a cell on fresh seeds (±5 points):

| Option | Suited gun | `howitzer-only` | `mlrs-only` | MLRS lead |
|---|--:|--:|--:|--:|
| Now | 38% | 40% | 48% | 10 |
| Rocket damage 10% lower | 36% | 39% | 48% | 11 |
| MLRS Origin Zone 12 m (was 15) | 26% | 29% | 42% | 16 |
| MLRS 60 HP (was 70) | 40% | 40% | 48% | 8 |

- **Small number changes do not fix it.** Both sides own the same guns, so a weaker MLRS also weakens the AI's.
- **Give the Howitzer a job the MLRS cannot do.** Ridge masking (#106) will hide a gun behind a ridge from radar. If that favours the high arc of the Howitzer, it creates such a job with no new rule. This is the suggested next step: measure this table again in #106 before touching the guns.
- **Take the free Scoot off the Manual Reload, or shorten it.** This goes at the cause, but it is the rule the owner chose in #111, because without it the MLRS hardly fired.
- **Retune the Standard AI against the MLRS**, for example so that it does not Overclock in answer to a Salvo. Cheap, but it hides the imbalance from the bots and not from two human players.

## Is an Overclock worth a Command Pip?

| Bot | What it does | Recruit | Standard | Veteran |
|---|---|--:|--:|--:|
| `shoot-and-scoot`, `dark-radar` | never Overclocks | 82% | 40% | 21% |
| `radar-operator` | Overclocks after a Howitzer shot from a new spot | 80% | 39% | 25% |
| `overclock-spammer` | Overclocks every turn it can | 67% | 20% | 10% |
| `overclock-waiter` | holds fire while the enemy is Overclocked | 76% | 35% | 22% |
| `dish-hunter` | shoots at the EM Origin Zone first | 70% | 32% | 21% |

`dark-radar` plays exactly like `shoot-and-scoot` and exists as the control. The rest are 200 matches a cell (±7).

The ticket names two ways this can fail:

- **Dead turns: no.** After an enemy Overclock the Fair AI holds fire on 0 to 1% of turns above Recruit, the same as on any other turn. Waiting it out (`overclock-waiter`) wins no more than shooting on.
- **Rarely worth a Pip: yes, close to it.** The careful bot breaks even. The Fair AI Overclocks on 9% of turns on Recruit, 4% on Standard and 1% on Veteran, and it pays for each one. In the tuning runs (seeds 20001 and up, 400 matches), balanced play won 40% against a Standard AI that never Overclocked and 47% against an eager one (`overclockWorth` 0.35), before the other knobs made up for it. On Veteran it was 20% and 27%.

The reason is what the Pip is taken from. `Fire + Overclock` leaves out the Scoot, and being seen costs more than a tighter zone next turn gives back. A stronger Overclock (0.4 or 0.25 in place of 0.55) did not change that in early trials. What does help the user is an opponent who chases the EM Origin Zone: the truck then works as a lure, because shells aimed at it are not aimed at the guns.

Options for the owner, none of them in this ticket: let an Overclock include a Scoot of the truck, as the Manual Reload does for the MLRS; or let it last two opposing turns.

## How long does the truck live?

| Match | Truck lost, player or side A | Truck lost, AI or side B |
|---|--:|--:|
| Balanced play vs Recruit / Standard / Veteran | 4 / 1 / 1% | 23 / 18 / 13% |
| `radar-operator` vs Recruit / Standard / Veteran | 19 / 75 / 72% | 28 / 24 / 19% |
| `overclock-spammer` vs Recruit / Standard / Veteran | 93 / 99 / 98% | 35 / 14 / 12% |
| `dish-hunter` vs Recruit / Standard / Veteran | 8 / 6 / 4% | 53 / 37 / 14% |
| Recruit / Standard / Veteran mirror, either side | 19 / 21 / 4% | |

A truck that stays silent is nearly safe. Standard and Veteran punish one that does not: from the first Overclock on, they aim at the EM Origin Zone when it is their best target. The Standard and Veteran AI's truck, when lost, is mostly lost early (median round 3 and 2), to shots fired into the Deployment Zone and at a first Overclock.

## Both trucks dead

The `both-trucks-dead` ruleset starts the match without trucks, so both sides are on Acoustic Fallback throughout. It is the worst case. In the Standard mirror each side loses its truck in 1 match in 5, so losing both is rarer than that and comes late.

| Balanced play on | Median rounds | p90 rounds | Median quiet run | p90 quiet run | No-fire turns | Win rate |
|---|--:|--:|--:|--:|--:|--:|
| Recruit | 21 (12) | 44 (23) | 5 (2) | 13 (6) | 3% (5%) | 67% (82%) |
| Standard | 23 (19) | 42 (31) | 6 (4) | 12 (9) | 1% (1%) | 42% (40%) |
| Veteran | 25 (19) | 46 (33) | 6 (4) | 12 (9) | 1% (2%) | 26% (21%) |
| Standard mirror | 18 (17) | 32 (29) | 4 (3) | 9 (8) | 0% (1%) | |

In brackets: the same cell with both trucks in play. Medians stay at or under 25 rounds and nobody stops shooting. The long tail grows: one match in ten takes over 42 rounds, against 31. At 1.65 the fallback is near the soft end of the ticket's range (1.6 to 1.75). **Softening it is the owner's call.** The numbers do not ask for it, because the case is rare.

The mix of shots shifts too. Without a radar the Standard AI fires its Howitzer three times as often as its MLRS, because the zones it sees are too wide for a Salvo.

## The presets

| Knob | Recruit | Standard | Veteran |
|---|---|---|---|
| `overclockWorth` (new) | 0.12 | 0.3 | 0.42 |
| `emZoneFocus` (new) | 0 | 40 | 40 |
| `exposureAversion` | 0.2 | 0.63 (was 0.55) | 1.15 (was 0.9) |
| Aim spread | 20 m | 15 m (was 18) | 2.5 m |

- **`overclockWorth`** is what an Overclock counts for in the plan of a turn, on the scale where a shot at a fresh zone is about 1. Higher ground raises it. It buys tension, not strength: at 0 Standard and Veteran are a little stronger.
- **`emZoneFocus`** raises an EM Origin Zone in the target list. Recruit treats it like any other zone.
- **The other two make up for the turns spent on Overclocks.** In a first round with `overclockWorth` 0.5 and 0.75 and the old values here, Standard lost 49% and Veteran 34% of matches to balanced play.
- **The AI never Overclocks in place of a shot it could take**, and after an Overclock the truck is the first Unit it wants to move. It prefers higher ground when it does.

## Balanced play: seeds 21..820, 150-round cap

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / overclock / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | shoot-and-scoot+wind | 82% | 0% | 19% | 0% | 12 | 23 | 45% | 24% | 12.60 | 6.92 | 9% | 8% / 0% / 0% | 1% | 0% / 1% / 0% | 2 | 6 | 5% | 6.9 / 6.7 | 7.7 / 6.4 |
| standard | shoot-and-scoot+wind | 40% | 0% | 60% | 0% | 19 | 31 | 27% | 26% | 6.90 | 7.04 | 2% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 10.0 / 9.8 | 8.7 / 10.6 |
| veteran | shoot-and-scoot+wind | 21% | 0% | 79% | 0% | 19 | 33 | 20% | 27% | 4.90 | 7.52 | 2% | 1% / 0% / 0% | 1% | 0% / 0% / 0% | 4 | 9 | 2% | 11.5 / 8.6 | 6.8 / 13.1 |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload / overclock |
|---|--:|--:|--:|--:|---|
| recruit vs shoot-and-scoot+wind | 1 | 2 | 7 | 18 | player: 50% / 48% / 1% / 92% / 41% / 0%; AI: 59% / 50% / 9% / 57% / 43% / 9% |
| standard vs shoot-and-scoot+wind | 2 | 5 | 11 | 24 | player: 50% / 49% / 1% / 96% / 44% / 0%; AI: 45% / 54% / 2% / 85% / 50% / 4% |
| veteran vs shoot-and-scoot+wind | 2 | 5 | 11 | 24 | player: 56% / 42% / 2% / 97% / 37% / 0%; AI: 34% / 65% / 2% / 95% / 60% / 1% |

| Pip spends per turn | Who | Action entropy, bits | Fire + Scoot | Scoot + Fire | Fire + Fire | Fire + Reload | Reload + Fire | Reload + Scoot | Scoot + Reload | Scoot + Scoot | Overclock + Fire | Fire + Overclock | Overclock + Scoot | Scoot + Overclock | Overclock + Reload | Reload + Overclock | Fire | Reload | Scoot | Overclock | none | other |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs shoot-and-scoot+wind | player | 1.26 | 55% | 0% | 0% | 0% | 41% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 3% | 0% | 0% | 0% | 1% | 0% |
| recruit vs shoot-and-scoot+wind | AI | 2.79 | 24% | 0% | 18% | 15% | 20% | 1% | 0% | 0% | 0% | 8% | 0% | 0% | 0% | 0% | 6% | 7% | 0% | 0% | 0% | 0% |
| standard vs shoot-and-scoot+wind | player | 1.15 | 54% | 0% | 0% | 0% | 44% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 1% | 0% | 0% | 0% | 1% | 0% |
| standard vs shoot-and-scoot+wind | AI | 1.69 | 45% | 0% | 0% | 7% | 42% | 0% | 0% | 0% | 0% | 4% | 0% | 0% | 0% | 0% | 1% | 1% | 0% | 0% | 0% | 0% |
| veteran vs shoot-and-scoot+wind | player | 1.14 | 61% | 0% | 0% | 0% | 37% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 0% | 1% | 0% | 0% | 0% | 1% | 0% |
| veteran vs shoot-and-scoot+wind | AI | 1.23 | 37% | 0% | 0% | 0% | 59% | 0% | 0% | 0% | 0% | 0% | 1% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% | 0% |

| Radar Truck | Who | Turns with an Overclock | Truck lost, share of matches | Median round lost | Turns right after an enemy Overclock | of those, held fire | Held fire on other turns |
|---|---|--:|--:|--:|--:|--:|--:|
| recruit vs shoot-and-scoot+wind | player | 0.0% | 4% | 6 | 922 | 3.4% | 1.3% |
| recruit vs shoot-and-scoot+wind | AI | 8.9% | 23% | 7 | 0 | n/a | 9.2% |
| standard vs shoot-and-scoot+wind | player | 0.0% | 1% | 14 | 657 | 0.2% | 1.0% |
| standard vs shoot-and-scoot+wind | AI | 4.2% | 18% | 3 | 0 | n/a | 1.5% |
| veteran vs shoot-and-scoot+wind | player | 0.0% | 1% | 25 | 193 | 0.5% | 1.6% |
| veteran vs shoot-and-scoot+wind | AI | 1.2% | 13% | 2 | 0 | n/a | 1.6% |

In the last table the turns right after an enemy Overclock are the ones played under it.

### The reference bots (seeds 21..420) and the exploit bots (21..220, one-gun bots on Standard 21..620)

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / overclock / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | always-scoot+wind | 61% | 0% | 39% | 0% | 16 | 29 | 44% | 25% | 9.08 | 6.87 | 12% | 12% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 8 | 13% | 11.8 / 3.3 | 10.3 / 7.8 |
| recruit | half-scoot+wind | 55% | 0% | 45% | 0% | 12 | 21 | 47% | 35% | 12.07 | 10.56 | 8% | 8% / 0% / 0% | 1% | 0% / 1% / 0% | 2 | 5 | 6% | 8.0 / 4.5 | 7.7 / 6.3 |
| recruit | never-scoot+wind | 29% | 0% | 71% | 0% | 9 | 15 | 48% | 51% | 13.71 | 15.67 | 4% | 4% / 0% / 0% | 0% | 0% / 0% / 0% | 1 | 3 | 2% | 6.3 / 3.5 | 6.4 / 5.0 |
| standard | always-scoot+wind | 23% | 0% | 77% | 0% | 18 | 33 | 28% | 28% | 5.54 | 7.72 | 3% | 3% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 10% | 13.4 / 3.9 | 9.1 / 10.5 |
| standard | half-scoot+wind | 12% | 0% | 88% | 0% | 13 | 23 | 30% | 42% | 7.04 | 11.41 | 1% | 0% / 0% / 0% | 1% | 0% / 0% / 1% | 3 | 6 | 3% | 8.7 / 5.0 | 7.6 / 6.5 |
| standard | never-scoot+wind | 5% | 0% | 95% | 0% | 8 | 12 | 31% | 67% | 8.13 | 19.86 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 1 | 3 | 0% | 5.5 / 3.0 | 4.5 / 4.2 |
| veteran | always-scoot+wind | 12% | 0% | 89% | 0% | 19 | 32 | 22% | 30% | 4.19 | 8.25 | 4% | 3% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 10% | 12.9 / 3.9 | 6.0 / 13.3 |
| veteran | half-scoot+wind | 9% | 0% | 91% | 0% | 12 | 22 | 24% | 41% | 5.57 | 12.65 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 6 | 1% | 9.3 / 3.8 | 5.1 / 8.1 |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 8 | 26% | 81% | 6.54 | 28.95 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 0% | 3.8 / 2.1 | 2.1 / 3.8 |
| recruit | radar-operator+wind | 80% | 0% | 20% | 0% | 14 | 26 | 41% | 26% | 11.13 | 7.12 | 8% | 8% / 0% / 0% | 0% | 0% / 0% / 0% | 2 | 7 | 4% | 8.4 / 7.2 | 8.9 / 7.3 |
| recruit | overclock-spammer+wind | 67% | 0% | 34% | 0% | 16 | 33 | 37% | 32% | 9.02 | 8.64 | 4% | 4% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 8 | 4% | 12.8 / 5.5 | 13.9 / 6.1 |
| recruit | overclock-waiter+wind | 76% | 0% | 24% | 0% | 14 | 28 | 43% | 23% | 10.76 | 6.43 | 11% | 9% / 0% / 0% | 2% | 1% / 0% / 0% | 3 | 8 | 11% | 7.2 / 7.0 | 8.9 / 7.2 |
| recruit | dish-hunter+wind | 70% | 0% | 31% | 0% | 15 | 29 | 39% | 25% | 10.76 | 6.80 | 9% | 8% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 5% | 8.6 / 8.1 | 9.8 / 7.2 |
| recruit | howitzer-only+wind | 73% | 0% | 28% | 0% | 14 | 24 | 44% | 26% | 10.61 | 7.63 | 8% | 7% / 0% / 0% | 1% | 0% / 1% / 0% | 2 | 7 | 4% | 11.0 / 4.7 | 9.3 / 7.6 |
| recruit | mlrs-only+wind | 83% | 0% | 17% | 0% | 11 | 24 | 42% | 22% | 13.05 | 6.24 | 9% | 8% / 0% / 0% | 0% | 0% / 0% / 0% | 2 | 6 | 5% | 4.6 / 8.4 | 7.2 / 6.2 |
| recruit | double-scoot-kiter+wind | 49% | 0% | 52% | 0% | 28 | 47 | 38% | 19% | 5.21 | 5.02 | 14% | 13% / 0% / 0% | 1% | 0% / 0% / 1% | 6 | 13 | 32% | 8.9 / 6.2 | 18.4 / 12.3 |
| recruit | double-salvo-greedy+wind | 36% | 0% | 65% | 0% | 8 | 15 | 48% | 51% | 15.00 | 16.41 | 4% | 4% / 0% / 0% | 0% | 0% / 0% / 0% | 1 | 3 | 2% | 8.6 / 3.1 | 5.9 / 4.9 |
| standard | radar-operator+wind | 39% | 0% | 62% | 0% | 21 | 37 | 24% | 30% | 6.27 | 7.95 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 10 | 1% | 10.4 / 12.0 | 12.3 / 10.5 |
| standard | overclock-spammer+wind | 20% | 0% | 81% | 0% | 16 | 28 | 26% | 39% | 6.21 | 11.85 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 2% | 11.1 / 5.8 | 10.8 / 8.3 |
| standard | overclock-waiter+wind | 35% | 0% | 65% | 1% | 18 | 32 | 28% | 27% | 6.32 | 6.95 | 7% | 1% / 0% / 0% | 5% | 4% / 1% / 1% | 4 | 9 | 9% | 8.9 / 9.6 | 8.7 / 10.6 |
| standard | dish-hunter+wind | 32% | 0% | 69% | 0% | 21 | 37 | 24% | 26% | 6.05 | 6.77 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 12.0 / 10.6 | 11.1 / 11.1 |
| standard | howitzer-only+wind | 41% | 0% | 59% | 0% | 20 | 32 | 27% | 27% | 6.41 | 7.24 | 2% | 1% / 0% / 0% | 1% | 0% / 0% / 0% | 4 | 9 | 1% | 11.8 / 8.9 | 9.4 / 10.9 |
| standard | mlrs-only+wind | 45% | 0% | 56% | 0% | 18 | 35 | 26% | 24% | 7.09 | 6.35 | 3% | 1% / 0% / 0% | 1% | 0% / 0% / 1% | 4 | 9 | 2% | 8.5 / 11.6 | 8.8 / 10.6 |
| standard | double-scoot-kiter+wind | 16% | 0% | 85% | 0% | 33 | 54 | 20% | 19% | 2.68 | 4.77 | 5% | 3% / 0% / 0% | 1% | 0% / 0% / 1% | 8 | 16 | 27% | 8.8 / 8.7 | 14.6 / 18.5 |
| standard | double-salvo-greedy+wind | 8% | 0% | 93% | 0% | 7 | 13 | 36% | 70% | 10.93 | 21.74 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 1 | 2 | 0% | 7.4 / 2.3 | 4.0 / 4.3 |
| veteran | radar-operator+wind | 25% | 0% | 76% | 0% | 18 | 33 | 21% | 33% | 5.23 | 9.11 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 12.4 / 7.6 | 6.5 / 13.3 |
| veteran | overclock-spammer+wind | 10% | 0% | 90% | 0% | 12 | 21 | 24% | 51% | 5.51 | 15.85 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 2 | 6 | 1% | 11.5 / 1.6 | 5.1 / 8.1 |
| veteran | overclock-waiter+wind | 22% | 0% | 78% | 1% | 20 | 33 | 20% | 27% | 4.55 | 7.12 | 5% | 0% / 0% / 0% | 5% | 3% / 0% / 1% | 4 | 9 | 6% | 11.7 / 8.4 | 7.4 / 12.7 |
| veteran | dish-hunter+wind | 21% | 0% | 80% | 0% | 18 | 31 | 20% | 28% | 5.05 | 7.99 | 1% | 0% / 0% / 0% | 1% | 0% / 0% / 1% | 4 | 8 | 1% | 11.4 / 8.0 | 6.9 / 12.3 |
| veteran | howitzer-only+wind | 21% | 0% | 79% | 0% | 17 | 31 | 21% | 31% | 5.17 | 8.77 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 10.7 / 7.8 | 6.3 / 12.0 |
| veteran | mlrs-only+wind | 21% | 0% | 80% | 0% | 18 | 31 | 21% | 28% | 5.02 | 7.58 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 7 | 2% | 9.6 / 10.2 | 7.9 / 11.9 |
| veteran | double-scoot-kiter+wind | 12% | 0% | 88% | 0% | 27 | 49 | 17% | 20% | 2.36 | 5.63 | 5% | 4% / 0% / 0% | 1% | 0% / 0% / 1% | 7 | 15 | 27% | 7.6 / 7.3 | 7.2 / 20.6 |
| veteran | double-salvo-greedy+wind | 1% | 0% | 99% | 0% | 4 | 7 | 30% | 90% | 9.31 | 34.36 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 0 | 1 | 0% | 4.9 / 1.3 | 1.3 / 3.6 |

| Radar Truck | Who | Turns with an Overclock | Truck lost, share of matches | Median round lost | Turns right after an enemy Overclock | of those, held fire | Held fire on other turns |
|---|---|--:|--:|--:|--:|--:|--:|
| recruit vs always-scoot+wind | player | 0.0% | 7% | 4 | 438 | 19.9% | 14.1% |
| recruit vs always-scoot+wind | AI | 6.4% | 24% | 9 | 0 | n/a | 12.3% |
| recruit vs half-scoot+wind | player | 0.0% | 4% | 5 | 367 | 3.3% | 3.7% |
| recruit vs half-scoot+wind | AI | 7.4% | 21% | 6 | 0 | n/a | 8.4% |
| recruit vs never-scoot+wind | player | 0.0% | 7% | 7 | 261 | 0.0% | 0.2% |
| recruit vs never-scoot+wind | AI | 6.8% | 17% | 2 | 0 | n/a | 4.5% |
| standard vs always-scoot+wind | player | 0.0% | 3% | 9 | 211 | 14.7% | 15.9% |
| standard vs always-scoot+wind | AI | 2.6% | 13% | 2 | 0 | n/a | 3.3% |
| standard vs half-scoot+wind | player | 0.0% | 2% | 7 | 215 | 5.6% | 4.9% |
| standard vs half-scoot+wind | AI | 3.8% | 15% | 2 | 0 | n/a | 1.2% |
| standard vs never-scoot+wind | player | 0.0% | 5% | 7 | 101 | 0.0% | 0.6% |
| standard vs never-scoot+wind | AI | 3.0% | 13% | 2 | 0 | n/a | 0.3% |
| veteran vs always-scoot+wind | player | 0.0% | 3% | 10 | 58 | 29.3% | 16.3% |
| veteran vs always-scoot+wind | AI | 0.7% | 16% | 2 | 0 | n/a | 3.7% |
| veteran vs half-scoot+wind | player | 0.0% | 4% | 13 | 16 | 0.0% | 1.4% |
| veteran vs half-scoot+wind | AI | 0.3% | 13% | 2 | 0 | n/a | 0.4% |
| veteran vs never-scoot+wind | player | 0.0% | 2% | 4 | 0 | n/a | 0.8% |
| veteran vs never-scoot+wind | AI | 0.0% | 11% | 2 | 0 | n/a | 0.0% |
| recruit vs radar-operator+wind | player | 17.9% | 19% | 7 | 246 | 0.8% | 1.0% |
| recruit vs radar-operator+wind | AI | 8.2% | 28% | 7 | 562 | 8.0% | 7.4% |
| recruit vs overclock-spammer+wind | player | 31.7% | 93% | 5 | 497 | 2.8% | 3.6% |
| recruit vs overclock-spammer+wind | AI | 13.7% | 35% | 9 | 1183 | 1.8% | 5.7% |
| recruit vs overclock-waiter+wind | player | 0.0% | 4% | 3 | 354 | 100.0% | 0.5% |
| recruit vs overclock-waiter+wind | AI | 11.5% | 24% | 6 | 0 | n/a | 10.9% |
| recruit vs dish-hunter+wind | player | 0.0% | 8% | 4 | 237 | 0.4% | 1.5% |
| recruit vs dish-hunter+wind | AI | 7.3% | 53% | 10 | 0 | n/a | 9.0% |
| recruit vs howitzer-only+wind | player | 0.0% | 9% | 2 | 221 | 0.0% | 0.9% |
| recruit vs howitzer-only+wind | AI | 7.3% | 23% | 10 | 0 | n/a | 8.3% |
| recruit vs mlrs-only+wind | player | 0.0% | 2% | 6 | 219 | 0.0% | 1.9% |
| recruit vs mlrs-only+wind | AI | 8.8% | 20% | 7 | 0 | n/a | 8.6% |
| recruit vs double-scoot-kiter+wind | player | 0.0% | 9% | 5 | 414 | 55.8% | 48.7% |
| recruit vs double-scoot-kiter+wind | AI | 7.0% | 24% | 24 | 0 | n/a | 14.2% |
| recruit vs double-salvo-greedy+wind | player | 0.0% | 5% | 8 | 76 | 0.0% | 0.4% |
| recruit vs double-salvo-greedy+wind | AI | 4.2% | 25% | 2 | 0 | n/a | 3.9% |
| standard vs radar-operator+wind | player | 9.5% | 75% | 7 | 425 | 0.2% | 0.9% |
| standard vs radar-operator+wind | AI | 9.5% | 24% | 3 | 429 | 0.5% | 1.6% |
| standard vs overclock-spammer+wind | player | 24.8% | 99% | 4 | 440 | 0.7% | 3.8% |
| standard vs overclock-spammer+wind | AI | 12.7% | 14% | 5 | 865 | 0.0% | 1.2% |
| standard vs overclock-waiter+wind | player | 0.0% | 4% | 5 | 464 | 100.0% | 0.8% |
| standard vs overclock-waiter+wind | AI | 11.3% | 11% | 2 | 0 | n/a | 6.6% |
| standard vs dish-hunter+wind | player | 0.0% | 6% | 16 | 184 | 0.0% | 0.7% |
| standard vs dish-hunter+wind | AI | 4.1% | 37% | 11 | 0 | n/a | 1.2% |
| standard vs howitzer-only+wind | player | 0.0% | 3% | 5 | 367 | 0.8% | 0.9% |
| standard vs howitzer-only+wind | AI | 3.0% | 13% | 3 | 0 | n/a | 1.6% |
| standard vs mlrs-only+wind | player | 0.0% | 5% | 16 | 727 | 0.4% | 1.4% |
| standard vs mlrs-only+wind | AI | 6.1% | 18% | 3 | 0 | n/a | 2.9% |
| standard vs double-scoot-kiter+wind | player | 0.0% | 6% | 5 | 200 | 45.0% | 49.6% |
| standard vs double-scoot-kiter+wind | AI | 2.9% | 2% | 1 | 0 | n/a | 5.0% |
| standard vs double-salvo-greedy+wind | player | 0.0% | 4% | 15 | 48 | 0.0% | 0.5% |
| standard vs double-salvo-greedy+wind | AI | 3.1% | 13% | 2 | 0 | n/a | 0.0% |
| veteran vs radar-operator+wind | player | 12.5% | 72% | 9 | 244 | 0.4% | 1.1% |
| veteran vs radar-operator+wind | AI | 6.1% | 19% | 2 | 504 | 0.2% | 0.9% |
| veteran vs overclock-spammer+wind | player | 26.4% | 98% | 3 | 176 | 0.6% | 1.9% |
| veteran vs overclock-spammer+wind | AI | 6.7% | 12% | 3 | 704 | 0.0% | 0.8% |
| veteran vs overclock-waiter+wind | player | 0.0% | 1% | 12 | 207 | 100.0% | 1.5% |
| veteran vs overclock-waiter+wind | AI | 4.9% | 13% | 2 | 0 | n/a | 5.3% |
| veteran vs dish-hunter+wind | player | 0.0% | 4% | 13 | 46 | 0.0% | 1.2% |
| veteran vs dish-hunter+wind | AI | 1.2% | 14% | 2 | 0 | n/a | 1.2% |
| veteran vs howitzer-only+wind | player | 0.0% | 3% | 3 | 32 | 3.1% | 1.3% |
| veteran vs howitzer-only+wind | AI | 0.9% | 10% | 3 | 0 | n/a | 0.9% |
| veteran vs mlrs-only+wind | player | 0.0% | 4% | 15 | 27 | 0.0% | 2.0% |
| veteran vs mlrs-only+wind | AI | 0.7% | 13% | 2 | 0 | n/a | 1.0% |
| veteran vs double-scoot-kiter+wind | player | 0.0% | 6% | 5 | 109 | 47.7% | 49.4% |
| veteran vs double-scoot-kiter+wind | AI | 1.9% | 4% | 1 | 0 | n/a | 5.3% |
| veteran vs double-salvo-greedy+wind | player | 0.0% | 3% | 7 | 2 | 0.0% | 0.3% |
| veteran vs double-salvo-greedy+wind | AI | 0.2% | 17% | 2 | 0 | n/a | 0.0% |

## AI against AI: seeds 21..420 (mirrors) and 21..220 (the rest), sides swapped

| A vs B | Matches | A win | B win | Draw | Unfin. | North win | South win | Opening side win | Median rds | p90 rds | A contact/shot | B contact/shot | A dmg/turn | B dmg/turn | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | 800 | n/a | n/a | 0.0% | 0.0% | 52.8% | 47.3% | 56.8% | 13 | 22 | 37% | 36% | 11.24 | 10.85 | 2 | 6 | 6% |
| standard vs standard | 800 | n/a | n/a | 0.0% | 0.0% | 49.5% | 50.5% | 52.5% | 17 | 29 | 31% | 30% | 8.25 | 8.30 | 3 | 8 | 1% |
| veteran vs veteran | 800 | n/a | n/a | 0.0% | 0.0% | 55.0% | 45.0% | 48.3% | 17 | 28 | 28% | 26% | 7.76 | 7.23 | 4 | 7 | 1% |
| standard vs recruit | 800 | 80.9% | 19.1% | 0.0% | 0.0% | 50.9% | 49.1% | 48.6% | 13 | 22 | 44% | 27% | 13.23 | 7.79 | 2 | 6 | 4% |
| veteran vs standard | 800 | 64.6% | 35.4% | 0.0% | 0.0% | 48.9% | 51.1% | 51.1% | 17 | 29 | 32% | 26% | 9.20 | 6.63 | 4 | 7 | 1% |
| veteran vs recruit | 800 | 91.9% | 8.1% | 0.0% | 0.0% | 50.6% | 49.4% | 50.1% | 10 | 17 | 52% | 24% | 17.18 | 6.87 | 1 | 4 | 1% |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload / overclock |
|---|--:|--:|--:|--:|---|
| recruit vs recruit | 1 | 2 | 8 | 18 | both: 61% / 53% / 6% / 58% / 47% / 7% |
| standard vs standard | 1 | 4 | 10 | 21 | both: 51% / 49% / 1% / 84% / 44% / 5% |
| veteran vs veteran | 1 | 4 | 9 | 18 | both: 47% / 52% / 1% / 96% / 46% / 1% |
| standard vs recruit | 1 | 2 | 8 | 18 | standard: 58% / 48% / 0% / 75% / 41% / 6%; recruit: 63% / 47% / 7% / 57% / 41% / 9% |
| veteran vs standard | 1 | 5 | 10 | 21 | veteran: 38% / 61% / 1% / 91% / 56% / 5%; standard: 70% / 30% / 1% / 83% / 26% / 7% |
| veteran vs recruit | 1 | 2 | 6 | 14 | veteran: 39% / 61% / 0% / 87% / 52% / 4%; recruit: 92% / 25% / 1% / 52% / 17% / 13% |

| Pip spends per turn | Who | Action entropy, bits | Fire + Scoot | Scoot + Fire | Fire + Fire | Fire + Reload | Reload + Fire | Reload + Scoot | Scoot + Reload | Scoot + Scoot | Overclock + Fire | Fire + Overclock | Overclock + Scoot | Scoot + Overclock | Overclock + Reload | Reload + Overclock | Fire | Reload | Scoot | Overclock | none | other |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | both | 2.64 | 21% | 0% | 20% | 17% | 24% | 1% | 0% | 0% | 0% | 6% | 0% | 0% | 0% | 0% | 6% | 5% | 0% | 0% | 0% | 0% |
| standard vs standard | both | 1.79 | 48% | 0% | 1% | 7% | 37% | 0% | 0% | 0% | 0% | 5% | 0% | 0% | 0% | 0% | 2% | 1% | 0% | 0% | 0% | 0% |
| veteran vs veteran | both | 1.23 | 51% | 0% | 0% | 0% | 46% | 0% | 0% | 0% | 0% | 1% | 0% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% | 0% |
| standard vs recruit | standard | 2.06 | 44% | 0% | 5% | 10% | 31% | 0% | 0% | 0% | 0% | 6% | 0% | 0% | 0% | 0% | 4% | 0% | 0% | 0% | 0% | 0% |
| standard vs recruit | recruit | 2.69 | 27% | 0% | 17% | 14% | 19% | 1% | 0% | 0% | 0% | 9% | 0% | 0% | 0% | 0% | 7% | 6% | 0% | 0% | 0% | 0% |
| veteran vs standard | veteran | 1.41 | 37% | 0% | 0% | 1% | 55% | 0% | 0% | 0% | 0% | 5% | 0% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% | 0% |
| veteran vs standard | standard | 1.64 | 64% | 0% | 1% | 7% | 19% | 0% | 0% | 0% | 0% | 7% | 0% | 0% | 0% | 0% | 2% | 0% | 0% | 0% | 0% | 0% |
| veteran vs recruit | veteran | 1.46 | 41% | 0% | 0% | 1% | 51% | 0% | 0% | 0% | 0% | 4% | 0% | 0% | 0% | 0% | 3% | 0% | 0% | 0% | 0% | 0% |
| veteran vs recruit | recruit | 2.38 | 38% | 0% | 18% | 12% | 4% | 0% | 0% | 0% | 0% | 13% | 0% | 0% | 0% | 0% | 13% | 1% | 0% | 0% | 0% | 0% |

| Radar Truck | Who | Turns with an Overclock | Truck lost, share of matches | Median round lost | Turns right after an enemy Overclock | of those, held fire | Held fire on other turns |
|---|---|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | both | 6.5% | 19% | 8 | 1413 | 6.3% | 5.6% |
| standard vs standard | both | 5.3% | 21% | 10 | 1529 | 0.3% | 1.3% |
| veteran vs veteran | both | 1.1% | 4% | 13 | 293 | 0.3% | 0.7% |
| standard vs recruit | standard | 6.2% | 10% | 3 | 913 | 0.1% | 0.4% |
| standard vs recruit | recruit | 8.6% | 34% | 8 | 671 | 12.7% | 6.7% |
| veteran vs standard | veteran | 5.2% | 12% | 16 | 1083 | 0.0% | 0.6% |
| veteran vs standard | standard | 7.5% | 42% | 12 | 753 | 0.0% | 0.8% |
| veteran vs recruit | veteran | 3.9% | 8% | 2 | 1094 | 0.1% | 0.3% |
| veteran vs recruit | recruit | 13.1% | 40% | 7 | 336 | 2.1% | 1.1% |

## Both trucks dead: seeds 21..420 (balanced play) and 21..220 (mirror)

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / overclock / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | shoot-and-scoot+wind | 67% | 0% | 33% | 0% | 21 | 44 | 25% | 18% | 6.21 | 4.77 | 3% | 3% / 0% / 0% | 0% | 0% / 0% / 0% | 5 | 13 | 3% | 13.1 / 10.2 | 19.7 / 6.6 |
| standard | shoot-and-scoot+wind | 42% | 0% | 59% | 0% | 23 | 42 | 20% | 21% | 5.11 | 5.62 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 6 | 12 | 1% | 16.0 / 8.8 | 20.5 / 7.2 |
| veteran | shoot-and-scoot+wind | 26% | 0% | 74% | 0% | 25 | 46 | 16% | 21% | 3.80 | 5.49 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 6 | 12 | 1% | 17.9 / 9.1 | 13.9 / 13.3 |

| A vs B | Matches | A win | B win | Draw | Unfin. | North win | South win | Opening side win | Median rds | p90 rds | A contact/shot | B contact/shot | A dmg/turn | B dmg/turn | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| standard vs standard | 400 | n/a | n/a | 0.0% | 0.0% | 48.5% | 51.5% | 50.0% | 18 | 32 | 26% | 25% | 6.87 | 6.89 | 4 | 9 | 0% |

## Seeds nobody tuned on

Seeds 30001 and up. The presets were tuned on 20001 and up and checked on the gate's seeds:

| Cell | Metric | Matches | Gate seeds | Fresh seeds |
|---|---|--:|--:|--:|
| Recruit, scooter | win rate | 600 | 82.5% | 84.5% |
| Recruit, never-scoot | win rate | 400 | 29.3% | 28.7% |
| Standard, scooter | win rate | 1,200 | 40.4% | 37.5% |
| Standard, scooter | median and p90 quiet run | 1,200 | 4 and 9 | 4 and 9 |
| Standard, scooter | no-fire turns | 1,200 | 1.2% | 1.5% |
| Veteran, scooter | win rate | 800 | 22.5% | 20.6% |
| Standard, howitzer-only | win rate | 1,200 | 41.0% | 39.8% |
| Standard, mlrs-only | win rate | 1,200 | 44.5% | 47.5% |
| Standard vs Recruit | win rate | 480 | 78.8% | 80.4% |
| Veteran vs Standard | win rate | 480 | 65.3% | 70.6% |
| Recruit mirror | opening side | 1,000 | 57.3% | 54.3% |
| Standard mirror | opening side | 800 | 49.0% | 52.9% |
| Veteran mirror | opening side | 800 | 48.3% | 51.2% |

## Sample audit: the longest quiet runs on Standard

Worst seeds of balanced play on Standard: quiet run 623 (22 rounds), 178 (21), 677 (19). Length 623 (68), 175 (59), 470 (59). Endgame drag 623 (67), 470 (57), 175 (54). In the Standard mirror the longest quiet run is 23 rounds (seed 292). The digest shows the Radar Truck's hit points as `R`.

```
seed 178: player win, 51 rounds, quiet run 21, first blood r1, endgame drag 28
  start     N H100 M70 R45 | S H100 M70 R45
  r1        N H100 M35 R45 | S H100 M70 R45  (N: fire mlrs + scoot; S: fire mlrs + scoot)
  r2-r22    quiet: N fired on 21 of 21 turns, S fired on 21 of 21 turns
  r23       N H100 M-- R45 | S H100 M70 R45  (N: reload mlrs + fire mlrs + scoot (free); S: reload mlrs + fire mlrs + scoot (free))
  r24-r26   quiet: N fired on 3 of 3 turns, S fired on 3 of 3 turns
  r27       N H92 M-- R45 | S H85 M70 R45  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r28       N H92 M-- R45 | S H66 M70 R45  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r29-r30   quiet: N fired on 2 of 2 turns, S fired on 2 of 2 turns
  r31       N H68 M-- R45 | S H66 M70 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r32       N H68 M-- R45 | S H66 M52 R45  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r33       N H68 M-- R45 | S H66 M39 R45  (N: fire howitzer + scoot; S: fire howitzer + scoot)
  r34       N H68 M-- R45 | S H66 M30 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r35       quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r36       N H68 M-- R45 | S H39 M30 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r37       N H68 M-- R45 | S H13 M30 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r38       N H68 M-- R45 | S H-- M30 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r39-r42   quiet: N fired on 4 of 4 turns, S fired on 4 of 4 turns
  r43       N H68 M-- R45 | S H-- M14 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r44       quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r45       N H68 M-- R45 | S H-- M4 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r46-r47   quiet: N fired on 2 of 2 turns, S fired on 2 of 2 turns
  r48       N H51 M-- R45 | S H-- M4 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r49       N H37 M-- R45 | S H-- M4 R45  (N: fire howitzer + scoot; S: reload mlrs + fire mlrs + scoot (free))
  r50       quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns
  r51       N H37 M-- R45 | S H-- M-- R45  (N: fire howitzer)
```

In four of the five worst matches the AI lost its truck in the first five rounds. That is the cost of Acoustic Fallback in a single match: the side without a radar shoots at wide zones and misses for a long time.

## How to reproduce

```sh
npm run balance:check -- --audit --report balance-report/gate.md
npm run balance -- --bot shoot-and-scoot --wind on --seed 21 --max-rounds 150 --matches 800
npm run balance -- --bot always-scoot,half-scoot,never-scoot --wind on --seed 21 --max-rounds 150 --matches 400
npm run balance -- --bot radar-operator,overclock-spammer,overclock-waiter,dish-hunter,howitzer-only,mlrs-only,double-scoot-kiter,double-salvo-greedy \
  --wind on --seed 21 --max-rounds 150 --matches 200
npm run balance -- --bot howitzer-only,mlrs-only --difficulty standard --wind on --seed 21 --max-rounds 150 --matches 600
npm run balance -- --ruleset both-trucks-dead --bot shoot-and-scoot --wind on --seed 21 --max-rounds 150 --matches 400
npm run balance -- --mode ai-vs-ai --swap-sides --seed 21 --max-rounds 150 --matches 400 \
  --matchup recruit:recruit,standard:standard,veteran:veteran
npm run balance -- --mode ai-vs-ai --swap-sides --seed 21 --max-rounds 150 --matches 200 \
  --matchup standard:recruit,veteran:standard,veteran:recruit
```
