/**
 * Simulation Contracts (ADR-0001, ADR-0002, ADR-0003, ADR-0005)
 *
 * ZERO-DEPENDENCY MODULE: This file must import nothing.
 *
 * Coordinate & angle conventions (frozen for sim, render, and ui):
 * - Right-handed world axes: +X East, +Y Up, -Z North, +Z South.
 * - Compass azimuth (`azimuthDeg` in [0, 360)): clockwise from North (-Z) when viewed
 *   from +Y: 0° = -Z, 90° = +X, 180° = +Z, 270° = -X.
 *   Velocity basis:
 *     vx = sin(az) * cos(el) * speed
 *     vy = sin(el) * speed
 *     vz = -cos(az) * cos(el) * speed
 * - `cameraYawRad` in client contracts uses the exact same clockwise-from-North sign
 *   convention: `Math.atan2(forward.x, -forward.z)`.
 * - Heightmap triangulation parity: indexed 128x128 grid (129x129 vertices, row-major
 *   `iz * 129 + ix`) matching Three.js `PlaneGeometry` rotated `-Math.PI / 2` around X,
 *   with quad diagonal `b(0,1)-d(1,0)` (`u + v <= 1`).
 */

// ---------------------------------------------------------------------------
// Core Geometry & JSON Primitives
// ---------------------------------------------------------------------------

/** Horizontal battlefield coordinate in meters (+X East, +Z South). */
export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

/** 3D right-handed world coordinate in meters (+X East, +Y Up, -Z North / +Z South). */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

/** Serializable 128-bit `sfc32` PRNG state (four unsigned 32-bit integers). */
export type PrngState = readonly [number, number, number, number];

// ---------------------------------------------------------------------------
// Canonical Domain Identifiers & Enumerations (GLOSSARY.md)
// ---------------------------------------------------------------------------

export type FactionSide = 'north' | 'south';

export type UnitClass = 'howitzer' | 'mlrs' | 'radar';

export type UnitId = string;
export type IntelId = string;
export type ProjectileId = string;

/**
 * Projectile ordnance taxonomy supporting distinct visual models (155mm Howitzer shell
 * vs. MLRS rocket) and the Howitzer's alternate Chaff round (issue #107).
 */
export type OrdnanceType = 'howitzer_shell_155mm' | 'mlrs_rocket' | 'howitzer_chaff_155mm';

export type DifficultyPreset = 'recruit' | 'standard' | 'veteran';

export type BattlefieldArchetype =
  | 'central_ridge_passes'
  | 'twin_ridges_valley'
  | 'rolling_highlands';

/** Terrain layout mode; `'flat'` is reserved for the Phase 0.5 walking skeleton and test fixtures. */
export type TerrainArchetype = BattlefieldArchetype | 'flat';

/** Direct visual state of an opposing Unit under Fog of War (ADR-0001). */
export type UnitVisibility = 'hidden' | 'destroyed';

/** Progressive Counter-Battery Lock tightening tier (L1 100%, L2 65%, L3 40%). */
export type CounterBatteryLockLevel = 1 | 2 | 3;

/** Turn-age staleness tier of Battlefield Intel (Fresh: 0, Aging: 1-2, Stale: 3+). */
export type IntelFreshness = 'fresh' | 'aging' | 'stale';

/**
 * Qualitative hit feedback band for confirmed damage against Hidden opposing Units (ADR-0001).
 * Never exposes exact enemy damage numbers or remaining HP.
 */
export type QualitativeHitBand = 'direct' | 'heavy' | 'light';

export const QUALITATIVE_HIT_BANDS = ['direct', 'heavy', 'light'] as const satisfies readonly QualitativeHitBand[];

/** Full set of typed rule-rejection codes returned by `MatchEngine.dispatch`. */
export const COMMAND_REJECTION_CODES = [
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
] as const;

export type CommandRejectionCode = (typeof COMMAND_REJECTION_CODES)[number];

// ---------------------------------------------------------------------------
// Frozen v1 Ruleset Constants & Centralized Tunable Baseline Tables
// ---------------------------------------------------------------------------

export const BATTLEFIELD_CONFIG = {
  worldSizeMeters: 256,
  halfWorldSizeMeters: 128,
  gridCells: 128,
  gridVertices: 129,
  cellSizeMeters: 2.0,
  borderMarginMeters: 8,
  playableMinCoord: -120,
  playableMaxCoord: 120,
  playableSizeMeters: 240,
  minElevationMeters: 0,
  maxElevationMeters: 40,
  bedrockFloorMeters: -12,
  maxTraversableSlopeDeg: 32,
  craterRoughThresholdMeters: 0.25,
  craterRoughCostMultiplier: 1.75,
  unitCollisionRadiusMeters: 2.5,
  unitHitboxHeightMeters: 3.0,
  singleCraterFlatGroundMaxSlopeDeg: 28,
  compassConvention: {
    northDeg: 0,
    eastDeg: 90,
    southDeg: 180,
    westDeg: 270,
    clockwiseFromNegZ: true,
  },
  triangulationSplit: 'u_plus_v_le_1',
} as const;

/**
 * Battery Command Pool (ADR-0006, issues #111 and #135). Each side gets `pipsPerTurn` Command Pips
 * at the start of its turn. A Fire Action costs `fireActionPipCost`; a Scoot top-up, a Manual
 * Reload and a High-Gain Overclock spend one each.
 */
export const BATTERY_COMMAND_CONFIG = {
  pipsPerTurn: 3,
} as const;

/** What one command can cost. Only a Scoot inside Movement Budget already bought costs 0. */
export type CommandPipCost = 0 | 1 | 2;

export const BALLISTICS_CONFIG = {
  gravityMetersPerSecSq: 20,
  fixedStepSec: 1 / 60,
  minElevationDeg: 15,
  maxElevationDeg: 80,
  minPowerPct: 0,
  maxPowerPct: 100,
  /**
   * ADR-0001 incoming projectile terminal descent visibility window:
   * `visibleFromTime = Math.max(0, Math.max(0.8 * flightTime, impactTime - 0.9))`
   */
  terminalVisibilityFlightFraction: 0.8,
  terminalVisibilityMaxLeadSec: 0.9,
} as const;

/** Centralized tunable wind baseline constants (Issue #20). */
export const WIND_CONFIG = {
  turn1MinSpeedMetersPerSecSq: 0.4,
  turn1MaxSpeedMetersPerSecSq: 1.8,
  maxTurnSpeedDeltaMetersPerSecSq: 0.35,
  maxTurnHeadingDeltaDeg: 25,
  minSpeedMetersPerSecSq: 0.0,
  maxSpeedMetersPerSecSq: 2.5,
} as const;

export interface CraterSpec {
  readonly bowlRadiusMeters: number;
  /** Smooth outer rim radius multiplier (~1.35 * bowlRadiusMeters) keeping single-crater flat slope < 28°. */
  readonly outerRadiusFactor: number;
  readonly depthMeters: number;
  readonly rimHeightMeters: number;
}

export interface SalvoDispersionSpec {
  /** Symmetric per-rocket azimuth jitter bound in degrees (±azimuthDeg). */
  readonly azimuthDeg: number;
  /** Symmetric per-rocket elevation jitter bound in degrees (±elevationDeg). */
  readonly elevationDeg: number;
  /** Symmetric per-rocket muzzle-speed jitter percentage (±speedPct). */
  readonly speedPct: number;
}

export interface OrdnanceSpec {
  readonly ordnanceType: OrdnanceType;
  readonly displayName: string;
  readonly visualCategory: 'shell' | 'rocket';
  readonly hasRocketTrail: boolean;
}

