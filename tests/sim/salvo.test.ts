import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type UnitDestroyedEvent,
  type VisibleProjectileLaunchedEvent,
} from '../../src/contracts/sim';
import { createMatch, previewAim, restoreMatch } from '../../src/sim';

function createZeroWindFixture(
  unitOverrides: Array<{
    id: string;
    side: 'north' | 'south';
    unitClass: 'howitzer' | 'mlrs';
    x: number;
    z: number;
    hp: number;
  }>,
  seed = 36,
): ReturnType<typeof restoreMatch> {
  const base = createMatch({ seed, flatTerrain: true });
  const snap = base.exportSnapshot();
  const units = unitOverrides.map((u) => ({
    id: u.id,
    side: u.side,
    unitClass: u.unitClass,
    x: u.x,
    z: u.z,
    hp: u.hp,
    remainingBudgetMeters: UNIT_PROFILES[u.unitClass].movementBudgetMeters,
    reloadCooldownTurns: 0,
    isPinned: false,
    fireActionSpent: false,
    counterBatteryLockLevel: 1,
    lastFiredPosition: null,
    destroyedOnTurn: u.hp <= 0 ? 1 : null,
  }));

  const modified: MatchSnapshot = {
    ...snap,
    state: {
      ...snap.state,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      previousWind: null,
      units,
    },
  };
  return restoreMatch(modified);
}

function powerForFlatRangeAt45(unitClass: 'howitzer' | 'mlrs', rangeMeters: number): number {
  const profile = UNIT_PROFILES[unitClass];
  const speed = Math.sqrt(rangeMeters * BALLISTICS_CONFIG.gravityMetersPerSecSq);
  return (
    ((speed - profile.minMuzzleSpeedMetersPerSec) /
      (profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec)) *
    100
  );
}

