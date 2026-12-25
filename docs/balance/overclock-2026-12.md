# High-Gain Overclock (December 2026)

Issue: #137 (roadmap #58). Measured on 2026-12-25 on `main` after [stronger Chaff](./stronger-chaff-2026-12.md) (#136). **No rule changed**: the owner chose on 2026-12-25 to keep the Overclock as it is. The rule is in [ADR-0007](../adr/0007-physical-counter-battery-radar.md).

## The short version

- #137 proposed that an Overclock include a Scoot of the Radar Truck, because it was not worth its Command Pip. That was measured with two Pips a turn.
- **With three Pips it costs nothing to use with care on Standard and Recruit.** On Veteran it still costs about 4 points.
- **The proposed rule overshoots.** In a prototype, the player who Overclocks wins 52% on Standard and the one who never does wins 30%, so it stops being a choice.
- The 4-point gain in the [#135 report](./gun-balance-2026-12.md) (1,000 matches) did not hold up on more matches.

## The game as it is

Wind corrected, fresh seeds. `radar-operator` Overclocks with care, `shoot-and-scoot` never does, and otherwise they play the same turn. "Noise" is the 95% margin on the difference.

| Difficulty | Matches each | Overclocks with care | Never Overclocks | Difference | Noise | Truck lost, with care | Truck lost, never |
|---|--:|--:|--:|--:|--:|--:|--:|
| Recruit | 2,000 | 67.8% | 67.3% | +0.5 | ±2.9 | 32% | 8% |
| Standard | 6,000 | 42.6% | 41.1% | +1.4 | ±1.8 | 54% | 4% |
| Veteran | 2,000 | 13.6% | 17.9% | −4.3 | ±2.3 | 72% | 2% |

- Standard is two seed sets of 3,000: 41.3% against 41.4%, and 43.8% against 40.8%.
- `overclock-spammer`, which Overclocks every turn, wins 18.0% on Standard (2,000 matches) and loses its truck in 99% of them.
- The other radar exploit bots stay behind as well: `dish-hunter` 32.4% and `overclock-waiter` 23.2%.
- The EM Origin Zone gives the opponent a real chance at the truck: careful use loses it in about half of the matches on Standard.

## The proposed rule, prototyped

The Pip that buys the Overclock also gave the truck its Movement Budget. The Fair AI and both bots that Overclock drove the truck away with it. The AI was not retuned.

| Difficulty | Matches each | Overclocks with care | Never Overclocks | Difference |
|---|--:|--:|--:|--:|
| Standard | 2,000 | 52.3% | 29.5% | +23 |
| Veteran | 1,000 | 23.0% | 14.2% | +9 |

- On Standard the AI Overclocked in about half of its turns (18% now), and `radar-operator` in 47% (15% now).
- `overclock-spammer` rose from 18.0% to 32.6%, ahead of the player who never Overclocks.
- Shipping it would have needed new prices or a retuned AI, or both.

## Limits

These are scripted players. They show what a Pip buys, not how the Overclock feels to use. If it should matter more on Veteran, a weaker buff is the thing to try. None was measured.

## Reproduce

```sh
npm run balance -- --bot shoot-and-scoot,radar-operator --wind on --difficulty standard --matches 3000 --seed 800001 --max-rounds 150
npm run balance -- --bot shoot-and-scoot,radar-operator --wind on --difficulty standard --matches 3000 --seed 900001 --max-rounds 150
npm run balance -- --bot shoot-and-scoot,radar-operator --wind on --difficulty recruit,veteran --matches 2000 --seed 800001 --max-rounds 150
npm run balance -- --bot overclock-spammer,overclock-waiter,dish-hunter --wind on --difficulty standard --matches 2000 --seed 800001 --max-rounds 150
```

The prototype is not in the repository. It adds the truck's `movementBudgetMeters` to its `remainingBudgetMeters` when `overclock_radar` resolves in `src/sim/engine.ts`, counts the truck as clear of its zone in the AI's plan, and has the bots Scoot the truck once their Pips are spent.
