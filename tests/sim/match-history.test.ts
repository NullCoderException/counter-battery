import { describe, expect, it } from 'vitest';
import type {
  JsonObject,
  MatchEngine,
  MatchOutcome,
  ResolutionTimeline,
  RevealedFireAction,
  RevealedMatchHistory,
} from '../../src/contracts/sim';
import { createMatch, restoreMatch, solveAimForTarget } from '../../src/sim';

interface TrueUnit {
  readonly id: string;
  readonly side: 'player' | 'ai';
  readonly x: number;
  readonly z: number;
  readonly hp: number;
}

function trueUnits(engine: MatchEngine): TrueUnit[] {
  // Test-only: the snapshot is the authoritative state, used here to script accurate fire.
  return (engine.exportSnapshot().state.units as unknown as TrueUnit[]).map((u) => ({
    id: u.id,
    side: u.side,
    x: u.x,
    z: u.z,
    hp: u.hp,
  }));
}

interface ScriptedRun {
  readonly timelines: ResolutionTimeline[];
  readonly outcome: MatchOutcome | null;
  /** `getRevealedHistory()` sampled after every command and AI step while the match was live. */
  readonly midMatchReads: (RevealedMatchHistory | null)[];
  readonly shotsDispatched: { player: number; ai: number };
  readonly scootsDispatched: number;
}