export const ORDNANCE_SPECS: Readonly<Record<OrdnanceType, OrdnanceSpec>> = {
  howitzer_shell_155mm: {
    ordnanceType: 'howitzer_shell_155mm',
    displayName: '155mm HE Shell',
    visualCategory: 'shell',
    hasRocketTrail: false,
  },
  mlrs_rocket: {
    ordnanceType: 'mlrs_rocket',
    displayName: 'MLRS Rocket',
    visualCategory: 'rocket',
    hasRocketTrail: true,
  },
  howitzer_chaff_155mm: {
    ordnanceType: 'howitzer_chaff_155mm',
    displayName: '155mm Chaff',
    visualCategory: 'shell',
    hasRocketTrail: false,
  },
} as const;

/**
 * Chaff (issue #107): a 155mm round that bursts into a Chaff Cloud instead of exploding. Everything
 * here is read when it is needed, so the balance harness can change it for a match.
 */
export const CHAFF_CONFIG = {
  /** Rounds each Howitzer starts the match with. They are never replenished. 0 takes Chaff out of the game. */
  roundsPerHowitzer: 2,
  cloudRadiusMeters: 38,
  /** Turns of the deploying side a cloud covers after the one it was fired on. */
  cloudDurationTurns: 2,
  /** How many times wider the Origin Zone gets of a Unit that emits from inside a cloud (issue #136). */
  originZoneMultiplier: 2,
  /** Whether a round uses up the Howitzer's Fire Action for the turn. It did until issue #136. */
  spendsFireAction: false as boolean,
} as const;

/** Whether a round of this type bursts into a Chaff Cloud: no damage, no Crater, no Impact Contact. */
export function isChaff(ordnanceType: OrdnanceType): boolean {
  return ordnanceType === 'howitzer_chaff_155mm';
}

export interface UnitProfile {
  readonly unitClass: UnitClass;
  readonly displayName: string;
  /** `null` for an unarmed class (the Radar Truck), whose `salvoCount` is 0. */
  readonly ordnanceType: OrdnanceType | null;
  readonly maxHp: number;
  readonly movementBudgetMeters: number;
  readonly scootClearanceDistanceMeters: number;
  /** Whether a Fire Action empties the rack, so the Unit needs a Manual Reload before it fires again. */
  readonly requiresManualReload: boolean;
  /** Command Pips a Fire Action with the primary ordnance costs (issue #135). 0 marks an unarmed class. */
  readonly firePipCost: CommandPipCost;
  readonly windSensitivity: number;
  /** Projectiles per Fire Action. A Chaff round is always a single one. 0 marks an unarmed class: the weapon numbers below are then unused. */
  readonly salvoCount: number;
  /** Linear powerPct [0, 100] maps to [minMuzzleSpeedMetersPerSec, maxMuzzleSpeedMetersPerSec]. */
  readonly minMuzzleSpeedMetersPerSec: number;
  readonly maxMuzzleSpeedMetersPerSec: number;
  readonly salvoIntervalSec: number;
  readonly dispersion: SalvoDispersionSpec;
  readonly directHitDamage: number;
  readonly directHitRadiusMeters: number;
  readonly splashRadiusMeters: number;
  readonly splashMaxDamage: number;
  readonly splashMinDamage: number;
  readonly crater: CraterSpec;
}

export const UNIT_PROFILES: Readonly<Record<UnitClass, UnitProfile>> = {
  howitzer: {
    unitClass: 'howitzer',
    displayName: 'Howitzer',
    ordnanceType: 'howitzer_shell_155mm',
    maxHp: 120,
    movementBudgetMeters: 18,
    scootClearanceDistanceMeters: 9,
    requiresManualReload: false,
    firePipCost: 1,
    windSensitivity: 1.0,
    minMuzzleSpeedMetersPerSec: 20,
    maxMuzzleSpeedMetersPerSec: 82,
    salvoCount: 2,
    salvoIntervalSec: 0.6,
    dispersion: {
      azimuthDeg: 0.8,
      elevationDeg: 0.5,
      speedPct: 1,
    },
    directHitDamage: 60,
    directHitRadiusMeters: 2.5,
    splashRadiusMeters: 18,
    splashMaxDamage: 50,
    splashMinDamage: 8,
    crater: {
      bowlRadiusMeters: 7.0,
      outerRadiusFactor: 1.35,
      depthMeters: 2.0,
      rimHeightMeters: 0.35,
    },
  },
  mlrs: {
    unitClass: 'mlrs',
    displayName: 'MLRS',
    ordnanceType: 'mlrs_rocket',
    maxHp: 85,
    movementBudgetMeters: 28,
    scootClearanceDistanceMeters: 14,
    requiresManualReload: true,
    firePipCost: 2,
    windSensitivity: 1.5,
    minMuzzleSpeedMetersPerSec: 20,
    maxMuzzleSpeedMetersPerSec: 72,
    salvoCount: 6,
    salvoIntervalSec: 0.2,
    dispersion: {
      azimuthDeg: 2.5,
      elevationDeg: 1.5,
      speedPct: 3,
    },
    directHitDamage: 28,
    directHitRadiusMeters: 2.5,
    splashRadiusMeters: 13,
    splashMaxDamage: 24,
    splashMinDamage: 6,
    crater: {
      bowlRadiusMeters: 4.5,
      outerRadiusFactor: 1.35,
      depthMeters: 1.1,
      rimHeightMeters: 0.2,
    },
  },
  radar: {
    unitClass: 'radar',
    displayName: 'Radar Truck',
    ordnanceType: null,
    maxHp: 55,
    movementBudgetMeters: 36,
    scootClearanceDistanceMeters: 18,
    requiresManualReload: false,
    firePipCost: 0,
    windSensitivity: 0,
    salvoCount: 0,
    minMuzzleSpeedMetersPerSec: 0,
    maxMuzzleSpeedMetersPerSec: 0,
    salvoIntervalSec: 0,
    dispersion: {
      azimuthDeg: 0,
      elevationDeg: 0,
      speedPct: 0,
    },
    directHitDamage: 0,
    directHitRadiusMeters: 0,
    splashRadiusMeters: 0,
    splashMaxDamage: 0,
    splashMinDamage: 0,
    crater: {
      bowlRadiusMeters: 0,
      outerRadiusFactor: 1,
      depthMeters: 0,
      rimHeightMeters: 0,
    },
  },
} as const;

/** Whether the class carries a weapon (a firing Unit). Weapon rules ask this, not a class name. */
export function isArmed(unitClass: UnitClass): boolean {
  return UNIT_PROFILES[unitClass].salvoCount > 0;
}

/**
 * Whether the class carries a Counter-Battery Radar, so that it can Overclock and its loss drops
 * the side to Acoustic Fallback. An Origin Zone tagged with such a class is an EM Origin Zone.
 */
export function hasRadar(unitClass: UnitClass): boolean {
  return unitClass === 'radar';
}

/** Whether the class can load Chaff beside its primary ordnance. */
export function carriesChaff(unitClass: UnitClass): boolean {
  return unitClass === 'howitzer';
}

/** Command Pips one Fire Action of this class costs. A Chaff round costs one whatever the gun's HE does. */
export function fireActionPipCost(unitClass: UnitClass, ordnanceType?: OrdnanceType): CommandPipCost {
  return ordnanceType !== undefined && isChaff(ordnanceType) ? 1 : UNIT_PROFILES[unitClass].firePipCost;
}

