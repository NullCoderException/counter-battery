# MLRS and Howitzer (December 2026)

Issue: #135 (roadmap #58). Measured on 2026-12-25 on the branch for this ticket. "Before" is the game as it stood after [Chaff](./chaff-2026-12.md) (#107). The rule and its reasons are in [ADR-0006](../adr/0006-battery-command-pips.md).

## The short version

- **The rule**: three Command Pips a turn, an MLRS Salvo costs two, and everything else costs one. A Howitzer Fire Action is now two shells, 0.6 s apart. Hit points go up by about 20%.
- **The MLRS lead is down from 7 points to 2**, on the same 2,000 seeds that nobody tuned on. It is not gone: on other seeds it reads 2 to 5.
- **Picking the gun that suits the target now pays against using only the Howitzer** (4 points), and costs little against using only the MLRS.
- **An Overclock is worth its Pip for the first time**: the careful user of it wins 4 points more than the bot that never does. Before, it was 1 point more on these seeds and 5 less in #107.
- **Chaff is still weak.** Firing both rounds early costs 5 points. #136 is for that.
- **All 37 gate targets pass**, with every band unchanged. Matches on Standard are a little shorter (median 17 rounds, was 20) and quiet runs shorter too (4 rounds, was 5).
- **Recruit is harder than it was**: the scooting player wins 66%, was 80%. It stays above its 60% limit.
- **Veteran leans on its MLRS**: two thirds of its turns fire a Salvo.

## The levers, alone and together

Standard, wind corrected, seeds 300001 up. The gun columns are 2,000 matches each (a difference between two is good to about ±3 points), Overclock and Chaff 1,000 (±4). These are prototypes: the old hit points, and the Fair AI not retuned for any of them.

| Rule set | Suited gun | `howitzer-only` | `mlrs-only` | MLRS lead | Overclock with care | Two early Chaff rounds | Median rounds |
|---|--:|--:|--:|--:|--:|--:|--:|
| Before | 43.0% | 40.1% | 50.0% | **+7.0** | +1 | −6 | 20 |
| Manual Reload brings a 21 m Scoot instead of 28 m | 42.6% | 38.0% | 47.2% | +4.6 | −1 | −8 | 18 |
| Two-shell Howitzer | 48.7% | 42.8% | 48.4% | −0.3 | −2 | −9 | 16 |
| Both of those | 45.1% | 39.6% | 44.9% | −0.2 | 0 | −5 | 13 |
| Free second Howitzer shot, aimed on its own | 45.6% | 40.7% | 45.0% | −0.6 | −5 | −11 | 14 |
| Three Pips, Salvo costs 2, one shell | 40.8% | 40.1% | 45.8% | +5.0 | +1 | −6 | 21 |
| Three Pips, Salvo costs 2, two aimed shells for 1 each | 40.9% | 37.6% | 40.9% | 0.0 | −3 | −9 | 11 |
| **Three Pips, Salvo costs 2, two-shell Howitzer** | 43.0% | 38.9% | 44.4% | **+1.4** | **+6** | −9 | 15 |

Overclock and Chaff are points won or lost against the suited-gun bot, which uses neither.

- **The second shell is what closes the gap.** The price alone (one shell, three Pips) leaves 5 points.
- **Limiting the reload Scoot**, the recommendation from #107, gains 2 to 3 points at most. At 17 m the lead was still 5 (400 matches), and with no Scoot at all the player won only 28%. It stays as it was.
- **Four Pips** gave matches of 7 to 11 rounds.
- **The three-Pip version was picked** because it closes most of the gap, makes the Overclock worth buying and gives a turn more ways to be spent.

### The alternative: two Pips

The two-shell Howitzer on the old two Pips, with one price for everything, is simpler and closes the gap at least as well. With the new hit points it reads 47.7% suited, 40.7% `howitzer-only` and 48.3% `mlrs-only`, a lead of 0.6 (1,000 matches each, so ±4), and a median of 18 rounds. It costs the gain for the Overclock, and Standard would need a retune, because 47.7% is over its 45% limit. It is the ruleset `two-pips-two-shells`.

## The version that ships

Hit points went up because the prototype's median of 15 rounds sat on the edge of the 15 to 25 target. 15 to 20% more adds one to three rounds and leaves the gun gap alone.

