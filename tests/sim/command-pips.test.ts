import { describe, expect, it } from 'vitest';
import {
  BATTERY_COMMAND_CONFIG,
  UNIT_PROFILES,
  type AimSolution,
  type FactionSide,
  type MatchEngine,
  type MatchSnapshot,
  type ResolutionTimeline,
  type TurnCommand,
  type UnitId,
  type UnitMovedEvent,
} from '../../src/contracts/sim';
import {
  computeScootField,
  createMatch,
  restoreMatch,
  sampleScootPath,
  solveAimForTarget,
} from '../../src/sim';

const SAFE_AIM: AimSolution = { azimuthDeg: 90, elevationDeg: 45, powerPct: 40 };
const { pipsPerTurn } = BATTERY_COMMAND_CONFIG;

interface UnitPatch {
  readonly x?: number;
  readonly z?: number;
  readonly hp?: number;
  readonly needsReload?: boolean;
}

/** A flat, windless match with any Units moved, damaged or emptied. */
function flatMatch(patches: Readonly<Record<UnitId, UnitPatch>> = {}): MatchEngine {
  const snap = JSON.parse(
    JSON.stringify(createMatch({ seed: 111, flatTerrain: true }).exportSnapshot()),
  ) as MatchSnapshot;
  const units = snap.state.units as unknown as readonly { readonly id: UnitId }[];
  return restoreMatch({
    ...snap,
    state: {
      ...snap.state,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      units: units.map((u) => ({ ...u, ...patches[u.id] })),
    },
  });
}

const pips = (engine: MatchEngine, side: FactionSide = 'north') =>
  engine.getFactionView(side).remainingCommandPips;
const unit = (engine: MatchEngine, id: UnitId, side: FactionSide = 'north') =>
  engine.getFactionView(side).friendlyUnits.find((u) => u.id === id)!;
const fire = (unitId: UnitId, aim = SAFE_AIM): TurnCommand => ({ type: 'fire', unitId, aim });
const reload = (unitId: UnitId): TurnCommand => ({ type: 'reload', unitId });

function order(engine: MatchEngine, command: TurnCommand, side: FactionSide = 'north') {
  const result = engine.dispatch(side, command);
  if (!result.ok) throw new Error(`${command.type} rejected: ${result.code}`);
  return result;
}

/** Drives `dx` metres East and returns the move event. */
function drive(engine: MatchEngine, id: UnitId, dx: number): UnitMovedEvent {
  const { x, z } = unit(engine, id).position;
  const { timeline } = order(engine, { type: 'move', unitId: id, destination: { x: x + dx, z } });
  return timeline.events.find((e): e is UnitMovedEvent => e.type === 'unit_moved')!;
}

function aimAt(engine: MatchEngine, shooter: UnitId, targetId: UnitId): AimSolution {
  const { position } = unit(engine, targetId, 'south');
  const solved = solveAimForTarget(engine.getFactionView('north'), shooter, position, 45);
  expect(solved.reachable).toBe(true);
  return { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct };
}

