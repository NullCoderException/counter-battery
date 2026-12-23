# Quiet-run baseline (December 2026)

Issue: #119 (roadmap #58). Measured with `npm run balance` on 2026-12-23, on `main` at `471fdbf` plus the new harness columns. No game rule or constant changed.

**Status: targets proposed.** Merging the PR that adds this file accepts them. The owner can change them at any time.

## Why

The #76 owner playtest hit a long stretch where nothing happened, in matches that already met the 20-round target. Match length cannot show that problem. These columns can, so later v2 tickets (#111, #112) can show whether they fix it.

## Proposed targets

Measured on Standard, `always-scoot+wind`, seeds 21..820, 150-round cap:

| Metric | Baseline | Target |
|---|--:|--:|
| Median quiet run | 5 rounds | **3 or less** |
| p90 quiet run | 15 rounds | **11 or less** |
| No-fire turns | 17% | **12% or less** |

On Recruit and Veteran, the same profile should get no worse than its baseline: 4 / 9 / 9% and 4 / 10 / 17% (median / p90 / no-fire).

- **Why a quarter better.** This is the ticket's default. A quarter off 5, 15 and 17% is 3.75, 11.25 and 12.8%, each rounded down to a whole number. For the median, that makes the target two rounds shorter.
- **Why p90 as well.** The median match has a five-round lull, which is not the complaint. The dead stretch is in the tail: 23% of these matches have a quiet run of 10 rounds or more, and the worst has 36.
- **Read them with match length.** A shorter match has less room for a long quiet run. The 15 to 25 round target for this profile must hold at the same time.
- **Use at least 400 seeds.** The table below shows how far a baseline sample of each size moves by luck alone (95% range, resampled from the 800 matches). Twenty seeds can meet or miss any of these targets with no real change.

| Matches | Median quiet run | p90 quiet run | No-fire turns |
|--:|--:|--:|--:|
| 20 | 3 to 8 | 7 to 21 | 11 to 23% |
| 100 | 4 to 6 | 11 to 18 | 14 to 20% |
| 400 | 5 to 6 | 13 to 16 | 16 to 19% |
| 800 | 5 to 6 | 14 to 15 | 16 to 18% |

## What the columns mean

- **Median / p90 quiet run.** For each match, the longest run of consecutive rounds in which neither side lost HP. Any HP loss resets it, including a side's own Splash. A run still open when the match ends or hits the cap counts. The column is the nearest-rank percentile over all matches in the cell. An unfinished match counts with the run seen so far, so a cell with many unfinished matches understates the true value. Every cell in this baseline shows 0% unfinished.
- **No-fire turns.** The share of all turns, both sides together, that ended with no Fire Action. The existing "AI held fire" column covers the AI's turns only.
- **Player / AI fires/match.** Mean Fire Actions per match by Unit class. An MLRS Salvo is one Fire Action. A class that stops being used shows as 0.0.

## Where the quiet comes from

This comes from a one-off trace of the same 800 Standard matches. It is not part of the harness output.

- **Long quiet runs happen when a side is down to a lone MLRS.** In runs of 10 rounds or more, 95% of the rounds had at least one side with only its MLRS left.
- **A lone MLRS fires every other turn at best**, because of its Reload Cooldown. No-fire turns are 1% while both Batteries are complete, about 26% when one side has only an MLRS, and 50% when both do. The share of quiet rounds goes from 45% to between 70 and 79%, and then 86%.
- **Holding fire is only part of it.** In those long runs, 67% of turns still fired and missed.

So the MLRS Manual Reload in #111 acts on the right phase, but fewer no-fire turns alone may not shorten the runs enough. If they do not, the misses are the next place to look, and #112 is the ticket that changes how well a side can find its target.

## Difference from the difficulty report

PR #114 (#87, ADR-0005) gave the Fair AI its own random stream, so every match plays out differently from [difficulty-2026-12.md](./difficulty-2026-12.md) for the same seed. This drift is expected and is not a regression. Win rate of `always-scoot+wind` over seeds 21..820:

| Difficulty | Target | Before #114 | Now |
|---|---|--:|--:|
| Recruit | 60% or more | 70% | 71% |
| Standard | 35 to 45% | 35% | **32%** |
| Veteran | 25% or less | 18% | 23% |

