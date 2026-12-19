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
    const playerView = engine.getFactionView('player');
    const aiView = engine.getFactionView('ai');

    expect(playerView.friendlyUnits).toHaveLength(2);
    expect(playerView.opposingUnits).toHaveLength(2);
    expect(aiView.friendlyUnits).toHaveLength(2);
    expect(aiView.opposingUnits).toHaveLength(2);

    const howitzer = playerView.friendlyUnits.find((u) => u.unitClass === 'howitzer');
    const mlrs = playerView.friendlyUnits.find((u) => u.unitClass === 'mlrs');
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
    expect(playerView.opposingUnits.map((u) => u.visibility)).toEqual(['hidden', 'hidden']);
    expect(playerView.destroyedWrecks).toEqual([]);
    expect(playerView.activatedUnitId).toBeNull();
    expect(engine.isMatchOver()).toBeNull();
  });

  it('locks Activation on first Fire Action, rejects sibling with activation_locked, and resets next turn', () => {
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const view = engine.getFactionView('player');
    const howitzer = view.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const mlrs = view.friendlyUnits.find((u) => u.unitClass === 'mlrs')!;

    const fired = engine.dispatch({
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(fired.ok).toBe(true);
    if (!fired.ok) return;
    expect(fired.view.activatedUnitId).toBe(howitzer.id);

    // Sibling cannot fire or move while Activation is locked
    const siblingFire = engine.dispatch({
      type: 'fire',
      unitId: mlrs.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(siblingFire.ok).toBe(false);
    if (!siblingFire.ok) expect(siblingFire.code).toBe('activation_locked');

    const siblingMove = engine.dispatch({
      type: 'move',
      unitId: mlrs.id,
      destination: { x: mlrs.position.x + 5, z: mlrs.position.z },
    });
    expect(siblingMove.ok).toBe(false);
    if (!siblingMove.ok) expect(siblingMove.code).toBe('activation_locked');

    // Activated unit cannot fire twice
    const refire = engine.dispatch({
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 35 },
    });
    expect(refire.ok).toBe(false);
    if (!refire.ok) expect(refire.code).toBe('fire_spent');

    // End turn and step AI -> next turn unlocks Activation so MLRS can activate
    expect(engine.dispatch({ type: 'end_turn' }).ok).toBe(true);
    const aiRes = engine.stepAiTurn();
    expect(aiRes.view.activatedUnitId).toBeNull();

    const mlrsFire = engine.dispatch({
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
      .getFactionView('player')
      .friendlyUnits.find((u) => u.unitClass === 'howitzer')!;

    // Fire due North at 100% power -> exits world boundary (-128) immediately
    const res = engine.dispatch({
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
    side: 'player' | 'ai';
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
    // Player Howitzer at (0, -50), AI Howitzer at (0, +50) -> 100 m due South (azimuth 180°)
    const engine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 50, z: -50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: -50, z: 50, hp: 70 },
    ]);

    const powerPct = powerForFlatRangeAt45('howitzer', 100);
    const res = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    // ADR-0001: opposing unit damage MUST NOT appear in player-facing friendlyDamage
    expect(impact.friendlyDamage).toEqual([]);
    expect(impact.outOfBounds).toBe(false);

    // Verify AI's own FactionView shows exact 60 direct hit damage (100 -> 40 HP), NOT 60 + 40!
    const aiView = engine.getFactionView('ai');
    const aiHowitzer = aiView.friendlyUnits.find((u) => u.id === 'ai-howitzer')!;
    expect(aiHowitzer.hp).toBe(40);
    expect(aiHowitzer.destroyed).toBe(false);
    // Still hidden on player view while alive
    expect(
      res.view.opposingUnits.find((u) => u.id === 'ai-howitzer')!.visibility,
    ).toBe('hidden');
    // Unit settled vertically into the newly carved Crater!
    expect(aiHowitzer.position.y).toBeLessThan(-1.0);
  });

  it('intercepts a low-flying projectile mid-air against a living Unit 3D hitbox cylinder (2.5 m radius, 3.0 m height)', () => {
    // Player Howitzer at (0, -40) fires at 15° elevation due South over an AI MLRS at (0, -20)
    // At 20m range with speed ~ 40 m/s, 15° trajectory height at x=0, z=-20:
    // t = 20 / (40 * cos(15°)) = 0.5176 s; y = 40*sin(15°)*t - 10*t² = 5.359 - 2.68 = 2.68 m!
    // That is strictly below the 3.0 m hitbox cylinder top, so the shell MUST intercept the hull mid-air!
    const engine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -40, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 60, z: -40, hp: 70 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 0, z: -20, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: -60, z: 60, hp: 100 },
    ]);

    const powerPct = ((40 - 20) / (82 - 20)) * 100;
    const res = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 15, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    // Impact happened at the AI MLRS cylinder (~z = -22.5..-20, y ~ 2.0..3.0), NOT 40+m downrange on the ground!
    expect(impact.position.z).toBeLessThan(-17);
    expect(impact.position.z).toBeGreaterThan(-24);
    expect(impact.position.y).toBeGreaterThan(1.0);
    expect(impact.position.y).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.unitHitboxHeightMeters + 0.05);

    const aiMlrs = engine.getFactionView('ai').friendlyUnits.find((u) => u.id === 'ai-mlrs')!;
    expect(aiMlrs.hp).toBe(10); // 70 - 60 direct hit
  });

  it('applies pure 3D radial Splash linear taper with Math.round, self-damage, and friendly fire', () => {
    // Player Howitzer at (0, -50), Friendly MLRS at (10, +50) -> 10 m from impact at (0, +50)
    // Howitzer Splash: 50 at 2.5 m -> 8 at 18 m. At d = 10 m: t = 7.5 / 15.5 = 0.4839 ->
    // 50 - 0.4839 * 42 = 29.68 -> Math.round = 30 (a truncating curve would give 29).
    // Also place AI Howitzer at (18.5, +50) -> 0.5 m outside the 18 m Splash -> 0 dmg!
    const howitzerSplash = UNIT_PROFILES.howitzer.splashRadiusMeters;
    const friendlyDist = 10;
    const expectedFriendlyDamage = expectedSplashDamage('howitzer', friendlyDist);
    expect(expectedFriendlyDamage).toBe(30);
    const engine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: friendlyDist, z: 50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: howitzerSplash + 0.5, z: 50, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: -60, z: 60, hp: 70 },
    ]);

    const powerPct = powerForFlatRangeAt45('howitzer', 100);
    const res = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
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
        unitId: 'player-mlrs',
        damage: expectedFriendlyDamage,
        remainingHp: 70 - expectedFriendlyDamage,
        directHit: false,
      },
    ]);
    expect(res.view.friendlyUnits.find((u) => u.id === 'player-mlrs')!.hp).toBe(
      70 - expectedFriendlyDamage,
    );
    expect(engine.getFactionView('ai').friendlyUnits.find((u) => u.id === 'ai-howitzer')!.hp).toBe(
      100,
    );
  });

  it('measures 3D radial Splash to Unit ground-base (x, terrainY, z) using 3D Euclidean distance', () => {
    // Raise a plateau at z >= 50 by +10 m while impact lands at (0, 0, 44) (6 m horizontally from unit at (0, 10, 50))
    // 2D distance = 6 m, but 3D distance = hypot(0, 10, 6) = 11.6619 m
    // Howitzer splash at 11.6619 m: t = (11.6619 - 2.5) / 15.5 = 0.5911 -> 50 - 0.5911 * 42 = 25.17 -> 25 dmg
    // (Whereas 2D distance 6m would have been ~41 dmg!)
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
        { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -56, hp: 100 },
        { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 60, z: -56, hp: 70 },
        { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
        { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: -60, z: 60, hp: 70 },
      ],
      heights,
    );

    // Fire 100m from z = -56 -> impacts flat ground at z = +44, y = 0
    const powerPct = powerForFlatRangeAt45('howitzer', 100);
    const res = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const aiHowitzer = engine.getFactionView('ai').friendlyUnits.find((u) => u.id === 'ai-howitzer')!;
    // 100 - 25 = 75 HP (strictly 3D distance, not 2D 59 HP)
    const dist3d = Math.hypot(10, 6);
    expect(expectedSplashDamage('howitzer', dist3d)).toBe(25);
    expect(expectedSplashDamage('howitzer', 6)).toBe(41);
    expect(aiHowitzer.hp).toBe(100 - expectedSplashDamage('howitzer', dist3d));
  });

  it('transitions Unit at 0 HP to permanent Destroyed wreck, rejects unit_destroyed, and ends match on Victory / Defeat / Draw with match_over', () => {
    // 1. Victory: last surviving AI unit at 30 HP destroyed by Howitzer direct hit
    const victoryEngine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 50, z: -50, hp: 0 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: 50, hp: 30 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: -50, z: 50, hp: 0 },
    ]);

    // Dead friendly unit rejects commands with unit_destroyed
    const deadCmd = victoryEngine.dispatch({
      type: 'fire',
      unitId: 'player-mlrs',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(deadCmd.ok).toBe(false);
    if (!deadCmd.ok) expect(deadCmd.code).toBe('unit_destroyed');

    const res = victoryEngine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: powerForFlatRangeAt45('howitzer', 100) },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const destroyedEvt = res.timeline.events.find(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(destroyedEvt).toBeDefined();
    expect(destroyedEvt!.wreck.id).toBe('ai-howitzer');
    expect(destroyedEvt!.wreck.side).toBe('ai');
    expect(destroyedEvt!.wreck.position.y).toBeLessThan(-1.0); // settled into crater

    const matchEndedEvt = res.timeline.events.find(
      (e): e is MatchEndedEvent => e.type === 'match_ended',
    );
    expect(matchEndedEvt).toBeDefined();
    expect(matchEndedEvt!.outcome.result).toBe('victory');
    expect(matchEndedEvt!.outcome.stats.playerShotsFired).toBe(1);
    expect(matchEndedEvt!.outcome.stats.playerHits).toBe(1);
    expect(matchEndedEvt!.outcome.stats.cratersCarved).toBe(1);
    expect(matchEndedEvt!.outcome.stats.survivingPlayerUnits).toHaveLength(1);

    expect(victoryEngine.isMatchOver()?.result).toBe('victory');
    expect(res.view.matchOutcome?.result).toBe('victory');
    expect(res.view.opposingUnits.find((u) => u.id === 'ai-howitzer')!.visibility).toBe('destroyed');
    expect(res.view.destroyedWrecks.some((w) => w.id === 'ai-howitzer')).toBe(true);

    // Further commands return match_over
    const afterEnd = victoryEngine.dispatch({ type: 'end_turn' });
    expect(afterEnd.ok).toBe(false);
    if (!afterEnd.ok) expect(afterEnd.code).toBe('match_over');

    // Snapshot round-trip preserves matchOutcome and destroyedWrecks
    const restored = restoreMatch(JSON.parse(JSON.stringify(victoryEngine.exportSnapshot())) as MatchSnapshot);
    expect(restored.isMatchOver()).toEqual(victoryEngine.isMatchOver());
    expect(restored.getFactionView('player').destroyedWrecks).toEqual(res.view.destroyedWrecks);

    // 2. Defeat: last surviving player unit self-destructs with close high-angle shot (80° at 0% power -> range = 20² * sin(160°) / 20 = 6.84 m -> Splash ~27 dmg!)
    const defeatEngine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 20 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 50, z: -50, hp: 0 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: -50, z: 50, hp: 0 },
    ]);
    const selfKill = defeatEngine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 80, powerPct: 0 },
    });
    expect(selfKill.ok).toBe(true);
    if (!selfKill.ok) return;
    expect(selfKill.view.matchOutcome?.result).toBe('defeat');
    expect(defeatEngine.isMatchOver()?.result).toBe('defeat');

    // 3. Draw: simultaneous destruction of last player unit AND last AI unit in same blast
    const drawEngine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 20 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 50, z: -50, hp: 0 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: -43, hp: 20 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: -50, z: 50, hp: 0 },
    ]);
    const mutualKill = drawEngine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 80, powerPct: 0 },
    });
    expect(mutualKill.ok).toBe(true);
    if (!mutualKill.ok) return;
    expect(mutualKill.view.matchOutcome?.result).toBe('draw');
    expect(drawEngine.isMatchOver()?.result).toBe('draw');
  });

  it(`applies MLRS Salvo direct (${UNIT_PROFILES.mlrs.directHitDamage}) and Splash (${UNIT_PROFILES.mlrs.splashMaxDamage}..${UNIT_PROFILES.mlrs.splashMinDamage} across ${UNIT_PROFILES.mlrs.directHitRadiusMeters}..${UNIT_PROFILES.mlrs.splashRadiusMeters} m) damage and lets shots pass through Destroyed wrecks while settling wrecks into new Craters`, () => {
    // Player MLRS at (0, -50) fires a 6-rocket Salvo 100 m due South toward (0, +50)
    // AI MLRS is already a Destroyed wreck at (0, -20) in the flight path -> must NOT block any rocket!
    // AI Howitzer sits at (10, +50), 10 m off the aim point -> takes cumulative Splash damage from
    // the MLRS Salvo but survives it, so the AI Battery is not annihilated before the wreck shot below.
    const engine = createCombatFixture([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: -60, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: 0, z: -50, hp: 70 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 0, z: -20, hp: 0 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 10, z: 50, hp: 100 },
    ]);

    const powerPct = powerForFlatRangeAt45('mlrs', 100);
    const res = engine.dispatch({
      type: 'fire',
      unitId: 'player-mlrs',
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

    // AI Howitzer at (10, +50) took MLRS Salvo Splash damage but is still alive
    const aiHowitzer = engine.getFactionView('ai').friendlyUnits.find((u) => u.id === 'ai-howitzer')!;
    expect(aiHowitzer.hp).toBeLessThan(100);
    expect(aiHowitzer.destroyed).toBe(false);

    // Next turn, fire Howitzer right onto the Destroyed wreck at (0, -20) -> wreck settles vertically into the new crater!
    // Compass azimuth from (-60, -50) to (0, -20): dx = +60, dz = +30 -> atan2(dx, -dz) = 116.565°
    engine.dispatch({ type: 'end_turn' });
    engine.stepAiTurn();
    const howitzerRes = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: {
        azimuthDeg: (Math.atan2(60, -30) * 180) / Math.PI,
        elevationDeg: 45,
        powerPct: powerForFlatRangeAt45('howitzer', Math.hypot(60, 30)),
      },
    });
    expect(howitzerRes.ok).toBe(true);
    if (!howitzerRes.ok) return;
    const settledWreck = howitzerRes.view.destroyedWrecks.find((w) => w.id === 'ai-mlrs')!;
    expect(settledWreck.position.y).toBeLessThan(-1.5);
  });
});
