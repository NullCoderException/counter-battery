import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  WIND_CONFIG,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type TimelineEvent,
  type TurnEndedEvent,
  type VisibleProjectileLaunchedEvent,
} from '../../src/contracts/sim';
import { createMatch, previewAim, restoreMatch } from '../../src/sim';
import { ONE_EXACT_SHELL, useRules } from '../support/rules';

useRules(ONE_EXACT_SHELL);

function shortestHeadingDeltaDeg(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff === -180) diff = 180;
  return diff;
}

describe('Wind simulation and unit wind sensitivity (public src/sim seam)', () => {
  it('initializes Turn 1 wind deterministically via sfc32 in [0.4, 1.8] m/s² at a random compass heading', () => {
    const matchA = createMatch({ seed: 42, flatTerrain: true });
    const matchB = createMatch({ seed: 42, flatTerrain: true });
    const viewA = matchA.getFactionView('north');
    const viewB = matchB.getFactionView('north');

    expect(viewA.wind).toEqual(viewB.wind);
    expect(viewA.previousWind).toBeNull();
    expect(viewA.wind.speed).toBeGreaterThanOrEqual(WIND_CONFIG.turn1MinSpeedMetersPerSecSq);
    expect(viewA.wind.speed).toBeLessThanOrEqual(WIND_CONFIG.turn1MaxSpeedMetersPerSecSq);
    expect(viewA.wind.headingDeg).toBeGreaterThanOrEqual(0);
    expect(viewA.wind.headingDeg).toBeLessThan(360);

    // Compass basis check: 0° = -Z, 90° = +X
    const rad = (viewA.wind.headingDeg * Math.PI) / 180;
    expect(viewA.wind.x).toBeCloseTo(Math.sin(rad) * viewA.wind.speed, 6);
    expect(viewA.wind.z).toBeCloseTo(-Math.cos(rad) * viewA.wind.speed, 6);

    // Across many seeds, Turn 1 wind varies in both speed and heading within bounds
    const headings = new Set<number>();
    const speeds = new Set<number>();
    for (let seed = 1; seed <= 40; seed += 1) {
      const w = createMatch({ seed, flatTerrain: true }).getFactionView('north').wind;
      expect(w.speed).toBeGreaterThanOrEqual(WIND_CONFIG.turn1MinSpeedMetersPerSecSq);
      expect(w.speed).toBeLessThanOrEqual(WIND_CONFIG.turn1MaxSpeedMetersPerSecSq);
      expect(w.headingDeg).toBeGreaterThanOrEqual(0);
      expect(w.headingDeg).toBeLessThan(360);
      headings.add(Math.floor(w.headingDeg / 45));
      speeds.add(Math.round(w.speed * 10));
    }
    expect(headings.size).toBeGreaterThanOrEqual(6);
    expect(speeds.size).toBeGreaterThanOrEqual(8);
  });

  it('shifts wind every turn (both North->South and South->North) within ±0.35 m/s² and ±25°, clamped to [0.0, 2.5] m/s²', () => {
    const engine = createMatch({ seed: 'wind-shift-soak', flatTerrain: true });
    let prevWind = engine.getFactionView('north').wind;
    let sawSpeedChange = false;
    let sawHeadingChange = false;

    for (let turn = 1; turn <= 30; turn += 1) {
      const endRes = engine.dispatch('north', { type: 'end_turn' });
      expect(endRes.ok).toBe(true);
      if (!endRes.ok) break;

      const southTurnWind = endRes.view.wind;
      expect(endRes.view.previousWind).toEqual(prevWind);
      const endTurnEvt = endRes.timeline.events.find(
        (e): e is TurnEndedEvent => e.type === 'turn_ended',
      );
      expect(endTurnEvt?.nextWind).toEqual(southTurnWind);

      expect(southTurnWind.speed).toBeGreaterThanOrEqual(WIND_CONFIG.minSpeedMetersPerSecSq);
      expect(southTurnWind.speed).toBeLessThanOrEqual(WIND_CONFIG.maxSpeedMetersPerSecSq);
      expect(Math.abs(southTurnWind.speed - prevWind.speed)).toBeLessThanOrEqual(
        WIND_CONFIG.maxTurnSpeedDeltaMetersPerSecSq + 1e-9,
      );
      expect(Math.abs(shortestHeadingDeltaDeg(prevWind.headingDeg, southTurnWind.headingDeg))).toBeLessThanOrEqual(
        WIND_CONFIG.maxTurnHeadingDeltaDeg + 1e-9,
      );

      if (Math.abs(southTurnWind.speed - prevWind.speed) > 1e-4) sawSpeedChange = true;
      if (Math.abs(shortestHeadingDeltaDeg(prevWind.headingDeg, southTurnWind.headingDeg)) > 1e-3) {
        sawHeadingChange = true;
      }

      const southEnd = engine.dispatch('south', { type: 'end_turn' });
      expect(southEnd.ok).toBe(true);
      if (!southEnd.ok) break;
      const nextNorthView = engine.getFactionView('north');
      const nextNorthWind = nextNorthView.wind;
      expect(nextNorthView.previousWind).toEqual(southTurnWind);
      const southEndEvt = engine
        .getIncomingTimeline('north')!
        .events.find((e): e is TurnEndedEvent => e.type === 'turn_ended');
      expect(southEndEvt?.nextWind).toEqual(nextNorthWind);

      expect(nextNorthWind.speed).toBeGreaterThanOrEqual(WIND_CONFIG.minSpeedMetersPerSecSq);
      expect(nextNorthWind.speed).toBeLessThanOrEqual(WIND_CONFIG.maxSpeedMetersPerSecSq);
      expect(Math.abs(nextNorthWind.speed - southTurnWind.speed)).toBeLessThanOrEqual(
        WIND_CONFIG.maxTurnSpeedDeltaMetersPerSecSq + 1e-9,
      );
      expect(
        Math.abs(shortestHeadingDeltaDeg(southTurnWind.headingDeg, nextNorthWind.headingDeg)),
      ).toBeLessThanOrEqual(WIND_CONFIG.maxTurnHeadingDeltaDeg + 1e-9);

      const rad = (nextNorthWind.headingDeg * Math.PI) / 180;
      expect(nextNorthWind.x).toBeCloseTo(Math.sin(rad) * nextNorthWind.speed, 6);
      expect(nextNorthWind.z).toBeCloseTo(-Math.cos(rad) * nextNorthWind.speed, 6);

      prevWind = nextNorthWind;
    }

    expect(sawSpeedChange).toBe(true);
    expect(sawHeadingChange).toBe(true);
  });

  it('visibly drifts fired trajectories by 0.5 * (windSensitivity * wind) * t² while keeping previewAim wind-uncorrected (1.0x Howitzer vs 1.5x MLRS)', () => {
    const baseEngine = createMatch({ seed: 34, flatTerrain: true });
    const baseSnapshot = baseEngine.exportSnapshot();

    // Inject a known pure Eastward crosswind (90°, +2.0 m/s² along +X) and both unit classes via snapshot
    const knownWind = { x: 2.0, z: 0, speed: 2.0, headingDeg: 90 };
    const howitzerSnap: MatchSnapshot = {
      ...baseSnapshot,
      state: {
        ...baseSnapshot.state,
        wind: knownWind,
        previousWind: null,
      },
    };
    const mlrsSnap: MatchSnapshot = {
      ...baseSnapshot,
      state: {
        ...baseSnapshot.state,
        wind: knownWind,
        previousWind: null,
        units: [
          {
            id: 'north-mlrs',
            side: 'north',
            unitClass: 'mlrs',
            x: 0,
            z: -80,
            hp: UNIT_PROFILES.mlrs.maxHp,
            remainingBudgetMeters: 0,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
        ],
      },
    };

    const howEngine = restoreMatch(howitzerSnap);
    const mlrsEngine = restoreMatch(mlrsSnap);

    // Choose powerPct so both units launch at the exact same muzzle speed (46 m/s) for a clean 1.0x vs 1.5x comparison
    const targetSpeed = 46;
    const howPower =
      ((targetSpeed - UNIT_PROFILES.howitzer.minMuzzleSpeedMetersPerSec) /
        (UNIT_PROFILES.howitzer.maxMuzzleSpeedMetersPerSec -
          UNIT_PROFILES.howitzer.minMuzzleSpeedMetersPerSec)) *
      100;
    const mlrsPower =
      ((targetSpeed - UNIT_PROFILES.mlrs.minMuzzleSpeedMetersPerSec) /
        (UNIT_PROFILES.mlrs.maxMuzzleSpeedMetersPerSec -
          UNIT_PROFILES.mlrs.minMuzzleSpeedMetersPerSec)) *
      100;

    const howAim = { azimuthDeg: 180, elevationDeg: 45, powerPct: howPower };
    const mlrsAim = { azimuthDeg: 180, elevationDeg: 45, powerPct: mlrsPower };

    const howUnit = howEngine.getFactionView('north').friendlyUnits[0]!;
    const mlrsUnit = mlrsEngine.getFactionView('north').friendlyUnits[0]!;
    const howPreview = previewAim(howEngine.getFactionView('north'), howUnit.id, howAim);
    const mlrsPreview = previewAim(mlrsEngine.getFactionView('north'), mlrsUnit.id, mlrsAim);

    // Previews must remain wind-uncorrected (landing x equals shooter x for 180° South shot)
    expect(howPreview.landingPoint?.x).toBeCloseTo(howUnit.position.x, 4);
    expect(mlrsPreview.landingPoint?.x).toBeCloseTo(mlrsUnit.position.x, 4);

    const howFire = howEngine.dispatch('north', { type: 'fire', unitId: 'north-howitzer', aim: howAim });
    const mlrsFire = mlrsEngine.dispatch('north', { type: 'fire', unitId: 'north-mlrs', aim: mlrsAim });
    expect(howFire.ok).toBe(true);
    expect(mlrsFire.ok).toBe(true);
    if (!howFire.ok || !mlrsFire.ok) return;

    const howLaunch = howFire.timeline.events.find(
      (e): e is VisibleProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'visible',
    )!;
    const mlrsLaunches = mlrsFire.timeline.events.filter(
      (e): e is VisibleProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'visible',
    );
    expect(mlrsLaunches).toHaveLength(UNIT_PROFILES.mlrs.salvoCount);
    expect(howLaunch.windAccel.x).toBeCloseTo(2.0 * UNIT_PROFILES.howitzer.windSensitivity, 6);
    for (const launch of mlrsLaunches) {
      expect(launch.windAccel.x).toBeCloseTo(2.0 * UNIT_PROFILES.mlrs.windSensitivity, 6);
    }

    const impacts = (events: readonly TimelineEvent[]) =>
      new Map(
        events
          .filter((e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted')
          .map((e) => [e.projectileId, e] as const),
      );
    const howImpact = impacts(howFire.timeline.events).get(howLaunch.projectileId)!;
    const mlrsImpacts = impacts(mlrsFire.timeline.events);

    // Howitzer (0° spread): drift against the wind-uncorrected preview is exactly 0.5 * a * t².
    const expectedT =
      (2 * targetSpeed * Math.sin((45 * Math.PI) / 180)) / BALLISTICS_CONFIG.gravityMetersPerSecSq;
    const expectedHowDriftX = 0.5 * (2.0 * 1.0) * expectedT * expectedT;
    const actualHowDriftX = howImpact.position.x - howPreview.landingPoint!.x;
    expect(actualHowDriftX).toBeCloseTo(expectedHowDriftX, 2);

    // MLRS ripple Salvo carries seeded dispersion, so each rocket is checked against its own
    // dispersed launch velocity: impact.x = x0 + vx * t + 0.5 * (1.5 * wind) * t².
    for (const launch of mlrsLaunches) {
      const impact = mlrsImpacts.get(launch.projectileId)!;
      const flightT = impact.timeSec - launch.launchTimeSec;
      // Flight time is measured rather than derived: earlier rockets carve Craters that later
      // rockets may land in, so it is not exactly 2 * vy / g even on flat terrain.
      expect(flightT).toBeGreaterThan(0);
      const windlessX = launch.origin.x + launch.initialVelocity.x * flightT;
      const actualDriftX = impact.position.x - windlessX;
      const expectedDriftX = 0.5 * (2.0 * 1.5) * flightT * flightT;
      expect(actualDriftX).toBeCloseTo(expectedDriftX, 2);
      // Same flight time under 1.0x sensitivity would drift exactly 1.5x less.
      expect(actualDriftX / (0.5 * (2.0 * 1.0) * flightT * flightT)).toBeCloseTo(1.5, 3);
    }
  });
});
