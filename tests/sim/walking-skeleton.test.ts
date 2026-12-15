import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type MatchSnapshot,
  type VisibleProjectileLaunchedEvent,
} from '../../src/contracts/sim';
import { createMatch, previewAim, restoreMatch } from '../../src/sim';

describe('Phase 0.5 walking skeleton simulation (public src/sim seam)', () => {
  it('initializes a flat 256m x 256m (129x129) battlefield with a friendly Howitzer and MLRS on Turn 1', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const view = engine.getFactionView('player');

    expect(view.viewerSide).toBe('player');
    expect(view.turnNumber).toBe(1);
    expect(view.activeSide).toBe('player');
    expect(view.archetype).toBe('flat');
    expect(view.terrain.worldSizeMeters).toBe(BATTLEFIELD_CONFIG.worldSizeMeters);
    expect(view.terrain.gridCells).toBe(BATTLEFIELD_CONFIG.gridCells);
    expect(view.terrain.gridVertices).toBe(BATTLEFIELD_CONFIG.gridVertices);
    expect(view.terrain.cellSizeMeters).toBe(BATTLEFIELD_CONFIG.cellSizeMeters);
    expect(view.terrain.heights).toBeInstanceOf(Float32Array);
    expect(view.terrain.initialHeights).toBeInstanceOf(Float32Array);
    expect(view.terrain.heights.length).toBe(129 * 129);
    expect(view.terrain.initialHeights.length).toBe(129 * 129);
    expect(view.terrain.heights.every((h) => h === 0)).toBe(true);

    expect(view.friendlyUnits).toHaveLength(2);
    const howitzer = view.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    expect(howitzer.side).toBe('player');
    expect(howitzer.unitClass).toBe('howitzer');
    expect(howitzer.hp).toBe(UNIT_PROFILES.howitzer.maxHp);
    expect(howitzer.maxHp).toBe(UNIT_PROFILES.howitzer.maxHp);
    expect(howitzer.destroyed).toBe(false);
    expect(howitzer.fireActionSpent).toBe(false);
    expect(howitzer.movementBudgetMeters).toBe(UNIT_PROFILES.howitzer.movementBudgetMeters);
    expect(howitzer.position.x).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
    expect(howitzer.position.x).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    expect(howitzer.position.z).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
    expect(howitzer.position.z).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    expect(howitzer.position.y).toBe(0);
    expect(engine.isMatchOver()).toBeNull();
  });

  it('maps powerPct linearly to Howitzer muzzle speed [20, 82] and follows compass azimuth (0°=-Z, 90°=+X, 180°=+Z, 270°=-X)', () => {
    const cases = [
      { azimuthDeg: 0, powerPct: 0, expectedDir: { x: 0, z: -1 }, expectedSpeed: 20 },
      { azimuthDeg: 90, powerPct: 25, expectedDir: { x: 1, z: 0 }, expectedSpeed: 35.5 },
      { azimuthDeg: 180, powerPct: 50, expectedDir: { x: 0, z: 1 }, expectedSpeed: 51 },
      { azimuthDeg: 270, powerPct: 100, expectedDir: { x: -1, z: 0 }, expectedSpeed: 82 },
    ] as const;

    for (const c of cases) {
      const engine = createMatch({ seed: 32, flatTerrain: true });
      const initialView = engine.getFactionView('player');
      const unit = initialView.friendlyUnits[0]!;
      const elevationDeg = 45;
      const elRad = (elevationDeg * Math.PI) / 180;

      const result = engine.dispatch({
        type: 'fire',
        unitId: unit.id,
        aim: { azimuthDeg: c.azimuthDeg, elevationDeg, powerPct: c.powerPct },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) continue;

      const launch = result.timeline.events.find(
        (e): e is VisibleProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'visible',
      );
      expect(launch).toBeDefined();
      expect(launch!.ordnanceType).toBe('howitzer_shell_155mm');
      expect(launch!.initialVelocity.x).toBeCloseTo(
        c.expectedDir.x * Math.cos(elRad) * c.expectedSpeed,
        6,
      );
      expect(launch!.initialVelocity.y).toBeCloseTo(Math.sin(elRad) * c.expectedSpeed, 6);
      expect(launch!.initialVelocity.z).toBeCloseTo(
        c.expectedDir.z * Math.cos(elRad) * c.expectedSpeed,
        6,
      );

      // Verify exact analytical flat-ground impact for in-bounds shots
      const impact = result.timeline.events.find((e) => e.type === 'projectile_impacted');
      expect(impact).toBeDefined();
      if (!impact || impact.type !== 'projectile_impacted') continue;

      const expectedFlightTime = (2 * Math.sin(elRad) * c.expectedSpeed) / BALLISTICS_CONFIG.gravityMetersPerSecSq;
      const expectedRange =
        (c.expectedSpeed * c.expectedSpeed * Math.sin(2 * elRad)) /
        BALLISTICS_CONFIG.gravityMetersPerSecSq;
      const windFactor = UNIT_PROFILES.howitzer.windSensitivity;
      const expectedX =
        unit.position.x +
        c.expectedDir.x * expectedRange +
        0.5 * initialView.wind.x * windFactor * expectedFlightTime * expectedFlightTime;
      const expectedZ =
        unit.position.z +
        c.expectedDir.z * expectedRange +
        0.5 * initialView.wind.z * windFactor * expectedFlightTime * expectedFlightTime;
      const inBounds = Math.abs(expectedX) <= 128 && Math.abs(expectedZ) <= 128;

      expect(impact.outOfBounds).toBe(!inBounds);
      if (inBounds) {
        expect(impact.timeSec).toBeCloseTo(expectedFlightTime, 4);
        expect(impact.position.x).toBeCloseTo(expectedX, 3);
        expect(impact.position.y).toBeCloseTo(0, 4);
        expect(impact.position.z).toBeCloseTo(expectedZ, 3);
      }
    }
  });

  it('matches previewAim landing point with zero-wind fire impact and rejects invalid aims or double-firing', () => {
    const baseSnapshot = createMatch({ seed: 32, flatTerrain: true }).exportSnapshot();
    const zeroWindSnapshot: MatchSnapshot = {
      ...baseSnapshot,
      state: {
        ...baseSnapshot.state,
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        previousWind: null,
      },
    };
    const engine = restoreMatch(zeroWindSnapshot);
    const view = engine.getFactionView('player');
    const unit = view.friendlyUnits[0]!;

    const aim = { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 };
    const preview = previewAim(view, unit.id, aim);
    expect(preview.outOfBounds).toBe(false);
    expect(preview.landingPoint).not.toBeNull();
    expect(preview.points.length).toBeGreaterThan(5);
    expect(preview.salvoDispersionRadiusMeters).toBeNull();

    // Invalid aims must return typed rejection without throwing or spending fire
    const badElevation = engine.dispatch({
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 10, powerPct: 50 },
    });
    expect(badElevation.ok).toBe(false);
    if (!badElevation.ok) expect(badElevation.code).toBe('invalid_aim');

    const badPower = engine.dispatch({
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 105 },
    });
    expect(badPower.ok).toBe(false);
    if (!badPower.ok) expect(badPower.code).toBe('invalid_aim');

    // Valid fire matches previewAim landing coordinate
    const fired = engine.dispatch({ type: 'fire', unitId: unit.id, aim });
    expect(fired.ok).toBe(true);
    if (fired.ok) {
      const impact = fired.timeline.events.find((e) => e.type === 'projectile_impacted');
      expect(impact?.type).toBe('projectile_impacted');
      if (impact?.type === 'projectile_impacted') {
        expect(impact.position.x).toBeCloseTo(preview.landingPoint!.x, 3);
        expect(impact.position.y).toBeCloseTo(preview.landingPoint!.y, 3);
        expect(impact.position.z).toBeCloseTo(preview.landingPoint!.z, 3);
      }
      expect(fired.view.friendlyUnits[0]!.fireActionSpent).toBe(true);
    }

    // Second fire in same turn is rejected with fire_spent
    const secondFire = engine.dispatch({ type: 'fire', unitId: unit.id, aim });
    expect(secondFire.ok).toBe(false);
    if (!secondFire.ok) expect(secondFire.code).toBe('fire_spent');
  });

  it('manually ends the player turn, steps the AI turn (holding fire with no intel or countering Origin Zone), and resets Fire Action for Turn 2', () => {
    // 1. Ending Turn 1 with zero opposing intel causes the Fair AI to hold fire
    const holdEngine = createMatch({ seed: 32, flatTerrain: true });
    holdEngine.dispatch({ type: 'end_turn' });
    const holdAiRes = holdEngine.stepAiTurn();
    expect(holdAiRes.timeline.events.some((e) => e.type === 'ai_held_fire')).toBe(true);
    expect(holdAiRes.timeline.events.some((e) => e.type === 'turn_ended')).toBe(true);
    expect(holdAiRes.view.activeSide).toBe('player');
    expect(holdAiRes.view.turnNumber).toBe(2);

    // 2. Firing on Turn 1 emits an Origin Zone to the AI, then manual end_turn steps AI and resets Fire Action for Turn 2
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const unit = engine.getFactionView('player').friendlyUnits[0]!;

    const shot1 = engine.dispatch({
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(shot1.ok).toBe(true);

    const endRes = engine.dispatch({ type: 'end_turn' });
    expect(endRes.ok).toBe(true);
    if (!endRes.ok) return;
    expect(endRes.view.activeSide).toBe('ai');
    expect(endRes.timeline.events.some((e) => e.type === 'turn_ended')).toBe(true);

    // Player commands are rejected during the AI turn
    const blocked = engine.dispatch({ type: 'end_turn' });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('not_player_turn');

    const aiRes = engine.stepAiTurn();
    expect(aiRes.timeline.events.some((e) => e.type === 'turn_ended')).toBe(true);
    expect(aiRes.view.activeSide).toBe('player');
    expect(aiRes.view.turnNumber).toBe(2);
    expect(aiRes.view.friendlyUnits[0]!.fireActionSpent).toBe(false);

    // Player can fire again on Turn 2
    const shot2 = engine.dispatch({
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 165, elevationDeg: 45, powerPct: 50 },
    });
    expect(shot2.ok).toBe(true);
  });

  it('round-trips MatchSnapshot through JSON serialization deterministically', () => {
    const engine = createMatch({ seed: 'walking-skeleton', flatTerrain: true });
    const unit = engine.getFactionView('player').friendlyUnits[0]!;
    engine.dispatch({
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    engine.dispatch({ type: 'end_turn' });
    engine.stepAiTurn();

    const json = JSON.stringify(engine.exportSnapshot());
    const parsed = JSON.parse(json) as MatchSnapshot;
    const restored = restoreMatch(parsed);

    expect(restored.getFactionView('player')).toEqual(engine.getFactionView('player'));
  });
});
