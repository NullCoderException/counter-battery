# Radar Masking (December 2026)

Issue: #106 (roadmap #58). Measured on 2026-12-24 on the branch for this ticket. "Before" is the game as it stood after [the Radar Truck](./radar-truck-2026-12.md) (#112): the same seeds, bots and round cap. The rule and its reasons are in [ADR-0007](../adr/0007-physical-counter-battery-radar.md).

## The short version

- **All 34 gate targets pass**, with every band unchanged. `ridge-camper`, a new exploit bot, adds the 34th.
- **Cover is worth using and not a trick.** A bot that also looks for cover wins about 6 points more on Standard. One that sits still behind a ridge wins 6.5%.
- **It does not fix the guns.** On seeds nobody tuned on, using only the MLRS still beats picking the gun that suits the target by 6 points (8 before). The gate reads 1 point, which is luck. The nightly run may still report `mlrs-only`.
- **It does not make the Overclock worth its Pip.** The careful user of it now wins 6 points less than the bot that never does.
- **Matches are a little longer, quiet runs hardly.** On Standard the median match goes from 18 to 19 rounds and the slowest tenth from 32 to 36. The median quiet run stays at 4 and its p90 at 9.
- **Standard is a little easier for the balanced player**: about 44% over 4,700 matches, against a limit of 45%.
- **One goal is still missed**: the median quiet run on Standard is 4 rounds (goal 3).

## Before and after, by difficulty and map

`shoot-and-scoot`, wind corrected, seeds 21..820, 150-round cap. Win rates are good to ±3.5 points for all maps together and ±6 for one map (about 265 matches).

| Difficulty | Map | Matches | Win rate | Median rounds | p90 rounds | Median quiet run | p90 quiet run | No-fire turns | Player contact per shot | AI contact per shot |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| Recruit | **All** | 800 | 82% → 80% | 12 → 14 | 23 → 26 | 2 → 3 | 6 → 7 | 5% → 4% | 45% → 41% | 24% → 22% |
| Recruit | Central Ridge & Passes | 277 | 82% → 83% | 12 → 15 | 22 → 28 | 2 → 3 | 6 → 8 | 4% → 4% | 45% → 39% | 24% → 21% |
| Recruit | Rolling Highlands | 259 | 80% → 76% | 12 → 14 | 23 → 26 | 2 → 3 | 6 → 7 | 4% → 4% | 46% → 42% | 24% → 22% |
| Recruit | Twin Ridges & Valley | 264 | 82% → 81% | 12 → 14 | 25 → 24 | 2 → 2 | 7 → 7 | 7% → 4% | 43% → 42% | 23% → 23% |
| Standard | **All** | 800 | 41% → 45% | 18 → 19 | 32 → 36 | 4 → 4 | 9 → 9 | 1% → 1% | 28% → 27% | 25% → 24% |
| Standard | Central Ridge & Passes | 277 | 42% → 46% | 18 → 19 | 31 → 37 | 4 → 5 | 9 → 10 | 1% → 1% | 28% → 26% | 26% → 24% |
| Standard | Rolling Highlands | 259 | 34% → 41% | 18 → 20 | 30 → 37 | 4 → 4 | 8 → 10 | 1% → 1% | 27% → 27% | 26% → 24% |
| Standard | Twin Ridges & Valley | 264 | 45% → 47% | 19 → 19 | 33 → 33 | 4 → 4 | 9 → 9 | 1% → 1% | 27% → 27% | 24% → 24% |
| Veteran | **All** | 800 | 21% → 18% | 19 → 18 | 33 → 32 | 4 → 4 | 9 → 9 | 2% → 1% | 20% → 20% | 27% → 28% |
| Veteran | Central Ridge & Passes | 277 | 23% → 24% | 19 → 19 | 34 → 32 | 4 → 4 | 10 → 8 | 1% → 1% | 21% → 21% | 27% → 28% |
| Veteran | Rolling Highlands | 259 | 22% → 14% | 18 → 18 | 32 → 32 | 4 → 4 | 7 → 8 | 1% → 1% | 21% → 19% | 29% → 29% |
| Veteran | Twin Ridges & Valley | 264 | 19% → 17% | 20 → 18 | 33 → 32 | 5 → 4 | 10 → 9 | 2% → 2% | 19% → 19% | 26% → 28% |

