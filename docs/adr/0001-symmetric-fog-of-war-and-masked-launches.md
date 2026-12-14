---
status: accepted
---

# Symmetric Fog of War and Masked Launch Origins

Both the human player and the AI consume the same filtered **Faction View** (full terrain, craters, wind, friendly units, destroyed opposing wrecks, and **Battlefield Intel** only—never living opposing unit coordinates), and the renderer hides opposing muzzle flashes and launch/mid-flight trajectory segments so incoming fire is visible only during its final terminal descent window.

## Considered Options

- **Omniscient AI with artificial scatter**: Simpler initially, but risks feeling unfair when a player scoots out of danger and leaks true simulation state directly into AI logic.
- **Full enemy launch trajectories**: More dramatic visually, but lets a human player immediately pinpoint the exact opposing launch coordinate by eye, bypassing counter-battery radar uncertainty.
- **Render live opposing units on hit**: Higher immediate visual payoff, but weakens shoot-and-scoot secrecy compared to static **Impact Contact** markers anchored at the blast point.

## Consequences

- `src/sim/` must project a strict per-side **Faction View** and pass only that view to AI decision logic, keeping the simulation cleanly ready if Local Hotseat 2P or networked multiplayer is added post-v1.
- `src/render/` must clip or withhold opposing projectile launch and mid-flight segments (including apex) and muzzle flashes under **Fog of War**, revealing incoming fire only during its terminal descent window so coarse incoming direction reads naturally without exposing midpoint launch range.
- **Splash** and direct hit feedback against **Hidden** opposing **Units** anchor strictly to the impact/crater coordinate using coarse qualitative hit bands (`Direct Hit`, `Heavy Splash`, `Light Splash`) with no exact enemy damage numbers and no floating enemy HP bar—preventing **MLRS** **Salvo** trilateration, exact enemy HP counting, or visual snapping onto a hidden hull.
