import { afterEach, describe, expect, it } from 'vitest';
import {
  CHAFF_CONFIG,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
  type AimSolution,
  type DispatchResult,
  type FactionSide,
  type FactionView,
  type JsonObject,
  type MatchEngine,
  type MatchSnapshot,
  type OrdnanceType,
  type TurnCommand,
  type UnitId,
  type Vec2,
} from '../../src/contracts/sim';
import {
  createMatch,
  previewAim,
  readRadarMasking,
  restoreMatch,
  solveAimForTarget,
} from '../../src/sim';
import { ONE_EXACT_SHELL, withRules } from '../support/rules';

const CFG = COUNTER_BATTERY_CONFIG;
const BASE = CFG.originZoneBaseRadiusMeters;
const { roundsPerHowitzer: ROUNDS, cloudRadiusMeters: RADIUS, originZoneMultiplier: CHAFF } =
  CHAFF_CONFIG;
const OUT_OF_BOUNDS: AimSolution = { azimuthDeg: 0, elevationDeg: 45, powerPct: 100 };

type UnitPatch = Partial<Vec2> & { hp?: number; overclocked?: boolean };

/** A windless flat match with any Units moved. North guns: Howitzer (-26, -80), MLRS (26, -68). */
function matchWith(units: Readonly<Record<UnitId, UnitPatch>> = {}, ridgeZ?: number): MatchEngine {
  const snap = JSON.parse(
    JSON.stringify(createMatch({ seed: 107, flatTerrain: true }).exportSnapshot()),
  ) as MatchSnapshot;
  const all = snap.state.units as unknown as readonly { readonly id: UnitId }[];
  const heights = Array.from({ length: 129 * 129 }, (_, i) => {
    const z = Math.floor(i / 129) * 2 - 128;
    return 10 + (ridgeZ === undefined ? 0 : 10 * Math.max(0, 1 - Math.abs(z - ridgeZ) / 14));
  });
  return restoreMatch({
    ...snap,
    state: {
      ...snap.state,
      heights,
      initialHeights: heights,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      units: all.map((u) => ({ ...u, ...(units[u.id] as JsonObject | undefined) })),
    },
  });
}

function order(engine: MatchEngine, side: FactionSide, command: TurnCommand) {
  const result = engine.dispatch(side, command);
  if (!result.ok) throw new Error(`${command.type} rejected: ${result.code}`);
  return result;
}
const endTurn = (engine: MatchEngine, side: FactionSide) => order(engine, side, { type: 'end_turn' });

function aimAt(engine: MatchEngine, unitId: UnitId, at: Vec2): AimSolution {
  const side = unitId.startsWith('north') ? 'north' : 'south';
  const view = engine.getFactionView(side);
  const solved = solveAimForTarget(view, unitId, { ...at, y: 10 }, 60);
  expect(solved.reachable).toBe(true);
  return { azimuthDeg: solved.azimuthDeg, powerPct: solved.powerPct, elevationDeg: 60 };
}
const chaffCommand = (unitId: UnitId, aim: AimSolution): TurnCommand => ({
  type: 'fire',
  unitId,
  aim,
  ordnanceType: 'howitzer_chaff_155mm',
});
const chaff = (engine: MatchEngine, side: FactionSide, at: Vec2) =>
  order(engine, side, chaffCommand(`${side}-howitzer`, aimAt(engine, `${side}-howitzer`, at)));
const fire = (engine: MatchEngine, unitId: UnitId) =>
  order(engine, unitId.startsWith('north') ? 'north' : 'south', {
    type: 'fire',
    unitId,
    aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 40 },
  });
const code = (result: DispatchResult) => (result.ok ? null : result.code);
const clouds = (engine: MatchEngine, side: FactionSide = 'north') =>
  engine.getFactionView(side).chaffClouds;
const howitzer = (view: FactionView) => view.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
const zoneOf = (engine: MatchEngine, viewer: FactionSide, source: UnitId) =>
  engine.getFactionView(viewer).intel.originZones.find((z) => z.sourceUnitId === source)!;

const MLRS_AT = { x: 26, z: -68 };

