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

The two differ where the game misses its goal, or sits so near the edge that any change which reshuffles the match PRNG could cross it by luck. A band like that is a "no regression" band: today's value plus room for seed noise. **When a ticket reaches a goal, it should tighten the band to it in the same PR**, unless luck alone could then fail it.

The scooting profile on Standard, in v1, after Command Pips (#111), with the Radar Truck (#112), with Radar Masking (#106), with Chaff (#107), with three Command Pips (#135) and with the stronger Chaff (#136):

| Metric | v1 | #111 | #112 | #106 | #107 | #135 | Now | Band | Goal | |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|---|
| Win rate | 32% | 41% | 40% | 45% | 43% | 42% | 39% | 35 to 45% | same | met, so the goal is now the band |
| Median quiet run | 5 rounds | 4 rounds | 4 rounds | 4 rounds | 5 rounds | 4 rounds | 4 rounds | 5 or less | 3 or less | not met |
| p90 quiet run | 15 rounds | 8 rounds | 9 rounds | 9 rounds | 10 rounds | 8 rounds | 9 rounds | 11 or less | same | met, so the goal is now the band |
| No-fire turns | 17% | 1% | 1% | 1% | 2% | 2% | 1% | 12% or less | same | met, so the goal is now the band |

On other seeds the win rate averages about 41% (4,400 matches), with a median quiet run of 4 rounds and a median of 17 to 18 rounds.

**The scooting profile is the `shoot-and-scoot` bot since #111** (v1: `always-scoot`). A Manual Reload before firing now includes a Scoot, which `always-scoot` never uses, and reference bots must not change how they play.

## Changing a target

Changing a target is a reviewed diff to `targets.ts`. The owner accepts it by merging the PR.

- A mechanic or balance PR that means to move a number updates its target in the same PR and lists the change in the PR body.
- A PR that did not mean to move a number and fails the gate has found a side effect. Fix the change, not the band.
- Do not pick other seeds to get a pass.

## Seeds and sample sizes

The gate plays seeds from 21 up, the ones behind the December 2026 baselines. The nightly run plays four times as many, from seed 100001 up, plus the rest of the grid. A change tuned until the gate passes still has to hold on seeds it was not tuned on.

The same seeds always give the same table. The noise that matters is a different one: any change to the rules or the AI reshuffles the match PRNG, so every match of a cell is drawn again. The "by luck" column is the middle 99% of what a cell of the gate's size can show without any real change, resampled by seed from three times as many matches on seeds the gate does not play (10001 and up). It was measured for #111. The Radar Truck moved some middles by a few points (Recruit scooter and never-scoot up, Veteran vs Standard down), and the widths still hold.

| Cell | Gate matches | By luck | Why this count |
|---|--:|---|---|
| Standard, scooter | 800 | win rate 36 to 45%, median rounds 17 to 19, quiet run 4 (median) and 7 to 9 (p90), no-fire 1 to 2%, endgame drag 9 to 11 and 19 to 23 | Most targets read it, and it is the cell the game is tuned on |
| Recruit, scooter | 400 | win rate 72 to 83%, quiet run 2 to 3 and 6 to 8, no-fire 4 to 5% | Well clear of its limits |
| Recruit, never-scoot | 400 | win rate 15 to 27% | Clear of its 35% limit. Its matches are short |
| Veteran, scooter | 400 | win rate 14 to 23%, quiet run 4 and 7 to 9, no-fire 1% | Inside its 25% limit |
| Recruit mirror, Standard mirror | 400 each | North 43 to 60%, opening side 46 to 60% | Luck alone crosses the 42 to 58% band in up to 4 of 100 runs |
| Veteran mirror | 800 | North 45 to 53%, opening side 46 to 54% | Its opening side was slightly handicapped in v1, so it got the larger sample |
| Standard vs Recruit | 320 | 74 to 85% | Well clear of 60% |
| Veteran vs Standard | 320 | 63 to 76% | Clear of 60% |
| `chaff-opener`, `chaff-spare-pip` | 600 each | about ±5 points against the scooting profile | Level with it since #136. On 200 matches `chaff-spare-pip` read 8 points better, on 4,400 fresh ones 0.5. See the [report](./stronger-chaff-2026-12.md#the-gate) |
| `howitzer-only`, `mlrs-only` | 600 each | about ±6 points against the scooting profile | `mlrs-only` leads it by 5 points here and by 2 to 3 on fresh seeds (#135). See the [report](./gun-balance-2026-12.md#the-version-that-ships) |
| Each other exploit bot | 200 | about ±7 points against the scooting profile | Every bot adds to the gate's run time |

Mirror bands are wider than the 45 to 55% goal because 400 matches cannot tell 55% from 50% reliably. The nightly run plays 1,600 to 3,200 per mirror: read the goal column there.

A gate run is 8,240 matches and takes about 4 and a half minutes on 4 cores. Keep it there. If new bots or cells push it over, make room by lowering a count that has margin to spare.

## Reading a failure

The table names the cell, the metric, the measured value, the band and how far outside it is. The full report, an artifact of the run, has every harness column for the same matches.

To look closer, play the failing cell with more seeds:

```sh
npm run balance -- --bot shoot-and-scoot --wind on --difficulty standard --matches 800 --seed 21 --max-rounds 150 --audit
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

- [chaff-same-turn-lock-2026-12.md](./chaff-same-turn-lock-2026-12.md): capping Counter-Battery Lock at one step per Unit per turn so `Chaff → HE → Scoot` stays at L1 on Turn 1
- [overclock-2026-12.md](./overclock-2026-12.md): what an Overclock is worth with three Command Pips, and why it does not include a truck Scoot (#137)
- [stronger-chaff-2026-12.md](./stronger-chaff-2026-12.md): Chaff that leaves the Howitzer its shot and widens zones ×2, each alone and together (#136)
- [gun-balance-2026-12.md](./gun-balance-2026-12.md): three Command Pips, the Salvo price and the two-shell Howitzer, before and after (#135)
- [chaff-2026-12.md](./chaff-2026-12.md): Chaff, and the guns and the Overclock measured again (#107)
- [ridge-masking-2026-12.md](./ridge-masking-2026-12.md): Radar Masking, the retuned Standard AI, and the guns and the Overclock measured again (#106)
- [radar-truck-2026-12.md](./radar-truck-2026-12.md): the Radar Truck, High-Gain Overclock and Battery Silenced, before and after (#112)
- [command-pips-2026-12.md](./command-pips-2026-12.md): Command Pips, Manual Reload and the retuned Fair AI, before and after (#111)
- [playtest-baseline-2026-12.md](./playtest-baseline-2026-12.md): AI against AI, match shape and worst seeds (#121)
- [quiet-run-baseline-2026-12.md](./quiet-run-baseline-2026-12.md): quiet runs and no-fire turns (#119)
- [difficulty-2026-12.md](./difficulty-2026-12.md): separating the three difficulties (#75)
- [baseline-2026-12.md](./baseline-2026-12.md): the first baseline and the constants chosen from it (#57)
