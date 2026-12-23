# How balance is checked

Fun in this game comes from balance, so automated playtesting is the main evidence for it and the owner's own play adds to it. Three pieces do the work:

| Piece | Where | Job |
|---|---|---|
| Targets | [`scripts/balance/targets.ts`](../../scripts/balance/targets.ts) | Says what shape the game should keep, as numbers |
| Gate | `npm run balance:check`, the `Balance gate` job in `ci.yml` | Fails a pull request that moves a number out of its band |
| Nightly run | `playtest-nightly.yml` | Checks the same targets on seeds the gate never plays, lists the worst matches, and plays five rounds in a real browser |

## Bands and goals

- A **band** is what the gate enforces.
- A **goal** is where the owner wants the number when the band is wider than that. It is printed as met or not met, and never fails anything.

The two differ where v1 misses its goal, or sits so near the edge that any change which reshuffles the match PRNG could cross it by luck. A band like that is a "no regression" band: today's value plus room for seed noise. **When a ticket reaches a goal, it should tighten the band to it in the same PR.**

Goals that v1 does not meet, all for the scooting profile on Standard:

| Metric | v1 | Band | Goal |
|---|--:|--:|--:|
| Win rate | 32% | 27 to 45% | 35 to 45% |
| Median quiet run | 5 rounds | 7 or less | 3 or less |
| p90 quiet run | 15 rounds | 17 or less | 11 or less |
| No-fire turns | 17% | 20% or less | 12% or less |

The win rate is a real miss, not bad luck on these seeds: another 5,400 matches on other seeds also gave about 32%, and the first 3,200 nightly matches gave 33.9%. The opening side of a Veteran mirror (goal 45 to 55%) really is close to its edge too: 9,600 other matches gave 45.1 to 47.2% per sample.

## Changing a target

Changing a target is a reviewed diff to `targets.ts`. The owner accepts it by merging the PR.

- A mechanic or balance PR that means to move a number updates its target in the same PR and lists the change in the PR body.
- A PR that did not mean to move a number and fails the gate has found a side effect. Fix the change, not the band.
- Do not pick other seeds to get a pass.

## Seeds and sample sizes

The gate plays seeds from 21 up, the ones behind the December 2026 baselines. The nightly run plays four times as many, from seed 100001 up, plus the rest of the grid. A change tuned until the gate passes still has to hold on seeds it was not tuned on.

The same seeds always give the same table. The noise that matters is a different one: any change to the rules or the AI reshuffles the match PRNG, so every match of a cell is drawn again. The "by luck" column is the middle 99% of what a cell of the gate's size can show without any real change, resampled by seed from three times as many matches on seeds the gate does not play (10001 and up).

| Cell | Gate matches | By luck | Why this count |
|---|--:|---|---|
| Standard, scooter | 800 | win rate 28 to 36%, median rounds 21 to 24, quiet run 5 to 6 (median) and 13 to 15 (p90), no-fire 17 to 19%, endgame drag 13 to 15 and 31 to 40 | Most targets read it, and it is the cell the game is tuned on |
| Recruit, scooter | 400 | win rate 65 to 76%, quiet run 4 to 5 and 9 to 12, no-fire 7 to 12% | 10 points clear of its 60% limit |
| Veteran, scooter | 400 | win rate 15 to 24%, quiet run 4 to 5 and 9 to 11, no-fire 16 to 19% | Just inside its 25% limit |
| Recruit mirror, Standard mirror | 400 each | North 44 to 59%, opening side 41 to 57% | Enough for a 42 to 58% band. Standard mirrors are the slowest matches to play |
| Veteran mirror | 800 | North 49 to 57%, opening side 42 to 50% | Its opening side really is handicapped, so it needs the larger sample |
| Standard vs Recruit, Veteran vs Standard | 320 each | 73 to 85% and 64 to 76% | Both are well clear of 60% |
| Each exploit bot | 200 | about ±7 points against the reference | Every bot adds to the gate's run time |

Mirror bands are wider than the 45 to 55% goal because 400 matches cannot tell 55% from 50% reliably. The nightly run plays 1,600 to 3,200 per mirror: read the goal column there.

A gate run is 3,840 matches and takes about 2 minutes on 4 cores. Keep it under 3. If new bots or cells push it over, make room by lowering a count that has margin to spare.

## Reading a failure

The table names the cell, the metric, the measured value, the band and how far outside it is. The full report, an artifact of the run, has every harness column for the same matches.

To look closer, play the failing cell with more seeds:

```sh
npm run balance -- --scoot always --difficulty standard --matches 800 --seed 21 --max-rounds 150 --audit
```

`balance:check` also takes `--ruleset` and `--overrides`, to see which targets a candidate set of constants would break before anyone edits the contracts.

If only the nightly run fails, the change was probably tuned to the gate's seeds, or a number drifted to the edge of its band.

## From a play note to a check

The nightly report ends with the worst seeds of each cell: the longest quiet runs, matches and endgames. That is the owner's reading list. Open one with `?seed=<seed>`.

Every play note on #113 becomes one of these, so that it is tested from then on:

- **"This stretch was dull"** is a number. If a metric already shows it, add or tighten a target. If none does, add the metric to `match-log.ts` first.
- **"I can win by always doing X"** is a bot. Register it in [`bots.ts`](../../scripts/balance/bots.ts). The gate picks up every registered bot and fails if it wins more than 7 points above the scooting profile on Standard.
- **"This was confusing"** cannot be measured here. It becomes a UX or design ticket.

## Reports

- [playtest-baseline-2026-12.md](./playtest-baseline-2026-12.md): AI against AI, match shape and worst seeds (#121)
- [quiet-run-baseline-2026-12.md](./quiet-run-baseline-2026-12.md): quiet runs and no-fire turns (#119)
- [difficulty-2026-12.md](./difficulty-2026-12.md): separating the three difficulties (#75)
- [baseline-2026-12.md](./baseline-2026-12.md): the first baseline and the constants chosen from it (#57)
