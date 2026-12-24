---
status: accepted
---

# Side-Neutral MatchEngine Contract and External AI Commander

> Still accepted. [ADR-0006](./0006-battery-command-pips.md) bumped `MatchSnapshot` to v3, lets a turn's recap hold more than one **Fire Action**, and gave `diagnoseAiHoldFire` a third argument.

Revises [ADR-0003](./0003-synchronous-sim-timeline-and-module-seams.md)'s `MatchEngine` port while keeping ADR-0003 accepted for the module-seam topology, synchronous timelines, and `CraterPatch` terrain diffs.

`MatchEngine` becomes a pure, side-neutral rules and state machine so 1P-vs-AI, Local Hotseat 2P (#68), scripted bot duels, and AI-vs-AI balance runs all drive the same port:

- **Side identity & turn clock**: `FactionSide` is `'north' | 'south'` (matching the frozen `-Z` North / `+Z` South battlefield axes), with default **Unit** IDs `'north-howitzer'`, `'north-mlrs'`, `'south-howitzer'`, and `'south-mlrs'`. `MatchConfig` accepts optional `startingSide?: FactionSide` (default `'north'`); `turnNumber` increments when `oppositeSide(startingSide)` ends its turn.
- **Rosters and Unit IDs (issue #120)**: `MatchConfig.rosters` optionally lists each side's Unit classes, defaulting to `['howitzer', 'mlrs']`. A Unit's ID is `<side>-<class>` for the first of its class in the roster and `<side>-<class>-<n>` from the second on (`'north-mlrs-2'`), so the default IDs above never change. [ADR-0007](./0007-physical-counter-battery-radar.md) adds a Radar Truck to the default roster, with the IDs `'north-radar'` and `'south-radar'`.
- **Explicit-side single-viewer `dispatch`**: `dispatch(side: FactionSide, command: TurnCommand)` requires an explicit acting side, rejects wrong-turn calls with `'not_active_side'`, and always returns `{ ok: true, timeline, view }` projected strictly for `side`. `stepAiTurn()` is removed from `MatchEngine`.
- **Engine-assembled opposing turn recap**: As a turn resolves, `MatchEngine` accumulates the opposing side's **ADR-0001** terminal-masked recap (ignoring opposing **Scoots**, rebasing opposing launches to their terminal descent window after `TIMELINE_CONFIG.preFireBeatSec`, or emitting `turn_held_fire` with `TIMELINE_CONFIG.heldFireBeatSec` when no **Fire Action** occurred) and exposes it via a pure read `getIncomingTimeline(viewerSide: FactionSide): ResolutionTimeline | null`. The read returns non-null strictly for the side opposing the most recently concluded turn (via `end_turn` or a match-ending `fire`), and `MatchSnapshot` v2 persists pending/last opposing timeline state so mid-turn snapshot/restore stays lossless.
- **Side-neutral outcomes & stats**: `MatchOutcome` reports `{ winner: FactionSide | null; stats: MatchSummaryStats }` (`null` for a Draw, when both Batteries are **Battery Silenced** at once), and `MatchSummaryStats` reports per-side counters and surviving Units under `bySide: Readonly<Record<FactionSide, SideSummaryStats>>`.
- **External Fair AI Commander**: AI decision logic is extracted out of `MatchEngine` into an external `src/sim` export (`createAiCommander({ side, difficulty?, seed })`, `restoreAiCommander(snapshot)`) that owns its own side-salted `sfc32` PRNG and `AiCommanderSnapshot`, observes only `engine.getFactionView(side)`, and submits ordinary `engine.dispatch(side, ...)` commands (`playTurn(engine)`). `difficulty` is removed from `MatchConfig`, `FactionView`, and `MatchSnapshot` (with `diagnoseAiHoldFire(view, difficulty)` taking `difficulty` explicitly).

## Considered Options

- **Keeping `'player' | 'ai'` as slot names or renaming to `'alpha' | 'bravo'`**: Retaining `'player' | 'ai'` leaks 1P assumptions into Hotseat 2P, **Revealed History**, and AI-vs-AI harness output; `'alpha' | 'bravo'` adds an arbitrary label layer on top of the fixed `-Z`/`+Z` compass geometry that `'north' | 'south'` already names directly.
- **Keeping a side-parameterized `stepAiTurn(side)` inside `MatchEngine`**: Simplifies single-snapshot serialization, but keeps AI difficulty and epistemic memory inside `InternalMatchState` even for PvP matches and leaves AI isolation from hidden state enforced only by convention rather than by the public port.
- **Returning dual per-command timelines on `dispatch` (or `opposingTimeline` on `DispatchResult`)**: Forces `src/app/` to buffer opposing fire timelines across a turn, merge `turn_ended`, and synthesize held-fire beats in both Hotseat and 1P-vs-AI, and hands the opposing side's projection to the acting caller.
- **Implicit active-side `dispatch(command)`**: Drops the wrong-turn check, allowing a stale UI click during a Hotseat hand-off or AI turn to act for the other **Battery**.
- **Keeping `MatchSnapshot` v1 compatibility shims and shared world/AI PRNG**: No persisted user snapshots exist (snapshots are in-memory only for tests and fixtures), so keeping `'player'`/`'ai'` shims adds dead code; sharing `state.prng` couples AI decision rolls to wind shifts and breaks symmetry in AI-vs-AI matches.

## Consequences

- **Structural ADR-0001 enforcement for the AI**: Because `AiCommander` operates strictly through `getFactionView(side)` and `dispatch(side, ...)`, it cannot read `InternalMatchState` or opposing **Faction Views**. A static import rule in `tests/architecture/import-seams.test.ts` enforces that `src/sim/ai-commander.ts` never imports `engine.ts`, `snapshot.ts`, or `history.ts`.
- **Unified 1P-vs-AI and Hotseat 2P playback**: Both modes animate the acting side's own `move` and `fire` timelines from `dispatch` and animate the opposing turn recap from `getIncomingTimeline(viewerSide)`. `preFireBeatSec` (`0.8`) and `heldFireBeatSec` (`1.25`) move out of `AiDifficultyConfig` into `TIMELINE_CONFIG`, and `'ai_held_fire'` becomes `'turn_held_fire'` (`TurnHeldFireEvent` with `side: FactionSide`), with matching side-neutral cue and phase names in `src/contracts/client.ts`.
- **Independent AI PRNG & seed behavior**: Terrain, spawns, and Turn 1 wind stay identical for a given match seed, while AI decision rolls (and subsequent turn wind shifts relative to pre-ADR-0005 matches) run on the commander's own deterministic, side-salted `sfc32` stream so AI decisions never perturb simulation randomness.
- **Clean breaking cutover (`MatchSnapshot` v2)**: `MatchSnapshot` bumps to `version: 2`, dropping `difficulty` and `aiMemory` and keying per-side collections (`deploymentZones`, `originZones`, `impactContacts`, `RevealedTurnRecord.intelIssued`) by `FactionSide`. `src/app/` owns match mode and active AI difficulty display for `HudState`.
- **Symmetric balance harness**: `scripts/balance/` can mount scripted profiles or `AiCommander` instances (with independent difficulties and optional `startingSide` swaps) on either side through the same `src/sim` entry point.
