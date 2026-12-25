import { describe, expect, it } from 'vitest';
import type {
  AiCommander,
  FactionSide,
  JsonObject,
  MatchEngine,
  MatchOutcome,
  ResolutionTimeline,
  RevealedFireAction,
  RevealedMatchHistory,
} from '../../src/contracts/sim';
import { UNIT_PROFILES } from '../../src/contracts/sim';
import {
  createAiCommander,
  createMatch,
  restoreAiCommander,
  restoreMatch,
  solveAimForTarget,
} from '../../src/sim';

interface TrueUnit {
  readonly id: string;
  readonly side: FactionSide;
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
  readonly shotsDispatched: Record<FactionSide, number>;
  readonly scootsDispatched: number;
}

/** Plays a deterministic match: scoot a little, fire at the nearest living enemy, end turn. */
function playScriptedMatch(engine: MatchEngine, southAi: AiCommander, maxRounds = 80): ScriptedRun {
  const timelines: ResolutionTimeline[] = [];
  const midMatchReads: (RevealedMatchHistory | null)[] = [];
  const shotsDispatched: Record<FactionSide, number> = { north: 0, south: 0 };
  let scootsDispatched = 0;
  const sample = (): void => {
    if (engine.isMatchOver() === null) midMatchReads.push(engine.getRevealedHistory());
  };

  for (let round = 0; round < maxRounds && engine.isMatchOver() === null; round += 1) {
    const view = engine.getFactionView('north');
    const shooter = view.friendlyUnits.find((u) => u.hp > 0 && u.needsReload === false);
    const target = trueUnits(engine).find((u) => u.side === 'south' && u.hp > 0);
    if (shooter && target) {
      if (round % 3 === 1) {
        const moved = engine.dispatch('north', {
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
        engine.getFactionView('north'),
        shooter.id,
        { x: target.x, y: 0, z: target.z },
        45,
      );
      const fired = engine.dispatch('north', {
        type: 'fire',
        unitId: shooter.id,
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      if (fired.ok) {
        timelines.push(fired.timeline);
        shotsDispatched.north += 1;
      }
      sample();
    }
    if (engine.isMatchOver() !== null) break;
    const ended = engine.dispatch('north', { type: 'end_turn' });
    if (ended.ok) timelines.push(ended.timeline);
    sample();
    southAi.playTurn(engine);
    const incoming = engine.getIncomingTimeline('north');
    if (incoming) timelines.push(incoming);
    // One turn can hold several Fire Actions, so count launches: two per Howitzer, six per Salvo.
    const launches = (incoming?.events ?? []).filter((e) => e.type === 'projectile_launched');
    const salvoRockets = launches.filter((e) => e.unitClass === 'mlrs').length;
    shotsDispatched.south +=
      (launches.length - salvoRockets) / UNIT_PROFILES.howitzer.salvoCount +
      salvoRockets / UNIT_PROFILES.mlrs.salvoCount;
    sample();
  }
  return { timelines, outcome: engine.isMatchOver(), midMatchReads, shotsDispatched, scootsDispatched };
}

const CONFIG = { seed: 64, archetype: 'central_ridge_passes' } as const;

function makeSouthAi(): AiCommander {
  return createAiCommander({ side: 'south', difficulty: 'standard', seed: CONFIG.seed });
}

function fireActions(history: RevealedMatchHistory, side: FactionSide): RevealedFireAction[] {
  return history.turns
    .flatMap((t) => t.actions)
    .filter((a): a is RevealedFireAction => a.type === 'fire' && a.side === side);
}

describe('revealed match history (issue #64)', () => {
  it('returns null on every turn of a full match and the history only after the outcome', () => {
    const engine = createMatch(CONFIG);
    expect(engine.getRevealedHistory()).toBeNull();
    const run = playScriptedMatch(engine, makeSouthAi());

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
    const run = playScriptedMatch(engine, makeSouthAi());
    const history = engine.getRevealedHistory()!;

    expect(
      history.initialUnits.map((u) => ({ id: u.unitId, side: u.side, ...u.position, hp: u.hp })),
    ).toEqual(startUnits);

    const lastTurn = history.turns[history.turns.length - 1]!;
    expect(
      lastTurn.unitsAtEnd.map((u) => ({ id: u.unitId, side: u.side, ...u.position, hp: u.hp })),
    ).toEqual(trueUnits(engine));

    const stats = run.outcome!.stats;
    expect(fireActions(history, 'north')).toHaveLength(run.shotsDispatched.north);
    expect(fireActions(history, 'north')).toHaveLength(stats.bySide.north.shotsFired);
    expect(fireActions(history, 'south')).toHaveLength(run.shotsDispatched.south);
    expect(fireActions(history, 'south')).toHaveLength(stats.bySide.south.shotsFired);

    const northScoots = history.turns
      .flatMap((t) => t.actions)
      .filter((a) => a.type === 'scoot' && a.side === 'north');
    expect(northScoots).toHaveLength(run.scootsDispatched);
    expect(run.scootsDispatched).toBeGreaterThan(0);
  });

  it('keeps opposing fire unmasked: true launch point, full flight and impact for every projectile', () => {
    const engine = createMatch(CONFIG);
    playScriptedMatch(engine, makeSouthAi());
    const history = engine.getRevealedHistory()!;
    const southShots = fireActions(history, 'south');
    expect(southShots.length).toBeGreaterThan(0);

    let craterPatches = 0;
    for (const turn of history.turns) {
      for (const action of turn.actions) {
        if (action.type !== 'fire') continue;
        expect(action.projectiles.length).toBe(action.unitClass === 'mlrs' ? 6 : 2);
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
    for (const side of ['north', 'south'] as const) {
      const issued = history.turns.flatMap((t) => t.intelIssued[side].originZones);
      const opposingShots = fireActions(history, side === 'north' ? 'south' : 'north');
      expect(issued).toHaveLength(opposingShots.length);
    }
  });

  it('does not change outcomes or timelines: recording on and off play out identically', () => {
    const recorded = createMatch(CONFIG);
    const unrecorded = createMatch({ ...CONFIG, recordHistory: false });
    const a = playScriptedMatch(recorded, makeSouthAi());
    const b = playScriptedMatch(unrecorded, makeSouthAi());

    expect(a.outcome).not.toBeNull();
    expect(b.outcome).toEqual(a.outcome);
    expect(b.timelines).toEqual(a.timelines);
    expect(unrecorded.exportSnapshot().prngState).toEqual(recorded.exportSnapshot().prngState);
    expect(unrecorded.getRevealedHistory()).toBeNull();
    expect(recorded.getRevealedHistory()).not.toBeNull();
  });

  it('survives a snapshot round-trip mid-match and still reveals nothing until the end', () => {
    const uninterrupted = createMatch(CONFIG);
    playScriptedMatch(uninterrupted, makeSouthAi());
    const expected = uninterrupted.getRevealedHistory()!;

    const first = createMatch(CONFIG);
    const firstAi = makeSouthAi();
    playScriptedMatch(first, firstAi, 3);
    expect(first.isMatchOver()).toBeNull();
    const snapshot = JSON.parse(JSON.stringify(first.exportSnapshot()));
    const aiSnapshot = JSON.parse(JSON.stringify(firstAi.exportSnapshot()));
    const resumed = restoreMatch(snapshot);
    const resumedAi = restoreAiCommander(aiSnapshot);
    expect(resumed.getRevealedHistory()).toBeNull();
    playScriptedMatch(resumed, resumedAi);

    expect(resumed.getRevealedHistory()).toEqual(expected);
  });

  it('starts a fresh record when a snapshot has no history or a malformed one', () => {
    const engine = createMatch(CONFIG);
    const ai = makeSouthAi();
    playScriptedMatch(engine, ai, 2);
    const snapshot = engine.exportSnapshot();
    const aiSnapshot = ai.exportSnapshot();
    const { history: _dropped, ...stateWithoutHistory } = snapshot.state as JsonObject & {
      history: unknown;
    };
    for (const state of [stateWithoutHistory, { ...stateWithoutHistory, history: { turns: 7 } }]) {
      const restored = restoreMatch({ ...snapshot, state: state as JsonObject });
      const restoredAi = restoreAiCommander(JSON.parse(JSON.stringify(aiSnapshot)));
      const startUnits = trueUnits(restored);
      playScriptedMatch(restored, restoredAi);
      const history = restored.getRevealedHistory()!;
      expect(history.initialUnits.map((u) => u.position)).toEqual(
        startUnits.map((u) => ({ x: u.x, z: u.z })),
      );
      expect(history.turns[0]!.turnNumber).toBeGreaterThan(1);
    }
  });

  it('hands out a copy: mutating a revealed history cannot corrupt the engine record', () => {
    const engine = createMatch(CONFIG);
    playScriptedMatch(engine, makeSouthAi());
    const first = engine.getRevealedHistory()!;
    (first.turns as unknown[]).length = 0;
    expect(engine.getRevealedHistory()!.turns.length).toBeGreaterThan(0);
  });
});
