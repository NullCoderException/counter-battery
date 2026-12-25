import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  COMMAND_REJECTION_CODES,
  COUNTER_BATTERY_CONFIG,
  DEFAULT_BATTERY_ROSTER,
  DEFAULT_DIFFICULTY_PRESET,
  HIT_BAND_CONFIG,
  ORDNANCE_SPECS,
  QUALITATIVE_HIT_BANDS,
  SPAWN_FAIRNESS_CONFIG,
  TIMELINE_CONFIG,
  UNIT_PROFILES,
  WIND_CONFIG,
  hasRadar,
  isArmed,
  type CommandRejectionCode,
  type MaskedProjectileLaunchedEvent,
  type OpposingUnitSummary,
  type QualitativeHitBand,
  type TurnCommand,
} from '../../src/contracts/sim';

describe('Simulation contract constants and Issue #20 / ADR invariants', () => {
  it('locks battlefield dimensions, triangulation parity, and compass azimuth convention', () => {
    expect(BATTLEFIELD_CONFIG.worldSizeMeters).toBe(256);
    expect(BATTLEFIELD_CONFIG.gridCells).toBe(128);
    expect(BATTLEFIELD_CONFIG.gridVertices).toBe(129);
    expect(BATTLEFIELD_CONFIG.cellSizeMeters).toBe(2);
    expect(BATTLEFIELD_CONFIG.playableMinCoord).toBe(-120);
    expect(BATTLEFIELD_CONFIG.playableMaxCoord).toBe(120);
    expect(BATTLEFIELD_CONFIG.bedrockFloorMeters).toBe(-12);
    expect(BATTLEFIELD_CONFIG.maxTraversableSlopeDeg).toBe(32);
    expect(BATTLEFIELD_CONFIG.craterRoughThresholdMeters).toBe(0.25);
    expect(BATTLEFIELD_CONFIG.craterRoughCostMultiplier).toBe(1.75);
    expect(BATTLEFIELD_CONFIG.unitCollisionRadiusMeters).toBe(2.5);
    expect(BATTLEFIELD_CONFIG.unitHitboxHeightMeters).toBe(3.0);
    expect(BATTLEFIELD_CONFIG.singleCraterFlatGroundMaxSlopeDeg).toBe(28);
    expect(BATTLEFIELD_CONFIG.triangulationSplit).toBe('u_plus_v_le_1');
    expect(BATTLEFIELD_CONFIG.compassConvention).toEqual({
      northDeg: 0,
      eastDeg: 90,
      southDeg: 180,
      westDeg: 270,
      clockwiseFromNegZ: true,
    });
  });

  it('locks Howitzer and MLRS profiles, linear muzzle-speed bounds, and distinct ordnance typing', () => {
    const howitzer = UNIT_PROFILES.howitzer;
    const mlrs = UNIT_PROFILES.mlrs;

    expect(howitzer.maxHp).toBe(120);
    expect(howitzer.movementBudgetMeters).toBe(18);
    expect(howitzer.scootClearanceDistanceMeters).toBe(9);
    expect(howitzer.requiresManualReload).toBe(false);
    expect(howitzer.windSensitivity).toBe(1.0);
    expect(howitzer.minMuzzleSpeedMetersPerSec).toBe(20);
    expect(howitzer.maxMuzzleSpeedMetersPerSec).toBe(82);
    expect(howitzer.salvoCount).toBe(2);
    expect(howitzer.salvoIntervalSec).toBe(0.6);
    expect(howitzer.dispersion).toEqual({ azimuthDeg: 0.8, elevationDeg: 0.5, speedPct: 1 });
    expect(howitzer.firePipCost).toBe(1);
    expect(howitzer.directHitDamage).toBe(60);
    expect(howitzer.splashRadiusMeters).toBe(18);
    expect(howitzer.splashMaxDamage).toBe(50);
    expect(howitzer.splashMinDamage).toBe(8);
    expect(howitzer.crater.bowlRadiusMeters).toBe(7.0);
    expect(howitzer.crater.depthMeters).toBe(2.0);
    expect(howitzer.crater.rimHeightMeters).toBe(0.35);

    expect(mlrs.maxHp).toBe(85);
    expect(mlrs.movementBudgetMeters).toBe(28);
    expect(mlrs.scootClearanceDistanceMeters).toBe(14);
    expect(mlrs.requiresManualReload).toBe(true);
    expect(mlrs.windSensitivity).toBe(1.5);
    expect(mlrs.minMuzzleSpeedMetersPerSec).toBe(20);
    expect(mlrs.maxMuzzleSpeedMetersPerSec).toBe(72);
    expect(mlrs.salvoCount).toBe(6);
    expect(mlrs.firePipCost).toBe(2);
    expect(mlrs.salvoIntervalSec).toBe(0.2);
    expect(mlrs.dispersion).toEqual({ azimuthDeg: 2.5, elevationDeg: 1.5, speedPct: 3 });
    expect(mlrs.directHitDamage).toBe(28);
    expect(mlrs.splashRadiusMeters).toBe(13);
    expect(mlrs.splashMaxDamage).toBe(24);
    expect(mlrs.splashMinDamage).toBe(6);
    expect(mlrs.crater.bowlRadiusMeters).toBe(4.5);
    expect(mlrs.crater.depthMeters).toBe(1.1);
    expect(mlrs.crater.rimHeightMeters).toBe(0.2);

    expect(howitzer.ordnanceType).not.toBe(mlrs.ordnanceType);
    expect(ORDNANCE_SPECS[howitzer.ordnanceType!].visualCategory).toBe('shell');
    expect(ORDNANCE_SPECS[mlrs.ordnanceType!].visualCategory).toBe('rocket');
  });

  it('locks the unarmed Radar Truck profile and which rules ask about it (#112)', () => {
    const { radar } = UNIT_PROFILES;
    expect(radar.maxHp).toBe(55);
    expect(radar.movementBudgetMeters).toBe(36);
    expect(radar.scootClearanceDistanceMeters).toBe(18);
    expect(radar.salvoCount).toBe(0);
    expect(radar.ordnanceType).toBeNull();
    expect(DEFAULT_BATTERY_ROSTER).toEqual(['howitzer', 'mlrs', 'radar']);
    expect(DEFAULT_BATTERY_ROSTER.filter(isArmed)).toEqual(['howitzer', 'mlrs']);
    expect(DEFAULT_BATTERY_ROSTER.filter(hasRadar)).toEqual(['radar']);
  });

  it('locks ballistics, ADR-0001 terminal visibility window, and centralized wind bounds', () => {
    expect(BALLISTICS_CONFIG.gravityMetersPerSecSq).toBe(20);
    expect(BALLISTICS_CONFIG.fixedStepSec).toBeCloseTo(1 / 60, 10);
    expect(BALLISTICS_CONFIG.minElevationDeg).toBe(15);
    expect(BALLISTICS_CONFIG.maxElevationDeg).toBe(80);
    expect(BALLISTICS_CONFIG.minPowerPct).toBe(0);
    expect(BALLISTICS_CONFIG.maxPowerPct).toBe(100);
    expect(BALLISTICS_CONFIG.terminalVisibilityFlightFraction).toBe(0.8);
    expect(BALLISTICS_CONFIG.terminalVisibilityMaxLeadSec).toBe(0.9);

    expect(WIND_CONFIG.turn1MinSpeedMetersPerSecSq).toBe(0.4);
    expect(WIND_CONFIG.turn1MaxSpeedMetersPerSecSq).toBe(1.8);
    expect(WIND_CONFIG.maxTurnSpeedDeltaMetersPerSecSq).toBe(0.35);
    expect(WIND_CONFIG.maxTurnHeadingDeltaDeg).toBe(25);
    expect(WIND_CONFIG.minSpeedMetersPerSecSq).toBe(0);
    expect(WIND_CONFIG.maxSpeedMetersPerSecSq).toBe(2.5);
  });

  it('locks Counter-Battery Radar radii, 3-level lock ratios, and Battlefield Intel expiry', () => {
    expect(COUNTER_BATTERY_CONFIG.originZoneBaseRadiusMeters).toEqual({
      howitzer: 36,
      mlrs: 15,
      radar: 36,
    });
    expect(COUNTER_BATTERY_CONFIG.lockLevelRadiusMultiplier).toEqual({
      1: 1.0,
      2: 0.65,
      3: 0.4,
    });
    expect(COUNTER_BATTERY_CONFIG.originZoneMinRadiusMeters).toBe(6);
    expect(COUNTER_BATTERY_CONFIG.scootClearanceBudgetFraction).toBe(0.5);
    expect(COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters).toBe(60);
    expect(COUNTER_BATTERY_CONFIG.deploymentZoneInteriorMarginMeters).toBe(3);
    expect(COUNTER_BATTERY_CONFIG.intelFreshMaxAgeTurns).toBe(0);
    expect(COUNTER_BATTERY_CONFIG.intelAgingMaxAgeTurns).toBe(2);
    expect(COUNTER_BATTERY_CONFIG.impactContactExpiryTurns).toBe(3);
    expect(COUNTER_BATTERY_CONFIG.acousticFallbackMultiplier).toBe(1.65);
    expect(COUNTER_BATTERY_CONFIG.maxOriginZoneWideningMultiplier).toBe(2);
    expect(COUNTER_BATTERY_CONFIG.overclockMultiplier).toBe(0.55);
    expect(COUNTER_BATTERY_CONFIG.overclockHighGroundMultiplier).toBe(0.4);
    expect(COUNTER_BATTERY_CONFIG.overclockHighGroundMeters).toBe(15);
    expect(HIT_BAND_CONFIG.heavySplashFractionOfMaxSplash).toBe(0.5);
  });

  it('locks procedural spawn fairness invariants and Fair AI difficulty progression', () => {
    expect(SPAWN_FAIRNESS_CONFIG.maxSteepPlayableCellFraction).toBe(0.15);
    expect(SPAWN_FAIRNESS_CONFIG.maxBatteryMeanElevationDiffMeters).toBe(8);
    expect(SPAWN_FAIRNESS_CONFIG.friendlyUnitMinSpacingMeters).toBe(45);
    expect(SPAWN_FAIRNESS_CONFIG.friendlyUnitMaxSpacingMeters).toBe(65);
    expect(SPAWN_FAIRNESS_CONFIG.opposingUnitMinSeparationMeters).toBe(140);
    expect(SPAWN_FAIRNESS_CONFIG.mlrsMaxTargetRangeMeters).toBe(200);
    expect(SPAWN_FAIRNESS_CONFIG.minScootAreaSqMeters).toEqual({
      howitzer: 1200,
      mlrs: 2400,
      radar: 2400,
    });

    expect(DEFAULT_DIFFICULTY_PRESET).toBe('standard');
    const { recruit, standard, veteran } = AI_DIFFICULTY_PRESETS;
    expect(recruit.windCompensationFactor).toBeLessThan(standard.windCompensationFactor);
    expect(standard.windCompensationFactor).toBeLessThan(veteran.windCompensationFactor);
    expect(recruit.aimGroundSpreadMeters).toBeGreaterThan(standard.aimGroundSpreadMeters);
    expect(standard.aimGroundSpreadMeters).toBeGreaterThan(veteran.aimGroundSpreadMeters);
    expect(veteran.maxRememberedEmptyProbes).toBeNull();

    // Issue #111: Scoot discipline is what a plan's exposure costs, and Recruit misjudges it most.
    expect(recruit.exposureAversion).toBeLessThan(standard.exposureAversion);
    expect(standard.exposureAversion).toBeLessThan(veteran.exposureAversion);
    expect(recruit.planNoise).toBeGreaterThan(standard.planNoise);
    expect(standard.planNoise).toBeGreaterThan(veteran.planNoise);

    // Issue #112: the better the preset, the more an Overclock is worth to it.
    expect(recruit.overclockWorth).toBeLessThan(standard.overclockWorth);
    // Since #135 Veteran values it no more than Standard: with three Pips it did it too often.
    expect(veteran.overclockWorth).toBeGreaterThanOrEqual(standard.overclockWorth);
    expect(recruit.emZoneFocus).toBe(0);
    expect(standard.emZoneFocus).toBeGreaterThan(0);

    // Standard and Veteran predict where a Unit scooted to (a deduction from their own view, ADR-0001).
    expect(recruit.scootPrediction).toBe(false);
    expect(standard.scootPrediction).toBe(true);
    // Issue #106: Radar Masking helps the MLRS most, so Standard hunts it first too.
    expect(recruit.mlrsFocus).toBe(false);
    expect(standard.mlrsFocus).toBe(true);
    expect(veteran.scootPrediction).toBe(true);
    expect(veteran.mlrsFocus).toBe(true);
    expect(veteran.scootPredictionFarBias).toBeGreaterThanOrEqual(0);
    expect(veteran.scootPredictionFarBias).toBeLessThanOrEqual(1);
    expect(TIMELINE_CONFIG.preFireBeatSec).toBe(0.8);
    expect(TIMELINE_CONFIG.heldFireBeatSec).toBe(1.25);
  });

  it('exposes the typed command rejection codes and 3 qualitative enemy hit bands', () => {
    expect(COMMAND_REJECTION_CODES).toEqual([
      'insufficient_command_pips',
      'unit_already_fired',
      'needs_reload',
      'already_loaded',
      'unit_unarmed',
      'ordnance_unavailable',
      'chaff_depleted',
      'no_radar',
      'already_overclocked',
      'unit_pinned',
      'insufficient_budget',
      'unreachable_destination',
      'out_of_bounds',
      'unit_destroyed',
      'invalid_aim',
      'not_active_side',
      'match_over',
    ]);
    expect(QUALITATIVE_HIT_BANDS).toEqual(['direct', 'heavy', 'light']);

    expectTypeOf<CommandRejectionCode>().toEqualTypeOf<(typeof COMMAND_REJECTION_CODES)[number]>();
    expectTypeOf<QualitativeHitBand>().toEqualTypeOf<'direct' | 'heavy' | 'light'>();
  });

  it('enforces ADR-0001 launch masking and authoritative move payloads at the type level', () => {
    // Move command carries authoritative `destination` (never client-supplied waypoints).
    type MoveCommand = Extract<TurnCommand, { type: 'move' }>;
    expectTypeOf<MoveCommand>().toHaveProperty('destination');

    // Masked incoming projectiles never expose launch `origin` or shooter `unitId`.
    expectTypeOf<MaskedProjectileLaunchedEvent>().not.toHaveProperty('origin');
    expectTypeOf<MaskedProjectileLaunchedEvent>().not.toHaveProperty('unitId');
    expectTypeOf<MaskedProjectileLaunchedEvent>().toHaveProperty('entryPosition');
    expectTypeOf<MaskedProjectileLaunchedEvent>().toHaveProperty('visibleFromTimeSec');

    // Opposing Unit summary never exposes living coordinates or HP.
    expectTypeOf<OpposingUnitSummary>().not.toHaveProperty('position');
    expectTypeOf<OpposingUnitSummary>().not.toHaveProperty('hp');
  });
});