/** The Units one side fields, in display order. A class may appear more than once. */
export type BatteryRoster = readonly UnitClass[];

/** Roster of a side that `MatchConfig.rosters` does not name. */
export const DEFAULT_BATTERY_ROSTER: BatteryRoster = ['howitzer', 'mlrs', 'radar'];

/**
 * Most Units one Battery can field. Set by spawn placement, which has to fit the whole Battery
 * inside one Deployment Zone at 45 m friendly spacing; no rule depends on the number.
 */
export const MAX_BATTERY_UNITS = 4;

/**
 * Unit ID for the `ordinal`-th Unit (1-based) of its class in a side's roster (ADR-0005):
 * `'north-mlrs'` for the first, then `'north-mlrs-2'`, `'north-mlrs-3'`.
 */
export function deriveUnitId(side: FactionSide, unitClass: UnitClass, ordinal: number): UnitId {
  return ordinal > 1 ? `${side}-${unitClass}-${ordinal}` : `${side}-${unitClass}`;
}

/** Inverse of `deriveUnitId` for the ordinal; `1` for an ID without a numeric suffix. */
function unitOrdinal(unitId: UnitId): number {
  const match = /-(\d+)$/.exec(unitId);
  return match ? Number(match[1]) : 1;
}

/** Short class tags for badges and chips. */
const UNIT_CLASS_TAGS: Readonly<Record<UnitClass, string>> = {
  howitzer: 'HOW',
  mlrs: 'MLRS',
  radar: 'RDR',
};

/** Player-facing Unit name: `Howitzer`, and `Howitzer 2` for a second one in the same Battery. */
export function unitDisplayName(unitId: UnitId, unitClass: UnitClass): string {
  const ordinal = unitOrdinal(unitId);
  const name = UNIT_PROFILES[unitClass].displayName;
  return ordinal > 1 ? `${name} ${ordinal}` : name;
}

/** Badge-sized Unit name: `HOW`, `MLRS`, `RDR`, `MLRS 2`. */
export function unitTag(unitId: UnitId, unitClass: UnitClass): string {
  const ordinal = unitOrdinal(unitId);
  const tag = UNIT_CLASS_TAGS[unitClass];
  return ordinal > 1 ? `${tag} ${ordinal}` : tag;
}

export const HIT_BAND_CONFIG = {
  /** Splash damage >= 50% of weapon `splashMaxDamage` reports `'heavy'`; below reports `'light'`. */
  heavySplashFractionOfMaxSplash: 0.5,
} as const;

/** Centralized tunable Counter-Battery Radar & Battlefield Intel constants (ADR-0002, Issue #20). */
export const COUNTER_BATTERY_CONFIG = {
  originZoneBaseRadiusMeters: {
    howitzer: 36,
    mlrs: 15,
    /** EM Origin Zone of a High-Gain Overclock (issue #112). */
    radar: 36,
  },
  lockLevelRadiusMultiplier: {
    1: 1.0,
    2: 0.65,
    3: 0.4,
  },
  /** Whether a Unit that emits more than once in the same turn steps Counter-Battery Lock again. */
  sameTurnLockEscalation: false as boolean,
  /** Floor of every Origin Zone radius, whatever multiplies it. */
  originZoneMinRadiusMeters: 6,
  /** Acoustic Fallback: how much wider the zones are that a side without a living Radar Truck gets. */
  acousticFallbackMultiplier: 1.65,
  /** Cap on everything that widens a zone, taken together: fallback, Radar Masking and Chaff. */
  maxOriginZoneWideningMultiplier: 2.0,
  /**
   * Radar Masking (issue #106): how much wider the Origin Zone gets of a Unit with high ground
   * between it and the opposing half. From its muzzle, rays fan out towards that half; each finds how
   * high the terrain rises along it, and the mean of those angles sets the multiplier. It climbs
   * smoothly from 1 at `ridgeMaskingMinHorizonDeg` to `ridgeMaskingMaxMultiplier` at
   * `ridgeMaskingFullHorizonDeg`, and never drops below 1.
   */
  ridgeMaskingMaxMultiplier: 1.5,
  ridgeMaskingMinHorizonDeg: 7,
  ridgeMaskingFullHorizonDeg: 15,
  ridgeMaskingFanHalfAngleDeg: 45,
  ridgeMaskingFanRays: 7,
  ridgeMaskingMuzzleHeightMeters: 2.5,
  /** From these multipliers up the HUD calls a spot `Partial` and `Masked`. */
  ridgeMaskingPartialMultiplier: 1.1,
  ridgeMaskingMaskedMultiplier: 1.35,
  /** High-Gain Overclock with the Radar Truck at or below the playable mean elevation. */
  overclockMultiplier: 0.55,
  /** High-Gain Overclock with the Radar Truck `overclockHighGroundMeters` or more above it. */
  overclockHighGroundMultiplier: 0.4,
  /**
   * Height over which the high-ground bonus grows, smoothly, from none to full. It is measured
   * when the enemy fires, from where the truck stands then, as `truckY - playableMeanY`, where
   * `playableMeanY` is the mean elevation of the uncratered playable area. That reference suits all
   * three Battlefield archetypes, and digging Craters does not move it.
   */
  overclockHighGroundMeters: 15,
  scootClearanceBudgetFraction: 0.5,
  deploymentZoneRadiusMeters: 60,
  deploymentZoneInteriorMarginMeters: 3,
  intelFreshMaxAgeTurns: 0,
  intelAgingMaxAgeTurns: 2,
  impactContactExpiryTurns: 3,
} as const;

/** Procedural battlefield & spawn fairness invariants (Issue #20). */
export const SPAWN_FAIRNESS_CONFIG = {
  maxSteepPlayableCellFraction: 0.15,
  maxBatteryMeanElevationDiffMeters: 8,
  playableInsetMeters: 12,
  spawnPadRadiusMeters: 8,
  spawnPadMaxSlopeDeg: 24,
  friendlyUnitMinSpacingMeters: 45,
  friendlyUnitMaxSpacingMeters: 65,
  opposingUnitMinSeparationMeters: 140,
  mlrsMaxTargetRangeMeters: 200,
  minScootAreaSqMeters: {
    howitzer: 1200,
    mlrs: 2400,
    radar: 2400,
  },
  minLockResetEscapePoints: 2,
  minLockResetEscapeAzimuthSeparationDeg: 60,
  clearanceElevationMinDeg: 15,
  clearanceElevationMaxDeg: 75,
  clearanceMaxPowerPct: 95,
  mlrsDeploymentZoneMinReachableFraction: 0.5,
  muzzleForwardArcDeg: 45,
  muzzleForwardClearanceMeters: 25,
  maxSpawnAttemptsPerHeightmap: 20,
  maxHeightmapRerolls: 8,
} as const;