**Standard now sits just under its win-rate target.** It was already at the edge. The sampling error at 800 matches is about ±3 points, so this may be luck, but a gate that reads this seed range (#122) would fail on `main` as it stands.

## How to reproduce

```sh
# The 20-seed grid (about 30 s)
npm run balance -- --matches 20 --max-rounds 150 --wind both

# The 800-seed check (about 5 min; or run one --difficulty per process, about 2 min)
npm run balance -- --matches 800 --seed 21 --max-rounds 150 --scoot always
```

Output is deterministic for the same arguments. The columns that existed before #119 are identical with and without this change on the 20-seed grid.

## 800-seed check: seeds 21..820, 150-round cap

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | always-scoot+wind | 71% | 0% | 29% | 0% | 18 | 32 | 31% | 24% | 7.92 | 5.45 | 10% | 10% | 0% | 0% / 0% / 0% | 4 | 9 | 9% | 10.0 / 8.2 | 11.7 / 5.4 |
| standard | always-scoot+wind | 32% | 0% | 68% | 0% | 22 | 43 | 22% | 30% | 4.63 | 5.89 | 18% | 17% | 0% | 0% / 0% / 0% | 5 | 15 | 17% | 9.7 / 11.1 | 10.6 / 9.7 |
| veteran | always-scoot+wind | 23% | 0% | 77% | 0% | 17 | 30 | 24% | 35% | 5.14 | 8.04 | 13% | 13% | 0% | 0% / 0% / 0% | 4 | 10 | 17% | 5.6 / 9.4 | 8.9 / 7.6 |

## 20-seed grid: seeds 1..20, 150-round cap

Twenty matches per cell is a rough guide only (see the sample-size table above).

| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| recruit | never-scoot | 35% | 0% | 65% | 0% | 15 | 24 | 28% | 43% | 7.45 | 9.54 | 6% | 6% | 0% | 0% / 0% / 0% | 3 | 5 | 6% | 8.6 / 6.5 | 9.4 / 5.0 |
| recruit | never-scoot+wind | 45% | 0% | 55% | 0% | 16 | 23 | 32% | 41% | 9.05 | 9.05 | 5% | 5% | 0% | 0% / 0% / 0% | 2 | 4 | 4% | 8.8 / 5.7 | 10.1 / 3.5 |
| recruit | always-scoot | 65% | 0% | 35% | 0% | 18 | 37 | 24% | 23% | 6.34 | 4.99 | 16% | 15% | 1% | 0% / 0% / 0% | 6 | 10 | 11% | 13.3 / 9.3 | 11.6 / 8.4 |
| recruit | always-scoot+wind | 75% | 0% | 25% | 0% | 19 | 45 | 28% | 20% | 7.10 | 4.28 | 12% | 12% | 0% | 0% / 0% / 0% | 4 | 8 | 9% | 10.9 / 10.8 | 13.1 / 6.8 |
| recruit | half-scoot | 30% | 0% | 70% | 0% | 20 | 36 | 24% | 31% | 5.57 | 6.81 | 9% | 9% | 1% | 0% / 0% / 0% | 4 | 7 | 8% | 12.4 / 8.8 | 13.8 / 6.5 |
| recruit | half-scoot+wind | 75% | 0% | 25% | 0% | 15 | 25 | 35% | 32% | 8.91 | 6.93 | 11% | 11% | 0% | 0% / 0% / 0% | 2 | 7 | 7% | 9.6 / 7.5 | 10.2 / 5.1 |
| standard | never-scoot | 0% | 0% | 100% | 0% | 6 | 9 | 20% | 85% | 6.15 | 25.00 | 4% | 4% | 0% | 0% / 0% / 0% | 1 | 1 | 3% | 5.0 / 1.6 | 4.5 / 2.0 |
| standard | never-scoot+wind | 0% | 0% | 100% | 0% | 7 | 8 | 30% | 84% | 7.16 | 25.00 | 1% | 1% | 0% | 0% / 0% / 0% | 1 | 2 | 2% | 4.7 / 1.9 | 4.8 / 1.9 |
| standard | always-scoot | 35% | 0% | 65% | 0% | 19 | 43 | 20% | 28% | 5.20 | 6.35 | 15% | 15% | 0% | 0% / 0% / 0% | 5 | 14 | 13% | 9.7 / 10.3 | 11.0 / 7.8 |
| standard | always-scoot+wind | 25% | 0% | 75% | 0% | 26 | 36 | 21% | 29% | 4.61 | 6.00 | 21% | 19% | 2% | 0% / 0% / 2% | 8 | 12 | 21% | 8.3 / 11.9 | 9.4 / 10.9 |
| standard | half-scoot | 10% | 0% | 90% | 0% | 12 | 17 | 24% | 52% | 6.76 | 13.45 | 9% | 9% | 0% | 0% / 0% / 0% | 2 | 6 | 6% | 8.4 / 3.5 | 7.0 / 4.0 |
| standard | half-scoot+wind | 5% | 0% | 95% | 0% | 10 | 17 | 29% | 56% | 7.37 | 15.34 | 9% | 8% | 1% | 0% / 0% / 1% | 2 | 5 | 6% | 7.3 / 3.0 | 5.8 / 4.0 |
| veteran | never-scoot | 0% | 0% | 100% | 0% | 6 | 9 | 24% | 83% | 6.26 | 25.56 | 4% | 4% | 0% | 0% / 0% / 0% | 1 | 2 | 6% | 3.5 / 2.6 | 3.6 / 2.8 |
| veteran | never-scoot+wind | 0% | 0% | 100% | 0% | 5 | 8 | 26% | 85% | 6.99 | 28.57 | 3% | 3% | 0% | 0% / 0% / 0% | 0 | 1 | 5% | 3.2 / 2.4 | 3.4 / 2.4 |
| veteran | always-scoot | 15% | 0% | 85% | 0% | 16 | 21 | 22% | 38% | 4.95 | 9.72 | 2% | 1% | 0% | 0% / 0% / 0% | 4 | 7 | 11% | 5.2 / 7.7 | 10.3 / 5.4 |
| veteran | always-scoot+wind | 20% | 0% | 80% | 0% | 16 | 23 | 23% | 38% | 5.10 | 8.91 | 13% | 13% | 0% | 0% / 0% / 0% | 4 | 7 | 15% | 6.0 / 8.2 | 8.1 / 6.5 |
| veteran | half-scoot | 0% | 0% | 100% | 0% | 9 | 20 | 27% | 52% | 5.84 | 15.45 | 7% | 6% | 0% | 0% / 0% / 0% | 1 | 7 | 14% | 3.6 / 5.2 | 5.8 / 4.4 |
| veteran | half-scoot+wind | 10% | 0% | 90% | 0% | 11 | 16 | 22% | 55% | 5.90 | 14.11 | 12% | 12% | 0% | 0% / 0% / 0% | 2 | 5 | 13% | 5.3 / 4.8 | 5.2 / 5.0 |
