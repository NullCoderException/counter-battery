import { describe, expect, it } from 'vitest';
import {
  COUNTER_BATTERY_CONFIG,
  DEFAULT_BATTERY_ROSTER,
  MAX_BATTERY_UNITS,
  SPAWN_FAIRNESS_CONFIG,
  UNIT_PROFILES,
  unitDisplayName,
  unitTag,
  type BatteryRoster,
  type FactionSide,
  type MatchConfig,
  type MatchEngine,
  type UnitClass,
} from '../../src/contracts/sim';
import {
  createAiCommander,
  createMatch,
  restoreAiCommander,
  restoreMatch,
  solveAimForTarget,
} from '../../src/sim';

const SIDES = ['north', 'south'] as const;

/** Three existing-class Units a side, with a repeated class on each and different line-ups. */
const THREE_UNITS = {
  north: ['howitzer', 'mlrs', 'mlrs'],
  south: ['howitzer', 'howitzer', 'mlrs'],
} as const satisfies Record<FactionSide, BatteryRoster>;

const THREE_UNIT_IDS = {
  north: ['north-howitzer', 'north-mlrs', 'north-mlrs-2'],
  south: ['south-howitzer', 'south-howitzer-2', 'south-mlrs'],
} as const;

const idsOf = (engine: MatchEngine, side: FactionSide): string[] =>
  engine.getFactionView(side).friendlyUnits.map((u) => u.id);