/** Centralized tunable Fair AI Commander preset knobs (Issue #13, Issue #20, ADR-0001, ADR-0006). */
export interface AiDifficultyConfig {
  readonly preset: DifficultyPreset;
  readonly label: string;
  /** Fraction of wind vector compensated in ballistic solve (0..1). */
  readonly windCompensationFactor: number;
  /** Effective ground spread radius in meters around the chosen aim point. */
  readonly aimGroundSpreadMeters: number;
  /**
   * How much the AI minds ending its turn where the opponent's radar has it (issue #111). It
   * weighs every plan for its Command Pips as the worth of its Fire Actions and Manual Reload, less this factor
   * times the exposure of each Unit left inside the Origin Zone it gave away. Low values spend
   * the Pool on firing and reloading (`Fire + Fire`); high values keep a Pip for
   * the Scoot (`Fire + Scoot`, `Reload + Scoot`).
   */
  readonly exposureAversion: number;
  /**
   * Worth of an MLRS Salvo in a turn plan against a Howitzer shot at the same target (issue #135). It
   * costs twice the Command Pips, so at 1 the AI leaves its MLRS standing.
   */
  readonly salvoWorth: number;
  /** Random spread added to each plan's worth, in the same units: how often the AI misjudges a turn. */
  readonly planNoise: number;
  /** Whether the AI actively avoids straight-line scoot tracks. */
  readonly avoidPredictableTracks: boolean;
  /** Whether a Scoot actively maximizes inter-Unit separation to avoid double-Splash. */
  readonly maximizeInterUnitSeparation: boolean;
  /** Maximum number of probed empty spots remembered (`null` = full match memory; never stores superseded Origin Zones). */
  readonly maxRememberedEmptyProbes: number | null;
  /** Bias zone sampling toward plausible traversable, non-Crater ground. */
  readonly plausibleTerrainSampling: boolean;
  /** Match the MLRS or the Howitzer to target width, range, and certainty. */
  readonly roleMatchedWeaponSelection: boolean;
  /**
   * Command Pip deduction (issue #111): when what plotted the opponent's Fresh Origin Zones cost as
   * much as a side has Command Pips, every Pip went on that, so no opposing Unit moved.
   * The AI then treats its recent Impact Contacts and those zones as still holding their Units.
   * Replaces the cross-turn Activation deduction, whose premise (one Unit acts per turn) is gone.
   */
  readonly commandPipDeduction: boolean;
  /**
   * Scoot prediction (issue #75): for Fresh and Aging Origin Zones, aim at where the source Unit has
   * probably scooted to since firing instead of inside the zone, and rank those zones by how much of
   * that estimate one shot covers. Built only from the AI's own `FactionView` and its own clean misses.
   */
  readonly scootPrediction: boolean;
  /**
   * Scoot prediction's assumed Scoot length, 0..1: 0 expects any distance from the lock-reset ring out
   * to the full Movement Budget, 1 expects the full Movement Budget every time. Unused without `scootPrediction`.
   */
  readonly scootPredictionFarBias: number;
  /**
   * How much each metre past the lock-reset ring counts when picking a Scoot destination. 1 takes
   * open ground just past the ring; higher values drive most of the Movement Budget, out of reach of
   * fire that sweeps the old Origin Zone.
   */
  readonly scootDistanceWeight: number;
  /**
   * With `scootPrediction`, shoot at the opposing MLRS's Origin Zone ahead of the Howitzer's. Both
   * can shoot and get clear every turn (ADR-0006), but the MLRS has fewer hit points and gives off
   * the tighter zone, so it is the quicker kill. Standard does so too since #106, because Radar
   * Masking helps the tight MLRS zone most. Unused without `scootPrediction`.
   */
  readonly mlrsFocus: boolean;
  /**
   * What a High-Gain Overclock is worth in a turn plan (issue #112), in the units of a shot's worth,
   * with the truck on level ground and an opposing Howitzer to catch. High ground raises it and an
   * opponent down to its MLRS, whose zones are tight anyway, lowers it.
   */
  readonly overclockWorth: number;
  /** Added to the ladder score of an EM Origin Zone: how eagerly the AI hunts the Radar Truck. */
  readonly emZoneFocus: number;
  /**
   * Radar Masking (issue #106): score of a fully masked spot over an exposed one when the AI picks a
   * Scoot destination. Clearing the Lock is worth 110 there, and a Crater costs 24. 0 ignores cover.
   */
  readonly ridgeCoverWeight: number;
  /**
   * With `scootPrediction`: when an Origin Zone is wider than its class and Lock Level explain, look
   * for the firing point where Radar Masking or a visible Chaff Cloud would have made it that wide.
   */
  readonly readsRidgeMasking: boolean;
  /**
   * What a Chaff round over an exposed MLRS is worth in a turn plan (issue #107), in the units of a
   * shot's worth. 0 never fires Chaff.
   */
  readonly chaffWorth: number;
}

/** Side-neutral opposing-turn playback beat timings (ADR-0005). */
export const TIMELINE_CONFIG = {
  /** Pre-fire beat duration in seconds before masked incoming descent (~0.6-1.0 s). */
  preFireBeatSec: 0.8,
  /** Held-fire status beat duration in seconds on opposing Scoot-Only / held-fire turns (~1.0-1.5 s). */
  heldFireBeatSec: 1.25,
} as const;

/**
 * Why an AI commander ended a turn without firing. Diagnostic only (balance harness, issues #74
 * and #111): derived strictly from the AI's own `FactionView`, `difficulty` and turn summary.
 *
 * The `chose_` reasons are deliberate: a safe shot existed and the AI spent its Command Pips on
 * Chaff, on a Manual Reload (`Reload + Scoot`), on an Overclock without one (`Overclock + Scoot`) or only on
 * Scoots (`Scoot + Scoot`) instead.
 * The other three mean it could not shoot.
 */
export type AiHoldFireReason =
  | 'chose_chaff'
  | 'chose_reload'
  | 'chose_overclock'
  | 'chose_scoot'
  | 'no_intel'
  | 'out_of_reach'
  | 'guardrail';

export const AI_HOLD_FIRE_REASONS = [
  'chose_chaff',
  'chose_reload',
  'chose_overclock',
  'chose_scoot',
  'no_intel',
  'out_of_reach',
  'guardrail',
] as const satisfies readonly AiHoldFireReason[];

/** Classifies a held-fire AI turn from the view it planned on and what it then did (see `AiHoldFireReason`). */
export type DiagnoseAiHoldFireFn = (
  view: FactionView,
  difficulty: DifficultyPreset,
  turn: Pick<AiTurnSummary, 'reloaded' | 'overclocked' | 'firedChaff'>,
) => AiHoldFireReason;

export const DEFAULT_DIFFICULTY_PRESET: DifficultyPreset = 'standard';

/**
 * Re-derived for Battery Command Pips in issue #111 (`docs/balance/command-pips-2026-12.md`).
 * Recruit aims loosely and spends its Pips on firing and reloading, so it sits inside its own
 * Origin Zones. Standard expects its target to Scoot but aims loosely, and trades a Scoot for a
 * second shot or a Manual Reload when that looks worth it. Veteran aims tightly, nearly always
 * keeps a Pip for the Scoot, and hunts the MLRS first.
 */