/** Plays a deterministic match: scoot a little, fire at the nearest living enemy, end turn. */
function playScriptedMatch(engine: MatchEngine, maxRounds = 80): ScriptedRun {
  const timelines: ResolutionTimeline[] = [];
  const midMatchReads: (RevealedMatchHistory | null)[] = [];
  const shotsDispatched = { player: 0, ai: 0 };
  let scootsDispatched = 0;
  const sample = (): void => {
    if (engine.isMatchOver() === null) midMatchReads.push(engine.getRevealedHistory());
  };

  for (let round = 0; round < maxRounds && engine.isMatchOver() === null; round += 1) {
    const view = engine.getFactionView('player');
    const shooter = view.friendlyUnits.find((u) => u.hp > 0 && u.reloadCooldownTurns === 0);
    const target = trueUnits(engine).find((u) => u.side === 'ai' && u.hp > 0);
    if (shooter && target) {
      if (round % 3 === 1) {
        const moved = engine.dispatch({
          type: 'move',
          unitId: shooter.id,
          destination: { x: shooter.position.x + 2, z: shooter.position.z + 1 },
        });
        if (moved.ok) {
          timelines.push(moved.timeline);
          scootsDispatched += 1;
        }
        sample();
      }
      const solved = solveAimForTarget(
        engine.getFactionView('player'),
        shooter.id,
        { x: target.x, y: 0, z: target.z },
        45,
      );
      const fired = engine.dispatch({
        type: 'fire',
        unitId: shooter.id,
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      if (fired.ok) {
        timelines.push(fired.timeline);
        shotsDispatched.player += 1;
      }
      sample();
    }
    if (engine.isMatchOver() !== null) break;
    const ended = engine.dispatch({ type: 'end_turn' });
    if (ended.ok) timelines.push(ended.timeline);
    sample();
    const ai = engine.stepAiTurn();
    timelines.push(ai.timeline);
    if (ai.timeline.events.some((e) => e.type === 'projectile_launched')) {
      shotsDispatched.ai += 1;
    }
    sample();
  }
  return { timelines, outcome: engine.isMatchOver(), midMatchReads, shotsDispatched, scootsDispatched };
}

const CONFIG = { seed: 64, difficulty: 'standard', archetype: 'central_ridge_passes' } as const;

function fireActions(history: RevealedMatchHistory, side: 'player' | 'ai'): RevealedFireAction[] {
  return history.turns
    .flatMap((t) => t.actions)
    .filter((a): a is RevealedFireAction => a.type === 'fire' && a.side === side);
}

describe('revealed match history (issue #64)', () => {
  it('returns null on every turn of a full match and the history only after the outcome', () => {
    const engine = createMatch(CONFIG);
    expect(engine.getRevealedHistory()).toBeNull();
    const run = playScriptedMatch(engine);

    expect(run.outcome).not.toBeNull();
    expect(run.midMatchReads.length).toBeGreaterThan(4);
    expect(run.midMatchReads.every((h) => h === null)).toBe(true);

    const history = engine.getRevealedHistory();
    expect(history).not.toBeNull();
    expect(history!.outcome).toEqual(run.outcome);
  });

  it('records true final positions and HP, every shot, and every scoot', () => {
    const engine = createMatch(CONFIG);
    const startUnits = trueUnits(engine);
    const run = playScriptedMatch(engine);
    const history = engine.getRevealedHistory()!;

    expect(
      history.initialUnits.map((u) => ({ id: u.unitId, side: u.side, ...u.position, hp: u.hp })),
    ).toEqual(startUnits);

    const lastTurn = history.turns[history.turns.length - 1]!;
    expect(
      lastTurn.unitsAtEnd.map((u) => ({ id: u.unitId, side: u.side, ...u.position, hp: u.hp })),
    ).toEqual(trueUnits(engine));

    const stats = run.outcome!.stats;
    expect(fireActions(history, 'player')).toHaveLength(run.shotsDispatched.player);
    expect(fireActions(history, 'player')).toHaveLength(stats.playerShotsFired);
    expect(fireActions(history, 'ai')).toHaveLength(run.shotsDispatched.ai);
    expect(fireActions(history, 'ai')).toHaveLength(stats.aiShotsFired);

    const playerScoots = history.turns
      .flatMap((t) => t.actions)
      .filter((a) => a.type === 'scoot' && a.side === 'player');
    expect(playerScoots).toHaveLength(run.scootsDispatched);
    expect(run.scootsDispatched).toBeGreaterThan(0);
  });

  it('keeps AI fire unmasked: true launch point, full flight and impact for every projectile', () => {
    const engine = createMatch(CONFIG);
    playScriptedMatch(engine);
    const history = engine.getRevealedHistory()!;
    const aiShots = fireActions(history, 'ai');
    expect(aiShots.length).toBeGreaterThan(0);

    let craterPatches = 0;
    for (const turn of history.turns) {
      for (const action of turn.actions) {
        if (action.type !== 'fire') continue;
        expect(action.projectiles.length).toBe(action.unitClass === 'mlrs' ? 6 : 1);
        for (const p of action.projectiles) {
          expect(p.origin).toEqual(action.launchPoint);
          expect(p.impactTimeSec).toBeGreaterThan(p.launchTimeSec);
          expect(Math.hypot(p.initialVelocity.x, p.initialVelocity.y, p.initialVelocity.z)).toBeGreaterThan(1);
          expect(p.craterPatch === null).toBe(p.outOfBounds);
          if (p.craterPatch) craterPatches += 1;
        }
      }
    }
    expect(craterPatches).toBe(history.outcome.stats.cratersCarved);

    // Every Fire Action issues exactly one Origin Zone to the other side.
    for (const side of ['player', 'ai'] as const) {
      const issued = history.turns.flatMap((t) => t.intelIssued[side].originZones);
      const opposingShots = fireActions(history, side === 'player' ? 'ai' : 'player');
      expect(issued).toHaveLength(opposingShots.length);
    }
  });

  it('does not change outcomes or timelines: recording on and off play out identically', () => {
    const recorded = createMatch(CONFIG);
    const unrecorded = createMatch({ ...CONFIG, recordHistory: false });
    const a = playScriptedMatch(recorded);
    const b = playScriptedMatch(unrecorded);

    expect(a.outcome).not.toBeNull();
    expect(b.outcome).toEqual(a.outcome);
    expect(b.timelines).toEqual(a.timelines);
    expect(unrecorded.exportSnapshot().prngState).toEqual(recorded.exportSnapshot().prngState);
    expect(unrecorded.getRevealedHistory()).toBeNull();
    expect(recorded.getRevealedHistory()).not.toBeNull();
  });

  it('survives a snapshot round-trip mid-match and still reveals nothing until the end', () => {
    const uninterrupted = createMatch(CONFIG);
    playScriptedMatch(uninterrupted);
    const expected = uninterrupted.getRevealedHistory()!;

    const first = createMatch(CONFIG);
    playScriptedMatch(first, 3);
    expect(first.isMatchOver()).toBeNull();
    const snapshot = JSON.parse(JSON.stringify(first.exportSnapshot()));
    const resumed = restoreMatch(snapshot);
    expect(resumed.getRevealedHistory()).toBeNull();
    playScriptedMatch(resumed);

    expect(resumed.getRevealedHistory()).toEqual(expected);
  });

  it('starts a fresh record when a snapshot has no history or a malformed one', () => {
    const engine = createMatch(CONFIG);
    playScriptedMatch(engine, 2);
    const snapshot = engine.exportSnapshot();
    const { history: _dropped, ...stateWithoutHistory } = snapshot.state as JsonObject & {
      history: unknown;
    };
    for (const state of [stateWithoutHistory, { ...stateWithoutHistory, history: { turns: 7 } }]) {
      const restored = restoreMatch({ ...snapshot, state: state as JsonObject });
      const startUnits = trueUnits(restored);
      playScriptedMatch(restored);
      const history = restored.getRevealedHistory()!;
      expect(history.initialUnits.map((u) => u.position)).toEqual(
        startUnits.map((u) => ({ x: u.x, z: u.z })),
      );
      expect(history.turns[0]!.turnNumber).toBeGreaterThan(1);
    }
  });

  it('hands out a copy: mutating a revealed history cannot corrupt the engine record', () => {
    const engine = createMatch(CONFIG);
    playScriptedMatch(engine);
    const first = engine.getRevealedHistory()!;
    (first.turns as unknown[]).length = 0;
    expect(engine.getRevealedHistory()!.turns.length).toBeGreaterThan(0);
  });
});