- No map breaks. The differences between maps are inside the noise, and the order changes from one seed set to the next.
- Shots find something less often on Recruit (45% to 41%), which is why its matches are 2 rounds longer.

## AI against AI

Seeds 21..220, sides swapped, 150-round cap. Good to ±5 points (400 matches) or ±3.5 (800).

| A vs B | Matches | A wins | North wins | Opening side wins | Median rounds | p90 rounds | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | 400 | n/a | 51.2% → 52.3% | 57.3% → 53.8% | 13 → 13 | 22 → 26 | 2 → 2 | 6 → 7 | 6% → 6% |
| standard vs standard | 400 | n/a | 55.3% → 50.7% | 55.0% → 49.3% | 20 → 21 | 33 → 36 | 4 → 4 | 8 → 9 | 0% → 0% |
| veteran vs veteran | 400 | n/a | 55.8% → 48.8% | 49.3% → 51.7% | 17 → 15 | 28 → 26 | 4 → 3 | 7 → 7 | 1% → 0% |
| standard vs recruit | 800 | 85.3% → 85.1% | 51.7% → 51.1% | 53.8% → 51.6% | 12 → 12 | 21 → 24 | 2 → 2 | 5 → 6 | 1% → 1% |
| veteran vs standard | 800 | 66.0% → 72.3% | 51.5% → 49.0% | 51.0% → 53.0% | 18 → 17 | 29 → 29 | 4 → 4 | 7 → 7 | 1% → 0% |

Every mirror now sits inside its 45 to 55% goal, Recruit's opening side included (57.3% before). In the Standard mirror a side loses its truck in 42% of matches (36% before).

## Is cover worth looking for?

Two new bots. `cover-seeker` plays the balanced way and prefers masked ground when it Scoots. `ridge-camper` parks behind the best ridge it can reach and shoots from there.

| Bot | Recruit | Standard | Veteran |
|---|--:|--:|--:|
| `shoot-and-scoot` | 80% | 45% | 18% |
| `cover-seeker` | 80% | 51% | 17% |
| `ridge-camper` | n/a | 6.5% | n/a |

`shoot-and-scoot` is 800 matches a cell, `cover-seeker` 800 on Standard and 400 elsewhere, `ridge-camper` the gate's 200. On other seeds, and with an earlier Standard preset, it was worth about 5 points on Recruit and Standard alike, so the 0 for Recruit here is within luck. On Veteran it is worth nothing measurable.

## Cover against Acoustic Fallback

Fallback and Radar Masking share one cap (2×), so a side that already hears instead of sees loses little more to a ridge. L1 radii, in metres:

| Observer | Howitzer, exposed | fully masked | MLRS, exposed | fully masked | Widening |
|---|--:|--:|--:|--:|--:|
| Radar Truck alive | 36 | 54 | 15 | 22.5 | ×1.50 |
| Acoustic Fallback | 59.4 | 72 | 24.8 | 30 | ×1.21 |
| Radar Truck in High-Gain Overclock (level ground) | 19.8 | 19.8 | 8.3 | 8.3 | ×1.00 |

And in play, with both trucks gone from the start (`both-trucks-dead`, Standard, seeds 21..820):

| | Win rate | Median rounds | p90 rounds | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|
| Without Radar Masking | 39% | 23 | 43 | 6 | 12 | 1% |
| With it | 36% | 24 | 46 | 6 | 15 | 1% |