| Seeds | Matches a cell | Suited gun | `howitzer-only` | `mlrs-only` | MLRS lead |
|---|--:|--:|--:|--:|--:|
| 300001 up, before | 2,000 | 43.0% | 40.1% | 50.0% | **7.0** |
| **300001 up, now** | 2,000 | 42.5% | 38.2% | 44.8% | **2.3** |
| 201001 up, now (tuning seeds) | 2,000 | 42.6% | | 45.4% | 2.8 |
| 21 up, now (gate seeds) | 800 / 600 / 600 | 42.3% | 39.8% | 47.2% | 4.9 (limit 7) |

The last points have no cheap fix. 8% less rocket damage read 1.8 and 78 HP for the MLRS read 4.0 on the tuning seeds, against 2.8 without: both inside the noise, so neither was adopted.

Overclock and Chaff on the shipped version, seeds 300001 up, 1,000 matches each, against 42.5% for `shoot-and-scoot`:

| Bot | Win rate | Difference |
|---|--:|--:|
| `radar-operator` (Overclocks with care) | 46.3% | +4 |
| `cover-seeker` (looks for ridges, no Chaff) | 45.6% | +3 |
| `chaff-screener` (ridges, and Chaff with care) | 46.5% | +4 |
| `chaff-opener` (fires both rounds at once) | 37.6% | −5 |

## Before and after, by difficulty and map

`shoot-and-scoot`, wind corrected, seeds 21..820, 150-round cap. Win rates are good to ±3.5 points for all maps together and ±6 for one map. The bots now spend a Pip that is left over (after a Howitzer turn, on a Manual Reload), so part of the change is theirs.

| Difficulty | Map | Matches | Win rate | Median rounds | p90 rounds | Median quiet run | p90 quiet run | No-fire turns | Player contact per shot | AI contact per shot |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| Recruit | **All** | 800 | 80% → 66% | 14 → 13 | 26 → 23 | 3 → 2 | 7 → 6 | 4% → 2% | 41% → 39% | 22% → 24% |
| Recruit | Central Ridge & Passes | 277 | 83% → 68% | 15 → 13 | 28 → 23 | 3 → 2 | 8 → 5 | 4% → 3% | 39% → 41% | 21% → 25% |
| Recruit | Rolling Highlands | 259 | 76% → 59% | 14 → 13 | 26 → 23 | 3 → 3 | 7 → 6 | 4% → 2% | 42% → 39% | 22% → 25% |
| Recruit | Twin Ridges & Valley | 264 | 81% → 71% | 14 → 13 | 24 → 24 | 2 → 3 | 7 → 6 | 4% → 3% | 42% → 38% | 23% → 24% |
| Standard | **All** | 800 | 43% → 42% | 20 → 17 | 37 → 31 | 5 → 4 | 10 → 8 | 2% → 2% | 26% → 26% | 24% → 27% |
| Standard | Central Ridge & Passes | 277 | 44% → 43% | 21 → 17 | 38 → 30 | 5 → 4 | 9 → 8 | 2% → 1% | 25% → 25% | 24% → 27% |
| Standard | Rolling Highlands | 259 | 38% → 39% | 20 → 18 | 40 → 32 | 5 → 4 | 10 → 8 | 2% → 2% | 24% → 26% | 24% → 28% |
| Standard | Twin Ridges & Valley | 264 | 47% → 45% | 20 → 18 | 33 → 32 | 5 → 4 | 9 → 9 | 2% → 3% | 27% → 26% | 25% → 25% |
| Veteran | **All** | 800 | 20% → 21% | 19 → 17 | 34 → 29 | 4 → 4 | 9 → 8 | 2% → 1% | 20% → 21% | 28% → 31% |
| Veteran | Central Ridge & Passes | 277 | 25% → 26% | 19 → 17 | 35 → 29 | 4 → 4 | 9 → 8 | 2% → 1% | 21% → 23% | 28% → 30% |
| Veteran | Rolling Highlands | 259 | 17% → 21% | 19 → 17 | 35 → 28 | 5 → 4 | 9 → 8 | 2% → 1% | 20% → 21% | 28% → 31% |
| Veteran | Twin Ridges & Valley | 264 | 17% → 16% | 19 → 18 | 34 → 29 | 4 → 4 | 9 → 8 | 2% → 2% | 20% → 20% | 28% → 30% |

Recruit has no new knobs. It fires more in a turn now that it has three Pips, which is where its extra strength comes from.

## AI against AI

Seeds 21..220, sides swapped, 150-round cap. Good to ±5 points (400 matches) or ±3.5 (800).