export const AI_DIFFICULTY_PRESETS: Readonly<Record<DifficultyPreset, AiDifficultyConfig>> = {
  recruit: {
    preset: 'recruit',
    label: 'Recruit',
    windCompensationFactor: 0.55,
    aimGroundSpreadMeters: 20,
    exposureAversion: 0.2,
    salvoWorth: 1,
    planNoise: 0.35,
    avoidPredictableTracks: false,
    maximizeInterUnitSeparation: false,
    maxRememberedEmptyProbes: 2,
    plausibleTerrainSampling: false,
    roleMatchedWeaponSelection: false,
    commandPipDeduction: false,
    scootPrediction: false,
    scootPredictionFarBias: 0,
    scootDistanceWeight: 1,
    mlrsFocus: false,
    overclockWorth: 0.12,
    emZoneFocus: 0,
    ridgeCoverWeight: 0,
    readsRidgeMasking: false,
    chaffWorth: 0,
  },
  standard: {
    preset: 'standard',
    label: 'Standard',
    windCompensationFactor: 0.85,
    aimGroundSpreadMeters: 10,
    exposureAversion: 0.63,
    salvoWorth: 1.3,
    planNoise: 0.1,
    avoidPredictableTracks: false,
    maximizeInterUnitSeparation: true,
    maxRememberedEmptyProbes: 8,
    plausibleTerrainSampling: true,
    roleMatchedWeaponSelection: true,
    commandPipDeduction: true,
    scootPrediction: true,
    scootPredictionFarBias: 0,
    scootDistanceWeight: 1,
    mlrsFocus: true,
    overclockWorth: 0.3,
    emZoneFocus: 40,
    ridgeCoverWeight: 20,
    readsRidgeMasking: false,
    chaffWorth: 0.2,
  },
  veteran: {
    preset: 'veteran',
    label: 'Veteran',
    windCompensationFactor: 0.98,
    aimGroundSpreadMeters: 2.5,
    exposureAversion: 1.15,
    salvoWorth: 1.6,
    planNoise: 0.04,
    avoidPredictableTracks: true,
    maximizeInterUnitSeparation: true,
    maxRememberedEmptyProbes: null,
    plausibleTerrainSampling: true,
    roleMatchedWeaponSelection: true,
    commandPipDeduction: true,
    scootPrediction: true,
    scootPredictionFarBias: 0.5,
    scootDistanceWeight: 6,
    mlrsFocus: true,
    overclockWorth: 0.3,
    emZoneFocus: 40,
    ridgeCoverWeight: 20,
    readsRidgeMasking: true,
    chaffWorth: 0.2,
  },
} as const;

// ---------------------------------------------------------------------------
// Aiming, Wind, Terrain & Faction View Projections (ADR-0001, ADR-0002)
// ---------------------------------------------------------------------------

export interface AimSolution {
  /** Compass azimuth in degrees [0, 360), clockwise from North (-Z): 0° = -Z, 90° = +X. */
  readonly azimuthDeg: number;
  /** World-horizontal firing elevation in degrees [15, 80]. */
  readonly elevationDeg: number;
  /** Linear muzzle-speed percentage in [0, 100]. */
  readonly powerPct: number;
}

export interface WindVector {
  /** Acceleration in m/s² along +X (East). */
  readonly x: number;
  /** Acceleration in m/s² along +Z (South). */
  readonly z: number;
  /** Magnitude in m/s² clamped to [0.0, 2.5]. */
  readonly speed: number;
  /** Compass heading the wind blows toward in degrees [0, 360), 0° = -Z, 90° = +X. */
  readonly headingDeg: number;
}

export interface TerrainView {
  readonly worldSizeMeters: number;
  readonly gridCells: number;
  readonly gridVertices: number;
  readonly cellSizeMeters: number;
  readonly playableMinCoord: number;
  readonly playableMaxCoord: number;
  /** Immutable baseline 129x129 heightmap (row-major `iz * gridVertices + ix`). */
  readonly initialHeights: Float32Array;
  /** Current deformed 129x129 heightmap (row-major `iz * gridVertices + ix`). */
  readonly heights: Float32Array;
}

export interface FriendlyUnitView {
  readonly id: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
  readonly position: Vec3;
  readonly hp: number;
  readonly maxHp: number;
  readonly destroyed: boolean;
  /** Movement Budget one Scoot top-up buys (`UnitProfile.movementBudgetMeters`). */
  readonly movementBudgetMeters: number;
  /** Movement Budget bought this turn and not yet driven. 0 at the start of every turn. */
  readonly remainingBudgetMeters: number;
  /** True when the rack is empty: the Unit cannot fire until a Manual Reload (MLRS only). */
  readonly needsReload: boolean;
  readonly isPinned: boolean;
  /** True once the Unit has fired this turn (at most one Fire Action per Unit per turn). */
  readonly fireActionSpent: boolean;
  /** Chaff rounds left for the rest of the match. Always 0 for a class that carries none. */
  readonly remainingChaffRounds: number;
  /**
   * True while this Radar Truck runs in High-Gain Mode: from its Overclock until the opponent's
   * next turn is over.
   */
  readonly overclocked: boolean;
  readonly counterBatteryLockLevel: CounterBatteryLockLevel;
  /** Own true coordinate of this Unit's last Fire Action, or a Radar Truck's last Overclock (never opponent's offset Origin Zone, ADR-0002). */
  readonly lastFiredPosition: Vec2 | null;
  /** Friendly Lock Reset scoot-clearance radius (`UnitProfile.scootClearanceDistanceMeters`: 9 m Howitzer / 14 m MLRS / 18 m Radar Truck). */
  readonly scootClearanceRadiusMeters: number;
  /** True when the Unit has scooted >= 50% of its Movement Budget away from `lastFiredPosition`. */
  readonly lockResetCleared: boolean;
}

/**
 * Opposing Unit roster summary visible under Fog of War (ADR-0001).
 * Intentionally excludes position, HP, Movement Budget, rack state, and Chaff stock.
 */
export interface OpposingUnitSummary {
  readonly id: UnitId;
  readonly unitClass: UnitClass;
  readonly visibility: UnitVisibility;
}

/** Permanently visible charred wreck at 0 HP on the diorama. */
export interface DestroyedWreckView {
  readonly id: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
  readonly position: Vec3;
  readonly destroyedOnTurn: number;
}

export interface DeploymentZoneIntel {
  readonly id: IntelId;
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly createdOnTurn: number;
}

export interface OriginZoneIntel {
  readonly id: IntelId;
  readonly sourceUnitId: UnitId;
  /** Class of the Unit inside it. `'radar'` marks an EM Origin Zone, given off by an Overclock. */
  readonly unitClass: UnitClass;
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly lockLevel: CounterBatteryLockLevel;
  readonly ageTurns: number;
  readonly freshness: IntelFreshness;
  readonly createdOnTurn: number;
}

export interface ImpactContactIntel {
  readonly id: IntelId;
  /** Static blast/impact coordinate — never snapped to a hidden Unit hull (ADR-0001). */
  readonly position: Vec3;
  readonly hitBand: QualitativeHitBand;
  readonly ageTurns: number;
  readonly freshness: IntelFreshness;
  readonly createdOnTurn: number;
}

/**
 * A Chaff Cloud hanging over the Battlefield (issue #107). Both sides see every cloud, and it widens
 * the Origin Zone of any Unit that emits from inside it, whoever fired it. Overlapping clouds do not
 * add up. It does not drift with the wind.
 */
export interface ChaffCloudView {
  readonly id: string;
  /** Side that fired it. */
  readonly side: FactionSide;
  readonly center: Vec3;
  readonly radiusMeters: number;
  readonly createdOnTurn: number;
  /** The cloud disperses when `side` ends its turn with this number. */
  readonly lastTurn: number;
}

export interface BattlefieldIntelView {
  readonly deploymentZone: DeploymentZoneIntel | null;
  readonly originZones: readonly OriginZoneIntel[];
  readonly impactContacts: readonly ImpactContactIntel[];
}

export interface SurvivingUnitSummary {
  readonly id: UnitId;
  readonly unitClass: UnitClass;
  readonly hp: number;
  readonly maxHp: number;
}

export interface SideSummaryStats {
  /** Fire Actions meant to hit something: Chaff does not count. */
  readonly shotsFired: number;
  readonly hits: number;
  readonly survivingUnits: readonly SurvivingUnitSummary[];
}

export interface MatchSummaryStats {
  readonly turnsElapsed: number;
  readonly cratersCarved: number;
  readonly seed: number;
  readonly bySide: Readonly<Record<FactionSide, SideSummaryStats>>;
}