One round longer in the middle, and the change in win rate is inside the noise. The tail grows by 3 rounds. The case stays rare, but #107 (Chaff) widens zones under the same cap and should look at that tail again.

`cover-seeker` still wins more than `shoot-and-scoot` there (44% against 36%), so the cap makes cover weaker on fallback, not useless.

## MLRS or Howitzer, measured again

The #112 report asked for this. Standard, win rate of keeping to one gun while it lives, against picking the gun that suits the target:

| Seeds | Matches a cell | | Suited gun | `howitzer-only` | `mlrs-only` | MLRS lead |
|---|--:|---|--:|--:|--:|--:|
| Gate (21 up) | 800 / 600 / 600 | before | 40% | 41% | 45% | 4 |
| | | now | 45% | 42% | 46% | 1 |
| 60001 up | 800 | before | 40.9% | 39.0% | 46.0% | 5 |
| | | now | 46.9% | 42.1% | 48.0% | 1 |
| 80001 up | 1,200 | before | 38.7% | 40.1% | 47.9% | 9 |
| | | now | 42.7% | 42.8% | 52.5% | 10 |
| **Both fresh sets** | 2,000 | before | 39.6% | 39.7% | 47.1% | **8** |
| | | now | 44.4% | 42.5% | 50.7% | **6** |

The lead over both fresh sets is good to about ±3 points, so 8 to 6 is not a proven change.

**The likely reason masking does not help the Howitzer**: a wide zone protects a gun only as far as it is wider than a blast. Going from 15 to 22.5 m does more for an MLRS than going from 36 to 54 m does for a Howitzer, which was hard to find already.

**What the Fair AI does about it now**: Standard hunts the MLRS first, as Veteran does, and aims a little tighter to make up for the wider zones. With masking in and the old Standard presets, `mlrs-only` failed the gate (51.5% against 46.8% allowed). The retune only hides the edge from the bots. Between two human players it is still there.

### Options, none of them in this ticket

