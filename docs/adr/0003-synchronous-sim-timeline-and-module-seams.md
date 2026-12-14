---
status: accepted
---

# Synchronous Simulation Timeline and Four-Module Seam Topology

Counter-Battery separates v1 into four top-level modules (`src/sim/`, `src/render/`, `src/ui/`, and a thin `src/app/` coordinator) communicating through zero-dependency contracts split into `src/contracts/sim.ts` and `src/contracts/client.ts`. `src/sim/` exposes a single encapsulated `MatchEngine` that hides raw match state behind **Faction View** projections and resolves turns synchronously into timestamped, launch-masked `ResolutionTimeline` scripts carrying per-impact `CraterPatch` terrain diffs for `src/render/` to animate on its local clock.

## Considered Options

- **Real-time `sim.tick(dt)` during projectile flight**: Tightly couples simulation advancement to frame pacing, slows Vitest soak tests, and makes animation skipping, deterministic replay, and chronological **MLRS** **Salvo** testing harder.
- **Three-module pub/sub (`sim`, `render`, `ui`) without `src/app/`**: Avoids a fourth directory, but spreads ephemeral interaction state (draft aim, Aim/Scoot mode, last-shot memory, camera yaw, playback locks) across `render` and `ui` and couples them together during Phase 1 parallel builds.
- **Unmasked raw `MatchState` reducer with crater parameters in events**: Simpler initial types, but forces callers to remember to project **Faction View** (weakening ADR-0001 guarantees) and duplicates crater deformation math in `src/render/`.

## Consequences

- **Structural ADR-0001 enforcement**: `src/app/`, `src/render/`, and `src/ui/` never receive unmasked opposing **Unit** coordinates, exact enemy damage numbers, or hidden AI launch origins; `src/sim/` pre-masks incoming AI projectiles to their final terminal descent window (`visibleFromTime = Math.max(0, Math.max(0.8 * flightTime, impactTime - 0.9))`, never starting at the apex) before emitting `ResolutionTimeline`. This guarantees hidden enemy state never enters client code or UI while letting the short terminal streak hint naturally at coarse incoming direction without exposing midpoint launch range.
- **Zero-drift terrain sync**: `src/render/` applies each `CraterPatch` dirty rect at its exact visual impact timestamp during playback, and `src/app/` defers authoritative `renderer.syncView(postShotView)` until playback finishes so craters never appear before impacts and visuals never drift from `Float32Array` collision state.
- **Parallel Phase 1 buildability**: Landing `src/contracts/sim.ts` and `src/contracts/client.ts` in Phase 0—backed by automated static import-seam checks—and validating them through a thin Phase 0.5 end-to-end walking skeleton before freezing contracts lets `src/sim/`, `src/render/`, `src/ui/`, and `src/app/` fan out in parallel with zero `render ↔ ui` coupling and zero `Three.js` imports in `src/sim/` or `src/ui/` (any later contract change lands in a small standalone contract PR first).
- **Presentation timing responsibility**: `src/render/` emits playback cues (`onCue`) so `src/app/` triggers HUD toasts, `Incoming Fire!` status pills, and intel highlights at visual milestones rather than immediately when `src/sim/` resolves synchronously.