export interface MatchOutcome {
  /** Side whose opponent was Battery Silenced (no firing Unit left), or `null` for a Draw. */
  readonly winner: FactionSide | null;
  readonly stats: MatchSummaryStats;
}

/**
 * Symmetric, filtered battlefield snapshot consumed identically by every side
 * and by external AI commanders (ADR-0001, ADR-0005).
 */
export interface FactionView {
  readonly viewerSide: FactionSide;
  readonly turnNumber: number;
  readonly activeSide: FactionSide;
  /** Command Pips each side gets per turn (`BATTERY_COMMAND_CONFIG.pipsPerTurn`). */
  readonly commandPipsPerTurn: number;
  /** The viewer's unspent Command Pips; 0 while it is not the viewer's turn (never the opponent's). */
  readonly remainingCommandPips: number;
  readonly archetype: TerrainArchetype;
  readonly seed: number;
  readonly wind: WindVector;
  readonly previousWind: WindVector | null;
  readonly terrain: TerrainView;
  readonly friendlyUnits: readonly FriendlyUnitView[];
  readonly opposingUnits: readonly OpposingUnitSummary[];
  readonly destroyedWrecks: readonly DestroyedWreckView[];
  readonly intel: BattlefieldIntelView;
  /** Every Chaff Cloud in the air, of both sides. Identical in both sides' views. */
  readonly chaffClouds: readonly ChaffCloudView[];
  readonly matchOutcome: MatchOutcome | null;
}

// ---------------------------------------------------------------------------
// Commands & Dispatch Results
// ---------------------------------------------------------------------------

/** Authoritative 5-variant command union accepted by `MatchEngine.dispatch`. */
export type TurnCommand =
  | {
      readonly type: 'move';
      readonly unitId: UnitId;
      /** Authoritative target coordinate; simulation computes the canonical Dijkstra waypoints. */
      readonly destination: Vec2;
    }
  | {
      readonly type: 'fire';
      readonly unitId: UnitId;
      readonly aim: AimSolution;
      /** Defaults to the Unit's primary ordnance. A Howitzer with rounds left can fire Chaff instead. */
      readonly ordnanceType?: OrdnanceType;
    }
  | {
      /**
       * Manual Reload of an empty rack (MLRS). Emits no Radar Signature. Before the Unit fires this
       * turn, the same Command Pip also buys it one Movement Budget.
       */
      readonly type: 'reload';
      readonly unitId: UnitId;
    }
  | {
      /**
       * High-Gain Overclock of a living Radar Truck, at most one per side per turn. Tightens the
       * Origin Zones of the opponent's next turn, and at once plots an EM Origin Zone around the
       * truck for the opponent.
       */
      readonly type: 'overclock_radar';
      readonly unitId: UnitId;
    }
  | {
      readonly type: 'end_turn';
    };

export type DispatchResult =
  | {
      readonly ok: true;
      readonly timeline: ResolutionTimeline;
      readonly view: FactionView;
    }
  | {
      readonly ok: false;
      readonly code: CommandRejectionCode;
      readonly message: string;
    };

// ---------------------------------------------------------------------------
// Synchronous Resolution Timeline & CraterPatch Diffs (ADR-0001, ADR-0003)
// ---------------------------------------------------------------------------

/** Inclusive heightmap vertex index bounds matching Three.js buffer dirty updates. */
export interface DirtyRect {
  readonly minIx: number;
  readonly maxIx: number;
  readonly minIz: number;
  readonly maxIz: number;
}

export interface CraterPatch {
  readonly dirtyRect: DirtyRect;
  /** Row-major subarray of post-impact vertex heights for `[minIz..maxIz] x [minIx..maxIx]`. */
  readonly heights: Float32Array;
  readonly center: Vec3;
  readonly bowlRadiusMeters: number;
}

/** Exact integer HP delta emitted ONLY for viewer-side friendly Units (never hidden opposing Units). */
export interface FriendlyDamageReport {
  readonly unitId: UnitId;
  readonly damage: number;
  readonly remainingHp: number;
  readonly directHit: boolean;
}

export interface TurnBeatEvent {
  readonly type: 'turn_beat';
  readonly timeSec: number;
  readonly durationSec: number;
  readonly side: FactionSide;
}

export interface UnitMovedEvent {
  readonly type: 'unit_moved';
  readonly timeSec: number;
  readonly durationSec: number;
  readonly side: FactionSide;
  readonly unitId: UnitId;
  readonly waypoints: readonly Vec3[];
  readonly costMeters: number;
  readonly remainingBudgetMeters: number;
  /** Command Pips this move spent: 1 when it bought a Movement Budget top-up. */
  readonly commandPipCost: CommandPipCost;
  readonly lockResetCleared: boolean;
}

/** A Manual Reload, shown only to the side that made it. */
export interface UnitReloadedEvent {
  readonly type: 'unit_reloaded';
  readonly timeSec: number;
  readonly durationSec: number;
  readonly side: FactionSide;
  readonly unitId: UnitId;
}

/** A High-Gain Overclock, shown only to the side that made it. The opponent sees `origin_zone_plotted`. */
export interface RadarOverclockedEvent {
  readonly type: 'radar_overclocked';
  readonly timeSec: number;
  readonly durationSec: number;
  readonly side: FactionSide;
  readonly unitId: UnitId;
}

/** Friendly projectile launch with full ballistic origin and initial velocity. */
export interface VisibleProjectileLaunchedEvent {
  readonly type: 'projectile_launched';
  readonly visibility: 'visible';
  readonly timeSec: number;
  readonly projectileId: ProjectileId;
  readonly shooterSide: FactionSide;
  readonly unitId: UnitId;
  readonly unitClass: UnitClass;
  readonly ordnanceType: OrdnanceType;
  readonly origin: Vec3;
  readonly initialVelocity: Vec3;
  readonly windAccel: Vec2;
  readonly launchTimeSec: number;
  readonly impactTimeSec: number;
  readonly outOfBounds: boolean;
}

/**
 * ADR-0001 terminal-masked incoming opposing projectile.
 * Omits hidden launch origin, shooter Unit ID, and muzzle flash; exposes only the
 * final terminal descent window starting at `visibleFromTimeSec`.
 */
export interface MaskedProjectileLaunchedEvent {
  readonly type: 'projectile_launched';
  readonly visibility: 'masked_incoming';
  readonly timeSec: number;
  readonly projectileId: ProjectileId;
  readonly shooterSide: FactionSide;
  readonly unitClass: UnitClass;
  readonly ordnanceType: OrdnanceType;
  readonly entryPosition: Vec3;
  readonly entryVelocity: Vec3;
  readonly windAccel: Vec2;
  readonly visibleFromTimeSec: number;
  readonly impactTimeSec: number;
  readonly outOfBounds: boolean;
}

export type ProjectileLaunchedEvent =
  | VisibleProjectileLaunchedEvent
  | MaskedProjectileLaunchedEvent;

export interface ProjectileImpactedEvent {
  readonly type: 'projectile_impacted';
  readonly timeSec: number;
  readonly projectileId: ProjectileId;
  readonly shooterSide: FactionSide;
  readonly ordnanceType: OrdnanceType;
  readonly position: Vec3;
  readonly outOfBounds: boolean;
  readonly craterPatch: CraterPatch | null;
  /** Exact HP deltas reported exclusively for viewer-side friendly Units. */
  readonly friendlyDamage: readonly FriendlyDamageReport[];
}

