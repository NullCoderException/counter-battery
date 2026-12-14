---
status: accepted
---

# Symmetric Fog of War and Masked Launch Origins

Both the human player and the AI consume the same filtered **Faction View** (full terrain, craters, wind, friendly units, destroyed opposing wrecks, and **Battlefield Intel** only—never living opposing unit coordinates), and the renderer hides opposing muzzle flashes and launch-origin flight segments so incoming fire is only visible in mid-to-terminal descent.

## Considered Options

- **Omniscient AI with artificial scatter**: Simpler initially, but risks feeling unfair when a player scoots out of danger and leaks true simulation state directly into AI logic.
- **Full enemy launch trajectories**: More dramatic visually, but lets a human player immediately pinpoint the exact opposing launch coordinate by eye, bypassing counter-battery radar uncertainty.
- **Render live opposing units on hit**: Higher immediate visual payoff, but weakens shoot-and-scoot secrecy compared to static **Impact Contact** markers anchored at the blast point.

## Consequences

- `src/sim/` must project a strict per-side **Faction View** and pass only that view to AI decision logic, keeping the simulation cleanly ready if Local Hotseat 2P or networked multiplayer is added post-v1.
- `src/render/` must clip or withhold opposing projectile launch segments and muzzle flashes under Fog of War, revealing incoming fire only after launch masking clears.
- Splash and direct hit feedback anchor to the impact/crater coordinate (with no floating HP bar on hidden units), preventing grazing splash damage from snapping onto an opposing unit's hidden hull.
