# Stronger Chaff (December 2026)

Issue: #136 (roadmap #58). Measured on 2026-12-25 on the branch for this ticket. "Before" is the game after [three Command Pips and the two-shell Howitzer](./gun-balance-2026-12.md) (#135), with the Chaff of [#107](./chaff-2026-12.md). The rule is in [ADR-0007](../adr/0007-physical-counter-battery-radar.md).

## The short version

- **The rule**: a Chaff round still costs one Command Pip, but no longer uses up the Howitzer's Fire Action, and a cloud widens Origin Zones ×2 instead of ×1.5.
- **Firing both rounds early used to cost 12 points and now costs 1**, which is inside the noise (2,000 fresh matches).
- **It takes both changes.** The free shot does most of the work. Alone it still leaves a cost of 6 points, and ×2 alone leaves 10.
- **Chaff is now free to use, not a way to win more.** No Chaff bot does measurably better than the player who never fires it. Hiding is worth little to a Battery that Scoots every turn, however wide the zone: even ×6 bought nothing.
- **Every gate band is unchanged.** Two Chaff bots now play 600 matches in the gate instead of 200: see [The gate](#the-gate).

## Each option, alone and together

Standard, wind corrected, seeds 600001 up, 2,000 matches a cell. A difference between two cells is good to about ±3 points. The bots are the same in every row, and so is their follow-up: after a Chaff round the Howitzer fires and Scoots if it still may.

| Chaff | No Chaff (`shoot-and-scoot`) | Both rounds early (`chaff-opener`) | On Howitzer turns (`chaff-spare-pip`) |
|---|--:|--:|--:|
| Before | 43.2% | 31.3% (−12) | 25.9% (−17) |
| ×2 only | 43.1% | 33.1% (−10) | 23.4% (−20) |
| Keeps the shot only | 43.9% | 38.3% (−6) | 41.3% (−3) |
| **Both (ships)** | 41.5% | **40.4% (−1)** | **41.8% (0)** |

- "Before" and "×2 only" run with the Fair AI's old `chaffWorth` of 0.7, the other two with the new 0.2.
- `chaff-opener` fires as soon as no cloud hangs over a gun, whatever it knows. `chaff-spare-pip` is new. It waits for a turn on which the Howitzer is the right gun, because that turn has a Pip over.
- In the #135 report the opener lost 5 points. That was on other seeds and with a bot that Scooted after its Chaff and fired nothing. On 2,000 tuning seeds (210001 up) that same bot lost 8.
- A second fresh set (700001 up, 2,400 matches each) reads 40.9% without Chaff and 41.6% for `chaff-spare-pip`.

The bots that look for cover, on the shipped rule and the same 2,000 seeds: `cover-seeker` 46.2% and `chaff-screener` 44.8%. The second fires Chaff in few matches, so it still says little about Chaff.

## Why Chaff does not win matches

Prototypes on tuning seeds (210001 up, 800 to 1,000 matches a cell, so ±4 to 5 points), all with the Howitzer keeping its shot:

| Also changed | No Chaff | On Howitzer turns |
|---|--:|--:|
| Zones ×3, with the shared cap raised to 3 | 42.9% | 42.4% |
| Zones ×6, with the shared cap raised to 6 | 42.6% | 44.1% |
| A burst also deletes the zones the enemy already holds on the guns under it | not measured | 40.4% |

One more turn of cloud, bots that keep their Scoots inside it and a round that gives off no Origin Zone of its own did nothing either. A Battery that fires and Scoots is no longer where its zone says, so the size of that zone matters little. What a round costs is what decided its worth, so the price is what changed.

A Chaff round that costs no Pip at all was left out: then there is never a reason to hold one back.

If Chaff should win matches, it needs an effect that is not about hiding. That is a design question for the owner, not a constant.

## The Fair AI

`chaffWorth` is what a cloud over an exposed MLRS is worth in a turn plan. The player's win rate, 1,000 matches a cell, seeds 210001 up (lower means a stronger AI):

| `chaffWorth` | Standard | Chaff rounds a match | Veteran | Chaff rounds a match |
|---|--:|--:|--:|--:|
| 0 | 41.0% | 0 | 19.5% | 0 |
| **0.2 (ships)** | 41.3% | 0.5 | 19.6% | 0.6 |
| 0.4 | 43.5% | 1.2 | 20.2% | 0.8 |
| 0.7 (before) | 44.8% | 1.5 | 24.8% | 1.4 |

At 0.7 the AI now picks Chaff with a Howitzer shot over its Salvo, which costs it 4 to 5 points. At 0.2 it fires Chaff on a Pip it has over and loses nothing. Recruit still fires none.

## Chaff against Acoustic Fallback

Both trucks gone (`both-trucks-dead`), Standard, seeds 21..820, 800 matches a cell:

| | Win rate | Median rounds | p90 rounds | Median quiet run | p90 quiet run |
|---|--:|--:|--:|--:|--:|
| Before | 27% | 20 | 36 | 5 | 12 |
| Now | 33% | 21 | 37 | 5 | 12 |
| Before, player is `chaff-opener` | 24% | 19 | 35 | 5 | 11 |
| Now, player is `chaff-opener` | 32% | 19 | 37 | 5 | 11 |

The tail does not grow by more than the noise. The AI does fire Chaff here now (0.4 rounds a match, hardly any before), where the shared cap leaves it little to gain. That may be part of why the player wins more.

## The gate

The first full run, on seeds 21 up, passed 37 of 38 targets. The other one was the new `chaff-spare-pip`: 47.0% on 200 matches, 0.9 points over its limit of 46.1% (the scooting profile's 39.1% plus 7).

More matches say that was luck. The same bot wins 42.8% on the first 600 gate seeds, 39.3% on the next 800 after the first 200, and 41.7% on 4,400 fresh ones, where the scooting profile wins 41.2%. So the gate now plays `chaff-spare-pip` and `chaff-opener` 600 times each, as it already did for the two other bots that play level with the scooting profile. The seeds start where they did and the limit of 7 points is unchanged. **This count was changed after seeing the failure**, so it is the owner's to accept with the PR.

Worth watching:

- The opening side wins 55.5% of Veteran mirrors on the gate seeds: inside the 42 to 58% band, just outside the 45 to 55% goal. It was 51.5% after #135.
- The scooting profile reads 39.1% on Standard on the gate seeds and about 41% on fresh ones (42% before).

## Reproduce

```sh
# Now
npm run balance -- --bot shoot-and-scoot,chaff-opener,chaff-spare-pip --wind on --difficulty standard --matches 2000 --seed 600001 --max-rounds 150
# Before
npm run balance -- --bot shoot-and-scoot,chaff-opener,chaff-spare-pip --wind on --difficulty standard --matches 2000 --seed 600001 --max-rounds 150 --ruleset before-stronger-chaff
# One option alone
npm run balance -- --bot shoot-and-scoot,chaff-opener,chaff-spare-pip --wind on --difficulty standard --matches 2000 --seed 600001 --max-rounds 150 --overrides '{"chaff":{"originZoneMultiplier":1.5}}'
```