export interface ImpactContactPlottedEvent {
  readonly type: 'impact_contact_plotted';
  readonly timeSec: number;
  readonly intel: ImpactContactIntel;
}

/** A Chaff round burst into a cloud. Shown to both sides at the moment of the burst. */
export interface ChaffCloudDeployedEvent {
  readonly type: 'chaff_cloud_deployed';
  readonly timeSec: number;
  readonly cloud: ChaffCloudView;
}

export interface UnitDestroyedEvent {
  readonly type: 'unit_destroyed';
  readonly timeSec: number;
  readonly wreck: DestroyedWreckView;
  readonly clearedImpactContactIds: readonly IntelId[];
  readonly clearedOriginZoneId: IntelId | null;
}

export interface OriginZonePlottedEvent {
  readonly type: 'origin_zone_plotted';
  readonly timeSec: number;
  readonly intel: OriginZoneIntel;
  readonly replacedOriginZoneId: IntelId | null;
}

export interface DeploymentZoneClearedEvent {
  readonly type: 'deployment_zone_cleared';
  readonly timeSec: number;
  readonly deploymentZoneId: IntelId;
}

export interface TurnHeldFireEvent {
  readonly type: 'turn_held_fire';
  readonly timeSec: number;
  readonly durationSec: number;
  readonly side: FactionSide;
}

export interface TurnEndedEvent {
  readonly type: 'turn_ended';
  readonly timeSec: number;
  readonly endedSide: FactionSide;
  readonly nextSide: FactionSide;
  readonly nextTurnNumber: number;
  readonly nextWind: WindVector;
}

export interface MatchEndedEvent {
  readonly type: 'match_ended';
  readonly timeSec: number;
  readonly outcome: MatchOutcome;
}

export type TimelineEvent =
  | TurnBeatEvent
  | UnitMovedEvent
  | UnitReloadedEvent
  | RadarOverclockedEvent
  | ProjectileLaunchedEvent
  | ProjectileImpactedEvent
  | ImpactContactPlottedEvent
  | ChaffCloudDeployedEvent
  | UnitDestroyedEvent
  | OriginZonePlottedEvent
  | DeploymentZoneClearedEvent
  | TurnHeldFireEvent
  | TurnEndedEvent
  | MatchEndedEvent;

export interface ResolutionTimeline {
  readonly viewerSide: FactionSide;
  readonly durationSec: number;
  readonly events: readonly TimelineEvent[];
}

// ---------------------------------------------------------------------------
// Encapsulated MatchEngine & Pure FactionView Query Seams (ADR-0003)
// ---------------------------------------------------------------------------

export interface MatchConfig {
  readonly seed: number | string;
  /** Which side acts first on Turn 1 (default `'north'`). `turnNumber` increments when `oppositeSide(startingSide)` ends its turn. */
  readonly startingSide?: FactionSide;
  readonly archetype?: BattlefieldArchetype;
  /**
   * Units each side fields, 1 to `MAX_BATTERY_UNITS` per side. A side left out gets
   * `DEFAULT_BATTERY_ROSTER`. `createMatch` throws a `RangeError` for an invalid roster.
   */
  readonly rosters?: Partial<Readonly<Record<FactionSide, BatteryRoster>>>;
  /** Optional flat terrain override used by the Phase 0.5 walking skeleton and deterministic test fixtures. */
  readonly flatTerrain?: boolean;
  /**
   * Set to `false` to skip match-history recording (issue #64); `getRevealedHistory()` then
   * always returns `null`. Recording is on by default and never affects outcomes, so this only
   * exists for bulk headless runs and for the determinism test that proves that claim.
   */
  readonly recordHistory?: boolean;
}

export interface MatchSnapshot {
  readonly version: 5;
  readonly seed: number;
  readonly archetype: TerrainArchetype;
  readonly prngState: PrngState;
  readonly state: JsonObject;
}

export interface AiCommanderConfig {
  readonly side: FactionSide;
  readonly difficulty?: DifficultyPreset;
  readonly seed: number | string;
}

export interface AiTurnSummary {
  readonly acted: boolean;
  /** At least one Fire Action at the enemy resolved. Chaff does not count: see `firedChaff`. */
  readonly fired: boolean;
  readonly scooted: boolean;
  /** At least one Manual Reload resolved. */
  readonly reloaded: boolean;
  /** A High-Gain Overclock resolved. */
  readonly overclocked: boolean;
  /** A Chaff round was fired. */
  readonly firedChaff: boolean;
}

export interface AiCommanderSnapshot {
  readonly version: 1;
  readonly side: FactionSide;
  readonly difficulty: DifficultyPreset;
  readonly seed: number;
  readonly prngState: PrngState;
  readonly memory: JsonObject;
}

/**
 * External Fair AI Commander (ADR-0001, ADR-0005).
 * Observes ONLY `engine.getFactionView(side)` and acts strictly through `engine.dispatch(side, ...)`.
 */
export interface AiCommander {
  readonly side: FactionSide;
  readonly difficulty: DifficultyPreset;
  playTurn(engine: MatchEngine): AiTurnSummary;
  exportSnapshot(): AiCommanderSnapshot;
}

/**
 * Post-match reveal (issue #64). The true, unmasked record of a match. It is only ever returned
 * by `MatchEngine.getRevealedHistory()` once the match is decided (ADR-0001 holds during play).
 */
export interface RevealedUnitState {
  readonly unitId: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
  readonly position: Vec2;
  readonly hp: number;
}

export interface RevealedScootAction {
  readonly type: 'scoot';
  readonly unitId: UnitId;
  readonly side: FactionSide;
  /** Full ground path actually driven, first waypoint = start, last = destination. */
  readonly waypoints: readonly Vec3[];
  readonly costMeters: number;
  /** 1 when this leg bought a Movement Budget top-up, 0 when it used budget already bought. */
  readonly commandPipCost: CommandPipCost;
}

/** A Manual Reload (1 Command Pip). */
export interface RevealedReloadAction {
  readonly type: 'reload';
  readonly unitId: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
}

/** A High-Gain Overclock (1 Command Pip). */
export interface RevealedOverclockAction {
  readonly type: 'overclock';
  readonly unitId: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
  /** Where the Radar Truck stood when it Overclocked. */
  readonly position: Vec2;
}

export interface RevealedProjectile {
  readonly projectileId: ProjectileId;
  /**
   * Closed-form flight: position(t) = origin + initialVelocity * t + 0.5 * (windAccel, -g) * t^2
   * for t in [0, impactTimeSec - launchTimeSec]. Never masked.
   */
  readonly origin: Vec3;
  readonly initialVelocity: Vec3;
  readonly windAccel: Vec2;
  readonly launchTimeSec: number;
  readonly impactTimeSec: number;
  readonly impactPosition: Vec3;
  readonly outOfBounds: boolean;
  readonly craterPatch: CraterPatch | null;
}

export interface RevealedFireAction {
  readonly type: 'fire';
  readonly unitId: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
  readonly ordnanceType: OrdnanceType;
  readonly aim: AimSolution;
  /** True launch point of the firing Unit. */
  readonly launchPoint: Vec3;
  /** One entry per shell or rocket, in impact order. */
  readonly projectiles: readonly RevealedProjectile[];
}

export type RevealedAction =
  | RevealedScootAction
  | RevealedFireAction
  | RevealedReloadAction
  | RevealedOverclockAction;

/** Intel newly issued to one side during a turn, as that side first saw it. */
export interface RevealedIntelIssued {
  readonly originZones: readonly OriginZoneIntel[];
  readonly impactContacts: readonly ImpactContactIntel[];
}