/** Fires `unitId` at a ground point and ends nothing; fails the test if the engine rejects it. */
function fireAt(
  engine: MatchEngine,
  side: FactionSide,
  unitId: string,
  target: { x: number; z: number },
) {
  const solved = solveAimForTarget(
    engine.getFactionView(side),
    unitId,
    { x: target.x, y: 0, z: target.z },
    45,
  );
  const result = engine.dispatch(side, {
    type: 'fire',
    unitId,
    aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe('Battery rosters (issue #120, public src/sim seam)', () => {
  it('defaults to a Howitzer, an MLRS and a Radar Truck, exactly as an explicit default roster does', () => {
    for (const config of [{ seed: 7 }, { seed: 7, flatTerrain: true }] satisfies MatchConfig[]) {
      const implicit = createMatch(config);
      const explicit = createMatch({
        ...config,
        rosters: { north: DEFAULT_BATTERY_ROSTER, south: DEFAULT_BATTERY_ROSTER },
      });
      expect(explicit.exportSnapshot()).toEqual(implicit.exportSnapshot());
      expect(idsOf(implicit, 'north')).toEqual(['north-howitzer', 'north-mlrs', 'north-radar']);
      expect(idsOf(implicit, 'south')).toEqual(['south-howitzer', 'south-mlrs', 'south-radar']);
    }
  });

  it('derives stable Unit IDs and names for repeated classes and for one-sided rosters', () => {
    const engine = createMatch({ seed: 7, flatTerrain: true, rosters: THREE_UNITS });
    expect(idsOf(engine, 'north')).toEqual(THREE_UNIT_IDS.north);
    expect(idsOf(engine, 'south')).toEqual(THREE_UNIT_IDS.south);

    const oneSided = createMatch({ seed: 7, rosters: { south: ['mlrs'] } });
    expect(idsOf(oneSided, 'north')).toEqual(['north-howitzer', 'north-mlrs', 'north-radar']);
    expect(idsOf(oneSided, 'south')).toEqual(['south-mlrs']);

    expect(unitDisplayName('north-mlrs', 'mlrs')).toBe('MLRS');
    expect(unitDisplayName('north-howitzer-2', 'howitzer')).toBe('Howitzer 2');
    expect(unitTag('north-howitzer', 'howitzer')).toBe('HOW');
    expect(unitTag('north-mlrs-3', 'mlrs')).toBe('MLRS 3');
  });

  it('rejects empty, oversized and unknown-class rosters', () => {
    const start = (north: BatteryRoster) => () => createMatch({ seed: 1, rosters: { north } });
    expect(start([])).toThrow(RangeError);
    expect(start(Array<UnitClass>(MAX_BATTERY_UNITS + 1).fill('mlrs'))).toThrow(RangeError);
    expect(start(['tank' as UnitClass])).toThrow(/unknown Unit class 'tank'/);
  });

  it.each([
    ['one Unit', { north: ['mlrs'], south: ['howitzer'] }],
    ['three Units', THREE_UNITS],
    [
      'four Units',
      {
        north: ['howitzer', 'howitzer', 'mlrs', 'mlrs'],
        south: ['mlrs', 'mlrs', 'mlrs', 'howitzer'],
      },
    ],
  ] satisfies [string, Record<FactionSide, BatteryRoster>][])(
    'spawns %s a side within the fairness limits and inside one Deployment Zone',
    (_name, rosters) => {
      const zoneReach =
        COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters -
        COUNTER_BATTERY_CONFIG.deploymentZoneInteriorMarginMeters;
      for (const flatTerrain of [false, true]) {
        for (let seed = 1; seed <= (flatTerrain ? 1 : 12); seed += 1) {
          const engine = createMatch({ seed, rosters, flatTerrain });
          const north = engine.getFactionView('north');
          const south = engine.getFactionView('south');
          expect(north.friendlyUnits.map((u) => u.unitClass)).toEqual(rosters.north);
          expect(south.friendlyUnits.map((u) => u.unitClass)).toEqual(rosters.south);
          if (!flatTerrain) expect(Math.max(...north.terrain.heights)).toBeGreaterThan(5);

          for (const n of north.friendlyUnits) {
            for (const s of south.friendlyUnits) {
              expect(
                Math.hypot(n.position.x - s.position.x, n.position.z - s.position.z),
              ).toBeGreaterThanOrEqual(SPAWN_FAIRNESS_CONFIG.opposingUnitMinSeparationMeters);
            }
          }
          for (const [own, zone] of [
            [north, south.intel.deploymentZone],
            [south, north.intel.deploymentZone],
          ] as const) {
            own.friendlyUnits.forEach((a, i) => {
              expect(Math.abs(a.position.x)).toBeLessThanOrEqual(108);
              expect(Math.abs(a.position.z)).toBeLessThanOrEqual(108);
              for (const b of own.friendlyUnits.slice(i + 1)) {
                expect(
                  Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z),
                ).toBeGreaterThanOrEqual(SPAWN_FAIRNESS_CONFIG.friendlyUnitMinSpacingMeters);
              }
              expect(zone === null).toBe(flatTerrain);
              if (zone) {
                expect(
                  Math.hypot(a.position.x - zone.center.x, a.position.z - zone.center.z),
                ).toBeLessThanOrEqual(zoneReach + 1e-6);
              }
            });
          }
        }
      }
    },
  );

  it('keeps Fire Actions, empty racks and Origin Zones separate for two Units of one class', () => {
    const engine = createMatch({ seed: 7, flatTerrain: true, rosters: THREE_UNITS });
    const endTurn = (side: FactionSide) =>
      expect(engine.dispatch(side, { type: 'end_turn' }).ok).toBe(true);
    const unit = (id: string) =>
      engine.getFactionView('north').friendlyUnits.find((u) => u.id === id)!;

    // Wide of everything, so nobody is hurt.
    fireAt(engine, 'north', 'north-mlrs', { x: 100, z: 20 });
    expect(unit('north-mlrs')).toMatchObject({ needsReload: true, fireActionSpent: true });
    expect(unit('north-mlrs-2')).toMatchObject({ needsReload: false, fireActionSpent: false });
    
    // Three Command Pips serve the whole Battery, however many Units it fields: no second Salvo.
    const second = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs-2',
      aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 50 },
    });
    expect(second).toMatchObject({ ok: false, code: 'insufficient_command_pips' });
    fireAt(engine, 'north', 'north-howitzer', { x: 100, z: 20 });
    expect(engine.getFactionView('north').remainingCommandPips).toBe(0);
    endTurn('north');
    endTurn('south');
    fireAt(engine, 'north', 'north-mlrs-2', { x: 100, z: 20 });
    expect(unit('north-mlrs-2').needsReload).toBe(true);
    endTurn('north');

    const zones = engine.getFactionView('south').intel.originZones;
    expect(zones.map((z) => z.sourceUnitId).sort()).toEqual([
      'north-howitzer',
      'north-mlrs',
      'north-mlrs-2',
    ]);
  });

  it('hides every living opposing Unit and ends only when the last one is destroyed', () => {
    const engine = createMatch({ seed: 7, flatTerrain: true, rosters: THREE_UNITS });
    const destroyed: string[] = [];
    for (let round = 0; round < 40 && engine.isMatchOver() === null; round += 1) {
      const target = engine.getFactionView('south').friendlyUnits.find((u) => !u.destroyed)!;
      const view = engine.getFactionView('north');
      expect(view.opposingUnits.map((u) => u.id)).toEqual(THREE_UNIT_IDS.south);
      expect(view.opposingUnits.filter((u) => u.visibility === 'destroyed').map((u) => u.id)).toEqual(
        destroyed,
      );
      for (const opposing of view.opposingUnits) {
        expect(Object.keys(opposing).sort()).toEqual(['id', 'unitClass', 'visibility']);
      }
      expect(view.destroyedWrecks.map((w) => w.id)).toEqual(destroyed);

      fireAt(engine, 'north', 'north-howitzer', target.position);
      const after = engine.getFactionView('south').friendlyUnits;
      destroyed.splice(0, destroyed.length, ...after.filter((u) => u.destroyed).map((u) => u.id));
      if (engine.isMatchOver() === null) {
        expect(destroyed.length).toBeLessThan(3);
        engine.dispatch('north', { type: 'end_turn' });
        engine.dispatch('south', { type: 'end_turn' });
      }
    }
    expect(destroyed).toEqual(THREE_UNIT_IDS.south);
    const outcome = engine.isMatchOver()!;
    expect(outcome.winner).toBe('north');
    expect(outcome.stats.bySide.north.survivingUnits.map((u) => u.id)).toEqual(
      THREE_UNIT_IDS.north,
    );
    expect(outcome.stats.bySide.south.survivingUnits).toEqual([]);
  });

  it('plays three-Unit AI matches to the same end, history included, across a snapshot restore', () => {
    const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    const play = (restoreAtTurn: number | null) => {
      let engine = createMatch({ seed: 11, rosters: THREE_UNITS });
      let commanders = {
        north: createAiCommander({ side: 'north', difficulty: 'veteran', seed: 11 }),
        south: createAiCommander({ side: 'south', difficulty: 'standard', seed: 11 }),
      };
      for (let turn = 0; turn < 160 && engine.isMatchOver() === null; turn += 1) {
        if (turn === restoreAtTurn) {
          engine = restoreMatch(json(engine.exportSnapshot()));
          commanders = {
            north: restoreAiCommander(json(commanders.north.exportSnapshot())),
            south: restoreAiCommander(json(commanders.south.exportSnapshot())),
          };
        }
        commanders[engine.getFactionView('north').activeSide].playTurn(engine);
      }
      return engine;
    };

    const straight = play(null);
    const restored = play(9);
    const history = straight.getRevealedHistory();
    expect(history).not.toBeNull();
    // Through JSON on both sides, because a calm wind can hold a -0, which JSON writes as 0.
    expect(json(restored.exportSnapshot())).toEqual(json(straight.exportSnapshot()));
    expect(json(restored.getRevealedHistory())).toEqual(json(history));

    const allIds = SIDES.flatMap((side) => THREE_UNIT_IDS[side]);
    expect(history!.initialUnits.map((u) => u.unitId)).toEqual(allIds);
    for (const turn of history!.turns) {
      expect(turn.unitsAtEnd.map((u) => u.unitId)).toEqual(allIds);
    }
    // The planner uses the whole Battery, not just the first Unit of each class.
    const shooters = new Set(
      history!.turns.flatMap((t) => t.actions.filter((a) => a.type === 'fire').map((a) => a.unitId)),
    );
    expect(shooters.has('north-mlrs-2')).toBe(true);
  });

  it('refuses a snapshot naming a Unit class these rules do not have', () => {
    const snapshot = createMatch({ seed: 7, flatTerrain: true }).exportSnapshot();
    const units = snapshot.state.units as readonly Record<string, string | number>[];
    const altered = {
      ...snapshot,
      state: { ...snapshot.state, units: units.map((u) => ({ ...u, unitClass: 'tank' })) },
    } as typeof snapshot;
    expect(() => restoreMatch(altered)).toThrow(/Unknown Unit class/);
  });

  it('gives every Unit its class profile', () => {
    const view = createMatch({ seed: 3, rosters: THREE_UNITS }).getFactionView('north');
    for (const unit of view.friendlyUnits) {
      const profile = UNIT_PROFILES[unit.unitClass];
      expect([unit.hp, unit.movementBudgetMeters]).toEqual([
        profile.maxHp,
        profile.movementBudgetMeters,
      ]);
      // Movement Budget is bought with a Command Pip, so no Unit starts a turn with any.
      expect(unit.remainingBudgetMeters).toBe(0);
    }
  });
});
