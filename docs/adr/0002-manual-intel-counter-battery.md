---
status: accepted
---

# Manual Intel-Driven Counter-Battery Without Offset Leakage

> Still accepted. [ADR-0006](./0006-battery-command-pips.md) replaced **Activation** and **Reload Cooldown**, and restates the two arguments below that lean on them. [ADR-0007](./0007-physical-counter-battery-radar.md) ties detection to a Unit and adds the first Electronic Warfare stance deferred below.

Counter-battery in v1 is strictly manual and intel-driven—firing emits a **Radar Signature** that plots a randomly offset **Origin Zone** on the opposing **Faction View** for manual targeting on the opponent's turn—and the active shooter sees only a friendly scoot-clearance ring centered on their own firing coordinate rather than the opponent's exact offset Origin Zone.

## Considered Options

- **Automated Counter-Battery Overwatch / Reaction Fire**: Adds dramatic immediate retaliation, but conflicts with single-unit **Activation** pacing, complicates post-fire **Scoot** timing (firing before scoot punishes shooting unfairly; firing after scoot routinely misses), and removes manual artillery aiming from counter-battery shots.
- **Show exact opposing Origin Zone to the shooter**: Makes escape boundaries obvious, but breaks **Fog of War** symmetry and allows micro-scooting across the near edge of a randomly biased circle.
- **Fixed-radius Origin Zones without tightening**: Simpler state model, but lets a low-signature **Howitzer** (which has no **Reload Cooldown**) camp behind cover indefinitely without pressure to scoot.

## Consequences

- `src/sim/` tracks per-Unit **Counter-Battery Lock** state (3 progressive tightening levels) and last firing coordinates internally, resetting lock spatially only when the Unit fires from beyond its scoot clearance distance.
- `src/sim/` generates each **Origin Zone** deterministically via PRNG with its center clamped inside playable map bounds while strictly preserving the invariant that the true firing coordinate lies within the circle.
- `src/render/` renders opposing **Origin Zones** with Unit-class tags and turn-age staleness tiers, while showing the active shooter only their own centered scoot-clearance ring.
- Automated Overwatch / Electronic Warfare counter-battery stances remain deferred to post-v1 / Phase 3.