/** One side's turn. A full round is `startingSide`'s record followed by its opponent's, same `turnNumber`. */
export interface RevealedTurnRecord {
  readonly turnNumber: number;
  readonly side: FactionSide;
  readonly wind: WindVector;
  /** Scoots, Fire Actions, Manual Reloads and Overclocks in the order they resolved. */
  readonly actions: readonly RevealedAction[];
  /** Command Pips the side spent this turn, on Fire Actions, Manual Reloads, Overclocks and Scoot top-ups. */
  readonly commandPipsSpent: number;
  readonly intelIssued: Readonly<Record<FactionSide, RevealedIntelIssued>>;
  /** Sides whose last Radar Truck was lost this turn, which put them on Acoustic Fallback. */
  readonly radarLost: readonly FactionSide[];
  /** Every Unit's true position and HP when this turn ended (or when the match was decided). */
  readonly unitsAtEnd: readonly RevealedUnitState[];
  /** Every Chaff Cloud in the air when this turn ended, before the ones that ran out dispersed. */
  readonly chaffCloudsAtEnd: readonly ChaffCloudView[];
}

export interface RevealedMatchHistory {
  /**
   * Unit states when recording began: match start, or the restore point for a snapshot that
   * predates history recording.
   */
  readonly initialUnits: readonly RevealedUnitState[];
  readonly turns: readonly RevealedTurnRecord[];
  readonly outcome: MatchOutcome;
}

/** Single encapsulated side-neutral simulation engine port exposed by `src/sim/index.ts` (ADR-0003, ADR-0005). */
export interface MatchEngine {
  getFactionView(side: FactionSide): FactionView;
  dispatch(side: FactionSide, command: TurnCommand): DispatchResult;
  /**
   * Pure (non-destructive) read returning the most recently concluded opposing turn's ADR-0001
   * terminal-masked recap (`turn_beat` + masked descent + impacts + `origin_zone_plotted` +
   * `turn_ended` / `match_ended`, or `turn_held_fire` when no Fire Action occurred; never
   * opposing `unit_moved`, `unit_reloaded` or `radar_overclocked`). An Overclock shows as the
   * `origin_zone_plotted` of its EM Origin Zone at the start of the recap, also on a held-fire turn.
   * A turn with two Fire Actions plays them one after
   * the other, each with its own `turn_beat`. Returns non-null strictly when `viewerSide` opposes
   * the turn that most recently concluded (via `end_turn` or a match-ending `fire`), and `null`
   * otherwise.
   */
  getIncomingTimeline(viewerSide: FactionSide): ResolutionTimeline | null;
  exportSnapshot(): MatchSnapshot;
  isMatchOver(): MatchOutcome | null;
  /**
   * The full unmasked match record. Returns `null` for as long as `isMatchOver()` is `null`;
   * there is no way to read history from a match still in play.
   */
  getRevealedHistory(): RevealedMatchHistory | null;
}

export type ClipRiskReason = 'none' | 'terrain_clip' | 'friendly_splash' | 'both';

export interface ClipRiskInfo {
  readonly hasRisk: boolean;
  readonly reason: ClipRiskReason;
  readonly terrainClip: boolean;
  readonly friendlySplash: boolean;
  readonly clipPoint: Vec3 | null;
}

export interface AimPreviewResult {
  readonly points: readonly Vec3[];
  readonly landingPoint: Vec3 | null;
  readonly outOfBounds: boolean;
  readonly clipRisk: ClipRiskInfo;
  /** Ground dispersion footprint radius for MLRS Salvo preview; null for Howitzer. */
  readonly salvoDispersionRadiusMeters: number | null;
}

export interface SolveAimResult {
  readonly azimuthDeg: number;
  readonly powerPct: number;
  readonly reachable: boolean;
}

export interface SteepEdge {
  readonly a: Vec2;
  readonly b: Vec2;
}

export interface ScootField {
  readonly unitId: UnitId;
  readonly origin: Vec2;
  readonly gridCells: number;
  readonly cellSizeMeters: number;
  /** Movement Budget already bought this turn: cells within it cost `0 ◆` to reach. */
  readonly remainingBudgetMeters: number;
  /** Budget one Command Pip would add: the Unit's Movement Budget, or 0 with no Pip left. */
  readonly topUpBudgetMeters: number;
  /** `remainingBudgetMeters + topUpBudgetMeters`: how far `costGrid` and the perimeter reach. */
  readonly reachBudgetMeters: number;
  readonly costGrid: Float32Array;
  readonly roughMask: Uint8Array;
  readonly steepEdges: readonly SteepEdge[];
  readonly perimeterPolylines: readonly (readonly Vec2[])[];
  readonly isPinned: boolean;
  readonly lastFiredPosition: Vec2 | null;
  readonly scootClearanceRadiusMeters: number;
}

export interface ScootPathSample {
  readonly valid: boolean;
  readonly waypoints: readonly Vec3[];
  readonly costMeters: number;
  /** Budget left after the move, top-up included when `commandPipCost` is 1. */
  readonly remainingBudgetMeters: number;
  /** 0 when the path fits the budget already bought, 1 when it needs a top-up. */
  readonly commandPipCost: CommandPipCost;
  readonly clearsScootLock: boolean;
}

/** HUD summary of Radar Masking (`COUNTER_BATTERY_CONFIG.ridgeMasking*Multiplier`). */
export type RadarCover = 'exposed' | 'partial' | 'masked';

/** What Radar Masking does for a friendly Unit at one spot (issue #106). */
export interface RadarMaskingReadout {
  readonly cover: RadarCover;
  /** How many times wider terrain makes the Origin Zone of a shot from here; 1 when exposed. */
  readonly multiplier: number;
  /**
   * The viewer holds a Fresh EM Origin Zone, so the opposing radar is Overclocked and sees past
   * ridges this turn: `multiplier` will not apply.
   */
  readonly defeatedByOverclock: boolean;
  /** The spot is inside a Chaff Cloud (issue #107), which an Overclock does not see past. */
  readonly inChaff: boolean;
  /**
   * How many times wider the Origin Zone of a shot from here gets with everything counted that the
   * viewer knows of: ridges unless an Overclock defeats them, Chaff, and the shared cap.
   */
  readonly totalMultiplier: number;
}

export type CreateMatchFn = (config: MatchConfig) => MatchEngine;
export type RestoreMatchFn = (snapshot: MatchSnapshot) => MatchEngine;
export type CreateAiCommanderFn = (config: AiCommanderConfig) => AiCommander;
export type RestoreAiCommanderFn = (snapshot: AiCommanderSnapshot) => AiCommander;
/** Without `ordnanceType` it previews the Unit's primary ordnance. Chaff has no Splash to warn about. */
export type PreviewAimFn = (
  view: FactionView,
  unitId: UnitId,
  aim: AimSolution,
  ordnanceType?: OrdnanceType,
) => AimPreviewResult;
export type SolveAimForTargetFn = (
  view: FactionView,
  unitId: UnitId,
  targetWorldPos: Vec3,
  elevationDeg: number,
) => SolveAimResult;
export type ComputeScootFieldFn = (view: FactionView, unitId: UnitId) => ScootField;
export type SampleScootPathFn = (field: ScootField, destination: Vec2) => ScootPathSample;
/** Radar Masking of a friendly Unit where it stands, or `at` another spot; `null` for a destroyed or unknown Unit. */
export type ReadRadarMaskingFn = (
  view: FactionView,
  unitId: UnitId,
  at?: Vec2,
) => RadarMaskingReadout | null;
