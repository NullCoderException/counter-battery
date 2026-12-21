import { describe, expect, it } from 'vitest';
import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type UnitDestroyedEvent,
  type MatchEndedEvent,
} from '../../src/contracts/sim';
import { createMatch, restoreMatch } from '../../src/sim';

describe('Two-Unit Battery, Activation lock-in, and typed rejections (public src/sim seam)', () => {
  it('spawns full two-Unit Batteries (Howitzer 100 HP + MLRS 70 HP) for both sides', () => {
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const northView = engine.getFactionView('north');
    const southView = engine.getFactionView('south');

    expect(northView.friendlyUnits).toHaveLength(2);
    expect(northView.opposingUnits).toHaveLength(2);
    expect(southView.friendlyUnits).toHaveLength(2);
    expect(southView.opposingUnits).toHaveLength(2);

    const howitzer = northView.friendlyUnits.find((u) => u.unitClass === 'howitzer');
    const mlrs = northView.friendlyUnits.find((u) => u.unitClass === 'mlrs');
    expect(howitzer).toBeDefined();
    expect(mlrs).toBeDefined();

    expect(howitzer!.hp).toBe(UNIT_PROFILES.howitzer.maxHp);
    expect(howitzer!.maxHp).toBe(100);
    expect(howitzer!.movementBudgetMeters).toBe(UNIT_PROFILES.howitzer.movementBudgetMeters);
    expect(howitzer!.destroyed).toBe(false);

    expect(mlrs!.hp).toBe(UNIT_PROFILES.mlrs.maxHp);
    expect(mlrs!.maxHp).toBe(70);
    expect(mlrs!.movementBudgetMeters).toBe(UNIT_PROFILES.mlrs.movementBudgetMeters);
    expect(mlrs!.destroyed).toBe(false);

    // Opposing units are hidden while alive (ADR-0001)
    expect(northView.opposingUnits.map((u) => u.visibility)).toEqual(['hidden', 'hidden']);
    expect(northView.destroyedWrecks).toEqual([]);
    expect(northView.activatedUnitId).toBeNull();
    expect(engine.isMatchOver()).toBeNull();
  });

  it('locks Activation on first Fire Action, rejects sibling with activation_locked, and resets next turn', () => {
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const view = engine.getFactionView('north');
    const howitzer = view.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const mlrs = view.friendlyUnits.find((u) => u.unitClass === 'mlrs')!;

    const fired = engine.dispatch('north', {
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(fired.ok).toBe(true);
    if (!fired.ok) return;
    expect(fired.view.activatedUnitId).toBe(howitzer.id);

    // Sibling cannot fire or move while Activation is locked
    const siblingFire = engine.dispatch('north', {
      type: 'fire',
      unitId: mlrs.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(siblingFire.ok).toBe(false);
    if (!siblingFire.ok) expect(siblingFire.code).toBe('activation_locked');

    const siblingMove = engine.dispatch('north', {
      type: 'move',
      unitId: mlrs.id,
      destination: { x: mlrs.position.x + 5, z: mlrs.position.z },
    });
    expect(siblingMove.ok).toBe(false);
    if (!siblingMove.ok) expect(siblingMove.code).toBe('activation_locked');

    // Activated unit cannot fire twice
    const refire = engine.dispatch('north', {
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(refire.ok).toBe(false);
    if (!refire.ok) expect(refire.code).toBe('fire_spent');

    // End north & south turns -> next turn unlocks Activation so MLRS can activate
    expect(engine.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(engine.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
    expect(engine.getFactionView('north').activatedUnitId).toBeNull();

    const mlrsFire = engine.dispatch('north', {
      type: 'fire',
      unitId: mlrs.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(mlrsFire.ok).toBe(true);
    if (mlrsFire.ok) {
      expect(mlrsFire.view.activatedUnitId).toBe(mlrs.id);
    }
  });

  it('consumes Fire Action and locks Activation even on harmless out-of-bounds shots', () => {
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const howitzer = engine
      .getFactionView('north')
      .friendlyUnits.find((u) => u.unitClass === 'howitzer')!;

    // Fire due North at 100% power -> exits world boundary (-128) immediately
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 0, elevationDeg: 45, powerPct: 100 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    expect(impact.outOfBounds).toBe(true);
    expect(impact.craterPatch).toBeNull();
    expect(impact.friendlyDamage).toEqual([]);
    expect(res.view.activatedUnitId).toBe(howitzer.id);
    expect(res.view.friendlyUnits.find((u) => u.id === howitzer.id)!.fireActionSpent).toBe(true);
  });
});

// Helper to build a deterministic combat snapshot via exportSnapshot + restoreMatch
function createCombatFixture(
  unitOverrides: Array<{
    id: string;
    side: 'north' | 'south';
    unitClass: 'howitzer' | 'mlrs';
    x: number;
    z: number;
    hp: number;
  }>,
  heights?: Float32Array,
): ReturnType<typeof restoreMatch> {
  const base = createMatch({ seed: 35, flatTerrain: true });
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
      ...(heights
        ? { initialHeights: Array.from(heights), heights: Array.from(heights) }
        : {}),
      units,
    },
  };
  return restoreMatch(modified);
}

/** Expected integer Splash damage at a 3D distance, from the contract damage curve. */
function expectedSplashDamage(unitClass: 'howitzer' | 'mlrs', distMeters: number): number {
  const p = UNIT_PROFILES[unitClass];
  if (distMeters > p.splashRadiusMeters) return 0;
  const t = Math.max(
    0,
    (distMeters - p.directHitRadiusMeters) / (p.splashRadiusMeters - p.directHitRadiusMeters),
  );
  return Math.round(p.splashMaxDamage + t * (p.splashMinDamage - p.splashMaxDamage));
}

/**
 * Solve exact flat-ground zero-wind Howitzer/MLRS powerPct for a given range at 45° elevation.
 * At 45°, range = v² / g -> v = sqrt(range * g).
 */
function powerForFlatRangeAt45(unitClass: 'howitzer' | 'mlrs', rangeMeters: number): number {
  const profile = UNIT_PROFILES[unitClass];
  const speed = Math.sqrt(rangeMeters * 20);
  return (
    ((speed - profile.minMuzzleSpeedMetersPerSec) /
      (profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec)) *
    100
  );
}

describe('Combat collision (3D cylinder + DDA), mutually exclusive direct/Splash, wrecks, and Battery Annihilation', () => {
  it('resolves a direct 3D hitbox cylinder hit (60 dmg Howitzer) without double-counting Splash, and never leaks exact enemy damage', () => {
    const engine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 50, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -50, z: 50, hp: 70 },
    ]);

    const powerPct = powerForFlatRangeAt45('howitzer', 100);
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    // ADR-0001: opposing unit damage MUST NOT appear in shooter-facing friendlyDamage
    expect(impact.friendlyDamage).toEqual([]);
    expect(impact.outOfBounds).toBe(false);

    // Verify South's own FactionView shows exact 60 direct hit damage (100 -> 40 HP), NOT 60 + 40!
    const southView = engine.getFactionView('south');
    const southHowitzer = southView.friendlyUnits.find((u) => u.id === 'south-howitzer')!;
    expect(southHowitzer.hp).toBe(40);
    expect(southHowitzer.destroyed).toBe(false);
    // Still hidden on north view while alive
    expect(
      res.view.opposingUnits.find((u) => u.id === 'south-howitzer')!.visibility,
    ).toBe('hidden');
    // Unit settled vertically into the newly carved Crater!
    expect(southHowitzer.position.y).toBeLessThan(-1.0);
  });

  it('intercepts a low-flying projectile mid-air against a living Unit 3D hitbox cylinder (2.5 m radius, 3.0 m height)', () => {
    const engine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -40, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 60, z: -40, hp: 70 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 0, z: -20, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: -60, z: 60, hp: 100 },
    ]);

    const powerPct = ((40 - 20) / (82 - 20)) * 100;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 15, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    expect(impact.position.z).toBeLessThan(-17);
    expect(impact.position.z).toBeGreaterThan(-24);
    expect(impact.position.y).toBeGreaterThan(1.0);
    expect(impact.position.y).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.unitHitboxHeightMeters + 0.05);

    const southMlrs = engine.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-mlrs')!;
    expect(southMlrs.hp).toBe(10); // 70 - 60 direct hit
  });

  it('applies pure 3D radial Splash linear taper with Math.round, self-damage, and friendly fire', () => {
    const howitzerSplash = UNIT_PROFILES.howitzer.splashRadiusMeters;
    const friendlyDist = 10;
    const expectedFriendlyDamage = expectedSplashDamage('howitzer', friendlyDist);
    expect(expectedFriendlyDamage).toBe(30);
    const engine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: friendlyDist, z: 50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: howitzerSplash + 0.5, z: 50, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -60, z: 60, hp: 70 },
    ]);

    const powerPct = powerForFlatRangeAt45('howitzer', 100);
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    // Friendly fire reports exact integer HP delta
    expect(impact.friendlyDamage).toEqual([
      {
        unitId: 'north-mlrs',
        damage: expectedFriendlyDamage,
        remainingHp: 70 - expectedFriendlyDamage,
        directHit: false,
      },
    ]);
    expect(res.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.hp).toBe(
      70 - expectedFriendlyDamage,
    );
    expect(engine.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-howitzer')!.hp).toBe(
      100,
    );
  });

  it('measures 3D radial Splash to Unit ground-base (x, terrainY, z) using 3D Euclidean distance', () => {
    const heights = new Float32Array(129 * 129);
    for (let iz = 0; iz < 129; iz += 1) {
      const wz = -128 + iz * 2;
      for (let ix = 0; ix < 129; ix += 1) {
        if (wz >= 48) {
          heights[iz * 129 + ix] = 10;
        }
      }
    }

    const engine = createCombatFixture(
      [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -56, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 60, z: -56, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -60, z: 60, hp: 70 },
      ],
      heights,
    );

    const powerPct = powerForFlatRangeAt45('howitzer', 100);
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const southHowitzer = engine.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-howitzer')!;
    const dist3d = Math.hypot(10, 6);
    expect(expectedSplashDamage('howitzer', dist3d)).toBe(25);
    expect(expectedSplashDamage('howitzer', 6)).toBe(41);
    expect(southHowitzer.hp).toBe(100 - expectedSplashDamage('howitzer', dist3d));
  });

  it('transitions Unit at 0 HP to permanent Destroyed wreck, rejects unit_destroyed, and ends match on North win / South win / Draw with match_over', () => {
    // 1. North wins: last surviving south unit at 30 HP destroyed by Howitzer direct hit
    const victoryEngine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 50, z: -50, hp: 0 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 30 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -50, z: 50, hp: 0 },
    ]);

    // Dead friendly unit rejects commands with unit_destroyed
    const deadCmd = victoryEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(deadCmd.ok).toBe(false);
    if (!deadCmd.ok) expect(deadCmd.code).toBe('unit_destroyed');

    const res = victoryEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('howitzer', 100) },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const destroyedEvt = res.timeline.events.find(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(destroyedEvt).toBeDefined();
    expect(destroyedEvt!.wreck.id).toBe('south-howitzer');
    expect(destroyedEvt!.wreck.side).toBe('south');
    expect(destroyedEvt!.wreck.position.y).toBeLessThan(-1.0); // settled into crater

    const matchEndedEvt = res.timeline.events.find(
      (e): e is MatchEndedEvent => e.type === 'match_ended',
    );
    expect(matchEndedEvt).toBeDefined();
    expect(matchEndedEvt!.outcome.winner).toBe('north');
    expect(matchEndedEvt!.outcome.stats.bySide.north.shotsFired).toBe(1);
    expect(matchEndedEvt!.outcome.stats.bySide.north.hits).toBe(1);
    expect(matchEndedEvt!.outcome.stats.cratersCarved).toBe(1);
    expect(matchEndedEvt!.outcome.stats.bySide.north.survivingUnits).toHaveLength(1);
    expect(matchEndedEvt!.outcome.stats.bySide.south.survivingUnits).toHaveLength(0);

    expect(victoryEngine.isMatchOver()?.winner).toBe('north');
    expect(res.view.matchOutcome?.winner).toBe('north');
    expect(res.view.opposingUnits.find((u) => u.id === 'south-howitzer')!.visibility).toBe('destroyed');
    expect(res.view.destroyedWrecks.some((w) => w.id === 'south-howitzer')).toBe(true);

    // Further commands return match_over
    const afterEnd = victoryEngine.dispatch('north', { type: 'end_turn' });
    expect(afterEnd.ok).toBe(false);
    if (!afterEnd.ok) expect(afterEnd.code).toBe('match_over');

    // Snapshot round-trip preserves matchOutcome and destroyedWrecks
    const restored = restoreMatch(JSON.parse(JSON.stringify(victoryEngine.exportSnapshot())) as MatchSnapshot);
    expect(restored.isMatchOver()).toEqual(victoryEngine.isMatchOver());
    expect(restored.getFactionView('north').destroyedWrecks).toEqual(res.view.destroyedWrecks);

    // 2. South wins: last surviving north unit self-destructs with close high-angle shot
    const defeatEngine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 20 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 50, z: -50, hp: 0 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -50, z: 50, hp: 0 },
    ]);
    const selfKill = defeatEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 80, powerPct: 0 },
    });
    expect(selfKill.ok).toBe(true);
    if (!selfKill.ok) return;
    expect(selfKill.view.matchOutcome?.winner).toBe('south');
    expect(defeatEngine.isMatchOver()?.winner).toBe('south');

    // 3. Draw: simultaneous destruction of last north unit AND last south unit in same blast
    const drawEngine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 20 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 50, z: -50, hp: 0 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: -43, hp: 20 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -50, z: 50, hp: 0 },
    ]);
    const mutualKill = drawEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 80, powerPct: 0 },
    });
    expect(mutualKill.ok).toBe(true);
    if (!mutualKill.ok) return;
    expect(mutualKill.view.matchOutcome?.winner).toBeNull();
    expect(drawEngine.isMatchOver()?.winner).toBeNull();
  });

  it(`applies MLRS Salvo direct (${UNIT_PROFILES.mlrs.directHitDamage}) and Splash (${UNIT_PROFILES.mlrs.splashMaxDamage}..${UNIT_PROFILES.mlrs.splashMinDamage} across ${UNIT_PROFILES.mlrs.directHitRadiusMeters}..${UNIT_PROFILES.mlrs.splashRadiusMeters} m) damage and lets shots pass through Destroyed wrecks while settling wrecks into new Craters`, () => {
    const engine = createCombatFixture([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -60, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 0, z: -50, hp: 70 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 0, z: -20, hp: 0 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 10, z: 50, hp: 100 },
    ]);

    const powerPct = powerForFlatRangeAt45('mlrs', 100);
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impacts = res.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    expect(impacts).toHaveLength(UNIT_PROFILES.mlrs.salvoCount);
    for (const impact of impacts) {
      expect(impact.ordnanceType).toBe('mlrs_rocket');
      expect(impact.craterPatch?.bowlRadiusMeters).toBe(UNIT_PROFILES.mlrs.crater.bowlRadiusMeters);
      // No rocket was blocked by the Destroyed wreck at z = -20
      expect(impact.position.z).toBeGreaterThan(35);
    }

    // South Howitzer at (10, +50) took MLRS Salvo Splash damage but is still alive
    const southHowitzer = engine.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-howitzer')!;
    expect(southHowitzer.hp).toBeLessThan(100);
    expect(southHowitzer.destroyed).toBe(false);

    // Next turn, fire Howitzer right onto the Destroyed wreck at (0, -20) -> wreck settles vertically into the new crater!
    engine.dispatch('north', { type: 'end_turn' });
    engine.dispatch('south', { type: 'end_turn' });
    const howitzerRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: {
        azimuthDeg: (Math.atan2(60, -30) * 180) / Math.PI,
        elevationDeg: 45,
        powerPct: powerForFlatRangeAt45('howitzer', Math.hypot(60, 30)),
      },
    });
    expect(howitzerRes.ok).toBe(true);
    if (!howitzerRes.ok) return;
    const settledWreck = howitzerRes.view.destroyedWrecks.find((w) => w.id === 'south-mlrs')!;
    expect(settledWreck.position.y).toBeLessThan(-1.5);
  });
});