const restores: (() => void)[] = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});
function patchChaff(values: { -readonly [K in keyof typeof CHAFF_CONFIG]?: number | boolean }): void {
  const before = { ...CHAFF_CONFIG };
  Object.assign(CHAFF_CONFIG, values);
  restores.push(() => Object.assign(CHAFF_CONFIG, before));
}
function patchCounterBattery(
  values: { -readonly [K in keyof typeof COUNTER_BATTERY_CONFIG]?: boolean },
): void {
  const before = { ...COUNTER_BATTERY_CONFIG };
  Object.assign(COUNTER_BATTERY_CONFIG, values);
  restores.push(() => Object.assign(COUNTER_BATTERY_CONFIG, before));
}

describe('Chaff (issue #107)', () => {
  describe('Fire Action', () => {
    it('costs one Command Pip and leaves the Howitzer its Fire Action, before or after it (#136)', () => {
      const engine = matchWith();
      expect(howitzer(engine.getFactionView('north')).remainingChaffRounds).toBe(ROUNDS);
      const { view } = chaff(engine, 'north', { x: 0, z: -20 });
      expect(view.remainingCommandPips).toBe(2);
      expect(howitzer(view)).toMatchObject({
        remainingChaffRounds: ROUNDS - 1,
        fireActionSpent: false,
        needsReload: false,
      });
      const shot = fire(engine, 'north-howitzer');
      expect(howitzer(shot.view).fireActionSpent).toBe(true);
      expect(shot.view.remainingCommandPips).toBe(1);
      const again: TurnCommand = { type: 'fire', unitId: 'north-howitzer', aim: OUT_OF_BOUNDS };
      expect(code(engine.dispatch('north', again))).toBe('unit_already_fired');

      const after = chaff(engine, 'north', { x: 0, z: -20 });
      expect(after.view.remainingCommandPips).toBe(0);
      expect(howitzer(after.view).remainingChaffRounds).toBe(ROUNDS - 2);
    });

    it('can spend the Fire Action, as it did in #107', () => {
      patchChaff({ spendsFireAction: true });
      const engine = matchWith();
      expect(howitzer(chaff(engine, 'north', { x: 0, z: -20 }).view).fireActionSpent).toBe(true);
      const again = chaffCommand('north-howitzer', OUT_OF_BOUNDS);
      expect(code(engine.dispatch('north', again))).toBe('unit_already_fired');
    });

    it('hides the shells that follow it without stepping Lock twice on the same turn, and leaves the opponent with the last zone alone', () => {
      const engine = matchWith();
      const gun = howitzer(engine.getFactionView('north')).position;
      const home = { x: gun.x + 20, z: gun.z };
      chaff(engine, 'north', home);
      fire(engine, 'north-howitzer');
      expect(howitzer(engine.getFactionView('north')).counterBatteryLockLevel).toBe(1);
      endTurn(engine, 'north');
      const zones = engine
        .getFactionView('south')
        .intel.originZones.filter((z) => z.sourceUnitId === 'north-howitzer');
      expect(zones).toHaveLength(1);
      expect(zones[0]!.lockLevel).toBe(1);
      expect(zones[0]!.radiusMeters).toBeCloseTo(BASE.howitzer * CHAFF);
      const plotted = engine
        .getIncomingTimeline('south')!
        .events.filter((e) => e.type === 'origin_zone_plotted');
      expect(plotted).toHaveLength(2);
      expect(plotted[1]).toMatchObject({ replacedOriginZoneId: plotted[0]!.intel.id });
    });

    it('steps Counter-Battery Lock at most once per Unit per turn, while still stepping across turns and resetting on a Scoot', () => {
      // Turn 1: Chaff -> HE stays L1. Turn 2 (no Scoot): Chaff -> HE steps L1 -> L2 once, never L3.
      const engine = matchWith();
      const gun = howitzer(engine.getFactionView('north')).position;
      const home = { x: gun.x + 20, z: gun.z };
      chaff(engine, 'north', home);
      fire(engine, 'north-howitzer');
      expect(zoneOf(engine, 'south', 'north-howitzer')).toMatchObject({ lockLevel: 1 });
      endTurn(engine, 'north');
      endTurn(engine, 'south');

      chaff(engine, 'north', home);
      expect(zoneOf(engine, 'south', 'north-howitzer').lockLevel).toBe(2);
      fire(engine, 'north-howitzer');
      const turn2Zone = zoneOf(engine, 'south', 'north-howitzer');
      expect(turn2Zone.lockLevel).toBe(2);
      expect(turn2Zone.radiusMeters).toBeCloseTo(
        BASE.howitzer * CFG.lockLevelRadiusMultiplier[2] * CHAFF,
      );

      // Same-turn HE -> Chaff and Chaff -> Chaff do not double-step Lock either.
      const rev = matchWith();
      fire(rev, 'north-howitzer');
      chaff(rev, 'north', { x: 0, z: -20 });
      chaff(rev, 'north', { x: 0, z: -20 });
      expect(zoneOf(rev, 'south', 'north-howitzer').lockLevel).toBe(1);

      // Same-turn HE -> Scoot (>= clearance ring) -> Chaff resets Lock to L1 and moves lastFiredPosition.
      const reset = matchWith();
      fire(reset, 'north-howitzer');
      endTurn(reset, 'north');
      endTurn(reset, 'south');
      fire(reset, 'north-howitzer');
      expect(zoneOf(reset, 'south', 'north-howitzer').lockLevel).toBe(2);
      const start = howitzer(reset.getFactionView('north')).position;
      const dest = { x: start.x + UNIT_PROFILES.howitzer.scootClearanceDistanceMeters + 2, z: start.z };
      order(reset, 'north', { type: 'move', unitId: 'north-howitzer', destination: dest });
      chaff(reset, 'north', { x: 0, z: -20 });
      expect(zoneOf(reset, 'south', 'north-howitzer').lockLevel).toBe(1);
      const afterReset = howitzer(reset.getFactionView('north'));
      expect(afterReset.counterBatteryLockLevel).toBe(1);
      expect(afterReset.lockResetCleared).toBe(false);
      expect(afterReset.lastFiredPosition!.x).toBeCloseTo(dest.x, 1);

      // Mid-turn snapshot/restore between Chaff and HE preserves same-turn Lock-neutrality.
      const mid = matchWith();
      chaff(mid, 'north', home);
      const restored = restoreMatch(
        JSON.parse(JSON.stringify(mid.exportSnapshot())) as MatchSnapshot,
      );
      fire(restored, 'north-howitzer');
      expect(zoneOf(restored, 'south', 'north-howitzer')).toMatchObject({
        lockLevel: 1,
        radiusMeters: BASE.howitzer * CHAFF,
      });
    });

    it('can still step Lock twice in one turn when sameTurnLockEscalation is enabled', () => {
      patchCounterBattery({ sameTurnLockEscalation: true });
      const engine = matchWith();
      const gun = howitzer(engine.getFactionView('north')).position;
      chaff(engine, 'north', { x: gun.x + 20, z: gun.z });
      fire(engine, 'north-howitzer');
      expect(zoneOf(engine, 'south', 'north-howitzer').lockLevel).toBe(2);
    });

    it('refuses ordnance the Unit does not carry, and Chaff once the rounds are gone', () => {
      const engine = matchWith();
      const ask = (unitId: UnitId, ordnanceType: OrdnanceType) =>
        code(engine.dispatch('north', { type: 'fire', unitId, aim: OUT_OF_BOUNDS, ordnanceType }));
      expect(ask('north-mlrs', 'howitzer_chaff_155mm')).toBe('ordnance_unavailable');
      expect(ask('north-mlrs', 'howitzer_shell_155mm')).toBe('ordnance_unavailable');
      expect(ask('north-howitzer', 'mlrs_rocket')).toBe('ordnance_unavailable');
      expect(ask('north-radar', 'howitzer_chaff_155mm')).toBe('unit_unarmed');
      expect(engine.getFactionView('north').remainingCommandPips).toBe(3);

      for (let i = 0; i < ROUNDS; i += 1) {
        chaff(engine, 'north', { x: 0, z: -20 });
        endTurn(engine, 'north');
        endTurn(engine, 'south');
      }
      expect(ask('north-howitzer', 'howitzer_chaff_155mm')).toBe('chaff_depleted');
      expect(ask('north-howitzer', 'howitzer_shell_155mm')).toBeNull();
    });

    it('is one round that flies exactly like an undispersed HE shell, wind included', () => {
      const land = (ordnanceType: OrdnanceType) => {
        const engine = createMatch({ seed: 12 });
        const aim = { azimuthDeg: 170, elevationDeg: 62, powerPct: 55 };
        const { timeline } = order(engine, 'north', {
          type: 'fire',
          unitId: 'north-howitzer',
          aim,
          ordnanceType,
        });
        const impacts = timeline.events.filter((e) => e.type === 'projectile_impacted');
        expect(impacts).toHaveLength(1);
        return { at: impacts[0]!.position, timeSec: impacts[0]!.timeSec };
      };
      const chaffRound = land('howitzer_chaff_155mm');
      expect(chaffRound).toEqual(withRules(ONE_EXACT_SHELL, () => land('howitzer_shell_155mm')));
    });

    it('gives the Howitzer away like any other shot, also out of bounds, and locks on', () => {
      const engine = matchWith();
      const { timeline } = order(engine, 'north', chaffCommand('north-howitzer', OUT_OF_BOUNDS));
      expect(timeline.events.some((e) => e.type === 'chaff_cloud_deployed')).toBe(false);
      expect(howitzer(engine.getFactionView('north')).remainingChaffRounds).toBe(ROUNDS - 1);
      expect(clouds(engine)).toEqual([]);
      expect(zoneOf(engine, 'south', 'north-howitzer').radiusMeters).toBeCloseTo(BASE.howitzer);
      endTurn(engine, 'north');
      endTurn(engine, 'south');
      chaff(engine, 'north', { x: 0, z: 0 });
      expect(zoneOf(engine, 'south', 'north-howitzer').lockLevel).toBe(2);
    });

    it('does no harm, digs no Crater and never tells that it burst on a hidden Unit', () => {
      const run = (southAt: Vec2) => {
        const engine = matchWith({ 'south-howitzer': southAt });
        const before = Array.from(engine.getFactionView('north').terrain.heights);
        const result = chaff(engine, 'north', { x: 0, z: 40 });
        expect(Array.from(result.view.terrain.heights)).toEqual(before);
        expect(result.view.intel.impactContacts).toEqual([]);
        expect(howitzer(engine.getFactionView('south')).hp).toBe(UNIT_PROFILES.howitzer.maxHp);
        endTurn(engine, 'north');
        return result;
      };
      const onTarget = run({ x: 0, z: 40 });
      expect(onTarget.timeline).toEqual(run({ x: 60, z: 90 }).timeline);
      expect(onTarget.timeline.events.map((e) => e.type)).toEqual([
        'projectile_launched',
        'projectile_impacted',
        'chaff_cloud_deployed',
      ]);
    });

    it('is not a shot in the match summary', () => {
      const engine = matchWith({
        'south-mlrs': { hp: 0 },
        'south-howitzer': { x: 0, z: 0, hp: 5 },
      });
      chaff(engine, 'north', { x: 0, z: 0 });
      endTurn(engine, 'north');
      endTurn(engine, 'south');
      const { view } = order(engine, 'north', {
        type: 'fire',
        unitId: 'north-howitzer',
        aim: aimAt(engine, 'north-howitzer', { x: 0, z: 0 }),
      });
      expect(view.matchOutcome!.stats.bySide.north).toMatchObject({ shotsFired: 1, hits: 1 });
    });

    it('warns of a clipped ridge but not of friendly Splash', () => {
      const engine = matchWith();
      const view = engine.getFactionView('north');
      const aim = aimAt(engine, 'north-howitzer', MLRS_AT);
      const risk = (ordnance?: OrdnanceType) =>
        previewAim(view, 'north-howitzer', aim, ordnance).clipRisk.reason;
      expect(risk()).toBe('friendly_splash');
      expect(risk('howitzer_chaff_155mm')).toBe('none');
    });
  });

  describe('Chaff Cloud', () => {
    it('is the same for both sides, and the opponent sees only the end of the flight', () => {
      const engine = matchWith();
      chaff(engine, 'north', { x: 0, z: -20 });
      endTurn(engine, 'north');
      expect(clouds(engine, 'north')).toMatchObject([
        { side: 'north', radiusMeters: RADIUS, createdOnTurn: 1, lastTurn: 3 },
      ]);
      expect(clouds(engine, 'south')).toEqual(clouds(engine, 'north'));

      const recap = engine.getIncomingTimeline('south')!.events;
      const launch = recap.find((e) => e.type === 'projectile_launched')!;
      expect(launch).toMatchObject({
        visibility: 'masked_incoming',
        ordnanceType: 'howitzer_chaff_155mm',
      });
      expect(launch).not.toHaveProperty('origin');
      const burst = recap.find((e) => e.type === 'chaff_cloud_deployed')!;
      expect(burst.timeSec).toBeGreaterThan(launch.timeSec);
      // The stock is the shooter's business.
      expect(JSON.stringify(engine.getFactionView('south').opposingUnits)).not.toMatch(/chaff/i);
    });

    it('covers the two next turns of the side that fired it, and is gone after the second', () => {
      for (const side of ['north', 'south'] as const) {
        const engine = matchWith();
        const other = side === 'north' ? 'south' : 'north';
        if (side === 'south') endTurn(engine, 'north');
        chaff(engine, side, { x: 0, z: 0 });
        const seen: number[] = [];
        for (let i = 0; i < 3; i += 1) {
          seen.push(clouds(engine).length);
          endTurn(engine, side);
          seen.push(clouds(engine).length);
          endTurn(engine, other);
        }
        // Turn N, N+1 and N+2 of the side, each followed by the opponent's.
        expect(seen, side).toEqual([1, 1, 1, 1, 1, 0]);
      }
    });

    it('widens the zone of whoever fires from inside, but not of the shot that made it', () => {
      const engine = matchWith({ 'south-howitzer': { x: 30, z: -40 } });
      chaff(engine, 'north', MLRS_AT);
      expect(zoneOf(engine, 'south', 'north-howitzer').radiusMeters).toBeCloseTo(BASE.howitzer);
      fire(engine, 'north-mlrs');
      expect(zoneOf(engine, 'south', 'north-mlrs').radiusMeters).toBeCloseTo(BASE.mlrs * CHAFF);
      endTurn(engine, 'north');
      fire(engine, 'south-howitzer');
      fire(engine, 'south-mlrs');
      expect(zoneOf(engine, 'north', 'south-howitzer').radiusMeters).toBeCloseTo(
        BASE.howitzer * CHAFF,
      );
      expect(zoneOf(engine, 'north', 'south-mlrs').radiusMeters).toBeCloseTo(BASE.mlrs);
    });

    it('adds nothing where two clouds overlap', () => {
      const engine = matchWith();
      for (let i = 0; i < 2; i += 1) {
        chaff(engine, 'north', MLRS_AT);
        if (i === 0) {
          endTurn(engine, 'north');
          endTurn(engine, 'south');
        }
      }
      expect(clouds(engine)).toHaveLength(2);
      fire(engine, 'north-mlrs');
      expect(zoneOf(engine, 'south', 'north-mlrs').radiusMeters).toBeCloseTo(BASE.mlrs * CHAFF);
    });

    it('works under an Overclock, which only sees past ridges', () => {
      const engine = matchWith(
        { 'north-mlrs': { x: 26, z: -54 }, 'south-radar': { overclocked: true } },
        -40,
      );
      chaff(engine, 'north', { x: 26, z: -54 });
      fire(engine, 'north-mlrs');
      expect(zoneOf(engine, 'south', 'north-mlrs').radiusMeters).toBeCloseTo(
        BASE.mlrs * CFG.overclockMultiplier * CHAFF,
      );
    });

    it.each([
      ['a ridge', -40, 100],
      ['Acoustic Fallback', undefined, 0],
    ])('shares the cap with %s', (_name, ridgeZ, radarHp) => {
      const engine = matchWith(
        { 'north-mlrs': { x: 26, z: -54 }, 'south-radar': { hp: radarHp } },
        ridgeZ,
      );
      chaff(engine, 'north', { x: 26, z: -54 });
      fire(engine, 'north-mlrs');
      expect(zoneOf(engine, 'south', 'north-mlrs').radiusMeters).toBeCloseTo(
        BASE.mlrs * CFG.maxOriginZoneWideningMultiplier,
      );
    });

    it('hides an Overclocking Radar Truck as well', () => {
      const engine = matchWith();
      chaff(engine, 'north', { x: -62, z: -108 });
      order(engine, 'north', { type: 'overclock_radar', unitId: 'north-radar' });
      expect(zoneOf(engine, 'south', 'north-radar').radiusMeters).toBeCloseTo(BASE.radar * CHAFF);
    });

    it('shows up in the cover readout, here and at another spot', () => {
      const engine = matchWith();
      const read = (at?: Vec2) => readRadarMasking(engine.getFactionView('north'), 'north-mlrs', at)!;
      expect(read()).toMatchObject({ inChaff: false, totalMultiplier: 1 });
      chaff(engine, 'north', MLRS_AT);
      expect(read()).toMatchObject({ cover: 'exposed', inChaff: true, totalMultiplier: CHAFF });
      expect(read({ x: 26 - RADIUS - 2, z: -68 })).toMatchObject({ inChaff: false });
    });
  });

  it('reads its constants at call time', () => {
    patchChaff({ roundsPerHowitzer: 1, cloudRadiusMeters: 20, cloudDurationTurns: 1 });
    const engine = matchWith();
    const { view } = chaff(engine, 'north', MLRS_AT);
    expect(howitzer(view).remainingChaffRounds).toBe(0);
    expect(view.chaffClouds).toMatchObject([{ radiusMeters: 20, lastTurn: 2 }]);
    patchChaff({ originZoneMultiplier: 1.2 });
    fire(engine, 'north-mlrs');
    expect(zoneOf(engine, 'south', 'north-mlrs').radiusMeters).toBeCloseTo(BASE.mlrs * 1.2);
  });

  it('keeps rounds, clouds and the masked recap in a snapshot', () => {
    const engine = matchWith();
    chaff(engine, 'north', MLRS_AT);
    const restored = restoreMatch(
      JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot,
    );
    for (const e of [engine, restored]) {
      fire(e, 'north-mlrs');
      endTurn(e, 'north');
    }
    expect(restored.getIncomingTimeline('south')).toEqual(engine.getIncomingTimeline('south'));
    for (const side of ['north', 'south'] as const) {
      expect(restored.getFactionView(side)).toEqual(engine.getFactionView(side));
    }
    expect(clouds(restored)).toHaveLength(1);
    expect(howitzer(restored.getFactionView('north')).remainingChaffRounds).toBe(ROUNDS - 1);
  });

  it('is on record in the Revealed History, clouds included', () => {
    const engine = matchWith({
      'south-mlrs': { hp: 0 },
      'south-howitzer': { x: 0, z: 0, hp: 5 },
    });
    chaff(engine, 'north', MLRS_AT);
    for (let i = 0; i < 3; i += 1) {
      endTurn(engine, 'north');
      endTurn(engine, 'south');
    }
    order(engine, 'north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: aimAt(engine, 'north-howitzer', { x: 0, z: 0 }),
    });
    const { turns } = engine.getRevealedHistory()!;
    expect(turns[0]!.actions).toMatchObject([
      { type: 'fire', ordnanceType: 'howitzer_chaff_155mm', projectiles: [{ craterPatch: null }] },
    ]);
    // North's turns 1 to 3, with South's in between, and not South's third or North's fourth.
    expect(turns.map((t) => t.chaffCloudsAtEnd.length)).toEqual([1, 1, 1, 1, 1, 0, 0]);
  });
});