| A vs B | Matches | A wins | North wins | Opening side wins | Median rounds | p90 rounds | Median quiet run | p90 quiet run | No-fire turns |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit vs recruit | 400 | n/a | 52.3% → 47.5% | 53.8% → 52.0% | 13 → 12 | 26 → 22 | 2 → 2 | 7 → 5 | 6% → 4% |
| standard vs standard | 400 | n/a | 45.0% → 46.8% | 51.5% → 51.7% | 22 → 19 | 39 → 31 | 5 → 4 | 10 → 8 | 3% → 3% |
| veteran vs veteran | 400 | n/a | 51.0% → 49.5% | 49.0% → 51.5% | 16 → 17 | 27 → 28 | 3 → 3 | 7 → 7 | 2% → 1% |
| standard vs recruit | 800 | 89.5% → 78.4% | 50.2% → 50.1% | 50.0% → 53.6% | 12 → 12 | 23 → 22 | 2 → 2 | 6 → 6 | 2% → 2% |
| veteran vs standard | 800 | 71.1% → 66.3% | 50.4% → 48.5% | 51.1% → 51.2% | 17 → 17 | 31 → 29 | 4 → 4 | 8 → 8 | 3% → 2% |

## How a turn is spent

The most common turns of each side, `shoot-and-scoot` against the Fair AI, seeds 21..820. `Reload + Fire` is the empty MLRS: one Pip, then the Salvo for two, with the free Scoot.

| Who | Turns |
|---|---|
| `shoot-and-scoot` against Standard | Fire + Scoot 55%, Reload + Fire 35%, Fire + Scoot + Reload 7% |
| Recruit | Fire + Fire 20%, Fire + Scoot 18%, Fire + Scoot + Reload 10%, Fire + Scoot + Overclock 10%, Fire + Overclock + Scoot 9% |
| Standard | Fire + Scoot 34%, Reload + Fire 29%, Fire + Scoot + Reload 14%, Overclock with a Fire and a Scoot 18% |
| Veteran | Reload + Fire 63%, Fire + Scoot 15%, Overclock with a Fire and a Scoot 15% |

Veteran's turns are the least varied. Its extra worth on a Salvo is what holds its difficulty, and dropping it let the player win 33%.

## The constants and presets

| Constant | Was | Now |
|---|--:|--:|
| `BATTERY_COMMAND_CONFIG.pipsPerTurn` | 2 | 3 |
| `UNIT_PROFILES.mlrs.firePipCost` (new) | 1 | 2 |
| `UNIT_PROFILES.howitzer.firePipCost` (new) | 1 | 1 |
| Howitzer `salvoCount` | 1 | 2 |
| Howitzer `salvoIntervalSec` | n/a | 0.6 s |
| Howitzer `dispersion` | none | 0.8° / 0.5° / 1% |
| Max HP, Howitzer / MLRS / Radar Truck | 100 / 70 / 45 | 120 / 85 / 55 |

A Chaff round stays a single, undispersed round for one Pip.

| Knob | Recruit | Standard | Veteran |
|---|---|---|---|
| `salvoWorth` (new): what a Salvo is worth in a turn plan against a Howitzer shot | 1 | 1.3 | 1.6 |
| `overclockWorth` | same | same | 0.3 (was 0.42) |

- **`salvoWorth`**: at 1 the AI spends its Pips on the cheaper gun and leaves the MLRS standing. The Standard player win rate falls from 43% at 1 to 39% at 1.35 (2,000 matches each).
- **Veteran's `overclockWorth`**: with a third Pip it Overclocked too often. At 0.3 the player wins 21.1% on 2,000 fresh seeds (300001 up). At 0.42 it was 23.7 to 26%, too near the 25% limit.
- Dropping Veteran's `mlrsFocus` made it stronger still (18.5%), but the opening side then won 62% of its mirrors.

## Reproduce

```sh
# Now
npm run balance -- --bot shoot-and-scoot --wind on --matches 800 --seed 21 --max-rounds 150 --by-archetype
# The rules before, with today's bots
npm run balance -- --bot shoot-and-scoot,howitzer-only,mlrs-only --wind on --difficulty standard --matches 2000 --seed 300001 --max-rounds 150 --ruleset before-gun-balance
# The two-Pip alternative
npm run balance -- --bot shoot-and-scoot,howitzer-only,mlrs-only --wind on --difficulty standard --matches 1000 --seed 300001 --max-rounds 150 --ruleset two-pips-two-shells
```
