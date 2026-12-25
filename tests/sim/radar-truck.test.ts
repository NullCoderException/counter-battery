import { describe, expect, it } from 'vitest';
import {
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
  type AimSolution,
  type FactionSide,
  type MatchEngine,
  type MatchSnapshot,
  type OriginZoneIntel,
  type TurnCommand,
  type UnitId,
} from '../../src/contracts/sim';
import { createMatch, restoreMatch, solveAimForTarget } from '../../src/sim';
import { ONE_EXACT_SHELL, withRules } from '../support/rules';

const SAFE_AIM: AimSolution = { azimuthDeg: 90, elevationDeg: 45, powerPct: 40 };
const { originZoneBaseRadiusMeters: BASE, acousticFallbackMultiplier: FALLBACK } =
  COUNTER_BATTERY_CONFIG;

interface UnitPatch {
  readonly x?: number;
  readonly z?: number;
  readonly hp?: number;
}

/** A windless match with any Units moved or damaged. Flat unless it is given a seed. */
function matchWith(
  patches: Readonly<Record<UnitId, UnitPatch>> = {},
  seed: number | null = null,
): MatchEngine {
  const base = seed === null ? createMatch({ seed: 112, flatTerrain: true }) : createMatch({ seed });
  const snap = JSON.parse(JSON.stringify(base.exportSnapshot())) as MatchSnapshot;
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

const fire = (unitId: UnitId, aim = SAFE_AIM): TurnCommand => ({ type: 'fire', unitId, aim });
const overclock = (unitId: UnitId): TurnCommand => ({ type: 'overclock_radar', unitId });
const unit = (engine: MatchEngine, id: UnitId, side: FactionSide = 'north') =>
  engine.getFactionView(side).friendlyUnits.find((u) => u.id === id)!;

function order(engine: MatchEngine, side: FactionSide, ...commands: readonly TurnCommand[]) {
  for (const command of commands) {
    const result = engine.dispatch(side, command);
    if (!result.ok) throw new Error(`${command.type} rejected: ${result.code}`);
  }
}

/** Plays `side`'s whole turn. */
const turn = (engine: MatchEngine, side: FactionSide, ...commands: readonly TurnCommand[]) =>
  order(engine, side, ...commands, { type: 'end_turn' });

/** The Origin Zone that `viewer` holds on `source`. */
const zoneOn = (
  engine: MatchEngine,
  viewer: FactionSide,
  source: UnitId,
): OriginZoneIntel | undefined =>
  engine.getFactionView(viewer).intel.originZones.find((z) => z.sourceUnitId === source);

const driveBy = (engine: MatchEngine, side: FactionSide, id: UnitId, dx: number): TurnCommand => {
  const { x, z } = unit(engine, id, side).position;
  return { type: 'move', unitId: id, destination: { x: x + dx, z } };
};

/** Fires the north Howitzer straight at an enemy Unit, or `offsetX` metres East of it. */
function shoot(engine: MatchEngine, targetId: UnitId, offsetX = 0) {
  const target = unit(engine, targetId, 'south').position;
  const position = { ...target, x: target.x + offsetX };
  const solved = solveAimForTarget(engine.getFactionView('north'), 'north-howitzer', position, 45);
  expect(solved.reachable).toBe(true);
  const result = engine.dispatch(
    'north',
    fire('north-howitzer', {
      azimuthDeg: solved.azimuthDeg,
      elevationDeg: 45,
      powerPct: solved.powerPct,
    }),
  );
  if (!result.ok) throw new Error(result.code);
  return result;
}

describe('Radar Truck and Counter-Battery Radar (ADR-0007, issue #112)', () => {
  it('stands in every default Battery, unarmed', () => {
    const engine = matchWith();
    for (const side of ['north', 'south'] as const) {
      expect(engine.getFactionView(side).friendlyUnits.map((u) => u.unitClass)).toEqual([
        'howitzer',
        'mlrs',
        'radar',
      ]);
    }
    expect(unit(engine, 'north-radar')).toMatchObject({
      hp: 55,
      movementBudgetMeters: 36,
      scootClearanceRadiusMeters: 18,
    });
    expect(engine.dispatch('north', fire('north-radar'))).toMatchObject({
      ok: false,
      code: 'unit_unarmed',
    });
    expect(engine.getFactionView('north').remainingCommandPips).toBe(3);
  });

  it('listens for free: shots plot normal zones and the truck gives nothing away', () => {
    const engine = matchWith();
    turn(engine, 'north', fire('north-howitzer'), fire('north-mlrs'));
    expect(zoneOn(engine, 'south', 'north-howitzer')!.radiusMeters).toBe(BASE.howitzer);
    expect(zoneOn(engine, 'south', 'north-mlrs')!.radiusMeters).toBe(BASE.mlrs);
    expect(zoneOn(engine, 'south', 'north-radar')).toBeUndefined();
  });

  describe('High-Gain Overclock', () => {
    it('costs one Pip and works once per turn, on a living Radar Truck only', () => {
      const engine = matchWith();
      expect(engine.dispatch('north', overclock('north-howitzer'))).toMatchObject({
        code: 'no_radar',
      });
      expect(engine.dispatch('north', overclock('south-radar'))).toMatchObject({ ok: false });
      order(engine, 'north', overclock('north-radar'));
      expect(engine.getFactionView('north').remainingCommandPips).toBe(2);
      expect(unit(engine, 'north-radar').overclocked).toBe(true);
      expect(engine.dispatch('north', overclock('north-radar'))).toMatchObject({
        code: 'already_overclocked',
      });
      expect(engine.getFactionView('north').remainingCommandPips).toBe(2);

      const spent = matchWith();
      order(spent, 'north', fire('north-howitzer'), fire('north-mlrs'));
      expect(spent.dispatch('north', overclock('north-radar'))).toMatchObject({
        code: 'insufficient_command_pips',
      });
      const dead = matchWith({ 'north-radar': { hp: 0 } });
      expect(dead.dispatch('north', overclock('north-radar'))).toMatchObject({
        code: 'unit_destroyed',
      });
    });

    it('tightens the zones of the next opposing turn only', () => {
      const engine = matchWith();
      turn(engine, 'north', overclock('north-radar'));
      turn(engine, 'south', fire('south-howitzer'), fire('south-mlrs'));
      expect(zoneOn(engine, 'north', 'south-howitzer')!.radiusMeters).toBeCloseTo(36 * 0.55);
      expect(zoneOn(engine, 'north', 'south-mlrs')!.radiusMeters).toBeCloseTo(15 * 0.55);

      expect(unit(engine, 'north-radar').overclocked).toBe(false);
      turn(engine, 'north');
      turn(engine, 'south', driveBy(engine, 'south', 'south-howitzer', -12), fire('south-howitzer'));
      expect(zoneOn(engine, 'north', 'south-howitzer')!.radiusMeters).toBe(36);
    });

    it('reaches 0.4 on ground more than 15 m above the playable mean', () => {
      const { terrain } = createMatch({ seed: 5 }).getFactionView('north');
      const { gridVertices, cellSizeMeters, heights } = terrain;
      let sum = 0;
      let count = 0;
      let top = { x: 0, z: 0, y: -1 };
      for (let iz = 0; iz < gridVertices; iz += 1) {
        for (let ix = 0; ix < gridVertices; ix += 1) {
          const x = (ix - (gridVertices - 1) / 2) * cellSizeMeters;
          const z = (iz - (gridVertices - 1) / 2) * cellSizeMeters;
          if (Math.abs(x) > 120 || Math.abs(z) > 120) continue;
          const y = heights[iz * gridVertices + ix]!;
          sum += y;
          count += 1;
          if (y > top.y && Math.abs(x) < 100 && Math.abs(z) < 100) top = { x, z, y };
        }
      }
      expect(top.y - sum / count).toBeGreaterThan(15);

      const engine = matchWith({ 'north-radar': { x: top.x, z: top.z } }, 5);
      turn(engine, 'north', overclock('north-radar'));
      turn(engine, 'south', fire('south-howitzer'));
      expect(zoneOn(engine, 'north', 'south-howitzer')!.radiusMeters).toBeCloseTo(36 * 0.4);
    });

    it('never tightens a zone below the 6 m floor', () => {
      const engine = matchWith();
      for (let i = 0; i < 3; i += 1) {
        turn(engine, 'north', overclock('north-radar'));
        turn(engine, 'south', fire('south-mlrs'));
        if (i < 2) {
          turn(engine, 'north');
          turn(engine, 'south', { type: 'reload', unitId: 'south-mlrs' });
        }
      }
      const zone = zoneOn(engine, 'north', 'south-mlrs')!;
      expect(zone.lockLevel).toBe(3);
      expect(zone.radiusMeters).toBe(COUNTER_BATTERY_CONFIG.originZoneMinRadiusMeters);
    });
  });

  describe('EM Origin Zone', () => {
    it('marks the truck for the opponent, holds its true position, and ages', () => {
      const engine = matchWith();
      const truck = unit(engine, 'north-radar').position;
      order(engine, 'north', overclock('north-radar'));
      turn(engine, 'north');

      const zone = zoneOn(engine, 'south', 'north-radar')!;
      expect(zone).toMatchObject({ unitClass: 'radar', radiusMeters: 36, lockLevel: 1, ageTurns: 0 });
      expect(Math.hypot(zone.center.x - truck.x, zone.center.z - truck.z)).toBeLessThan(36);
      // The owner is not told where the opponent sees the zone (ADR-0002).
      expect(engine.getFactionView('north').intel.originZones).toEqual([]);

      turn(engine, 'south');
      turn(engine, 'north');
      expect(zoneOn(engine, 'south', 'north-radar')).toMatchObject({
        ageTurns: 1,
        freshness: 'aging',
      });
    });

    it('locks on to a truck that stays put, 36 / 23.4 / 14.4 m, and resets past 18 m', () => {
      const engine = matchWith({ 'north-radar': { x: 0, z: -90 } });
      for (const radius of [36, 23.4, 14.4, 14.4]) {
        turn(engine, 'north', overclock('north-radar'));
        expect(zoneOn(engine, 'south', 'north-radar')!.radiusMeters).toBeCloseTo(radius);
        turn(engine, 'south');
      }
      // Just short of the ring keeps the Lock; past it, the next Overclock starts over.
      turn(engine, 'north', driveBy(engine, 'north', 'north-radar', 17), overclock('north-radar'));
      expect(zoneOn(engine, 'south', 'north-radar')!.lockLevel).toBe(3);
      turn(engine, 'south');
      turn(engine, 'north', driveBy(engine, 'north', 'north-radar', 19), overclock('north-radar'));
      expect(zoneOn(engine, 'south', 'north-radar')).toMatchObject({ lockLevel: 1, radiusMeters: 36 });
    });

    it('is announced next to the held-fire notice and leaves the Deployment Zone up', () => {
      const engine = matchWith({}, 5);
      turn(engine, 'north', overclock('north-radar'));
      const recap = engine.getIncomingTimeline('south')!;
      const types = recap.events.map((e) => e.type);
      expect(types).toContain('turn_held_fire');
      expect(types).toContain('origin_zone_plotted');
      expect(types).not.toContain('radar_overclocked');
      expect(types).not.toContain('deployment_zone_cleared');
      expect(engine.getFactionView('south').intel.deploymentZone).not.toBeNull();

      turn(engine, 'south');
      turn(engine, 'north', overclock('north-radar'), fire('north-howitzer'));
      const second = engine.getIncomingTimeline('south')!.events;
      expect(second.filter((e) => e.type === 'origin_zone_plotted')).toHaveLength(2);
      expect(second.some((e) => e.type === 'turn_held_fire')).toBe(false);
      expect(engine.getFactionView('south').intel.deploymentZone).toBeNull();
    });

    it('does not tell the opponent that its own zones are about to be tighter', () => {
      const engine = matchWith();
      turn(engine, 'north', overclock('north-radar'));
      for (const payload of [engine.getFactionView('south'), engine.getIncomingTimeline('south')]) {
        const json = JSON.stringify(payload);
        expect(json).not.toContain('"overclocked":true');
        expect(json).not.toContain('radar_overclocked');
      }
      const hidden = engine
        .getFactionView('south')
        .opposingUnits.find((u) => u.unitClass === 'radar')!;
      expect(Object.keys(hidden).sort()).toEqual(['id', 'unitClass', 'visibility']);
    });
  });

  describe('Acoustic Fallback', () => {
    it('widens every zone and ignores the Counter-Battery Lock', () => {
      const engine = matchWith({ 'south-radar': { hp: 0 } });
      for (let i = 0; i < 3; i += 1) {
        turn(engine, 'north', fire('north-howitzer'));
        const zone = zoneOn(engine, 'south', 'north-howitzer')!;
        expect(zone.lockLevel).toBe(1);
        expect(zone.radiusMeters).toBeCloseTo(BASE.howitzer * FALLBACK);
        turn(engine, 'south');
      }
      expect(FALLBACK).toBeGreaterThanOrEqual(1.6);
      expect(FALLBACK).toBeLessThanOrEqual(1.75);
    });

    it('starts the moment the truck is destroyed, also under an Overclock', () => {
      const engine = matchWith({ 'south-radar': { x: 0, z: 40, hp: 5 } });
      turn(engine, 'north');
      turn(engine, 'south', overclock('south-radar'));
      shoot(engine, 'south-radar');
      expect(unit(engine, 'south-radar', 'south').destroyed).toBe(true);
      expect(zoneOn(engine, 'north', 'south-radar')).toBeUndefined();
      order(engine, 'north', fire('north-mlrs'));
      expect(zoneOn(engine, 'south', 'north-mlrs')!.radiusMeters).toBeCloseTo(BASE.mlrs * FALLBACK);
    });
  });

  describe('Battery Silenced', () => {
    it('ends the match with both guns gone and the truck still standing', () => {
      const engine = matchWith({
        'south-mlrs': { hp: 0 },
        'south-howitzer': { x: 0, z: 40, hp: 5 },
      });
      const { view } = shoot(engine, 'south-howitzer');
      expect(view.matchOutcome).toMatchObject({ winner: 'north' });
      expect(unit(engine, 'south-radar', 'south').destroyed).toBe(false);
    });

    it('does not end the match when only the truck is gone', () => {
      const engine = matchWith({ 'south-radar': { x: 0, z: 40, hp: 5 } });
      expect(shoot(engine, 'south-radar').view.matchOutcome).toBeNull();
      expect(engine.isMatchOver()).toBeNull();
    });

    it('is a Draw when one shot silences both Batteries', () => {
      const engine = matchWith({
        'north-mlrs': { hp: 0 },
        'south-mlrs': { hp: 0 },
        'north-howitzer': { x: 0, z: 0, hp: 5 },
        'south-howitzer': { x: 0, z: 16, hp: 5 },
      });
      // A shell halfway between them splashes both.
      const target = { x: 0, y: 0, z: 8 };
      const aim = solveAimForTarget(engine.getFactionView('north'), 'north-howitzer', target, 70);
      order(
        engine,
        'north',
        fire('north-howitzer', { ...SAFE_AIM, ...aim, elevationDeg: 70 }),
      );
      expect(engine.isMatchOver()).toMatchObject({ winner: null });
    });
  });

  it('reports a hit on a hidden truck with a hit band and never its class', () => {
    const engine = matchWith({ 'south-radar': { x: 0, z: 40 } });
    const { timeline } = withRules(ONE_EXACT_SHELL, () => shoot(engine, 'south-radar', 9));
    expect(unit(engine, 'south-radar', 'south').destroyed).toBe(false);
    expect(unit(engine, 'south-radar', 'south').hp).toBeLessThan(UNIT_PROFILES.radar.maxHp);
    const contact = timeline.events.find((e) => e.type === 'impact_contact_plotted')!;
    expect(JSON.stringify(contact)).not.toMatch(/radar/i);
    expect(JSON.stringify(engine.getFactionView('north').intel)).not.toMatch(/radar/i);
  });

  it('keeps a running Overclock and the unannounced EM Origin Zone in a v5 snapshot', () => {
    const engine = matchWith();
    order(engine, 'north', overclock('north-radar'));
    const snapshot = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    expect(snapshot.version).toBe(5);
    const restored = restoreMatch(snapshot);
    for (const e of [engine, restored]) {
      turn(e, 'north');
      turn(e, 'south', fire('south-howitzer'));
    }
    expect(restored.getIncomingTimeline('south')).toEqual(engine.getIncomingTimeline('south'));
    expect(restored.getFactionView('north')).toEqual(engine.getFactionView('north'));
    expect(zoneOn(restored, 'north', 'south-howitzer')!.radiusMeters).toBeCloseTo(36 * 0.55);
    expect(() => restoreMatch({ ...snapshot, version: 3 } as unknown as MatchSnapshot)).toThrow();
  });

  it('records Overclocks, EM zones and the lost radar in the Revealed History', () => {
    const engine = matchWith({
      'south-radar': { x: 0, z: 40, hp: 5 },
      'south-mlrs': { hp: 0 },
      'south-howitzer': { x: 40, z: 40, hp: 5 },
    });
    turn(engine, 'north', overclock('north-radar'));
    turn(engine, 'south');
    shoot(engine, 'south-radar');
    turn(engine, 'north');
    turn(engine, 'south');
    shoot(engine, 'south-howitzer');
    const { turns } = engine.getRevealedHistory()!;
    expect(turns[0]).toMatchObject({ side: 'north', commandPipsSpent: 1, radarLost: [] });
    expect(turns[0]!.actions).toMatchObject([{ type: 'overclock', unitId: 'north-radar' }]);
    expect(turns[0]!.intelIssued.south.originZones).toMatchObject([{ unitClass: 'radar' }]);
    expect(turns[2]!.radarLost).toEqual(['south']);
    expect(turns[4]!.radarLost).toEqual([]);
  });
});
