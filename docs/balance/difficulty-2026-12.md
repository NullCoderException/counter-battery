# Difficulty separation for scooting play (December 2026)

Issue: #75 (roadmap #58). Measured with `npm run balance` on 2026-12-19, on top of the `candidate-a` constants from [baseline-2026-12.md](./baseline-2026-12.md).

**Status: proposed in the PR for #75, waiting for the owner's sign-off.** The preset values below are the new defaults in `src/contracts/sim.ts` on that branch. The old values stay available as `--ruleset pre-difficulty-2026-12`, and the new ones are spelled out as `difficulty-a` (a no-op on top of the defaults).

## Result

Win rate of the `always-scoot+wind` profile:

| Difficulty | Target (20 seeds) | Before, seeds 1..20 | After, seeds 1..20 | Before, seeds 21..820 | After, seeds 21..820 |
|---|---|--:|--:|--:|--:|
| Recruit | 60% or more | 45% | **70%** | 60% | 70% |
| Standard | 35 to 45% | 35% | **35%** (unchanged) | 35% | 35% (unchanged) |
| Veteran | 25% or less | 40% | **10%** | 40% | 18% |

Median match length on Standard for that profile stays at 20 rounds (target 15 to 25), because Standard did not change.

All three targets are met on the ticket's 20 seeds. The 800-seed columns are the better estimate of what a player will see: 20 matches per cell moves by about ±10 percentage points from seed luck alone, so the 10% for Veteran is a lucky draw around a true rate near 18%, and the "before" Recruit figure of 45% was an unlucky draw around 60%.

## What changed

| Preset | Knob | Before | After |
|---|---|--:|--:|
| Recruit | `windCompensationFactor` | 0.6 | 0.4 |
| Recruit | `aimGroundSpreadMeters` | 14 | 26 |
| Recruit | `mlrsPostFireScootProbability` | 0.5 | 0.3 |
| Standard | (nothing) | | |
| Veteran | `scootPrediction` (new) | off | on |
| Veteran | `scootPredictionFarBias` (new) | n/a | 0.5 |
| Veteran | `howitzerFocus` (new) | off | on |

The Match-Start difficulty cards were updated to match (Recruit "~40% wind solve · ±26 m spread · Loose Scoot discipline", Veteran "Predicts your Scoot · Hunts your Howitzer first").

### Recruit

Recruit now misses follow-up shots more often and leaves its MLRS in place more often after firing, so the player finds it more easily. The wider aim spread is the main lever: shots into a 36 m Origin Zone are not hurt by 26 m of spread, but shots at a known Impact Contact are. That also makes Recruit more forgiving of a player who does not scoot at all (`never-scoot+wind` wins 37% of 400 matches, up from 10%).

### Veteran: scoot prediction

