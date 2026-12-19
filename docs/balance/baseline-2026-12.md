# Balance baseline and candidate constants (December 2026)

Issue: #57 (parent spec #20). Produced with `npm run balance` on 2026-12-18 at commit `546c198` (main) plus the harness branch.

**Status: applied.** On 2026-12-19 Chris picked a target of about 20 rounds, and `candidate-a` became the default in `src/contracts/sim.ts` (see [Applied 2026-12-19](#applied-2026-12-19)). The difficulty presets were tuned afterwards in [difficulty-2026-12.md](./difficulty-2026-12.md) (issue #75). Everything above that section was measured before the change: "baseline" and "current constants" there mean the old defaults, which the harness now reproduces as `--ruleset pre-tuning-2026-12`.

## How to reproduce

```sh
# Default quick run (10 seeds per cell, 100-round cap, wind-compensating profiles, ~25 s)
npm run balance

# The run behind every table in this report (20 seeds per cell, 150-round cap, both wind settings, ~5.5 min).
# The old defaults are now the pre-tuning-2026-12 ruleset (printed under that name instead of "baseline").
npm run balance -- --matches 20 --max-rounds 150 --wind both \
  --ruleset pre-tuning-2026-12,tight-radar,movement-only,candidate-a,candidate-b

# Try your own constants without editing the contracts
npm run balance -- --difficulty standard --scoot always --ruleset baseline \
  --overrides '{"unitProfiles":{"howitzer":{"movementBudgetMeters":22}}}'
```

Output is deterministic for a given set of arguments (seeds are `--seed` .. `--seed + matches - 1`, default from 1). Timing goes to stderr so stdout can be diffed.

## What the harness does

- **Seam.** `scripts/balance/` uses only the public `src/sim` entry point (`createMatch`, `solveAimForTarget`, `previewAim`, `computeScootField`, `sampleScootPath`) and `src/contracts/sim.ts`. The ADR-0003 guardrail now scans `scripts/` too. It only calls `MatchEngine.stepAiTurn()` when `activeSide === 'ai'`.
- **Scripted player.** The player bot sees only `FactionView('player')`. Each turn it fires at the freshest Battlefield Intel it holds: the newest Impact Contact or Origin Zone, else the Deployment Zone, at a uniformly random point inside the zone (contacts get a 4 m jitter). It prefers a ready MLRS over the Howitzer and tries elevations 45/55/65/35/75 degrees, skipping any aim that `previewAim` flags for terrain clip or friendly Splash.
- **Profiles.** There are three Scoot policies, applied to the unit that just fired:
  - `never-scoot` never moves.
  - `always-scoot` scoots past its lock-reset ring every time it fires.
  - `half-scoot` does that on about 50% of turns, using a seeded coin.

  Scoot destinations are reachable cells past the ring, spread away from the sibling Unit. The `+wind` suffix means the bot corrects for 85% of the current wind (the Standard AI's factor) by shifting its aim point upwind. Without the suffix it ignores wind.
- **Metrics.** All metrics are per difficulty × profile, over every match in the cell:
  - **Win / Draw / Loss / Unfin.** are taken from the player's side. Unfinished means the match hit the round cap.
  - **Median / p90 rds** is match length in rounds, where one round is a player turn plus an AI turn. These are nearest-rank percentiles over all matches, with unfinished matches counted as longer than the cap. `>150` means that percentile falls among the unfinished matches.
  - **Player contact/shot** is the share of player Fire Actions that damaged an AI Unit, which is exactly the shots that plot an Impact Contact or kill. **AI contact/shot** is the share of AI Fire Actions that damaged a player Unit.
  - **Player dmg/turn** is AI HP lost during player turns, divided by player turns. **AI dmg/turn** is the reverse.
  - **AI held fire** is the share of AI turns that emitted `ai_held_fire`, which covers both Scoot-only turns and no-shot turns. Since #74 the harness splits it by reason (see [Held-fire reasons](#held-fire-reasons-issue-74)); the tables above that section predate the split.
- **Overriding constants.** The sim reads its tunables from the objects exported by `src/contracts/sim.ts` when it uses them. The harness patches those objects in place inside the balance process only (`--ruleset`, `--overrides`) and restores them afterwards, so no `src/` changes were needed. A few values are cached at module load inside `src/sim/` (playable bounds, max traversable slope, crater roughness, and the wreck contact-clearing radius derived from the Howitzer Splash radius), so the harness doesn't offer them as overrides. Movement Budget changes also feed the spawn validator, so the same seed can produce a slightly different battlefield under a candidate ruleset.

### Caveats

- The bot is a competent-but-simple player, not a human. It never reasons about where a scooted Unit could have gone, and it does not remember empty probes. Absolute win rates are therefore pessimistic for the player. Match lengths and contact rates are the numbers to compare across rulesets.
- Each cell has 20 matches, so treat differences of around ±10 percentage points or a few rounds as noise.

## Baseline on the pre-tuning constants

Run: 20 seeds per cell, 150-round cap, both wind settings.

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 0% | 0% | 100% | 0% | 13 | 18 | 17% | 61% | 3.65 | 12.98 | 0% |
| recruit | never-scoot+wind | 0% | 0% | 100% | 0% | 12 | 17 | 19% | 59% | 4.75 | 13.49 | 0% |
| recruit | always-scoot | 45% | 0% | 0% | 55% | >150 | >150 | 6% | 4% | 1.22 | 0.77 | 20% |
| recruit | always-scoot+wind | 40% | 0% | 20% | 40% | 71 | >150 | 7% | 6% | 1.57 | 1.06 | 25% |
| recruit | half-scoot | 5% | 0% | 95% | 0% | 31 | 53 | 11% | 23% | 2.47 | 5.02 | 3% |
| recruit | half-scoot+wind | 5% | 0% | 95% | 0% | 29 | 50 | 15% | 25% | 3.70 | 5.17 | 13% |
| standard | never-scoot | 0% | 0% | 100% | 0% | 9 | 10 | 11% | 82% | 2.84 | 17.99 | 7% |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 9 | 13 | 8% | 82% | 1.44 | 18.28 | 0% |
| standard | always-scoot | 10% | 0% | 25% | 65% | >150 | >150 | 4% | 5% | 0.81 | 0.89 | 21% |
| standard | always-scoot+wind | 5% | 0% | 20% | 75% | >150 | >150 | 4% | 4% | 0.69 | 0.86 | 21% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 18 | 33 | 8% | 35% | 1.96 | 8.15 | 4% |
| standard | half-scoot+wind | 0% | 0% | 100% | 0% | 17 | 31 | 10% | 37% | 2.23 | 8.44 | 0% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 7 | 9 | 8% | 90% | 2.00 | 24.11 | 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 7 | 10 | 3% | 85% | 0.56 | 21.38 | 0% |
| veteran | always-scoot | 35% | 0% | 10% | 55% | >150 | >150 | 5% | 4% | 1.01 | 0.85 | 26% |
| veteran | always-scoot+wind | 5% | 0% | 5% | 90% | >150 | >150 | 4% | 4% | 0.65 | 0.78 | 25% |
| veteran | half-scoot | 0% | 0% | 100% | 0% | 17 | 37 | 9% | 35% | 2.18 | 7.46 | 12% |
| veteran | half-scoot+wind | 0% | 0% | 100% | 0% | 15 | 32 | 10% | 39% | 2.26 | 9.37 | 1% |

### Findings

1. **Scooting is a hard counter.** On Standard, a player who always scoots past the lock-reset ring is still alive at round 150 in 65–75% of matches, and the median match does not finish. Each side damages the other in only about 4–5% of Fire Actions, for under 1 HP per turn against 170 HP per Battery. That's in line with the alpha review (median about 90 rounds at a 150-round cap) and somewhat longer.
2. **Not scooting is fatal.** `never-scoot` loses every match on every difficulty in a median of 7–13 rounds. The AI lands damage on 60–90% of its shots once Counter-Battery Lock tightens the Origin Zone.
3. **Scooting half the time loses slowly.** `half-scoot` loses 95–100% of matches in a median of 15–31 rounds.
4. **Wind compensation barely matters for the player.** The bot's wind correction works (a fixed-target probe reduced a 7–22 m drift to 1–3 m), but `+wind` profiles do not hit more often. Intel uncertainty dominates: Origin Zones are 36 m (Howitzer) or 15 m (MLRS) in radius, and a scooting target moves another 15–48 m, against Splash radii of 14 and 10 m.
5. **The AI holds fire on 20–26% of its turns against scooting players**, against 0–7% against `never-scoot`. That's a quarter of its turns lost, which lengthens matches further. It looks like an AI behaviour issue (safety guardrails or a lack of usable intel) that's worth its own ticket.
6. **Difficulty barely separates scooting play.** Recruit, Standard and Veteran all produce mostly unfinished matches for `always-scoot`, so the presets mostly change how fast a non-scooting player dies.

## Candidate constant sets (proposed 2026-12-18)

The issue suggests starting from 15–30 rounds for scooting play on Standard. The data says the main lever is how far a Unit scoots compared with Splash radius, not radar precision:

- **`tight-radar`** (negative result): Origin Zones 36/15 m to 22/10 m, tighter lock multipliers, 4 m minimum radius. Scooting matches stay mostly unfinished, because a 22 m zone around a point the target has already left does not help. AI held fire rises, up to 33% on Standard.
- **`movement-only`**: Movement Budgets 30/48 m to 20/32 m, with clearance rings kept at 50% (10/16 m). Scooting matches now finish (5% unfinished) in a median of 50–58 rounds. This is the option if Chris wants a target around 45–60 rounds.
- **`candidate-a`** (recommended for a target of about 20 rounds): Movement Budgets 18/28 m with clearance 9/14 m, plus wider and harder Splash:
  - Howitzer: radius 14 to 18 m, max/min damage 40/5 to 50/8.
  - MLRS: radius 10 to 13 m, max/min damage 20/4 to 24/6.

  Each Scoot now moves a Unit about as far as the opposing Splash radius, so a shot at a fresh Origin Zone can still catch a Unit that has just scooted.
- **`candidate-b`** (for a target of about 30 rounds): Movement Budgets 20/32 m with clearance 10/16 m, the same Splash as `candidate-a`, and max HP 100/70 to 80/56. It reaches the top of the 15–30 range with a tighter p90 than budget changes alone.

### Before / after: Standard difficulty

| Ruleset | always-scoot: median / p90 / unfin. / win | always-scoot+wind: median / p90 / unfin. / win | half-scoot (+wind) median | never-scoot (+wind) median | AI contact/shot vs always-scoot+wind | AI held fire vs always-scoot+wind |
|---|---|---|---|---|--:|--:|
| baseline | >150 / >150 / 65% / 10% | >150 / >150 / 75% / 5% | 18 (17) | 9 (9) | 4% | 21% |
| tight-radar | >150 / >150 / 75% / 20% | 150 / >150 / 50% / 20% | 16 (12) | 9 (8) | 5% | 33% |
| movement-only | 58 / 135 / 5% / 25% | 50 / 78 / 5% / 15% | 25 (15) | 9 (8) | 15% | 19% |
| **candidate-a** | **23 / 46 / 0% / 40%** | **20 / 37 / 0% / 35%** | 10 (9) | 7 (6) | 32% | 18% |
| candidate-b | 24 / 43 / 0% / 35% | 30 / 39 / 0% / 20% | 10 (9) | 5 (5) | 24% | 28% |

### What the candidates cost

- Matches that aren't scooting play get much shorter. Under `candidate-a`, `half-scoot` lasts about 10 rounds and `never-scoot` 5–7 rounds, down from 17 and 9. Scooting stays clearly the right play, but mistakes are punished faster. If that feels too harsh, a middle option is `movement-only` budgets with the `candidate-a` Splash.
- Recruit, Standard and Veteran still barely differ for scooting players: `always-scoot` wins 35–45% of matches on every difficulty under `candidate-a`. Separating the difficulties is an AI tuning job (aim spread, memory, held fire), not a ruleset one.
- `GLOSSARY.md` and the Lock Reset copy currently state 15/24 m clearance rings. They would need updating together with the constants.
- The spawn validator's scoot-area and lock-reset escape invariants depend on Movement Budget. Every seed produced a playable match under both candidates, with no generation errors, but this should be re-checked across more seeds in the constants PR.

### Suggested next step

Chris picks a target: about 20 rounds (`candidate-a`), about 30 rounds (`candidate-b`), or about 50 rounds (`movement-only`). A follow-up PR then changes `src/contracts/sim.ts` and the glossary, and re-runs this report as the new baseline. Separately, the AI held-fire rate against scooting players deserves its own ticket.

## Appendix: full tables

The verbatim output of the reproduction command above (all five rulesets, all difficulties and profiles).

Counter-Battery balance run: 20 matches per cell, seeds 1..20, cap 150 rounds.

### Ruleset: baseline

Current defaults from src/contracts/sim.ts (no overrides).

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 0% | 0% | 100% | 0% | 13 | 18 | 17% | 61% | 3.65 | 12.98 | 0% |
| recruit | never-scoot+wind | 0% | 0% | 100% | 0% | 12 | 17 | 19% | 59% | 4.75 | 13.49 | 0% |
| recruit | always-scoot | 45% | 0% | 0% | 55% | >150 | >150 | 6% | 4% | 1.22 | 0.77 | 20% |
| recruit | always-scoot+wind | 40% | 0% | 20% | 40% | 71 | >150 | 7% | 6% | 1.57 | 1.06 | 25% |
| recruit | half-scoot | 5% | 0% | 95% | 0% | 31 | 53 | 11% | 23% | 2.47 | 5.02 | 3% |
| recruit | half-scoot+wind | 5% | 0% | 95% | 0% | 29 | 50 | 15% | 25% | 3.70 | 5.17 | 13% |
| standard | never-scoot | 0% | 0% | 100% | 0% | 9 | 10 | 11% | 82% | 2.84 | 17.99 | 7% |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 9 | 13 | 8% | 82% | 1.44 | 18.28 | 0% |
| standard | always-scoot | 10% | 0% | 25% | 65% | >150 | >150 | 4% | 5% | 0.81 | 0.89 | 21% |
| standard | always-scoot+wind | 5% | 0% | 20% | 75% | >150 | >150 | 4% | 4% | 0.69 | 0.86 | 21% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 18 | 33 | 8% | 35% | 1.96 | 8.15 | 4% |
| standard | half-scoot+wind | 0% | 0% | 100% | 0% | 17 | 31 | 10% | 37% | 2.23 | 8.44 | 0% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 7 | 9 | 8% | 90% | 2.00 | 24.11 | 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 7 | 10 | 3% | 85% | 0.56 | 21.38 | 0% |
| veteran | always-scoot | 35% | 0% | 10% | 55% | >150 | >150 | 5% | 4% | 1.01 | 0.85 | 26% |
| veteran | always-scoot+wind | 5% | 0% | 5% | 90% | >150 | >150 | 4% | 4% | 0.65 | 0.78 | 25% |
| veteran | half-scoot | 0% | 0% | 100% | 0% | 17 | 37 | 9% | 35% | 2.18 | 7.46 | 12% |
| veteran | half-scoot+wind | 0% | 0% | 100% | 0% | 15 | 32 | 10% | 39% | 2.26 | 9.37 | 1% |

### Ruleset: tight-radar

Radar only (negative result): Origin Zone base radii 36/15 -> 22/10 m, lock multipliers 1/0.65/0.4 -> 1/0.55/0.3, min radius 6 -> 4 m.

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 5% | 0% | 95% | 0% | 12 | 14 | 20% | 67% | 4.90 | 14.63 | 0% |
| recruit | never-scoot+wind | 10% | 0% | 90% | 0% | 12 | 16 | 28% | 63% | 8.29 | 13.00 | 3% |
| recruit | always-scoot | 40% | 0% | 10% | 50% | 131 | >150 | 6% | 5% | 1.11 | 0.85 | 19% |
| recruit | always-scoot+wind | 50% | 0% | 0% | 50% | 135 | >150 | 8% | 6% | 1.44 | 0.89 | 26% |
| recruit | half-scoot | 5% | 0% | 95% | 0% | 21 | 26 | 16% | 36% | 3.64 | 7.87 | 5% |
| recruit | half-scoot+wind | 10% | 0% | 90% | 0% | 20 | 36 | 21% | 32% | 4.49 | 6.87 | 5% |
| standard | never-scoot | 0% | 0% | 100% | 0% | 9 | 11 | 11% | 86% | 2.37 | 20.00 | 0% |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 8 | 11 | 16% | 86% | 3.02 | 20.36 | 0% |
| standard | always-scoot | 20% | 0% | 5% | 75% | >150 | >150 | 5% | 5% | 0.86 | 0.77 | 25% |
| standard | always-scoot+wind | 20% | 0% | 30% | 50% | 150 | >150 | 6% | 5% | 0.97 | 0.85 | 33% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 16 | 28 | 12% | 46% | 2.62 | 9.69 | 8% |
| standard | half-scoot+wind | 0% | 0% | 100% | 0% | 12 | 23 | 14% | 51% | 3.06 | 11.81 | 3% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 7 | 8 | 13% | 95% | 3.16 | 25.00 | 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 9 | 6% | 94% | 1.56 | 26.77 | 0% |
| veteran | always-scoot | 20% | 0% | 0% | 80% | >150 | >150 | 5% | 4% | 0.91 | 0.72 | 30% |
| veteran | always-scoot+wind | 25% | 0% | 30% | 45% | 118 | >150 | 5% | 5% | 1.02 | 1.01 | 28% |
| veteran | half-scoot | 0% | 0% | 100% | 0% | 12 | 19 | 10% | 48% | 2.63 | 12.83 | 0% |
| veteran | half-scoot+wind | 0% | 0% | 100% | 0% | 13 | 19 | 13% | 53% | 2.80 | 13.18 | 3% |

### Ruleset: movement-only

Shorter scoots only: Movement Budgets Howitzer 30 -> 20 m, MLRS 48 -> 32 m; clearance rings stay at 50% (10/16 m).

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 0% | 0% | 100% | 0% | 13 | 19 | 18% | 61% | 3.50 | 12.69 | 2% |
| recruit | never-scoot+wind | 5% | 0% | 95% | 0% | 13 | 17 | 25% | 62% | 6.07 | 13.40 | 4% |
| recruit | always-scoot | 55% | 0% | 45% | 0% | 46 | 94 | 14% | 14% | 2.97 | 2.64 | 9% |
| recruit | always-scoot+wind | 90% | 0% | 10% | 0% | 42 | 75 | 16% | 13% | 3.70 | 2.02 | 14% |
| recruit | half-scoot | 15% | 0% | 85% | 0% | 22 | 37 | 15% | 34% | 4.12 | 6.89 | 8% |
| recruit | half-scoot+wind | 15% | 0% | 85% | 0% | 26 | 37 | 22% | 32% | 4.35 | 6.15 | 4% |
| standard | never-scoot | 0% | 0% | 100% | 0% | 9 | 11 | 14% | 80% | 3.60 | 19.77 | 0% |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 8 | 11 | 13% | 86% | 3.75 | 19.54 | 3% |
| standard | always-scoot | 25% | 0% | 70% | 5% | 58 | 135 | 8% | 13% | 1.37 | 2.18 | 14% |
| standard | always-scoot+wind | 15% | 0% | 80% | 5% | 50 | 78 | 10% | 15% | 1.82 | 2.69 | 19% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 25 | 35 | 13% | 35% | 3.03 | 6.73 | 11% |
| standard | half-scoot+wind | 0% | 0% | 100% | 0% | 15 | 31 | 12% | 43% | 2.87 | 8.23 | 16% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 7 | 10 | 17% | 90% | 4.67 | 22.97 | 1% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 9 | 8% | 91% | 1.64 | 24.11 | 0% |
| veteran | always-scoot | 25% | 0% | 75% | 0% | 55 | 82 | 8% | 13% | 1.55 | 2.45 | 15% |
| veteran | always-scoot+wind | 35% | 0% | 65% | 0% | 82 | 122 | 9% | 12% | 1.45 | 1.86 | 32% |
| veteran | half-scoot | 0% | 0% | 100% | 0% | 17 | 29 | 13% | 42% | 2.42 | 9.07 | 5% |
| veteran | half-scoot+wind | 0% | 0% | 100% | 0% | 13 | 21 | 16% | 47% | 2.80 | 11.60 | 0% |

### Ruleset: candidate-a

Target ~20 rounds: Movement Budgets 30/48 -> 18/28 m (clearance 9/14 m) and wider, harder Splash (Howitzer 14 -> 18 m, 40/5 -> 50/8 dmg; MLRS 10 -> 13 m, 20/4 -> 24/6 dmg).

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 5% | 0% | 95% | 0% | 8 | 11 | 34% | 68% | 8.64 | 19.28 | 0% |
| recruit | never-scoot+wind | 10% | 0% | 90% | 0% | 10 | 13 | 38% | 65% | 9.96 | 16.30 | 8% |
| recruit | always-scoot | 45% | 0% | 55% | 0% | 23 | 55 | 18% | 21% | 4.65 | 4.47 | 17% |
| recruit | always-scoot+wind | 45% | 0% | 55% | 0% | 23 | 38 | 25% | 27% | 5.89 | 4.76 | 23% |
| recruit | half-scoot | 5% | 0% | 95% | 0% | 12 | 20 | 31% | 51% | 7.67 | 11.98 | 2% |
| recruit | half-scoot+wind | 35% | 0% | 65% | 0% | 13 | 19 | 36% | 44% | 8.87 | 10.92 | 10% |
| standard | never-scoot | 10% | 0% | 90% | 0% | 7 | 9 | 26% | 91% | 7.03 | 24.97 | 3% |
| standard | never-scoot+wind | 5% | 0% | 95% | 0% | 6 | 9 | 28% | 86% | 8.13 | 25.10 | 0% |
| standard | always-scoot | 40% | 0% | 60% | 0% | 23 | 46 | 19% | 28% | 4.70 | 5.57 | 14% |
| standard | always-scoot+wind | 35% | 0% | 65% | 0% | 20 | 37 | 20% | 32% | 4.58 | 6.06 | 18% |
| standard | half-scoot | 0% | 0% | 100% | 0% | 10 | 15 | 22% | 59% | 5.68 | 17.17 | 6% |
| standard | half-scoot+wind | 5% | 0% | 95% | 0% | 9 | 16 | 25% | 56% | 5.59 | 14.93 | 6% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 5 | 7 | 18% | 93% | 5.19 | 30.91 | 2% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 7 | 20% | 89% | 4.04 | 29.82 | 0% |
| veteran | always-scoot | 45% | 0% | 55% | 0% | 23 | 33 | 21% | 29% | 4.57 | 6.51 | 7% |
| veteran | always-scoot+wind | 40% | 0% | 60% | 0% | 27 | 48 | 18% | 25% | 4.32 | 4.44 | 21% |
| veteran | half-scoot | 10% | 0% | 90% | 0% | 10 | 15 | 21% | 58% | 5.53 | 15.71 | 8% |
| veteran | half-scoot+wind | 15% | 0% | 85% | 0% | 10 | 23 | 26% | 50% | 5.95 | 12.95 | 16% |

### Ruleset: candidate-b

Target ~30 rounds: Movement Budgets 30/48 -> 20/32 m (clearance 10/16 m), candidate-a Splash, and max HP 100/70 -> 80/56.

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 5% | 0% | 95% | 0% | 7 | 12 | 29% | 65% | 6.81 | 16.71 | 3% |
| recruit | never-scoot+wind | 0% | 0% | 100% | 0% | 7 | 10 | 36% | 68% | 8.73 | 17.22 | 3% |
| recruit | always-scoot | 55% | 0% | 45% | 0% | 16 | 37 | 22% | 23% | 5.40 | 4.78 | 21% |
| recruit | always-scoot+wind | 75% | 0% | 25% | 0% | 21 | 48 | 25% | 21% | 5.49 | 3.80 | 25% |
| recruit | half-scoot | 15% | 0% | 85% | 0% | 10 | 16 | 30% | 46% | 7.51 | 11.32 | 4% |
| recruit | half-scoot+wind | 35% | 0% | 65% | 0% | 16 | 34 | 25% | 33% | 6.43 | 6.67 | 28% |
| standard | never-scoot | 0% | 0% | 100% | 0% | 5 | 8 | 23% | 86% | 5.75 | 24.73 | 2% |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 5 | 7 | 19% | 87% | 5.33 | 24.95 | 0% |
| standard | always-scoot | 35% | 0% | 65% | 0% | 24 | 43 | 17% | 20% | 3.15 | 4.23 | 12% |
| standard | always-scoot+wind | 20% | 0% | 80% | 0% | 30 | 39 | 11% | 24% | 2.68 | 3.82 | 28% |
| standard | half-scoot | 15% | 0% | 85% | 0% | 10 | 15 | 24% | 49% | 6.18 | 12.30 | 8% |
| standard | half-scoot+wind | 5% | 0% | 95% | 0% | 9 | 12 | 28% | 53% | 6.88 | 13.98 | 9% |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 4 | 6 | 16% | 90% | 5.46 | 28.33 | 2% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 4 | 6 | 22% | 89% | 4.74 | 30.22 | 2% |
| veteran | always-scoot | 35% | 0% | 65% | 0% | 25 | 65 | 15% | 20% | 3.17 | 3.41 | 21% |
| veteran | always-scoot+wind | 45% | 0% | 55% | 0% | 24 | 41 | 15% | 20% | 3.36 | 3.09 | 28% |
| veteran | half-scoot | 0% | 0% | 100% | 0% | 9 | 16 | 16% | 53% | 3.59 | 13.40 | 11% |
| veteran | half-scoot+wind | 0% | 0% | 100% | 0% | 8 | 19 | 18% | 49% | 3.69 | 12.36 | 15% |

## Applied 2026-12-19

Chris chose `candidate-a` (about 20 rounds for scooting play on Standard). The constants now in `src/contracts/sim.ts`:

- Howitzer: Movement Budget 30 to 18 m, lock-reset clearance ring 15 to 9 m, Splash radius 14 to 18 m, Splash max/min damage 40/5 to 50/8.
- MLRS: Movement Budget 48 to 28 m, lock-reset clearance ring 24 to 14 m, Splash radius 10 to 13 m, Splash max/min damage 20/4 to 24/6.

The in-game Lock Reset copy (the hotkey overlay's cyan-ring note) now reads the ring sizes from the constants. `GLOSSARY.md` gives the ring only as 50% of the Movement Budget, so it needed no change.

The `baseline` ruleset (no overrides) is now these constants, so `candidate-a` is a no-op. `pre-tuning-2026-12` holds the old values, and `tight-radar` and `movement-only` are now expressed on top of it so they still mean what this report measured. Re-running `--ruleset pre-tuning-2026-12,movement-only` on Standard reproduces this report's `baseline` and `movement-only` rows exactly.

`npm run balance -- --difficulty standard --matches 20 --max-rounds 150` on the new defaults:

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| standard | never-scoot+wind | 5% | 0% | 95% | 0% | 6 | 9 | 28% | 86% | 8.13 | 25.10 | 0% |
| standard | always-scoot+wind | 35% | 0% | 65% | 0% | 20 | 37 | 20% | 32% | 4.58 | 6.06 | 18% |
| standard | half-scoot+wind | 5% | 0% | 95% | 0% | 9 | 16 | 25% | 56% | 5.59 | 14.93 | 6% |

These rows are identical to the `candidate-a` rows in the appendix: always-scoot+wind median 20, p90 37, 0% unfinished, 35% wins, AI contact/shot 32%, AI held fire 18%. Spawns are unchanged because the spawn validator already read the patched Movement Budgets during the candidate run. The wreck contact-clearing radius, which is cached from the Howitzer Splash radius at module load and which the harness can't patch, moved from 14 to 18 m. It made no difference on these seeds.

`npm run balance` (default quick run: 10 seeds per cell, 100-round cap, wind-compensating profiles) on the new defaults:

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot+wind | 10% | 0% | 90% | 0% | 10 | 13 | 39% | 59% | 10.40 | 16.26 | 2% |
| recruit | always-scoot+wind | 60% | 0% | 40% | 0% | 21 | 29 | 29% | 22% | 7.30 | 4.52 | 19% |
| recruit | half-scoot+wind | 60% | 0% | 40% | 0% | 16 | 19 | 37% | 40% | 8.97 | 9.23 | 15% |
| standard | never-scoot+wind | 10% | 0% | 90% | 0% | 6 | 9 | 21% | 83% | 5.12 | 24.44 | 0% |
| standard | always-scoot+wind | 30% | 0% | 70% | 0% | 20 | 36 | 22% | 32% | 4.91 | 6.88 | 14% |
| standard | half-scoot+wind | 10% | 0% | 90% | 0% | 8 | 15 | 29% | 56% | 6.91 | 14.08 | 12% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 5 | 6 | 20% | 92% | 4.12 | 34.00 | 0% |
| veteran | always-scoot+wind | 40% | 0% | 60% | 0% | 28 | 48 | 19% | 25% | 4.36 | 4.18 | 23% |
| veteran | half-scoot+wind | 20% | 0% | 80% | 0% | 10 | 24 | 27% | 43% | 5.85 | 12.63 | 17% |

The open items from the report still apply. Scooting play still barely separates the difficulties (always-scoot+wind wins 30–60% of these quick-run matches on every preset). Mistakes are now punished much faster: `never-scoot` lasts about 5–10 rounds and `half-scoot` about 8–16. The AI held-fire rate against scooting players is still 14–23%.

## Held-fire reasons (issue #74)

Measured on 2026-12-19. The harness now classifies every held-fire AI turn with `diagnoseAiHoldFire` (public `src/sim` seam, reads only `FactionView('ai')`, uses no PRNG, so match outcomes are unchanged):

- **Held: scoot-only** (`reloading`): no living AI Unit had a Fire Action. This is the deliberate Scoot-only turn.
- **Held: no-shot**: a Unit could fire but the AI found no shot. It is split into **no intel** (no Impact Contact, Origin Zone or Deployment Zone), **out of reach** (no ready Unit has a ballistic solution to any region from where it stands) and **guardrail** (solutions exist, all rejected by the friendly-Splash or terrain-clip guardrails).

`npm run balance -- --matches 20 --max-rounds 150 --scoot never,always` on the current defaults (`candidate-a`):

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot+wind | 10% | 0% | 90% | 0% | 10 | 13 | 38% | 65% | 9.96 | 16.30 | 8% | 8% | 0% | 0% / 0% / 0% |
| recruit | always-scoot+wind | 45% | 0% | 55% | 0% | 23 | 38 | 25% | 27% | 5.89 | 4.76 | 23% | 22% | 0% | 0% / 0% / 0% |
| standard | never-scoot+wind | 5% | 0% | 95% | 0% | 6 | 9 | 28% | 86% | 8.13 | 25.10 | 0% | 0% | 0% | 0% / 0% / 0% |
| standard | always-scoot+wind | 35% | 0% | 65% | 0% | 20 | 37 | 20% | 32% | 4.58 | 6.06 | 18% | 18% | 0% | 0% / 0% / 0% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 6 | 7 | 20% | 89% | 4.04 | 29.82 | 0% | 0% | 0% | 0% / 0% / 0% |
| veteran | always-scoot+wind | 40% | 0% | 60% | 0% | 27 | 48 | 18% | 25% | 4.32 | 4.44 | 21% | 21% | 1% | 0% / 0% / 1% |

The same run with `--ruleset pre-tuning-2026-12`:

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |
| recruit | never-scoot+wind | 0% | 0% | 100% | 0% | 12 | 17 | 19% | 59% | 4.75 | 13.49 | 0% | 0% | 0% | 0% / 0% / 0% |
| recruit | always-scoot+wind | 40% | 0% | 20% | 40% | 71 | >150 | 7% | 6% | 1.57 | 1.06 | 25% | 25% | 0% | 0% / 0% / 0% |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 9 | 13 | 8% | 82% | 1.44 | 18.28 | 0% | 0% | 0% | 0% / 0% / 0% |
| standard | always-scoot+wind | 5% | 0% | 20% | 75% | >150 | >150 | 4% | 4% | 0.69 | 0.86 | 21% | 20% | 1% | 0% / 0% / 1% |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 7 | 10 | 3% | 85% | 0.56 | 21.38 | 0% | 0% | 0% | 0% / 0% / 0% |
| veteran | always-scoot+wind | 5% | 0% | 5% | 90% | >150 | >150 | 4% | 4% | 0.65 | 0.78 | 25% | 23% | 1% | 0% / 0% / 1% |

### Finding

Held fire against scooting players is not the AI failing to find a shot. On the current defaults, no-shot turns are under 1% on every difficulty: 2 of 494 AI turns on Recruit, 0 of 499 on Standard and 3 of 553 on Veteran. Every other held turn is a lone MLRS on its Reload Cooldown: of the AI turns against `always-scoot+wind`, the AI held on 111 of 494 (Recruit), 89 of 499 (Standard) and 115 of 553 (Veteran), and in every one of those the Howitzer was already destroyed and the surviving MLRS had fired the turn before. While both AI Units live, or only the Howitzer does, the AI fired on every turn.

So the rate is a consequence of the ruleset (an MLRS that is the last Unit can fire only every other turn), and it is higher against scooting players only because those matches last long enough for the AI to spend many turns as a lone MLRS. Against `never-scoot` the match ends before that happens. The same applies to the player's side.

Because the no-shot share is already under the 5% target, #74 changed no AI behaviour and no constants. The match-length and win-rate columns above are identical to the pre-split run. Median length for Standard `always-scoot+wind` stays at 20 rounds.

Two things for the owner, neither changed here:

- If a lone MLRS skipping every other turn feels wrong in play, that is a ruleset question (Reload Cooldown), not an AI one.
- The client shows "Enemy battery held fire — no radar contact" on these turns. That text is not the real reason, but naming the real one would tell the player the enemy is down to its MLRS.