describe('MLRS ripple Salvo, dispersion, and Reload Cooldown (public src/sim seam, #36)', () => {
  it('ripple-launches 6 MLRS rockets at 0.20 s intervals with sfc32-seeded dispersion (±2.5° az, ±1.5° el, ±3% speed) and carves 6 smooth 4.5 m / 1.1 m / +0.20 m Craters', () => {
    const engineA = createZeroWindFixture(
      [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -60, z: -50, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 0, z: -50, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 80, z: 80, hp: 100 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -80, z: 80, hp: 70 },
      ],
      3601,
    );
    const engineB = restoreMatch(
      JSON.parse(JSON.stringify(engineA.exportSnapshot())) as MatchSnapshot,
    );

    const aim = { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('mlrs', 100) };
    const resA = engineA.dispatch('north', { type: 'fire', unitId: 'north-mlrs', aim });
    const resB = engineB.dispatch('north', { type: 'fire', unitId: 'north-mlrs', aim });

    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    if (!resA.ok || !resB.ok) return;

    // 100% deterministic replay from identical snapshot / PRNG state
    expect(resA.timeline).toEqual(resB.timeline);

    const launches = resA.timeline.events.filter(
      (e): e is VisibleProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'visible',
    );
    const impacts = resA.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );

    expect(launches).toHaveLength(6);
    expect(impacts).toHaveLength(6);

    // Exact 0.20 s ripple spacing and mlrs_rocket ordnanceType
    const launchTimes = launches.map((l) => l.launchTimeSec).sort((a, b) => a - b);
    for (let i = 0; i < 6; i += 1) {
      expect(launchTimes[i]).toBeCloseTo(i * 0.2, 6);
      expect(launches[i]!.ordnanceType).toBe('mlrs_rocket');
      expect(launches[i]!.unitClass).toBe('mlrs');
    }

    // Verify per-rocket seeded dispersion stays strictly within ±2.5° az, ±1.5° el, ±3% speed
    // and is genuinely dispersed (not identical rockets)
    const nominalSpeed =
      UNIT_PROFILES.mlrs.minMuzzleSpeedMetersPerSec +
      (aim.powerPct / 100) *
        (UNIT_PROFILES.mlrs.maxMuzzleSpeedMetersPerSec -
          UNIT_PROFILES.mlrs.minMuzzleSpeedMetersPerSec);
    const uniqueSpeeds = new Set<number>();
    for (const launch of launches) {
      const { x: vx, y: vy, z: vz } = launch.initialVelocity;
      const speed = Math.hypot(vx, vy, vz);
      const horizSpeed = Math.hypot(vx, vz);
      const elDeg = (Math.atan2(vy, horizSpeed) * 180) / Math.PI;
      const azDeg = ((Math.atan2(vx, -vz) * 180) / Math.PI + 360) % 360;
      const azDelta = ((azDeg - aim.azimuthDeg + 540) % 360) - 180;

      expect(Math.abs(azDelta)).toBeLessThanOrEqual(2.5 + 1e-6);
      expect(Math.abs(elDeg - aim.elevationDeg)).toBeLessThanOrEqual(1.5 + 1e-6);
      expect(Math.abs(speed / nominalSpeed - 1)).toBeLessThanOrEqual(0.03 + 1e-6);
      uniqueSpeeds.add(Math.round(speed * 1000));
    }
    expect(uniqueSpeeds.size).toBeGreaterThanOrEqual(4);

    // Impacts are ordered chronologically and each carves a 4.5 m / 1.1 m / +0.20 m MLRS crater
    for (let i = 1; i < impacts.length; i += 1) {
      expect(impacts[i]!.timeSec).toBeGreaterThanOrEqual(impacts[i - 1]!.timeSec);
    }
    for (const imp of impacts) {
      expect(imp.outOfBounds).toBe(false);
      expect(imp.ordnanceType).toBe('mlrs_rocket');
      expect(imp.craterPatch).not.toBeNull();
      expect(imp.craterPatch!.bowlRadiusMeters).toBe(4.5);
    }

    // Timeline events are monotonically sorted in chronological order
    for (let i = 1; i < resA.timeline.events.length; i += 1) {
      expect(resA.timeline.events[i]!.timeSec).toBeGreaterThanOrEqual(
        resA.timeline.events[i - 1]!.timeSec,
      );
    }
    expect(resA.timeline.durationSec).toBeCloseTo(impacts[impacts.length - 1]!.timeSec, 6);

    // Terrain deformed by 6 MLRS craters (at least -1.0 m deep and raised rims > 0.1 m)
    expect(Math.min(...resA.view.terrain.heights)).toBeLessThan(-1.0);
    expect(Math.max(...resA.view.terrain.heights)).toBeGreaterThan(0.1);
  });

  it(`resolves direct (${UNIT_PROFILES.mlrs.directHitDamage} dmg) and Splash (${UNIT_PROFILES.mlrs.splashMaxDamage}->${UNIT_PROFILES.mlrs.splashMinDamage} dmg over ${UNIT_PROFILES.mlrs.directHitRadiusMeters}-${UNIT_PROFILES.mlrs.splashRadiusMeters} m) damage and mid-Salvo Unit destruction chronologically while remaining rockets continue carving Craters`, () => {
    // Place fragile enemy MLRS (10 HP) right at the target point (0, 50) so an early rocket destroys it mid-Salvo,
    // and keep a friendly Howitzer close enough to observe exact friendlyDamage per rocket against the MLRS curve.
    const engine = createZeroWindFixture(
      [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 7, z: 50, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 0, z: -50, hp: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 0, z: 50, hp: 10 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 80, z: 80, hp: 0 },
      ],
      3602,
    );

    const aim = { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('mlrs', 100) };
    const res = engine.dispatch('north', { type: 'fire', unitId: 'north-mlrs', aim });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impacts = res.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    const destroyedEvents = res.timeline.events.filter(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    const matchEnded = res.timeline.events.find((e) => e.type === 'match_ended');

    expect(impacts).toHaveLength(6);
    expect(destroyedEvents).toHaveLength(1);
    const killEvt = destroyedEvents[0]!;
    expect(killEvt.wreck.id).toBe('south-mlrs');

    // Kill happened mid-Salvo (strictly before the final rocket landed!)
    const lastImpact = impacts[impacts.length - 1]!;
    expect(killEvt.timeSec).toBeLessThan(lastImpact.timeSec);

    // Remaining rockets after the kill still landed and carved Craters
    const postKillImpacts = impacts.filter((imp) => imp.timeSec > killEvt.timeSec);
    expect(postKillImpacts.length).toBeGreaterThanOrEqual(1);
    for (const imp of postKillImpacts) {
      expect(imp.outOfBounds).toBe(false);
      expect(imp.craterPatch).not.toBeNull();
      expect(imp.craterPatch!.bowlRadiusMeters).toBe(4.5);
    }

    // match_ended is emitted at the end of the Salvo after all remaining rockets finish
    expect(matchEnded).toBeDefined();
    expect(matchEnded!.timeSec).toBeCloseTo(lastImpact.timeSec, 6);
    expect(res.view.matchOutcome?.winner).toBe('north');
    expect(res.view.matchOutcome?.stats.cratersCarved).toBe(6);

    // Verify exact MLRS direct / Splash (max -> min over direct-hit radius .. Splash radius) curve on friendly Howitzer across all 6 impacts
    const mlrsProfile = UNIT_PROFILES.mlrs;
    let runningHp = 100;
    const howitzerStart = { x: 7, z: 50 };
    for (const imp of impacts) {
      const report = imp.friendlyDamage.find((d) => d.unitId === 'north-howitzer');
      const horizDist = Math.hypot(imp.position.x - howitzerStart.x, imp.position.z - howitzerStart.z);
      if (report) {
        if (report.directHit) {
          expect(report.damage).toBe(mlrsProfile.directHitDamage);
        } else {
          expect(report.damage).toBeGreaterThanOrEqual(mlrsProfile.splashMinDamage);
          expect(report.damage).toBeLessThanOrEqual(mlrsProfile.splashMaxDamage);
        }
        runningHp = Math.max(0, runningHp - report.damage);
        expect(report.remainingHp).toBe(runningHp);
      } else {
        // Outside the MLRS Splash radius
        expect(horizDist).toBeGreaterThan(mlrsProfile.splashRadiusMeters - 0.5);
      }
    }
    expect(res.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!.hp).toBe(runningHp);
  });

  it('applies the exact MLRS damage curve per rocket: 28 direct, round(24 -> 6) linear Splash across 2.5..13 m', () => {
    const mlrs = UNIT_PROFILES.mlrs;
    expect(mlrs.directHitDamage).toBe(28);
    expect(mlrs.splashMaxDamage).toBe(24);
    expect(mlrs.splashMinDamage).toBe(6);
    expect(mlrs.directHitRadiusMeters).toBe(2.5);
    expect(mlrs.splashRadiusMeters).toBe(13);

    // Friendly Howitzer (the viewer gets exact HP deltas) sits 2 m off the 100 m aim point, so the
    // seeded Salvo mixes direct hits and Splash. Seed 12 yields both kinds deterministically.
    const observer = { x: 2, z: 50 };
    const engine = createZeroWindFixture(
      [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: observer.x, z: observer.z, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 0, z: -50, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: -80, z: 80, hp: 100 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 80, z: 80, hp: 70 },
      ],
      12,
    );
    const observerGroundY = engine
      .getFactionView('north')
      .friendlyUnits.find((u) => u.id === 'north-howitzer')!.position.y;

    const aim = { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('mlrs', 100) };
    const res = engine.dispatch('north', { type: 'fire', unitId: 'north-mlrs', aim });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impacts = res.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    expect(impacts).toHaveLength(6);

    const craterOuterRadius = mlrs.crater.bowlRadiusMeters * mlrs.crater.outerRadiusFactor;
    let directHits = 0;
    let exactSplashChecks = 0;
    for (let i = 0; i < impacts.length; i += 1) {
      const impact = impacts[i]!;
      const report = impact.friendlyDamage.find((d) => d.unitId === 'north-howitzer');
      if (report?.directHit) {
        expect(report.damage).toBe(mlrs.directHitDamage);
        directHits += 1;
        continue;
      }
      // Only check Splash exactly while the ground under the observer is still uncratered.
      const groundUntouched = impacts
        .slice(0, i)
        .every((prev) => Math.hypot(prev.position.x - observer.x, prev.position.z - observer.z) > craterOuterRadius + 0.1);
      if (!groundUntouched) continue;

      const dist = Math.hypot(
        impact.position.x - observer.x,
        impact.position.y - observerGroundY,
        impact.position.z - observer.z,
      );
      if (dist > mlrs.splashRadiusMeters) {
        expect(report).toBeUndefined();
        continue;
      }
      expect(dist).toBeGreaterThan(mlrs.directHitRadiusMeters);
      const t =
        (dist - mlrs.directHitRadiusMeters) / (mlrs.splashRadiusMeters - mlrs.directHitRadiusMeters);
      expect(report?.damage).toBe(
        Math.round(mlrs.splashMaxDamage + t * (mlrs.splashMinDamage - mlrs.splashMaxDamage)),
      );
      expect(report?.directHit).toBe(false);
      exactSplashChecks += 1;
    }
    expect(directHits).toBeGreaterThanOrEqual(1);
    expect(exactSplashChecks).toBeGreaterThanOrEqual(1);
  });

  it('stops emitting friendlyDamage for a Unit destroyed mid-Salvo while remaining rockets still carve Craters', () => {
    // Fragile friendly Howitzer (5 HP) right at the target point (0, 50)
    const engine = createZeroWindFixture(
      [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: 50, hp: 5 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 0, z: -50, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 90, z: 90, hp: 100 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -90, z: 90, hp: 70 },
      ],
      3605,
    );

    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('mlrs', 100) },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impacts = res.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    const destroyed = res.timeline.events.filter(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(impacts).toHaveLength(6);
    expect(destroyed).toHaveLength(1);
    const killTime = destroyed[0]!.timeSec;

    // Zero friendlyDamage events for north-howitzer strictly after it was destroyed mid-Salvo
    for (const imp of impacts) {
      if (imp.timeSec > killTime) {
        expect(imp.friendlyDamage.some((d) => d.unitId === 'north-howitzer')).toBe(false);
        expect(imp.craterPatch).not.toBeNull();
      }
    }
  });

  it('places MLRS on 1-turn passive Reload Cooldown rejecting fire with reloading and clearing at end of next friendly turn regardless of activation', () => {
    const scenarios: Array<'activate-howitzer' | 'hold-fire'> = ['activate-howitzer', 'hold-fire'];

    for (const scenario of scenarios) {
      const engine = createZeroWindFixture(
        [
          { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -50, z: -60, hp: 100 },
          { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 25, z: -60, hp: 70 },
          { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 70, z: 75, hp: 100 },
          { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -70, z: 75, hp: 70 },
        ],
        3603,
      );

      // Turn 1: Fire MLRS -> enters Reload Cooldown (1 turn), then Scoot away from Origin Zone
      const t1Fire = engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
      });
      expect(t1Fire.ok).toBe(true);
      if (!t1Fire.ok) return;
      expect(t1Fire.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.reloadCooldownTurns).toBe(1);
      expect(t1Fire.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!.reloadCooldownTurns).toBe(0);

      // Post-fire Scoot East past the lock-reset ring (within the Movement Budget) while on Reload Cooldown
      const scootDist = UNIT_PROFILES.mlrs.scootClearanceDistanceMeters + 4;
      expect(scootDist).toBeLessThan(UNIT_PROFILES.mlrs.movementBudgetMeters);
      const mlrsBeforeScoot = t1Fire.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!;
      const t1Scoot = engine.dispatch('north', {
        type: 'move',
        unitId: 'north-mlrs',
        destination: { x: mlrsBeforeScoot.position.x + scootDist, z: mlrsBeforeScoot.position.z },
      });
      expect(t1Scoot.ok).toBe(true);

      // End Turn 1 (north & south) -> Turn 2 begins with MLRS still on 1-turn Reload Cooldown
      const t1End = engine.dispatch('north', { type: 'end_turn' });
      expect(t1End.ok).toBe(true);
      if (t1End.ok) {
        expect(t1End.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.reloadCooldownTurns).toBe(1);
      }
      expect(engine.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
      const turn2View = engine.getFactionView('north');
      expect(turn2View.turnNumber).toBe(2);
      expect(turn2View.friendlyUnits.find((u) => u.id === 'north-mlrs')!.reloadCooldownTurns).toBe(1);

      // Snapshot round-trip preserves reloadCooldownTurns across Turn 2
      const restored = restoreMatch(
        JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot,
      );
      expect(
        restored.getFactionView('north').friendlyUnits.find((u) => u.id === 'north-mlrs')!
          .reloadCooldownTurns,
      ).toBe(1);

      // Turn 2: attempting to fire MLRS rejects with 'reloading'
      const blockedFire = restored.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
      });
      expect(blockedFire.ok).toBe(false);
      if (!blockedFire.ok) {
        expect(blockedFire.code).toBe('reloading');
      }

      if (scenario === 'activate-howitzer') {
        // Activate Howitzer on Turn 2 (Howitzer never gets Reload Cooldown)
        const howFire = restored.dispatch('north', {
          type: 'fire',
          unitId: 'north-howitzer',
          aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
        });
        expect(howFire.ok).toBe(true);
        if (howFire.ok) {
          expect(
            howFire.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!.reloadCooldownTurns,
          ).toBe(0);
          // MLRS still reloading until end of Turn 2
          expect(
            howFire.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.reloadCooldownTurns,
          ).toBe(1);
        }
      }

      // End Turn 2 -> Reload Cooldown clears passively at end of Turn 2!
      const t2End = restored.dispatch('north', { type: 'end_turn' });
      expect(t2End.ok).toBe(true);
      if (t2End.ok) {
        expect(t2End.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.reloadCooldownTurns).toBe(0);
      }

      // South Turn 2 -> Turn 3: MLRS can fire cleanly again
      expect(restored.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
      const turn3View = restored.getFactionView('north');
      expect(turn3View.turnNumber).toBe(3);
      expect(turn3View.friendlyUnits.find((u) => u.id === 'north-mlrs')!.reloadCooldownTurns).toBe(0);

      const t3Fire = restored.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
      });
      expect(t3Fire.ok).toBe(true);
    }
  });

  it('computes predicted MLRS salvoDispersionRadiusMeters matching actual zero-wind spread footprint across ranges and null for Howitzer', () => {
    const engine = createZeroWindFixture(
      [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -50, z: -70, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 0, z: -70, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 90, z: 90, hp: 100 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -90, z: 90, hp: 70 },
      ],
      3604,
    );
    const view = engine.getFactionView('north');

    // Howitzer returns null
    const howPreview = previewAim(view, 'north-howitzer', {
      azimuthDeg: 180,
      elevationDeg: 45,
      powerPct: 50,
    });
    expect(howPreview.salvoDispersionRadiusMeters).toBeNull();

    // MLRS radius grows with range (short vs long) and off-45° elevation
    const shortAim = { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('mlrs', 40) };
    const longAim = { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('mlrs', 140) };
    const highLongAim = { azimuthDeg: 180, elevationDeg: 68, powerPct: 80 };

    const shortPreview = previewAim(view, 'north-mlrs', shortAim);
    const longPreview = previewAim(view, 'north-mlrs', longAim);
    const highPreview = previewAim(view, 'north-mlrs', highLongAim);

    expect(shortPreview.salvoDispersionRadiusMeters).not.toBeNull();
    expect(longPreview.salvoDispersionRadiusMeters).not.toBeNull();
    expect(highPreview.salvoDispersionRadiusMeters).not.toBeNull();
    expect(longPreview.salvoDispersionRadiusMeters!).toBeGreaterThan(
      shortPreview.salvoDispersionRadiusMeters! * 2,
    );

    // Every rocket in an actual zero-wind flat-ground Salvo lands inside the predicted dispersion radius
    const fired = engine.dispatch('north', { type: 'fire', unitId: 'north-mlrs', aim: longAim });
    expect(fired.ok).toBe(true);
    if (!fired.ok) return;
    const impacts = fired.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    expect(impacts).toHaveLength(6);
    for (const imp of impacts) {
      const offset = Math.hypot(
        imp.position.x - longPreview.landingPoint!.x,
        imp.position.z - longPreview.landingPoint!.z,
      );
      expect(offset).toBeLessThanOrEqual(longPreview.salvoDispersionRadiusMeters! + 0.25);
    }
  });
});
