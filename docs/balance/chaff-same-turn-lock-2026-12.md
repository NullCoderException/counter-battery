# Same-Turn Chaff Lock Rule (December 2026)

Follow-up to [stronger Chaff](./stronger-chaff-2026-12.md) (#136). Measured on 2026-12-26 on the `feat/chaff-same-turn-lock` branch. The rule is in [ADR-0007](../adr/0007-physical-counter-battery-radar.md).

## The short version

- **The problem**: after #136 left the Howitzer its Fire Action when firing Chaff, `Chaff (1 ◆) → HE (1 ◆) → Scoot (1 ◆)` fit in one turn—but firing HE from the same spot immediately stepped Counter-Battery Lock to **L2** (`0.65×`) on Turn 1, undercutting Chaff's `×2.0` widening down to `1.30×` (`46.8 m` instead of `72 m`) and firing the "Counter-Battery Lock rose: staying put..." coaching hint on Turn 1.
- **The rule**: **Counter-Battery Lock steps at most once per Unit per turn** (`COUNTER_BATTERY_CONFIG.sameTurnLockEscalation = false`). Same-turn `Chaff → HE` (or `HE → Chaff` / `Chaff → Chaff`) still plots and replaces the Howitzer's Origin Zone and updates `lastFiredPosition`, but stays at that turn's Lock Level (`L1` on Turn 1, giving the full `72 m` cloud-widened zone; `L2` on Turn 2 if the Howitzer stayed put across turns, never jumping straight to `L3`). Clearing the scoot-clearance ring between emissions still resets Lock to `L1`.
- **Balance impact**: none outside noise. On 2,000 fresh Standard matches per bot, every profile moves by at most 1 percentage point (well inside the ±3 point 95% margin), `chaff-camper` stays at 5%, and all 38 gate targets pass without touching `scripts/balance/targets.ts`.

## Before and after on fresh seeds

Standard, wind corrected, fresh seeds `50001..52000`, 2,000 matches per cell, cap 150 rounds. A difference between two cells is good to about ±3 points.

| Bot | Before (`sameTurnLockEscalation: true`) | After (`sameTurnLockEscalation: false`) | Delta | Median rds (before / after) | Quiet run med/p90 (before / after) | AI dmg/turn (before / after) |
|---|--:|--:|--:|--:|--:|--:|
| `shoot-and-scoot` (no Chaff) | 39% | 38% | −1 pp | 18 / 18 | 4/9 / 4/9 | 8.87 / 8.89 |
| `chaff-opener` | 39% | 39% | 0 pp | 17 / 17 | 4/9 / 4/9 | 9.22 / 9.13 |
| `chaff-spare-pip` | 42% | 41% | −1 pp | 18 / 18 | 4/8 / 4/9 | 8.76 / 8.70 |
| `chaff-screener` | 47% | 46% | −1 pp | 18 / 18 | 4/9 / 4/9 | 8.37 / 8.35 |
| `chaff-camper` (exploit) | 5% | 5% | 0 pp | 7 / 7 | 1/2 / 1/2 | 27.33 / 26.67 |

- Relative to `shoot-and-scoot`, `chaff-opener` stays level (`0` before, `+1` after), `chaff-spare-pip` stays at `+3`, and `chaff-screener` stays at `+8`.
- `chaff-camper` stays crushed at 5% win rate (95% losses, median 7 rounds): capping Lock at one step per turn does not reward camping.
- `AI dmg/turn` nudges down slightly against all three bots that fire Chaff (`chaff-opener` 9.22 → 9.13, `chaff-spare-pip` 8.76 → 8.70, `chaff-camper` 27.33 → 26.67), matching the wider Turn-1 `L1` cloud-screened zone (`72 m` vs `46.8 m`).

## Veteran mirror sanity check

Veteran vs. Veteran, sides swapped, fresh seeds `50001..50400` (800 matches each, ±3.5 points):

| Ruleset | North win | Opening side win | Median rds | Quiet run (med / p90) | Chaff turns |
|---|--:|--:|--:|--:|--:|
| Before (`sameTurnLockEscalation: true`) | 54.0% | 51.2% | 19 | 4 / 8 | 5% |
| After (`sameTurnLockEscalation: false`) | 53.4% | 52.4% | 19 | 4 / 8 | 5% |

Both North and opening-side win rates stay comfortably inside the 45% to 55% goal.

## The gate

`npm run balance:check` passes all 38 targets on gate seeds `21..820` with no changes to `scripts/balance/targets.ts`:

- `Standard, scooter`: 39.1% (band 35.0% to 45.0%)
- `Standard, chaff-opener`: 39.7% (limit 46.1%, +6.5 pts margin)
- `Standard, chaff-spare-pip`: 39.8% (limit 46.1%, +6.3 pts margin)
- `Standard, chaff-camper`: 6.5% (limit 46.1%, +39.6 pts margin)
- `Veteran mirror` opening side win rate: 57.0% on gate seeds (band 42.0% to 58.0%; 52.4% on 800 fresh matches above, consistent with PRNG reshuffling noted in #136).

## Reproduce

```sh
# Standard bots: after (baseline) vs before (custom override)
npm run balance -- --bot shoot-and-scoot,chaff-opener,chaff-spare-pip,chaff-screener,chaff-camper --wind on --difficulty standard --matches 2000 --seed 50001 --max-rounds 150 --overrides '{"counterBattery":{"sameTurnLockEscalation":true}}'

# Veteran mirror sanity check
npm run balance -- --mode ai-vs-ai --swap-sides --matchup veteran:veteran --matches 400 --seed 50001 --max-rounds 150 --overrides '{"counterBattery":{"sameTurnLockEscalation":true}}'
```