describe('Battery Command Pips (ADR-0006, issue #111)', () => {
  it('gives the active side three Pips, and the turn ends only on end_turn, spent or not', () => {
    const engine = flatMatch();
    expect(pipsPerTurn).toBe(3);
    expect([pips(engine), pips(engine, 'south')]).toEqual([3, 0]);

    order(engine, fire('north-howitzer'));
    order(engine, fire('north-mlrs'));
    expect(pips(engine)).toBe(0);
    expect(engine.getFactionView('north').activeSide).toBe('north');

    order(engine, { type: 'end_turn' });
    expect([pips(engine), pips(engine, 'south')]).toEqual([0, 3]);
    // South leaves all three Pips unspent. They do not carry over.
    order(engine, { type: 'end_turn' }, 'south');
    expect(pips(engine)).toBe(3);
  });

  it('allows each Unit one Fire Action per turn and rejects a Salvo that a single Pip cannot pay for', () => {
    const engine = flatMatch({ 'north-mlrs': { needsReload: true } });
    order(engine, fire('north-howitzer'));
    expect(engine.dispatch('north', fire('north-howitzer'))).toMatchObject({
      ok: false,
      code: 'unit_already_fired',
    });
    // An MLRS that fired, reloaded or not, is done firing this turn as well.
    order(engine, reload('north-mlrs'));
    expect(engine.dispatch('north', fire('north-mlrs'))).toMatchObject({
      ok: false,
      code: 'insufficient_command_pips',
    });
    expect(pips(engine)).toBe(1);
  });

  it('charges two Pips for a Salvo and one for a Howitzer Fire Action (issue #135)', () => {
    const salvo = flatMatch();
    order(salvo, fire('north-mlrs'));
    expect(pips(salvo)).toBe(1);
    // The Pip that is left still fires the Howitzer, gets a gun clear or fills the rack.
    order(salvo, fire('north-howitzer'));
    expect(pips(salvo)).toBe(0);

    const shells = flatMatch();
    order(shells, fire('north-howitzer'));
    expect(pips(shells)).toBe(2);
    drive(shells, 'north-howitzer', 10);
    expect(shells.dispatch('north', fire('north-mlrs'))).toMatchObject({
      ok: false,
      code: 'insufficient_command_pips',
    });
    expect(pips(shells)).toBe(1);
    expect(unit(shells, 'north-mlrs')).toMatchObject({ needsReload: false, fireActionSpent: false });
  });

  it('never fires a Unit twice, even through a Manual Reload', () => {
    const engine = flatMatch();
    order(engine, fire('north-mlrs'));
    order(engine, reload('north-mlrs'));
    expect(engine.dispatch('north', fire('north-mlrs'))).toMatchObject({
      ok: false,
      code: 'unit_already_fired',
    });
  });

  it('reloads an empty rack for one Pip, unseen by the opponent', () => {
    const engine = flatMatch({ 'north-mlrs': { needsReload: true } });
    expect(engine.dispatch('north', fire('north-mlrs'))).toMatchObject({
      ok: false,
      code: 'needs_reload',
    });
    const { timeline } = order(engine, reload('north-mlrs'));
    expect(timeline.events.map((e) => e.type)).toEqual(['unit_reloaded']);
    expect(unit(engine, 'north-mlrs').needsReload).toBe(false);
    expect(pips(engine)).toBe(2);
    for (const id of ['north-mlrs', 'north-howitzer']) {
      expect(engine.dispatch('north', reload(id))).toMatchObject({ ok: false, code: 'already_loaded' });
    }

    order(engine, { type: 'end_turn' });
    const south = engine.getFactionView('south');
    expect(south.intel.originZones).toEqual([]);
    expect(engine.getIncomingTimeline('south')!.events.map((e) => e.type)).toEqual([
      'turn_held_fire',
      'turn_ended',
    ]);
  });

  it('buys a Movement Budget with a Manual Reload before the Unit fires, for the same Pip', () => {
    const { movementBudgetMeters } = UNIT_PROFILES.mlrs;
    const engine = flatMatch({ 'north-mlrs': { needsReload: true } });
    order(engine, reload('north-mlrs'));
    expect(unit(engine, 'north-mlrs').remainingBudgetMeters).toBe(movementBudgetMeters);
    expect(unit(engine, 'north-howitzer').remainingBudgetMeters).toBe(0);
    // A lone MLRS can shoot and get clear on every turn: move, fire, move on one Reload and one Fire.
    expect(drive(engine, 'north-mlrs', 8).commandPipCost).toBe(0);
    order(engine, fire('north-mlrs'));
    expect(drive(engine, 'north-mlrs', 15)).toMatchObject({ commandPipCost: 0, lockResetCleared: true });
    expect(pips(engine)).toBe(0);

    // The budget is not kept for later turns.
    order(engine, { type: 'end_turn' });
    order(engine, { type: 'end_turn' }, 'south');
    expect(unit(engine, 'north-mlrs').remainingBudgetMeters).toBe(0);
  });

  it('buys no Movement Budget with a Manual Reload after the Unit has fired', () => {
    const engine = flatMatch();
    order(engine, fire('north-mlrs'));
    order(engine, reload('north-mlrs'));
    expect(unit(engine, 'north-mlrs')).toMatchObject({ needsReload: false, remainingBudgetMeters: 0 });
  });

  it('adds the budget of a Manual Reload to what a Scoot has left', () => {
    const { movementBudgetMeters } = UNIT_PROFILES.mlrs;
    const engine = flatMatch({ 'north-mlrs': { needsReload: true } });
    drive(engine, 'north-mlrs', 10);
    order(engine, reload('north-mlrs'));
    expect(unit(engine, 'north-mlrs').remainingBudgetMeters).toBeCloseTo(2 * movementBudgetMeters - 10, 3);
  });

  it('rejects a Manual Reload of a wreck or without a Pip', () => {
    const engine = flatMatch({ 'north-mlrs': { hp: 0, needsReload: true } });
    expect(engine.dispatch('north', reload('north-mlrs'))).toMatchObject({
      ok: false,
      code: 'unit_destroyed',
    });
    const broke = flatMatch({ 'north-mlrs': { needsReload: true } });
    order(broke, fire('north-howitzer'));
    drive(broke, 'north-howitzer', 10);
    drive(broke, 'north-howitzer', 12);
    expect(broke.dispatch('north', reload('north-mlrs'))).toMatchObject({
      ok: false,
      code: 'insufficient_command_pips',
    });
    expect(unit(broke, 'north-mlrs').needsReload).toBe(true);
  });

  it('splits one bought Movement Budget around a Fire Action: move, fire, move', () => {
    const engine = flatMatch();
    const budget = UNIT_PROFILES.howitzer.movementBudgetMeters;
    expect(unit(engine, 'north-howitzer').remainingBudgetMeters).toBe(0);
    expect(drive(engine, 'north-howitzer', 6).commandPipCost).toBe(1);
    expect(unit(engine, 'north-howitzer').remainingBudgetMeters).toBeCloseTo(budget - 6, 3);
    order(engine, fire('north-howitzer'));
    expect(pips(engine)).toBe(1);
    expect(drive(engine, 'north-howitzer', budget - 6.5).commandPipCost).toBe(0);

    // Out of budget, and the last Pip goes to the other gun.
    expect(drive(engine, 'north-mlrs', 5).commandPipCost).toBe(1);
    const { x, z } = unit(engine, 'north-howitzer').position;
    expect(
      engine.dispatch('north', {
        type: 'move',
        unitId: 'north-howitzer',
        destination: { x: x + 5, z },
      }),
    ).toMatchObject({ ok: false, code: 'insufficient_command_pips' });
  });

  it('tops up on its own only when the path needs it, one Pip per move at most', () => {
    const engine = flatMatch();
    const budget = UNIT_PROFILES.howitzer.movementBudgetMeters;
    const { x, z } = unit(engine, 'north-howitzer').position;
    // The Pips would pay for it, but one move buys at most one top-up.
    expect(
      engine.dispatch('north', {
        type: 'move',
        unitId: 'north-howitzer',
        destination: { x: x + budget + 4, z },
      }),
    ).toMatchObject({ ok: false, code: 'insufficient_budget' });
    expect(pips(engine)).toBe(3);

    drive(engine, 'north-howitzer', 10);
    const field = computeScootField(engine.getFactionView('north'), 'north-howitzer');
    expect(field.reachBudgetMeters).toBeCloseTo(budget - 10 + budget, 3);
    expect(sampleScootPath(field, { x: x + 10 + 4, z }).commandPipCost).toBe(0);
    expect(sampleScootPath(field, { x: x + 10 + 12, z }).commandPipCost).toBe(1);

    // Scoot + Scoot: the second top-up adds to what is left of the first.
    expect(drive(engine, 'north-howitzer', 12)).toMatchObject({ commandPipCost: 1 });
    expect(unit(engine, 'north-howitzer').remainingBudgetMeters).toBeCloseTo(2 * budget - 22, 3);
    expect(pips(engine)).toBe(1);

    // Whatever is left is lost at the end of the turn.
    order(engine, { type: 'end_turn' });
    expect(unit(engine, 'north-howitzer').remainingBudgetMeters).toBe(0);
  });

  it('plays both Fire Actions of a turn to the opponent, one after the other, with no salvo dropped', () => {
    const [first, second] = (['north-howitzer', 'north-mlrs'] as const).map((id) => {
      const alone = flatMatch();
      order(alone, fire(id));
      order(alone, { type: 'end_turn' });
      return alone.getIncomingTimeline('south')!;
    });
    const engine = flatMatch();
    order(engine, fire('north-howitzer'));
    order(engine, fire('north-mlrs'));
    expect(engine.getIncomingTimeline('south')).toBeNull();
    order(engine, { type: 'end_turn' });

    const recap = engine.getIncomingTimeline('south')!;
    const count = (t: ResolutionTimeline, type: string) => t.events.filter((e) => e.type === type).length;
    expect(count(recap, 'turn_beat')).toBe(2);
    expect(count(recap, 'turn_ended')).toBe(1);
    expect(count(recap, 'turn_held_fire')).toBe(0);
    for (const type of ['projectile_launched', 'projectile_impacted']) {
      expect(count(recap, type)).toBe(UNIT_PROFILES.howitzer.salvoCount + UNIT_PROFILES.mlrs.salvoCount);
    }
    // Each half keeps the rhythm it has on its own, so the join tells nothing about real launch times.
    const beats = recap.events.filter((e) => e.type === 'turn_beat');
    expect(beats.map((b) => b.timeSec)).toEqual([0, first!.durationSec]);
    expect(recap.durationSec).toBeGreaterThan(first!.durationSec);
    expect(recap.durationSec).toBeCloseTo(first!.durationSec + second!.durationSec, 0);
    const shell = recap.events.find((e) => e.type === 'projectile_impacted')!;
    expect(shell.timeSec).toBeLessThanOrEqual(first!.durationSec);
    for (const event of recap.events) {
      expect(event.timeSec).toBeLessThanOrEqual(recap.durationSec);
      if (event.type !== 'projectile_launched') continue;
      if (event.visibility !== 'masked_incoming') throw new Error('An unmasked launch leaked.');
      expect(event.visibleFromTimeSec).toBeGreaterThanOrEqual(event.timeSec);
      expect(event.impactTimeSec).toBeGreaterThan(event.visibleFromTimeSec);
      expect(event).not.toHaveProperty('unitId');
      expect(event).not.toHaveProperty('origin');
    }
    expect(engine.getFactionView('south').intel.originZones).toHaveLength(2);
  });

  it('keeps the first salvo in the recap when the second Fire Action ends the match', () => {
    const engine = flatMatch({ 'south-mlrs': { hp: 0 }, 'south-howitzer': { hp: 5 } });
    order(engine, fire('north-mlrs'));
    order(engine, fire('north-howitzer', aimAt(engine, 'north-howitzer', 'south-howitzer')));
    expect(engine.isMatchOver()?.winner).toBe('north');

    const recap = engine.getIncomingTimeline('south')!;
    const ordnance = recap.events.flatMap((e) =>
      e.type === 'projectile_impacted' ? [e.ordnanceType] : [],
    );
    expect(ordnance).toEqual([
      ...Array.from({ length: UNIT_PROFILES.mlrs.salvoCount }, () => 'mlrs_rocket'),
      'howitzer_shell_155mm',
      'howitzer_shell_155mm',
    ]);
    expect(recap.events.filter((e) => e.type === 'match_ended')).toHaveLength(1);
    expect(recap.events.some((e) => e.type === 'turn_ended')).toBe(false);
  });

  it('restores mid-turn with Pips, bought budget, empty racks and the pending recap', () => {
    const engine = flatMatch();
    drive(engine, 'north-mlrs', 8);
    order(engine, fire('north-mlrs'));
    const snapshot = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    expect(snapshot.version).toBe(5);
    const restored = restoreMatch(snapshot);
    expect(restored.getFactionView('north')).toEqual(engine.getFactionView('north'));
    for (const e of [engine, restored]) {
      drive(e, 'north-mlrs', 8);
      order(e, { type: 'end_turn' });
    }
    expect(restored.exportSnapshot()).toEqual(engine.exportSnapshot());
    expect(restored.getIncomingTimeline('south')).toEqual(engine.getIncomingTimeline('south'));

    const v2 = { ...snapshot, version: 2 } as unknown as MatchSnapshot;
    expect(() => restoreMatch(v2)).toThrow(/version/i);
  });

  it('never shows the opponent how many Pips are left or whether a rack is empty', () => {
    const engine = flatMatch();
    order(engine, fire('north-mlrs'));
    const south = engine.getFactionView('south');
    expect(south.remainingCommandPips).toBe(0);
    for (const enemy of south.opposingUnits) {
      expect(Object.keys(enemy).sort()).toEqual(['id', 'unitClass', 'visibility']);
    }
  });

  it('records Pip spends and Manual Reloads for the Reveal', () => {
    const engine = flatMatch({ 'south-mlrs': { hp: 0 }, 'south-howitzer': { hp: 5 } });
    // Turn 1: a split Scoot costs one Pip across both legs, and the Salvo two.
    drive(engine, 'north-mlrs', 6);
    order(engine, fire('north-mlrs'));
    drive(engine, 'north-mlrs', 6);
    order(engine, { type: 'end_turn' });
    order(engine, { type: 'end_turn' }, 'south');
    // Turn 2: reload, then end the match.
    order(engine, reload('north-mlrs'));
    order(engine, fire('north-howitzer', aimAt(engine, 'north-howitzer', 'south-howitzer')));

    const turns = engine.getRevealedHistory()!.turns;
    expect(turns.map((t) => [t.side, t.commandPipsSpent])).toEqual([
      ['north', 3],
      ['south', 0],
      ['north', 2],
    ]);
    expect(turns[0]!.actions.map((a) => (a.type === 'scoot' ? a.commandPipCost : a.type))).toEqual([
      1,
      'fire',
      0,
    ]);
    expect(turns[2]!.actions[0]).toEqual({
      type: 'reload',
      unitId: 'north-mlrs',
      side: 'north',
      unitClass: 'mlrs',
    });
  });
});