The existing knobs could not separate Veteran from Standard. Over 200 seeds, each single-knob change to Veteran moved the win rate by 10 points at most, and two of its existing behaviours work against it (see [Findings](#findings)). The issue lists "how the AI predicts where a scooted unit went" as in scope, so Veteran gets one new behaviour with three knobs.

**Scoot prediction.** Until now every preset aimed inside the Origin Zone, which is where the Unit fired from, not where it is. Against a player who scoots, the Unit has left: shots at an MLRS zone landed 26 m from the Unit on average and hit 14 to 19% of the time. With `scootPrediction` on, the AI draws 160 guesses for each Fresh or Aging zone: a firing point anywhere in the zone, then a Scoot in any direction between the lock-reset ring and the Movement Budget. It drops guesses that land off the map, on untraversable slopes, on a wreck, or inside the blast of one of its own clean misses made since that zone appeared. It then aims where one shot covers most of what is left, and shoots at the zone where that share is highest.

It assumes the Unit scooted when the zone is at lock level 1 after round 2 (the Unit must have cleared its ring to get there), and assumes it probably stayed when the lock level is 2 or 3.

**`scootPredictionFarBias`** sets how far the AI expects a Scoot to go: 0 is anywhere from the ring to the full budget, 1 is always the full budget. Veteran uses 0.5.

**`howitzerFocus`** makes the AI shoot at the Howitzer's zone ahead of the MLRS's. The Howitzer has no Reload Cooldown, so a battery that loses it fires only every other turn.

**This is fair in the ADR-0001 and ADR-0002 sense.** The inputs are one current Origin Zone from `FactionView('ai')`, rules every player knows (zone contains the firing point, ring and budget sizes), visible terrain and wrecks, and the AI's own misses. It reads no hidden position, and it does not store or intersect superseded Origin Zones. Each clean miss in the AI's memory now also carries the round and the radius that shot cleared, which is still only the AI's own shot history. The existing non-interference test (identical AI view, different hidden player positions, identical AI decisions) passes on all three presets with prediction on.

## How to reproduce

```sh
# The 20-seed tables below (about 25 s each)
npm run balance -- --matches 20 --max-rounds 150 --wind both --ruleset pre-difficulty-2026-12
npm run balance -- --matches 20 --max-rounds 150 --wind both

# The 800-seed check of the target profile (several minutes per difficulty)
npm run balance -- --matches 800 --seed 21 --max-rounds 150 --scoot always
npm run balance -- --matches 800 --seed 21 --max-rounds 150 --scoot always --ruleset pre-difficulty-2026-12

# Any other AI candidate, without editing the contracts
npm run balance -- --difficulty veteran --scoot always \
  --overrides '{"aiDifficulty":{"veteran":{"scootPredictionFarBias":1,"howitzerFocus":false}}}'
```

`--overrides` and named rulesets now accept every Fair AI knob of a preset, including the on/off ones and `"maxRememberedEmptyProbes": null`.

## Before: `pre-difficulty-2026-12`, seeds 1..20, 150-round cap

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 5% | 0% | 95% | 0% | 8 | 11 | 34% | 68% | 8.64 | 19.28 | 0% | 0% | 0% | 0% / 0% / 0% |
| recruit | never-scoot+wind | 10% | 0% | 90% | 0% | 10 | 13 | 38% | 65% | 9.96 | 16.30 | 8% | 8% | 0% | 0% / 0% / 0% |
| recruit | always-scoot | 45% | 0% | 55% | 0% | 23 | 55 | 18% | 21% | 4.65 | 4.47 | 17% | 17% | 0% | 0% / 0% / 0% |
| recruit | always-scoot+wind | 45% | 0% | 55% | 0% | 23 | 38 | 25% | 27% | 5.89 | 4.76 | 23% | 22% | 0% | 0% / 0% / 0% |
| recruit | half-scoot | 5% | 0% | 95% | 0% | 12 | 20 | 31% | 51% | 7.67 | 11.98 | 2% | 2% | 0% | 0% / 0% / 0% |
| recruit | half-scoot+wind | 35% | 0% | 65% | 0% | 13 | 19 | 36% | 44% | 8.87 | 10.92 | 10% | 10% | 0% | 0% / 0% / 0% |
| standard | never-scoot | 10% | 0% | 90% | 0% | 7 | 9 | 26% | 91% | 7.03 | 24.97 | 3% | 3% | 0% | 0% / 0% / 0% |
| standard | never-scoot+wind | 5% | 0% | 95% | 0% | 6 | 9 | 28% | 86% | 8.13 | 25.10 | 0% | 0% | 0% | 0% / 0% / 0% |
| standard | always-scoot | 40% | 0% | 60% | 0% | 23 | 46 | 19% | 28% | 4.70 | 5.57 | 14% | 14% | 0% | 0% / 0% / 0% |
| standard | always-scoot+wind | 35% | 0% | 65% | 0% | 20 | 37 | 20% | 32% | 4.58 | 6.06 | 18% | 18% | 0% | 0% / 0% / 0% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 10 | 15 | 22% | 59% | 5.68 | 17.17 | 6% | 6% | 0% | 0% / 0% / 0% |
| standard | half-scoot+wind | 5% | 0% | 95% | 0% | 9 | 16 | 25% | 56% | 5.59 | 14.93 | 6% | 6% | 0% | 0% / 0% / 0% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 5 | 7 | 18% | 93% | 5.19 | 30.91 | 2% | 2% | 0% | 0% / 0% / 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 7 | 20% | 89% | 4.04 | 29.82 | 0% | 0% | 0% | 0% / 0% / 0% |
| veteran | always-scoot | 45% | 0% | 55% | 0% | 23 | 33 | 21% | 29% | 4.57 | 6.51 | 7% | 7% | 0% | 0% / 0% / 0% |
| veteran | always-scoot+wind | 40% | 0% | 60% | 0% | 27 | 48 | 18% | 25% | 4.32 | 4.44 | 21% | 21% | 1% | 0% / 0% / 1% |
| veteran | half-scoot | 10% | 0% | 90% | 0% | 10 | 15 | 21% | 58% | 5.53 | 15.71 | 8% | 8% | 0% | 0% / 0% / 0% |
| veteran | half-scoot+wind | 15% | 0% | 85% | 0% | 10 | 23 | 26% | 50% | 5.95 | 12.95 | 16% | 16% | 0% | 0% / 0% / 0% |

These rows are identical to the tables in [baseline-2026-12.md](./baseline-2026-12.md#held-fire-reasons-issue-74), which confirms that the new code changes nothing while `scootPrediction` is off.

## After: new defaults, seeds 1..20, 150-round cap

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 20% | 0% | 80% | 0% | 17 | 23 | 31% | 41% | 6.85 | 9.91 | 4% | 4% | 0% | 0% / 0% / 0% |
| recruit | never-scoot+wind | 25% | 0% | 75% | 0% | 16 | 22 | 35% | 42% | 7.75 | 9.11 | 7% | 7% | 0% | 0% / 0% / 0% |
| recruit | always-scoot | 35% | 0% | 65% | 0% | 19 | 37 | 19% | 25% | 5.29 | 6.39 | 13% | 13% | 1% | 0% / 0% / 1% |
| recruit | always-scoot+wind | 70% | 0% | 30% | 0% | 19 | 35 | 30% | 21% | 7.12 | 4.63 | 24% | 23% | 1% | 0% / 0% / 1% |
| recruit | half-scoot | 55% | 0% | 45% | 0% | 18 | 27 | 27% | 28% | 7.01 | 6.80 | 4% | 4% | 0% | 0% / 0% / 0% |
| recruit | half-scoot+wind | 35% | 0% | 65% | 0% | 16 | 22 | 34% | 33% | 8.51 | 8.99 | 8% | 8% | 0% | 0% / 0% / 0% |
| standard | never-scoot | 10% | 0% | 90% | 0% | 7 | 9 | 26% | 91% | 7.03 | 24.97 | 3% | 3% | 0% | 0% / 0% / 0% |
| standard | never-scoot+wind | 5% | 0% | 95% | 0% | 6 | 9 | 28% | 86% | 8.13 | 25.10 | 0% | 0% | 0% | 0% / 0% / 0% |
| standard | always-scoot | 40% | 0% | 60% | 0% | 23 | 46 | 19% | 28% | 4.70 | 5.57 | 14% | 14% | 0% | 0% / 0% / 0% |
| standard | always-scoot+wind | 35% | 0% | 65% | 0% | 20 | 37 | 20% | 32% | 4.58 | 6.06 | 18% | 18% | 0% | 0% / 0% / 0% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 10 | 15 | 22% | 59% | 5.68 | 17.17 | 6% | 6% | 0% | 0% / 0% / 0% |
| standard | half-scoot+wind | 5% | 0% | 95% | 0% | 9 | 16 | 25% | 56% | 5.59 | 14.93 | 6% | 6% | 0% | 0% / 0% / 0% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 6 | 8 | 30% | 88% | 7.68 | 28.57 | 3% | 3% | 0% | 0% / 0% / 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 8 | 17% | 83% | 4.56 | 26.36 | 6% | 6% | 0% | 0% / 0% / 0% |
| veteran | always-scoot | 10% | 0% | 90% | 0% | 15 | 27 | 21% | 38% | 4.19 | 9.63 | 8% | 6% | 2% | 0% / 0% / 2% |
| veteran | always-scoot+wind | 10% | 0% | 90% | 0% | 18 | 26 | 19% | 38% | 3.89 | 8.24 | 11% | 10% | 1% | 0% / 0% / 1% |
| veteran | half-scoot | 10% | 0% | 90% | 0% | 10 | 17 | 26% | 52% | 5.88 | 14.44 | 6% | 6% | 0% | 0% / 0% / 0% |
| veteran | half-scoot+wind | 5% | 0% | 95% | 0% | 13 | 21 | 28% | 54% | 6.51 | 11.42 | 16% | 16% | 0% | 0% / 0% / 0% |

The Standard rows are identical to the "before" table.

Two cells look odd and are seed luck. Recruit `always-scoot` (no wind correction) falls from 45% to 35% here, but over seeds 21..420 it rises from 47% to 59%. Recruit `half-scoot` and `half-scoot+wind` swap places (55% and 35%); over 400 seeds `half-scoot+wind` is 56%.

## Larger sample: seeds 21..420, 150-round cap, wind-correcting profiles

Before:

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot+wind | 10% | 0% | 91% | 0% | 9 | 13 | 39% | 70% | 10.48 | 17.92 | 6% | 6% | 0% | 0% / 0% / 0% |
| recruit | always-scoot+wind | 58% | 0% | 42% | 0% | 19 | 36 | 29% | 26% | 6.89 | 5.79 | 12% | 12% | 0% | 0% / 0% / 0% |
| recruit | half-scoot+wind | 30% | 0% | 70% | 0% | 13 | 23 | 33% | 44% | 8.52 | 10.76 | 10% | 10% | 0% | 0% / 0% / 0% |
| standard | never-scoot+wind | 1% | 0% | 100% | 0% | 6 | 9 | 29% | 85% | 7.00 | 26.33 | 2% | 2% | 0% | 0% / 0% / 0% |
| standard | always-scoot+wind | 41% | 0% | 59% | 0% | 24 | 44 | 22% | 28% | 4.87 | 5.43 | 20% | 20% | 0% | 0% / 0% / 0% |
| standard | half-scoot+wind | 4% | 0% | 96% | 0% | 10 | 19 | 26% | 55% | 6.33 | 14.52 | 8% | 8% | 0% | 0% / 0% / 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 8 | 27% | 89% | 6.42 | 28.71 | 2% | 2% | 0% | 0% / 0% / 0% |
| veteran | always-scoot+wind | 42% | 0% | 58% | 0% | 23 | 43 | 23% | 28% | 4.88 | 5.38 | 18% | 17% | 1% | 0% / 0% / 1% |
| veteran | half-scoot+wind | 5% | 0% | 95% | 0% | 10 | 17 | 26% | 55% | 6.06 | 15.37 | 6% | 6% | 0% | 0% / 0% / 0% |

After:

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot+wind | 37% | 0% | 63% | 0% | 14 | 23 | 35% | 44% | 8.99 | 9.76 | 11% | 11% | 0% | 0% / 0% / 0% |
| recruit | always-scoot+wind | 71% | 0% | 30% | 0% | 19 | 33 | 30% | 23% | 7.65 | 5.41 | 11% | 11% | 0% | 0% / 0% / 0% |
| recruit | half-scoot+wind | 56% | 0% | 44% | 0% | 16 | 29 | 32% | 32% | 8.35 | 7.27 | 11% | 11% | 0% | 0% / 0% / 0% |
| standard | never-scoot+wind | 1% | 0% | 100% | 0% | 6 | 9 | 29% | 85% | 7.00 | 26.33 | 2% | 2% | 0% | 0% / 0% / 0% |
| standard | always-scoot+wind | 41% | 0% | 59% | 0% | 24 | 44 | 22% | 28% | 4.87 | 5.43 | 20% | 20% | 0% | 0% / 0% / 0% |
| standard | half-scoot+wind | 4% | 0% | 96% | 0% | 10 | 19 | 26% | 55% | 6.33 | 14.52 | 8% | 8% | 0% | 0% / 0% / 0% |
| veteran | never-scoot+wind | 1% | 0% | 99% | 0% | 6 | 8 | 28% | 85% | 7.20 | 27.25 | 4% | 4% | 0% | 0% / 0% / 0% |
| veteran | always-scoot+wind | 19% | 0% | 81% | 0% | 18 | 31 | 23% | 34% | 4.97 | 8.04 | 13% | 12% | 1% | 0% / 0% / 1% |
| veteran | half-scoot+wind | 5% | 0% | 95% | 0% | 11 | 19 | 26% | 53% | 5.95 | 14.01 | 8% | 8% | 0% | 0% / 0% / 0% |

Standard `always-scoot+wind` reads 41% on these 400 seeds and 30% on seeds 421..820, for 35% over all 800. That spread is wider than chance alone would usually give, so treat the Standard figure as "about 35%, give or take 5".

## Candidates considered

Win rate of `always-scoot+wind`. "800" means seeds 21..820, "400" means seeds 21..420.

| Preset | Candidate | 20 seeds | Larger sample | Cost |
|---|---|--:|--:|---|
| Recruit | unchanged | 45% | 60% (800) | Misses the target on the ticket's seeds. |
| Recruit | aim spread 26 m only | not run | 67% (800) | |
| Recruit | **wind 0.4, spread 26 m, MLRS scoot 0.3 (picked)** | **70%** | **70% (800)** | A player who never scoots now wins 37% instead of 10%. |
| Recruit | wind 0.4, spread 32 m, MLRS scoot 0.3 | 85% | 75% (800) | Recruit rarely lands a follow-up shot. |
| Standard | **unchanged (picked)** | **35%** | **35% (800)** | Sits at the low edge of the 35 to 45% band. |
| Standard | MLRS scoot 1.0 to 0.8 | 55% | 40% (800) | Centres the long-run rate but leaves the band on the ticket's seeds. |
| Standard | MLRS scoot 0.7, Howitzer exposed scoot 0.4 | 50% | 43% (800) | Same. |
| Veteran | unchanged | 40% | 40% (800) | No separation from Standard. |
| Veteran | prediction only | not run | 30% (400) | Misses the target. |
| Veteran | prediction, Howitzer focus, far bias 0 | not run | 24% (400) | At the edge of the target. |
| Veteran | prediction, Howitzer focus, far bias 0.3 | 30% | 17% (400) | |
| Veteran | **prediction, Howitzer focus, far bias 0.5 (picked)** | **10%** | **18% (800)** | A scooting player's median match is 18 rounds instead of 23. |
| Veteran | prediction, Howitzer focus, far bias 0.6 | 15% | 20% (400) | |
| Veteran | prediction, Howitzer focus, far bias 1 | 30% | 18% (400) | |
| Veteran | far bias 0.6, no track avoidance | 15% | 14% (400) | Drops a Veteran behaviour from the v1 spec. |

Far bias values from 0.3 to 1 are indistinguishable at this sample size (17 to 20%), so 0.5 is a middle value, not an optimum.

## Findings

1. **Twenty seeds cannot resolve these targets.** The same preset read 45% on seeds 1..20 and 60% on 800 seeds (Recruit), and changing any knob reshuffles the match PRNG, so two candidates with the same true strength can differ by 15 points on 20 seeds. Candidates were chosen on 400 to 800 seeds and then checked on the ticket's seeds.
2. **Standard's aim knobs do not weaken it.** Wider spread (8 or 10 m) and less wind compensation (0.75) left the player's win rate at 29 to 32% over 800 seeds, no better than the default's 35%. Against a scooting player the Origin Zone uncertainty dominates. Only scoot discipline moved Standard (40 to 43%).
3. **`crossTurnActivationDeduction` changes nothing in these matches.** Turning it off on Standard or Veteran gave identical results match for match. A recent Impact Contact already outranks every Origin Zone without it.
4. **Veteran's track avoidance costs it.** With `avoidPredictableTracks` off, the scooting player's win rate fell from 42% to 31% (200 seeds, before this change). The scripted player does not read Scoot tracks, so the avoidance only pushes Veteran's Units toward worse ground. It stays on because a human may read tracks; the harness cannot tell.
5. **Full probe memory did not help Veteran either** (42% with it, 44 to 47% with 0 to 8 remembered probes, all within noise). A miss says where a Unit was not at that time, so scoot prediction only uses misses made since the zone it is reasoning about appeared.

## Caveats for the owner

- **The targets are measured against one scripted player.** It scoots every time it fires, as far as it can, in a direction the AI cannot predict. Veteran's "assume a scoot" prior and its far bias fit that profile. Against a human who mixes scooting and staying, prediction should help less; `half-scoot+wind` is unchanged at 5% over 400 seeds, so it did not get worse either. The #76 playtest is the real check.
- **Veteran may now be harsh.** A competent scripted scooter wins about one match in five or six, and its matches are about five rounds shorter.
- **Veteran's own Howitzer is not better protected.** The change is all on the attacking side; the player's damage per turn against Veteran is unchanged (about 5.0).
- **The v1 spec (#20, closed) states the old Recruit numbers** ("~60% wind compensation, ±14 m"). It is the v1 reference, so it was left as written.