| Option | What we know |
|---|---|
| **Shorten the free Scoot on a Manual Reload** (for example to half a Movement Budget) | Goes at the cause: firing the MLRS every turn costs the same two Pips as the Howitzer and still gets it clear. Not measured. Without any free Scoot the MLRS hardly fired (#111), and it is the owner's rule |
| **Give the Howitzer something of its own** | Chaff (#107) is exactly that and is next in the chain. Suggested: measure this table again there before touching the guns |
| **Radar Masking for the Howitzer only** | Tried (seeds 80001 up, 1,200 a cell): 40.3 / 41.8 / 49.1%, a lead of 9. Does not help |
| **Smaller MLRS damage, zone or HP** | Tried in #112 without effect |
| **Accept it** | 6 points is inside the 7 the gate allows, but near enough that the nightly run will report it on some nights |

## Is an Overclock worth a Command Pip, measured again

An Overclock sees past ridges, which was meant to give it a job. Standard, seeds 21 up:

| Bot | Matches | Before | Now |
|---|--:|--:|--:|
| `shoot-and-scoot` (never Overclocks) | 800 | 41% | 45% |
| `radar-operator` (Overclocks with care) | 600 | 43% | 39% |
| `overclock-spammer` | 400 | 20% | 13% |
| `overclock-waiter` (holds fire under an enemy Overclock) | 200 | 35% | 42% |
| `dish-hunter` | 200 | 32% | 33% |

The last three "before" numbers are the 200-match ones of the #112 report. On Recruit `radar-operator` wins 79% (80% without Overclocks), on Veteran 21% (18%).

So it is still rarely worth it, and dead turns are still not a problem. The price is the Scoot it replaces, not the size of the zone. Options for the owner, neither of them in this ticket or measured:

- Let an Overclock include a Scoot of the Radar Truck, as the Manual Reload does for the MLRS.
- Let it last for the opponent's next two turns.

## The rule's constants

| Constant | Value | Why |
|---|--:|---|
| `ridgeMaskingMaxMultiplier` | 1.5 | Together with the 2× cap, keeps fallback plus a ridge near fallback alone |
| `ridgeMaskingMinHorizonDeg` / `FullHorizonDeg` | 7° / 15° | Median horizon on the home half: 9.8° on Central Ridge, 8.8° on Rolling Highlands, 4.7° on Twin Ridges. So open ground is exposed and a full mask has to be looked for |
| `ridgeMaskingFanHalfAngleDeg` / `FanRays` | 45° / 7 | One nearby bump covers only part of the fan, a ridge covers all of it |
| `ridgeMaskingPartialMultiplier` / `MaskedMultiplier` | 1.1 / 1.35 | Where the HUD starts to say Partial and Masked |

## The presets

| Knob | Recruit | Standard | Veteran |
|---|---|---|---|
| `ridgeCoverWeight` (new): how much cover counts in a Scoot | 0 | 20 | 20 |
| `readsRidgeMasking` (new): takes a wide zone as a shot from cover | no | no | yes |
| `mlrsFocus` | no | yes (was no) | yes |
| Aim spread | 20 m | 12 m (was 15) | 2.5 m |

- `readsRidgeMasking` did not move Veteran measurably (400 matches). It is there because it is a fair deduction from what the player can see too.
- **The AI does not trust cover when it decides whether to Scoot at all.** Letting it cost Standard 5 to 10 points: it stayed put behind ridges and was hit.
- **A harder Standard was tried and dropped.** `exposureAversion` 0.7 brought the balanced player to 41 to 44%, but raised the median quiet run from 4 to 5 and did nothing for the MLRS lead. More accuracy, better wind reading or less `planNoise` each cost the balanced player 3 to 5 points and `mlrs-only` less.

## Reproduce

```sh
# Now
npm run balance -- --bot shoot-and-scoot --wind on --matches 800 --seed 21 --max-rounds 150 --by-archetype
# Before
npm run balance -- --bot shoot-and-scoot --wind on --matches 800 --seed 21 --max-rounds 150 --by-archetype \
  --ruleset no-ridge-masking --overrides '{"aiDifficulty":{"standard":{"aimGroundSpreadMeters":15,"mlrsFocus":false}}}'
```

`no-ridge-masking` alone switches off the rule and the AI's search for cover, and keeps the new Standard aim and `mlrsFocus`.

## Full tables

### Before

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / overclock / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | shoot-and-scoot+wind | 82% | 0% | 19% | 0% | 12 | 23 | 45% | 24% | 12.60 | 6.92 | 9% | 8% / 0% / 0% | 1% | 0% / 1% / 0% | 2 | 6 | 5% | 6.9 / 6.7 | 7.7 / 6.4 |
| recruit | shoot-and-scoot+wind, central_ridge_passes (277) | 82% | 0% | 18% | 0% | 12 | 22 | 45% | 24% | 12.95 | 7.09 | 7% | 7% / 0% / 0% | 0% | 0% / 0% / 0% | 2 | 6 | 4% | 6.7 / 6.6 | 8.0 / 5.9 |
| recruit | shoot-and-scoot+wind, rolling_highlands (259) | 80% | 0% | 20% | 0% | 12 | 23 | 46% | 24% | 12.69 | 7.25 | 9% | 8% / 0% / 0% | 0% | 0% / 0% / 0% | 2 | 6 | 4% | 7.3 / 6.3 | 7.5 / 6.7 |
| recruit | shoot-and-scoot+wind, twin_ridges_valley (264) | 82% | 0% | 18% | 0% | 12 | 25 | 43% | 23% | 12.17 | 6.46 | 12% | 9% / 0% / 0% | 2% | 0% / 1% / 1% | 2 | 7 | 7% | 6.7 / 7.1 | 7.4 / 6.7 |
| standard | shoot-and-scoot+wind | 41% | 0% | 60% | 0% | 18 | 32 | 28% | 25% | 6.96 | 6.86 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 10.7 / 8.9 | 8.6 / 10.5 |
| standard | shoot-and-scoot+wind, central_ridge_passes (277) | 42% | 0% | 58% | 0% | 18 | 31 | 28% | 26% | 7.09 | 6.89 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 10.5 / 8.7 | 8.8 / 9.9 |
| standard | shoot-and-scoot+wind, rolling_highlands (259) | 34% | 0% | 66% | 0% | 18 | 30 | 27% | 26% | 6.82 | 7.19 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 10.8 / 8.5 | 8.1 / 10.8 |
| standard | shoot-and-scoot+wind, twin_ridges_valley (264) | 45% | 0% | 55% | 0% | 19 | 33 | 27% | 24% | 6.96 | 6.51 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 10.7 / 9.4 | 8.6 / 11.0 |
| veteran | shoot-and-scoot+wind | 21% | 0% | 79% | 0% | 19 | 33 | 20% | 27% | 4.90 | 7.52 | 2% | 1% / 0% / 0% | 1% | 0% / 0% / 0% | 4 | 9 | 2% | 11.5 / 8.6 | 6.8 / 13.1 |
| veteran | shoot-and-scoot+wind, central_ridge_passes (277) | 23% | 0% | 77% | 0% | 19 | 34 | 21% | 27% | 5.04 | 7.31 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 10 | 1% | 12.0 / 8.5 | 7.1 / 13.2 |
| veteran | shoot-and-scoot+wind, rolling_highlands (259) | 22% | 0% | 78% | 0% | 18 | 32 | 21% | 29% | 5.19 | 8.09 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 7 | 1% | 11.1 / 7.6 | 6.7 / 12.0 |
| veteran | shoot-and-scoot+wind, twin_ridges_valley (264) | 19% | 0% | 81% | 0% | 20 | 33 | 19% | 26% | 4.50 | 7.22 | 2% | 1% / 0% / 0% | 1% | 0% / 1% / 0% | 5 | 10 | 2% | 11.4 / 9.6 | 6.5 / 14.1 |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload / overclock |
|---|--:|--:|--:|--:|---|
| recruit vs shoot-and-scoot+wind | 1 | 2 | 7 | 18 | player: 50% / 48% / 1% / 92% / 41% / 0%; AI: 59% / 50% / 9% / 57% / 43% / 9% |
| recruit vs shoot-and-scoot+wind, central_ridge_passes (277) | 1 | 2 | 8 | 18 | player: 50% / 49% / 1% / 93% / 42% / 0%; AI: 64% / 47% / 7% / 55% / 40% / 10% |
| recruit vs shoot-and-scoot+wind, rolling_highlands (259) | 1 | 2 | 7 | 17 | player: 54% / 46% / 0% / 93% / 39% / 0%; AI: 58% / 52% / 9% / 57% / 46% / 7% |
| recruit vs shoot-and-scoot+wind, twin_ridges_valley (264) | 1 | 2 | 7 | 20 | player: 47% / 50% / 3% / 91% / 43% / 0%; AI: 55% / 50% / 12% / 58% / 44% / 10% |
| standard vs shoot-and-scoot+wind | 2 | 5 | 11 | 24 | player: 54% / 45% / 1% / 96% / 40% / 0%; AI: 44% / 55% / 1% / 84% / 50% / 5% |
| standard vs shoot-and-scoot+wind, central_ridge_passes (277) | 2 | 6 | 10 | 23 | player: 55% / 45% / 0% / 96% / 40% / 0%; AI: 47% / 52% / 1% / 84% / 48% / 5% |
| standard vs shoot-and-scoot+wind, rolling_highlands (259) | 2 | 5 | 11 | 23 | player: 56% / 44% / 1% / 97% / 39% / 0%; AI: 43% / 56% / 1% / 86% / 52% / 4% |
| standard vs shoot-and-scoot+wind, twin_ridges_valley (264) | 2 | 5 | 11 | 25 | player: 53% / 47% / 1% / 96% / 42% / 0%; AI: 44% / 55% / 1% / 84% / 51% / 5% |
| veteran vs shoot-and-scoot+wind | 2 | 5 | 11 | 24 | player: 56% / 42% / 2% / 97% / 37% / 0%; AI: 34% / 65% / 2% / 95% / 60% / 1% |
| veteran vs shoot-and-scoot+wind, central_ridge_passes (277) | 2 | 5 | 11 | 26 | player: 58% / 41% / 1% / 97% / 36% / 0%; AI: 34% / 64% / 1% / 95% / 59% / 1% |
| veteran vs shoot-and-scoot+wind, rolling_highlands (259) | 2 | 5 | 10 | 24 | player: 58% / 40% / 2% / 96% / 35% / 0%; AI: 36% / 63% / 1% / 95% / 58% / 1% |
| veteran vs shoot-and-scoot+wind, twin_ridges_valley (264) | 2 | 6 | 11 | 24 | player: 53% / 45% / 2% / 96% / 41% / 0%; AI: 31% / 67% / 2% / 95% / 62% / 2% |

### Now

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: reload / overclock / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | shoot-and-scoot+wind | 80% | 0% | 20% | 0% | 14 | 26 | 41% | 22% | 11.15 | 6.30 | 8% | 7% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 4% | 8.3 / 7.3 | 9.8 / 6.6 |
| recruit | shoot-and-scoot+wind, central_ridge_passes (277) | 83% | 0% | 17% | 0% | 15 | 28 | 39% | 21% | 10.58 | 5.83 | 8% | 8% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 8 | 4% | 9.2 / 7.6 | 10.2 / 7.1 |
| recruit | shoot-and-scoot+wind, rolling_highlands (259) | 76% | 0% | 24% | 0% | 14 | 26 | 42% | 22% | 11.03 | 6.44 | 7% | 7% / 0% / 0% | 0% | 0% / 0% / 0% | 3 | 7 | 4% | 8.5 / 6.9 | 10.0 / 6.4 |
| recruit | shoot-and-scoot+wind, twin_ridges_valley (264) | 81% | 0% | 19% | 0% | 14 | 24 | 42% | 23% | 11.96 | 6.74 | 8% | 7% / 0% / 0% | 0% | 0% / 0% / 0% | 2 | 7 | 4% | 7.1 / 7.3 | 9.0 / 6.1 |
| standard | shoot-and-scoot+wind | 45% | 0% | 55% | 0% | 19 | 36 | 27% | 24% | 6.71 | 6.19 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 12.5 / 9.0 | 11.6 / 9.4 |
| standard | shoot-and-scoot+wind, central_ridge_passes (277) | 46% | 0% | 54% | 0% | 19 | 37 | 26% | 24% | 6.72 | 6.09 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 5 | 10 | 1% | 12.2 / 9.0 | 11.8 / 8.8 |
| standard | shoot-and-scoot+wind, rolling_highlands (259) | 41% | 0% | 59% | 0% | 20 | 37 | 27% | 24% | 6.54 | 6.33 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 10 | 1% | 13.7 / 8.4 | 12.0 / 9.7 |
| standard | shoot-and-scoot+wind, twin_ridges_valley (264) | 47% | 0% | 53% | 0% | 19 | 33 | 27% | 24% | 6.87 | 6.15 | 1% | 1% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 11.6 / 9.5 | 10.8 / 9.7 |
| veteran | shoot-and-scoot+wind | 18% | 0% | 82% | 0% | 18 | 32 | 20% | 28% | 4.88 | 7.80 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 9 | 1% | 11.1 / 8.6 | 8.0 / 11.7 |
| veteran | shoot-and-scoot+wind, central_ridge_passes (277) | 24% | 0% | 76% | 0% | 19 | 32 | 21% | 28% | 5.39 | 7.54 | 1% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 11.0 / 8.8 | 8.9 / 10.6 |
| veteran | shoot-and-scoot+wind, rolling_highlands (259) | 14% | 0% | 86% | 0% | 18 | 32 | 19% | 29% | 4.71 | 8.03 | 0% | 0% / 0% / 0% | 0% | 0% / 0% / 0% | 4 | 8 | 1% | 11.6 / 8.2 | 7.9 / 11.8 |
| veteran | shoot-and-scoot+wind, twin_ridges_valley (264) | 17% | 0% | 83% | 0% | 18 | 32 | 19% | 28% | 4.51 | 7.85 | 1% | 0% / 0% / 0% | 1% | 0% / 1% / 0% | 4 | 9 | 2% | 10.8 / 8.8 | 7.0 / 12.6 |

| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: fire howitzer / fire mlrs / hold fire / scoot / reload / overclock |
|---|--:|--:|--:|--:|---|
| recruit vs shoot-and-scoot+wind | 1 | 3 | 9 | 22 | player: 53% / 46% / 1% / 94% / 40% / 0%; AI: 65% / 44% / 8% / 57% / 38% / 9% |
| recruit vs shoot-and-scoot+wind, central_ridge_passes (277) | 1 | 3 | 9 | 23 | player: 54% / 45% / 1% / 94% / 39% / 0%; AI: 64% / 44% / 8% / 58% / 39% / 8% |
| recruit vs shoot-and-scoot+wind, rolling_highlands (259) | 1 | 3 | 9 | 21 | player: 55% / 45% / 1% / 94% / 38% / 0%; AI: 68% / 44% / 7% / 56% / 38% / 7% |
| recruit vs shoot-and-scoot+wind, twin_ridges_valley (264) | 1 | 2 | 9 | 19 | player: 49% / 50% / 1% / 93% / 44% / 0%; AI: 65% / 44% / 8% / 56% / 38% / 11% |
| standard vs shoot-and-scoot+wind | 2 | 5 | 12 | 28 | player: 58% / 42% / 1% / 97% / 37% / 0%; AI: 55% / 45% / 1% / 85% / 41% / 5% |
| standard vs shoot-and-scoot+wind, central_ridge_passes (277) | 2 | 5 | 12 | 28 | player: 58% / 42% / 0% / 96% / 38% / 0%; AI: 57% / 42% / 1% / 84% / 39% / 6% |
| standard vs shoot-and-scoot+wind, rolling_highlands (259) | 2 | 5 | 13 | 29 | player: 62% / 38% / 1% / 97% / 33% / 0%; AI: 55% / 45% / 1% / 85% / 41% / 5% |
| standard vs shoot-and-scoot+wind, twin_ridges_valley (264) | 2 | 5 | 12 | 26 | player: 55% / 45% / 1% / 96% / 40% / 0%; AI: 52% / 47% / 1% / 85% / 43% / 5% |
| veteran vs shoot-and-scoot+wind | 2 | 5 | 11 | 25 | player: 56% / 43% / 1% / 97% / 38% / 0%; AI: 40% / 59% / 1% / 95% / 54% / 1% |
| veteran vs shoot-and-scoot+wind, central_ridge_passes (277) | 2 | 5 | 11 | 26 | player: 55% / 44% / 1% / 97% / 39% / 0%; AI: 45% / 54% / 1% / 96% / 49% / 0% |
| veteran vs shoot-and-scoot+wind, rolling_highlands (259) | 2 | 6 | 11 | 26 | player: 58% / 41% / 1% / 98% / 36% / 0%; AI: 40% / 60% / 0% / 95% / 55% / 0% |
| veteran vs shoot-and-scoot+wind, twin_ridges_valley (264) | 2 | 5 | 10 | 22 | player: 54% / 44% / 2% / 96% / 39% / 0%; AI: 35% / 63% / 1% / 94% / 58% / 2% |

| Radar Truck | Who | Turns with an Overclock | Truck lost, share of matches | Median round lost | Turns right after an enemy Overclock | of those, held fire | Held fire on other turns |
|---|---|--:|--:|--:|--:|--:|--:|
| recruit vs shoot-and-scoot+wind | player | 0.0% | 7% | 6 | 1042 | 0.2% | 0.8% |
| recruit vs shoot-and-scoot+wind | AI | 8.7% | 30% | 8 | 0 | n/a | 7.7% |
| recruit vs shoot-and-scoot+wind, central_ridge_passes (277) | player | 0.0% | 7% | 7 | 366 | 0.3% | 0.9% |
| recruit vs shoot-and-scoot+wind, central_ridge_passes (277) | AI | 8.2% | 36% | 8 | 0 | n/a | 8.3% |
| recruit vs shoot-and-scoot+wind, rolling_highlands (259) | player | 0.0% | 8% | 5 | 279 | 0.4% | 0.6% |
| recruit vs shoot-and-scoot+wind, rolling_highlands (259) | AI | 7.3% | 30% | 7 | 0 | n/a | 7.0% |
| recruit vs shoot-and-scoot+wind, twin_ridges_valley (264) | player | 0.0% | 5% | 6 | 397 | 0.0% | 0.9% |
| recruit vs shoot-and-scoot+wind, twin_ridges_valley (264) | AI | 10.9% | 25% | 9 | 0 | n/a | 7.7% |
| standard vs shoot-and-scoot+wind | player | 0.0% | 5% | 19 | 908 | 0.2% | 0.6% |
| standard vs shoot-and-scoot+wind | AI | 5.4% | 28% | 8 | 0 | n/a | 0.9% |
| standard vs shoot-and-scoot+wind, central_ridge_passes (277) | player | 0.0% | 4% | 16 | 342 | 0.0% | 0.4% |
| standard vs shoot-and-scoot+wind, central_ridge_passes (277) | AI | 5.9% | 28% | 9 | 0 | n/a | 1.0% |
| standard vs shoot-and-scoot+wind, rolling_highlands (259) | player | 0.0% | 7% | 16 | 279 | 0.7% | 0.8% |
| standard vs shoot-and-scoot+wind, rolling_highlands (259) | AI | 4.9% | 31% | 8 | 0 | n/a | 0.7% |
| standard vs shoot-and-scoot+wind, twin_ridges_valley (264) | player | 0.0% | 4% | 22 | 287 | 0.0% | 0.6% |
| standard vs shoot-and-scoot+wind, twin_ridges_valley (264) | AI | 5.2% | 25% | 4 | 0 | n/a | 0.9% |
| veteran vs shoot-and-scoot+wind | player | 0.0% | 2% | 17 | 127 | 1.6% | 1.2% |
| veteran vs shoot-and-scoot+wind | AI | 0.8% | 14% | 3 | 0 | n/a | 0.8% |
| veteran vs shoot-and-scoot+wind, central_ridge_passes (277) | player | 0.0% | 3% | 19 | 19 | 0.0% | 0.9% |
| veteran vs shoot-and-scoot+wind, central_ridge_passes (277) | AI | 0.3% | 14% | 2 | 0 | n/a | 0.5% |
| veteran vs shoot-and-scoot+wind, rolling_highlands (259) | player | 0.0% | 3% | 16 | 17 | 0.0% | 1.1% |
| veteran vs shoot-and-scoot+wind, rolling_highlands (259) | AI | 0.3% | 15% | 2 | 0 | n/a | 0.5% |
| veteran vs shoot-and-scoot+wind, twin_ridges_valley (264) | player | 0.0% | 2% | 18 | 91 | 2.2% | 1.7% |
| veteran vs shoot-and-scoot+wind, twin_ridges_valley (264) | AI | 1.7% | 14% | 3 | 0 | n/a | 1.3% |

