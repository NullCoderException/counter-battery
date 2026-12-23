import {
  AI_DIFFICULTY_PRESETS,
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  DEFAULT_DIFFICULTY_PRESET,
  UNIT_PROFILES,
  type AiCommander,
  type AiCommanderConfig,
  type AiCommanderSnapshot,
  type AiHoldFireReason,
  type AiTurnSummary,
  type AimSolution,
  type DifficultyPreset,
  type FactionSide,
  type FactionView,
  type FriendlyUnitView,
  type ImpactContactIntel,
  type JsonObject,
  type JsonValue,
  type MatchEngine,
  type OriginZoneIntel,
  type QualitativeHitBand,
  type UnitId,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import { solveAimForTargetImpl } from './aiming';
import {
  computeInitialVelocity,
  computeMuzzleSpeed,
  normalizeAzimuthDeg,
  traceBallisticImpact,
} from './ballistics';
import type { UnitHitboxCylinder } from './combat';
import { createPrng, normalizeSeed, restorePrng, type Prng } from './prng';
import { computeScootFieldImpl, sampleScootPathImpl } from './scoot';
import { CELL_SIZE, GRID_CELLS, GRID_VERTICES, HALF_WORLD, sampleHeight } from './terrain';
import { computeUnitWindAccel } from './wind';

/**
 * Serializable, strictly ADR-0001-compliant AI epistemic memory.
 *
 * INVARIANTS:
 * - NEVER stores hidden opposing Unit coordinates, HP, cooldowns, or activation state.
 * - NEVER stores or intersects superseded Origin Zones (consumes only current `FactionView(side)`).
 * - Stores ONLY the AI's own probed empty landing spots (with the round and the radius its own
 *   shot cleared) and own Unit scoot headings.
 */
/** One of the AI's own clean misses: a landing spot that damaged nothing. */
export interface AiEmptyProbe extends Vec2 {
  /** Round (`turnNumber`) the AI fired the shot. Absent on probes restored from older snapshots. */
  readonly turnNumber?: number;
  /** Radius around the spot that the miss showed to be empty. Absent on older snapshots. */
  readonly clearRadiusMeters?: number;
}

export interface AiEpistemicMemory {
  readonly probedEmptySpots: AiEmptyProbe[];
  readonly lastScootDirByUnit: Record<UnitId, Vec2>;
}

export function createEmptyAiMemory(): AiEpistemicMemory {
  return {
    probedEmptySpots: [],
    lastScootDirByUnit: {},
  };
}

export interface AiTurnPlan {
  readonly kind: 'fire' | 'hold_fire';
  readonly unitId: UnitId | null;
  readonly preFireMoveDestination: Vec2 | null;
  readonly aim: AimSolution | null;
}

interface TargetRegion {
  readonly kind: 'impact_contact' | 'origin_zone' | 'deployment_zone';
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly isPinpoint: boolean;
  readonly isTurn1BlindProbe: boolean;
  readonly priorityScore: number;
  /** Source intel of an `origin_zone` region. */
  readonly originZone?: OriginZoneIntel;
  /** Aim point chosen by scoot prediction; when set it replaces sampling inside the region. */
  readonly predictedTarget?: Vec2;
}

const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord;
const PLAYABLE_INSET = 4;
const RAD_TO_DEG = 180 / Math.PI;
const HIT_BAND_WEIGHT: Readonly<Record<QualitativeHitBand, number>> = {
  direct: 30,
  heavy: 20,
  light: 12,
};

/** Elevations the AI tries per target, in order: Standard 45° first, then High arcs, then flat. */
const AIM_ELEVATIONS_DEG: readonly number[] = [45, 56, 66, 74, 35, 25];

function clampPlayable(coord: number): number {
  return Math.max(PLAYABLE_MIN + PLAYABLE_INSET, Math.min(PLAYABLE_MAX - PLAYABLE_INSET, coord));
}

function estimateSlopeDegAt(heights: Float32Array, x: number, z: number): number {
  const gx = (x + HALF_WORLD) / CELL_SIZE;
  const gz = (z + HALF_WORLD) / CELL_SIZE;
  const ix = Math.max(0, Math.min(GRID_CELLS - 1, Math.floor(gx)));
  const iz = Math.max(0, Math.min(GRID_CELLS - 1, Math.floor(gz)));
  const r0 = iz * GRID_VERTICES;
  const r1 = (iz + 1) * GRID_VERTICES;
  const ha = heights[r0 + ix] ?? 0;
  const hd = heights[r0 + ix + 1] ?? 0;
  const hb = heights[r1 + ix] ?? 0;
  const hc = heights[r1 + ix + 1] ?? 0;
  const g1 = Math.hypot(hd - ha, hb - ha) / CELL_SIZE;
  const g2 = Math.hypot(hc - hb, hc - hd) / CELL_SIZE;
  return Math.atan(Math.max(g1, g2)) * RAD_TO_DEG;
}

function isCrateredAt(view: FactionView, x: number, z: number): boolean {
  const h = sampleHeight(view.terrain.heights, x, z);
  const h0 = sampleHeight(view.terrain.initialHeights, x, z);
  return Math.abs(h - h0) >= BATTLEFIELD_CONFIG.craterRoughThresholdMeters;
}

function buildFriendlyHitboxesFromView(
  view: FactionView,
  overrideUnit?: { readonly id: UnitId; readonly x: number; readonly z: number },
): UnitHitboxCylinder[] {
  const out: UnitHitboxCylinder[] = [];
  for (const unit of view.friendlyUnits) {
    if (unit.destroyed) continue;
    const ux = overrideUnit && overrideUnit.id === unit.id ? overrideUnit.x : unit.position.x;
    const uz = overrideUnit && overrideUnit.id === unit.id ? overrideUnit.z : unit.position.z;
    out.push({
      unitId: unit.id,
      x: ux,
      baseY: sampleHeight(view.terrain.heights, ux, uz),
      z: uz,
      radiusMeters: BATTLEFIELD_CONFIG.unitCollisionRadiusMeters,
      heightMeters: BATTLEFIELD_CONFIG.unitHitboxHeightMeters,
    });
  }
  return out;
}

/**
 * Analytical wind-compensated ballistic solver using fixed-point iteration on
 * `p(t) = p0 + v0*t + 0.5 * (windCompFactor * windAccel) * t^2`.
 */
export function solveWindCompensatedAim(
  view: FactionView,
  shooter: FriendlyUnitView,
  targetWorld: Vec3,
  elevationDeg: number,
  windCompFactor: number,
  shooterPosOverride?: Vec2,
): AimSolution | null {
  const sx = shooterPosOverride ? shooterPosOverride.x : shooter.position.x;
  const sz = shooterPosOverride ? shooterPosOverride.z : shooter.position.z;
  const sy = sampleHeight(view.terrain.heights, sx, sz);

  const profile = UNIT_PROFILES[shooter.unitClass];
  const fullWind = computeUnitWindAccel(view.wind, shooter.unitClass);
  const compWindX = fullWind.x * windCompFactor;
  const compWindZ = fullWind.z * windCompFactor;
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const elRad = (elevationDeg * Math.PI) / 180;
  const sinEl = Math.sin(elRad);
  const cosEl = Math.cos(elRad);
  const tanEl = Math.tan(elRad);
  const dy = targetWorld.y - sy;

  let virtualX = targetWorld.x;
  let virtualZ = targetWorld.z;
  let azimuthDeg = 0;
  let powerPct = 0;
  let reachable = false;

  for (let iter = 0; iter < 8; iter += 1) {
    const dx = virtualX - sx;
    const dz = virtualZ - sz;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 2) return null;

    const denom = 2 * cosEl * cosEl * (horizDist * tanEl - dy);
    if (denom <= 1e-6) return null;

    const speed = Math.sqrt((g * horizDist * horizDist) / denom);
    const speedSpan = profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec;
    const rawPower = ((speed - profile.minMuzzleSpeedMetersPerSec) / speedSpan) * 100;

    azimuthDeg = normalizeAzimuthDeg(Math.atan2(dx, -dz) * RAD_TO_DEG);
    powerPct = rawPower;
    reachable =
      rawPower >= BALLISTICS_CONFIG.minPowerPct && rawPower <= BALLISTICS_CONFIG.maxPowerPct;

    const vy = speed * sinEl;
    const disc = vy * vy - 2 * g * dy;
    if (disc < 0) return null;
    const flightTime = (vy + Math.sqrt(disc)) / g;

    virtualX = targetWorld.x - 0.5 * compWindX * flightTime * flightTime;
    virtualZ = targetWorld.z - 0.5 * compWindZ * flightTime * flightTime;
  }

  if (!reachable) {
    // Fallback check against zero-wind analytical helper for exact boundary consistency
    if (windCompFactor === 0 && !shooterPosOverride) {
      const zeroSolved = solveAimForTargetImpl(view, shooter.id, targetWorld, elevationDeg);
      if (!zeroSolved.reachable) return null;
      return {
        azimuthDeg: zeroSolved.azimuthDeg,
        elevationDeg,
        powerPct: zeroSolved.powerPct,
      };
    }
    return null;
  }

  return {
    azimuthDeg,
    elevationDeg,
    powerPct: Math.max(
      BALLISTICS_CONFIG.minPowerPct,
      Math.min(BALLISTICS_CONFIG.maxPowerPct, powerPct),
    ),
  };
}

/**
 * Hard friendly-fire & self-Splash guardrail (strictly ADR-0001 fair: inspects ONLY `aiView`).
 *
 * Traces actual wind-affected trajectories for the nominal shot AND (for MLRS) all extreme
 * dispersion corners `(±az, ±el, ±speed)` against `aiView.terrain.heights` and living friendly
 * AI Units. Rejects ANY aim solution that could direct-hit or Splash any friendly AI Unit
 * (including self-Splash) or clip a steep lip immediately in front of the shooter.
 */
export function isAiAimStrictlySafe(
  view: FactionView,
  shooter: FriendlyUnitView,
  aim: AimSolution,
  target2d: Vec2,
  shooterPosOverride?: Vec2,
): boolean {
  const profile = UNIT_PROFILES[shooter.unitClass];
  const sx = shooterPosOverride ? shooterPosOverride.x : shooter.position.x;
  const sz = shooterPosOverride ? shooterPosOverride.z : shooter.position.z;
  const origin: Vec3 = {
    x: sx,
    y: sampleHeight(view.terrain.heights, sx, sz),
    z: sz,
  };
  const windAccel = computeUnitWindAccel(view.wind, shooter.unitClass);
  const friendlyHitboxes = buildFriendlyHitboxesFromView(
    view,
    shooterPosOverride ? { id: shooter.id, x: sx, z: sz } : undefined,
  );
  const nominalSpeed = computeMuzzleSpeed(profile, aim.powerPct);

  const checkVelocity = (v0: Vec3, isNominal: boolean): boolean => {
    const impact = traceBallisticImpact(
      origin,
      v0,
      windAccel,
      view.terrain.heights,
      friendlyHitboxes,
      shooter.id,
    );

    // Nominal trajectory must land in-bounds and reasonably near intended corridor (no immediate ridge clip)
    if (isNominal) {
      if (impact.outOfBounds) return false;
      const distFromShooter = Math.hypot(impact.position.x - sx, impact.position.z - sz);
      if (distFromShooter < profile.splashRadiusMeters + 3.0) return false;
      const intendedDist = Math.hypot(target2d.x - sx, target2d.z - sz);
      const impactToTarget = Math.hypot(
        impact.position.x - target2d.x,
        impact.position.z - target2d.z,
      );
      // Reject shots that clip an intervening ridge short of the target zone
      if (intendedDist > 45 && impactToTarget > Math.max(45, intendedDist * 0.45)) {
        return false;
      }
    }

    if (impact.outOfBounds) return true;

    // Never direct-hit a friendly Unit
    if (impact.directHitUnitId !== null) {
      return false;
    }

    // Never Splash any living friendly Unit (extra safety buffer for MLRS dispersion)
    const safetyBuffer = profile.salvoCount > 1 ? 3.5 : 1.5;
    const minSafeDist = profile.splashRadiusMeters + safetyBuffer;
    for (const friendly of friendlyHitboxes) {
      const dist3d = Math.hypot(
        impact.position.x - friendly.x,
        impact.position.y - friendly.baseY,
        impact.position.z - friendly.z,
      );
      if (dist3d <= minSafeDist) {
        return false;
      }
    }

    return true;
  };

  // 1. Always verify nominal shot first
  if (!checkVelocity(computeInitialVelocity(aim, nominalSpeed), true)) {
    return false;
  }

  // 2. For dispersed multi-rocket Salvos (MLRS), verify all 8 extreme corners + axis extremes
  const { azimuthDeg: azB, elevationDeg: elB, speedPct: spdB } = profile.dispersion;
  if (profile.salvoCount > 1 && (azB > 0 || elB > 0 || spdB > 0)) {
    const corners: ReadonlyArray<readonly [number, number, number]> = [
      [-1, -1, -1],
      [-1, -1, 1],
      [-1, 1, -1],
      [-1, 1, 1],
      [1, -1, -1],
      [1, -1, 1],
      [1, 1, -1],
      [1, 1, 1],
      [0, -1, -1],
      [0, 1, 1],
    ];
    for (const [sAz, sEl, sSpd] of corners) {
      const vCorner = computeInitialVelocity(
        {
          azimuthDeg: normalizeAzimuthDeg(aim.azimuthDeg + sAz * azB),
          elevationDeg: aim.elevationDeg + sEl * elB,
          powerPct: aim.powerPct,
        },
        nominalSpeed * (1 + (sSpd * spdB) / 100),
      );
      if (!checkVelocity(vCorner, false)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Cross-turn Activation deduction (`Standard` / `Veteran`):
 * When the AI holds a recent Impact Contact (`ageTurns <= 1`) AND the player's intervening turn
 * produced a Fresh (`ageTurns === 0`) Origin Zone strictly far from that Impact Contact,
 * single-Unit Activation implies the player activated another Unit—so the damaged Unit
 * at the Impact Contact could NOT have scooted!
 */
export function isImpactContactDeducedStationary(
  contact: ImpactContactIntel,
  freshOriginZones: readonly OriginZoneIntel[],
): boolean {
  if (contact.ageTurns > 1 || freshOriginZones.length === 0) return false;
  for (const oz of freshOriginZones) {
    const dist = Math.hypot(contact.position.x - oz.center.x, contact.position.z - oz.center.z);
    if (dist > oz.radiusMeters + 16) {
      return true;
    }
  }
  return false;
}

/**
 * Implements the #20 Section 6 intel priority ladder strictly from `aiView.intel`:
 * (1) High-confidence recent Impact Contacts (boosted by cross-turn Activation deduction on Standard/Veteran)
 * (2) Fresh Lock L2-3 and tight Fresh MLRS Origin Zones
 * (3) Fresh wide Howitzer Origin Zones
 * (4) Aging intel (Contacts + Origin Zones)
 * (5) Turn 1 Deployment Zone and Stale Origin Zones (expanded by the source Unit's Movement Budget, +18m Howitzer / +28m MLRS, when only Stale exists)
 */
function buildPrioritizedTargetRegions(
  view: FactionView,
  difficulty: DifficultyPreset,
): TargetRegion[] {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const regions: TargetRegion[] = [];
  const freshOriginZones = view.intel.originZones.filter((z) => z.freshness === 'fresh');
  const hasFreshOrAgingIntel =
    view.intel.impactContacts.some((c) => c.freshness !== 'stale') ||
    view.intel.originZones.some((z) => z.freshness !== 'stale');

  // Impact Contacts (Tier 1 for recent <= 1 turn, Tier 4 for older Aging)
  for (const ic of view.intel.impactContacts) {
    const deduced =
      preset.crossTurnActivationDeduction &&
      isImpactContactDeducedStationary(ic, freshOriginZones);
    const bandScore = HIT_BAND_WEIGHT[ic.hitBand];
    const isRecent = ic.ageTurns <= 1;
    const baseScore = deduced
      ? 1000 + bandScore
      : isRecent
        ? 850 + bandScore - ic.ageTurns * 35
        : 460 + bandScore - ic.ageTurns * 20;
    const sampleRadius = ic.hitBand === 'direct' ? 2.5 : ic.hitBand === 'heavy' ? 5.5 : 9.5;
    regions.push({
      kind: 'impact_contact',
      center: { x: ic.position.x, z: ic.position.z },
      radiusMeters: sampleRadius,
      isPinpoint: deduced || ic.hitBand !== 'light',
      isTurn1BlindProbe: false,
      priorityScore: baseScore,
    });
  }

  // Origin Zones (Tier 2 tight/L2-3 Fresh, Tier 3 wide Fresh Howitzer, Tier 4 Aging, Tier 5 Stale)
  for (const oz of view.intel.originZones) {
    if (oz.freshness === 'fresh') {
      const isTier2 = oz.lockLevel >= 2 || oz.unitClass === 'mlrs';
      const baseScore = isTier2
        ? 720 + oz.lockLevel * 25 + (oz.unitClass === 'mlrs' ? 20 : 0) - oz.radiusMeters * 0.5
        : 600 - oz.radiusMeters * 0.5;
      regions.push({
        kind: 'origin_zone',
        center: { x: oz.center.x, z: oz.center.z },
        radiusMeters: oz.radiusMeters,
        isPinpoint: oz.radiusMeters <= 11,
        isTurn1BlindProbe: false,
        priorityScore: baseScore,
        originZone: oz,
      });
    } else if (oz.freshness === 'aging') {
      const baseScore =
        420 +
        oz.lockLevel * 12 +
        (oz.unitClass === 'mlrs' ? 10 : 0) -
        oz.ageTurns * 25 -
        oz.radiusMeters * 0.4;
      regions.push({
        kind: 'origin_zone',
        center: { x: oz.center.x, z: oz.center.z },
        radiusMeters: oz.radiusMeters,
        isPinpoint: false,
        isTurn1BlindProbe: false,
        priorityScore: baseScore,
        originZone: oz,
      });
    } else {
      // Stale (3+ turns): expand search disk by up to one Movement Budget (+18m Howitzer / +28m MLRS) when only Stale intel exists
      const scootExpansion = !hasFreshOrAgingIntel
        ? UNIT_PROFILES[oz.unitClass].movementBudgetMeters
        : 0;
      regions.push({
        kind: 'origin_zone',
        center: { x: oz.center.x, z: oz.center.z },
        radiusMeters: oz.radiusMeters + scootExpansion,
        isPinpoint: false,
        isTurn1BlindProbe: false,
        priorityScore: 180 - oz.ageTurns * 5 - oz.radiusMeters * 0.2,
      });
    }
  }

  // Turn 1 Deployment Zone (Tier 5)
  if (view.intel.deploymentZone !== null) {
    const dz = view.intel.deploymentZone;
    regions.push({
      kind: 'deployment_zone',
      center: { x: dz.center.x, z: dz.center.z },
      radiusMeters: dz.radiusMeters * 0.82,
      isPinpoint: false,
      isTurn1BlindProbe: view.turnNumber === 1,
      priorityScore: 220,
    });
  }

  regions.sort((a, b) => b.priorityScore - a.priorityScore);
  return regions;
}

/**
 * Samples a plausible target point inside `region` avoiding remembered empty probes,
 * steep >32° slopes, cratered cells, and Destroyed wrecks (scaled by difficulty preset).
 */
function sampleTargetPointInRegion(
  view: FactionView,
  difficulty: DifficultyPreset,
  region: TargetRegion,
  memory: AiEpistemicMemory,
  prng: Prng,
): Vec2 {
  if (region.predictedTarget) return region.predictedTarget;

  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const probes =
    preset.maxRememberedEmptyProbes === null
      ? memory.probedEmptySpots
      : memory.probedEmptySpots.slice(-preset.maxRememberedEmptyProbes);

  // Pinpoint direct/deduced contact: aim directly at the contact coordinate unless it was just probed empty
  if (region.kind === 'impact_contact' && region.isPinpoint && region.radiusMeters <= 6) {
    const cx = clampPlayable(region.center.x);
    const cz = clampPlayable(region.center.z);
    const recentlyProbed = probes.some((p) => Math.hypot(p.x - cx, p.z - cz) < 4.5);
    if (!recentlyProbed) {
      return { x: cx, z: cz };
    }
  }

  const candidateCount = preset.plausibleTerrainSampling ? 18 : 6;
  let bestPt: Vec2 = { x: clampPlayable(region.center.x), z: clampPlayable(region.center.z) };
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < candidateCount; i += 1) {
    const angle = prng.next() * Math.PI * 2;
    const radialScale = i === 0 && region.radiusMeters <= 15 ? 0.15 : Math.sqrt(prng.next());
    const r = radialScale * region.radiusMeters;
    const x = clampPlayable(region.center.x + Math.cos(angle) * r);
    const z = clampPlayable(region.center.z + Math.sin(angle) * r);

    let score = 0;

    // Penalize proximity to remembered probed empty spots (all presets, bounded by preset memory depth)
    for (const probe of probes) {
      const d = Math.hypot(x - probe.x, z - probe.z);
      if (d < 16) {
        score -= (16 - d) * 4.5;
      }
    }

    if (preset.plausibleTerrainSampling) {
      const slopeDeg = estimateSlopeDegAt(view.terrain.heights, x, z);
      if (slopeDeg > BATTLEFIELD_CONFIG.maxTraversableSlopeDeg) {
        score -= 120;
      } else if (slopeDeg > 24) {
        score -= 22;
      }

      if (isCrateredAt(view, x, z)) {
        score -= 35;
      }

      for (const wreck of view.destroyedWrecks) {
        if (Math.hypot(x - wreck.position.x, z - wreck.position.z) < 6) {
          score -= 60;
        }
      }

      // Gentle interior bias toward zone center (more probable unit location)
      score -= (r / Math.max(1, region.radiusMeters)) * 8;
    }

    if (score > bestScore) {
      bestScore = score;
      bestPt = { x, z };
    }
  }

  return bestPt;
}

/**
 * Role-matched Howitzer vs. MLRS Activation ordering (#20 Section 6):
 * - MLRS preferred for in-range area saturation of wider uncertain zones when mobile and off cooldown.
 * - Howitzer preferred for >235m range, pinpoint targets, Turn 1 low-signature probing, or when MLRS is reloading/Pinned.
 */
function orderShootersForTarget(
  view: FactionView,
  difficulty: DifficultyPreset,
  readyUnits: readonly FriendlyUnitView[],
  region: TargetRegion,
  target2d: Vec2,
): FriendlyUnitView[] {
  if (readyUnits.length <= 1) return [...readyUnits];
  const preset = AI_DIFFICULTY_PRESETS[difficulty];

  if (!preset.roleMatchedWeaponSelection) {
    // Recruit: simple alternating/available ordering
    return [...readyUnits].sort((a, b) => {
      const preferMlrs = view.turnNumber % 2 === 0;
      if (a.unitClass === b.unitClass) return 0;
      return preferMlrs
        ? a.unitClass === 'mlrs'
          ? -1
          : 1
        : a.unitClass === 'howitzer'
          ? -1
          : 1;
    });
  }

  const wantsSaturation = (unit: FriendlyUnitView): boolean =>
    Math.hypot(target2d.x - unit.position.x, target2d.z - unit.position.z) <= 235 &&
    !unit.isPinned &&
    !region.isPinpoint &&
    !region.isTurn1BlindProbe &&
    region.radiusMeters >= 12;

  // MLRS that suit the target, then every other class, then the remaining MLRS; roster order within each.
  const rank = (unit: FriendlyUnitView): number =>
    unit.unitClass !== 'mlrs' ? 1 : wantsSaturation(unit) ? 0 : 2;
  return [...readyUnits].sort((a, b) => rank(a) - rank(b));
}

/** Position guesses drawn per Origin Zone by scoot prediction, and how many of them are tried as aim points. */
const SCOOT_PREDICTION_SAMPLES = 160;
const SCOOT_PREDICTION_AIM_CANDIDATES = 32;
/** Too few surviving guesses (zone mostly off-map, steep or already probed) falls back to in-zone sampling. */
const SCOOT_PREDICTION_MIN_SAMPLES = 8;
/**
 * Assumed chance that the zone's Unit has NOT scooted since it fired. A lock level above 1 means it
 * fired again from inside its lock-reset ring, so it probably stays put. A level-1 zone after the
 * opening rounds means it cleared the ring before this shot, so it probably scoots again.
 */
const SCOOT_PREDICTION_STAY_CHANCE = { locked: 0.6, opening: 0.3, scooting: 0.05 } as const;
const SCOOT_PREDICTION_OPENING_ROUNDS = 2;
/** Share of a clean miss's Splash radius treated as proven empty (the rest allows for terrain height). */
const SCOOT_PREDICTION_PROBE_CLEAR_FRACTION = 0.9;
/** Extra reach credited to an MLRS Salvo for its dispersion when scoring an aim point. */
const SCOOT_PREDICTION_SALVO_REACH_METERS = 5;
/** A guess at the edge of the blast counts this much less than one at its centre (Splash falloff). */
const SCOOT_PREDICTION_EDGE_DISCOUNT = 0.5;
/** Ranking of predicted zones: above unpredicted zones, below recent Impact Contacts. */
const SCOOT_PREDICTION_BASE_SCORE = 700;
const SCOOT_PREDICTION_COVERAGE_SCORE = 250;
const SCOOT_PREDICTION_HOWITZER_FOCUS_SCORE = 100;

/**
 * Scoot prediction (issue #75, `AiDifficultyConfig.scootPrediction`): estimates where the Unit behind
 * an Origin Zone is now and picks the aim point that covers most of that estimate.
 *
 * Fair by construction (ADR-0001, ADR-0002). Inputs are one current Origin Zone from
 * `FactionView(side)`, the rules every player knows (the firing point lies inside the zone; a Unit
 * that scoots to reset its lock ends between its lock-reset ring and its Movement Budget away), the
 * visible terrain and wrecks, and the AI's own clean misses since the zone appeared. It never reads a
 * hidden position and never combines the zone with a superseded one.
 *
 * `coverage` is the share of the estimate inside the blast, weighted for Splash falloff (0..1).
 */
function predictScootedTarget(
  view: FactionView,
  difficulty: DifficultyPreset,
  zone: OriginZoneIntel,
  memory: AiEpistemicMemory,
  prng: Prng,
  blastRadiusMeters: number,
): { readonly target: Vec2; readonly coverage: number } | null {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const profile = UNIT_PROFILES[zone.unitClass];
  const stayChance =
    zone.lockLevel > 1
      ? SCOOT_PREDICTION_STAY_CHANCE.locked
      : zone.createdOnTurn <= SCOOT_PREDICTION_OPENING_ROUNDS
        ? SCOOT_PREDICTION_STAY_CHANCE.opening
        : SCOOT_PREDICTION_STAY_CHANCE.scooting;
  const maxScoot = profile.movementBudgetMeters;
  const farBias = Math.max(0, Math.min(1, preset.scootPredictionFarBias));
  const minScoot =
    profile.scootClearanceDistanceMeters +
    (maxScoot - profile.scootClearanceDistanceMeters) * farBias;
  // A miss only says the Unit was not there at the time, so it counts while the Unit cannot have
  // fired since: the zone would have been superseded if it had.
  const probes = memory.probedEmptySpots.filter(
    (p) =>
      p.turnNumber !== undefined &&
      p.clearRadiusMeters !== undefined &&
      p.turnNumber >= zone.createdOnTurn,
  );

  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < SCOOT_PREDICTION_SAMPLES; i += 1) {
    // Always draw the same five numbers so the PRNG stream does not depend on which guesses survive.
    const fireAngle = prng.next() * Math.PI * 2;
    const fireDist = Math.sqrt(prng.next()) * zone.radiusMeters;
    const stays = prng.next() < stayChance;
    const scootAngle = prng.next() * Math.PI * 2;
    const scootDist = minScoot + prng.next() * (maxScoot - minScoot);

    let x = zone.center.x + Math.cos(fireAngle) * fireDist;
    let z = zone.center.z + Math.sin(fireAngle) * fireDist;
    if (!stays) {
      x += Math.cos(scootAngle) * scootDist;
      z += Math.sin(scootAngle) * scootDist;
    }

    if (x < PLAYABLE_MIN || x > PLAYABLE_MAX || z < PLAYABLE_MIN || z > PLAYABLE_MAX) continue;
    if (
      estimateSlopeDegAt(view.terrain.heights, x, z) > BATTLEFIELD_CONFIG.maxTraversableSlopeDeg
    ) {
      continue;
    }
    if (
      probes.some(
        (p) =>
          Math.hypot(x - p.x, z - p.z) <
          (p.clearRadiusMeters ?? 0) * SCOOT_PREDICTION_PROBE_CLEAR_FRACTION,
      )
    ) {
      continue;
    }
    if (
      view.destroyedWrecks.some(
        (w) =>
          Math.hypot(x - w.position.x, z - w.position.z) <
          2 * BATTLEFIELD_CONFIG.unitCollisionRadiusMeters,
      )
    ) {
      continue;
    }
    xs.push(x);
    zs.push(z);
  }
  if (xs.length < SCOOT_PREDICTION_MIN_SAMPLES) return null;

  let bestScore = -1;
  let target: Vec2 = { x: clampPlayable(xs[0]!), z: clampPlayable(zs[0]!) };
  const candidates = Math.min(xs.length, SCOOT_PREDICTION_AIM_CANDIDATES);
  for (let c = 0; c < candidates; c += 1) {
    const cx = clampPlayable(xs[c]!);
    const cz = clampPlayable(zs[c]!);
    let score = 0;
    for (let i = 0; i < xs.length; i += 1) {
      const d = Math.hypot(xs[i]! - cx, zs[i]! - cz);
      if (d < blastRadiusMeters) {
        score += 1 - SCOOT_PREDICTION_EDGE_DISCOUNT * (d / blastRadiusMeters);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      target = { x: cx, z: cz };
    }
  }
  return { target, coverage: bestScore / xs.length };
}

/**
 * Applies scoot prediction to the Fresh and Aging Origin Zone regions: each gets a predicted aim
 * point and is re-ranked by its coverage, so an Aging zone whose Unit has had no reason to move can
 * outrank a Fresh one. Impact Contacts, Stale zones and the Deployment Zone keep their ladder scores.
 */
function applyScootPrediction(
  view: FactionView,
  difficulty: DifficultyPreset,
  regions: readonly TargetRegion[],
  readyUnits: readonly FriendlyUnitView[],
  memory: AiEpistemicMemory,
  prng: Prng,
): TargetRegion[] {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const out = regions.map((region): TargetRegion => {
    const zone = region.originZone;
    if (!zone || zone.freshness === 'stale') return region;

    const likelyShooter = orderShootersForTarget(
      view,
      difficulty,
      readyUnits,
      region,
      region.center,
    )[0];
    if (!likelyShooter) return region;
    const shooterProfile = UNIT_PROFILES[likelyShooter.unitClass];
    const blastRadiusMeters =
      shooterProfile.splashRadiusMeters +
      (shooterProfile.salvoCount > 1 ? SCOOT_PREDICTION_SALVO_REACH_METERS : 0);

    const predicted = predictScootedTarget(view, difficulty, zone, memory, prng, blastRadiusMeters);
    if (!predicted) return region;
    return {
      ...region,
      predictedTarget: predicted.target,
      priorityScore:
        SCOOT_PREDICTION_BASE_SCORE +
        SCOOT_PREDICTION_COVERAGE_SCORE * predicted.coverage +
        (preset.howitzerFocus && zone.unitClass === 'howitzer'
          ? SCOOT_PREDICTION_HOWITZER_FOCUS_SCORE
          : 0),
    };
  });
  out.sort((a, b) => b.priorityScore - a.priorityScore);
  return out;
}

/**
 * Finds a strictly safe wind-compensated firing solution with preset-scaled ground error.
 * Tests Standard elevation (45°) first, then steps up to High arcs (56°–74°) for ridge clearance.
 */
function findSafeAimForShooter(
  view: FactionView,
  difficulty: DifficultyPreset,
  shooter: FriendlyUnitView,
  target2d: Vec2,
  prng: Prng,
  shooterPosOverride?: Vec2,
): AimSolution | null {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];

  const targetWorld: Vec3 = {
    x: target2d.x,
    y: sampleHeight(view.terrain.heights, target2d.x, target2d.z),
    z: target2d.z,
  };

  for (const elDeg of AIM_ELEVATIONS_DEG) {
    const nominal = solveWindCompensatedAim(
      view,
      shooter,
      targetWorld,
      elDeg,
      preset.windCompensationFactor,
      shooterPosOverride,
    );
    if (!nominal) continue;
    if (!isAiAimStrictlySafe(view, shooter, nominal, target2d, shooterPosOverride)) continue;

    // Apply preset-scaled effective ground spread and re-verify hard safety guardrails
    if (preset.aimGroundSpreadMeters > 0) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const errAngle = prng.next() * Math.PI * 2;
        const errR = Math.sqrt(prng.next()) * preset.aimGroundSpreadMeters;
        const noisyX = clampPlayable(target2d.x + Math.cos(errAngle) * errR);
        const noisyZ = clampPlayable(target2d.z + Math.sin(errAngle) * errR);
        const noisyWorld: Vec3 = {
          x: noisyX,
          y: sampleHeight(view.terrain.heights, noisyX, noisyZ),
          z: noisyZ,
        };
        const noisyAim = solveWindCompensatedAim(
          view,
          shooter,
          noisyWorld,
          elDeg,
          preset.windCompensationFactor,
          shooterPosOverride,
        );
        if (
          noisyAim &&
          isAiAimStrictlySafe(view, shooter, noisyAim, { x: noisyX, z: noisyZ }, shooterPosOverride)
        ) {
          return noisyAim;
        }
      }
    }

    // Fallback to already-verified safe nominal solution if all perturbed retries touched a guardrail
    return nominal;
  }

  return null;
}

function livingSiblings(view: FactionView, unitId: UnitId): FriendlyUnitView[] {
  return view.friendlyUnits.filter((u) => u.id !== unitId && !u.destroyed);
}

/** Ground distance to the nearest of `units`; `Infinity` when there are none. */
function nearestUnitDistance(units: readonly FriendlyUnitView[], x: number, z: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const unit of units) {
    nearest = Math.min(nearest, Math.hypot(x - unit.position.x, z - unit.position.z));
  }
  return nearest;
}

/**
 * Searches reachable Scoot cells for a pre-fire Scoot position that unlocks a safe, unobstructed
 * firing arc when the shooter is blocked or out-of-range from its starting tile.
 */
function findPreFireScootAndAim(
  view: FactionView,
  difficulty: DifficultyPreset,
  shooter: FriendlyUnitView,
  target2d: Vec2,
  prng: Prng,
): { readonly destination: Vec2; readonly aim: AimSolution } | null {
  if (shooter.isPinned || shooter.remainingBudgetMeters < 4) return null;

  const field = computeScootFieldImpl(view, shooter.id);
  if (field.isPinned) return null;

  const siblings = livingSiblings(view, shooter.id);
  const maxCost = shooter.remainingBudgetMeters;
  const candidates: Array<{ x: number; z: number; score: number }> = [];

  for (let iz = 4; iz < GRID_CELLS - 4; iz += 2) {
    const row = iz * GRID_CELLS;
    const z = -HALF_WORLD + (iz + 0.5) * CELL_SIZE;
    for (let ix = 4; ix < GRID_CELLS - 4; ix += 2) {
      const cost = field.costGrid[row + ix] ?? Number.POSITIVE_INFINITY;
      if (cost <= 3 || cost > maxCost) continue;
      const x = -HALF_WORLD + (ix + 0.5) * CELL_SIZE;

      const distToTarget = Math.hypot(target2d.x - x, target2d.z - z);
      const currDistToTarget = Math.hypot(
        target2d.x - shooter.position.x,
        target2d.z - shooter.position.z,
      );
      let score = (currDistToTarget - distToTarget) * 1.2 - cost * 0.4;
      if (field.roughMask[row + ix] === 1) score -= 18;
      if (nearestUnitDistance(siblings, x, z) < 22) score -= 45;
      // Prefer slightly higher ground for ridge clearance
      score += sampleHeight(view.terrain.heights, x, z) * 0.6;
      candidates.push({ x, z, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const maxChecks = Math.min(12, candidates.length);

  for (let i = 0; i < maxChecks; i += 1) {
    const cand = candidates[i]!;
    const sample = sampleScootPathImpl(field, cand);
    if (!sample.valid) continue;
    const aim = findSafeAimForShooter(view, difficulty, shooter, target2d, prng, cand);
    if (aim) {
      return { destination: { x: cand.x, z: cand.z }, aim };
    }
  }

  return null;
}

/**
 * Selects a disciplined Scoot destination strictly from `aiView` and own firing/scoot history (ADR-0002).
 *
 * Used for:
 * - Post-fire Scoot to clear spatial `>= 50%` Counter-Battery Lock (`9 m` Howitzer / `14 m` MLRS)
 * - Solo-MLRS Reload Cooldown repositioning
 * - Held-fire defensive repositioning when exposed
 */
export function chooseAiScootDestination(
  view: FactionView,
  difficulty: DifficultyPreset,
  unit: FriendlyUnitView,
  memory: AiEpistemicMemory,
  prng: Prng,
  reason: 'post_fire' | 'reposition',
): Vec2 | null {
  if (unit.destroyed || unit.isPinned || unit.remainingBudgetMeters < 2) {
    return null;
  }

  const preset = AI_DIFFICULTY_PRESETS[difficulty];

  // Decide whether this preset elects to post-fire Scoot
  if (reason === 'post_fire') {
    const damaged = unit.hp < unit.maxHp;
    if (unit.unitClass === 'mlrs') {
      if (!damaged && prng.next() >= preset.mlrsPostFireScootProbability) {
        return null;
      }
    } else {
      const forcedByLock = unit.counterBatteryLockLevel >= preset.howitzerMinLockLevelToForceScoot;
      if (!damaged && !forcedByLock && prng.next() >= preset.howitzerPostFireScootOnExposedProbability) {
        return null;
      }
    }
  }

  const field = computeScootFieldImpl(view, unit.id);
  if (field.isPinned) return null;

  const siblings = livingSiblings(view, unit.id);
  const prevDir = memory.lastScootDirByUnit[unit.id] ?? null;
  const anchor = unit.lastFiredPosition ?? { x: unit.position.x, z: unit.position.z };
  const clearanceDist = unit.scootClearanceRadiusMeters;
  const maxCost = unit.remainingBudgetMeters;

  // Build quick set of steep-adjacent cells so AI avoids parking right inside a future Pin trap
  const steepCells = new Set<number>();
  for (const edge of field.steepEdges) {
    const mx = 0.5 * (edge.a.x + edge.b.x);
    const mz = 0.5 * (edge.a.z + edge.b.z);
    const ix = Math.max(0, Math.min(GRID_CELLS - 1, Math.floor((mx + HALF_WORLD) / CELL_SIZE)));
    const iz = Math.max(0, Math.min(GRID_CELLS - 1, Math.floor((mz + HALF_WORLD) / CELL_SIZE)));
    steepCells.add(iz * GRID_CELLS + ix);
  }

  let bestDest: Vec2 | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let iz = 4; iz < GRID_CELLS - 4; iz += 2) {
    const row = iz * GRID_CELLS;
    const z = -HALF_WORLD + (iz + 0.5) * CELL_SIZE;
    for (let ix = 4; ix < GRID_CELLS - 4; ix += 2) {
      const idx = row + ix;
      const cost = field.costGrid[idx] ?? Number.POSITIVE_INFINITY;
      if (cost < 3 || cost > maxCost) continue;

      const x = -HALF_WORLD + (ix + 0.5) * CELL_SIZE;
      const distFromAnchor = Math.hypot(x - anchor.x, z - anchor.z);
      const distFromCurr = Math.hypot(x - unit.position.x, z - unit.position.z);

      let score = 0;

      // Primary objective: clear spatial >= 50% Lock Reset ring (9m Howitzer / 14m MLRS)
      if (distFromAnchor >= clearanceDist) {
        score += 110 + Math.min(18, (distFromAnchor - clearanceDist) * 1.1);
      } else {
        score += (distFromAnchor / Math.max(1, clearanceDist)) * 55;
      }

      // Avoid stopping inside Craters (1.75x rough ground) or beside steep >32° cliffs
      if (field.roughMask[idx] === 1) {
        score -= 24;
      }
      if (steepCells.has(idx)) {
        score -= 35;
      }

      // Keep away from playable edges where escape directions shrink
      const edgeMargin = Math.min(
        x - PLAYABLE_MIN,
        PLAYABLE_MAX - x,
        z - PLAYABLE_MIN,
        PLAYABLE_MAX - z,
      );
      if (edgeMargin < 14) {
        score -= (14 - edgeMargin) * 2.5;
      }

      // Standard / Veteran: maximize inter-Unit separation to avoid double-Splash
      if (preset.maximizeInterUnitSeparation && siblings.length > 0) {
        const sibDist = nearestUnitDistance(siblings, x, z);
        if (sibDist < 26) {
          score -= (26 - sibDist) * 3.5;
        } else {
          score += Math.min(28, (sibDist - 26) * 0.7);
        }
      }

      // Veteran: avoid predictable straight-line Scoot tracks
      if (preset.avoidPredictableTracks && prevDir && distFromCurr > 2) {
        const dirX = (x - unit.position.x) / distFromCurr;
        const dirZ = (z - unit.position.z) / distFromCurr;
        const dot = dirX * prevDir.x + dirZ * prevDir.z;
        // Penalize continuing straight (+1) or reversing identically (-1); reward perpendicular turns (dot ~ 0)
        score -= Math.abs(dot) * 26;
      }

      // Small deterministic PRNG jitter so paths vary unpredictably across turns
      score += prng.next() * 4;

      if (score > bestScore) {
        bestScore = score;
        bestDest = { x, z };
      }
    }
  }

  if (!bestDest) return null;

  // Verify the chosen cell has a valid authoritative path inside remaining budget
  const sample = sampleScootPathImpl(field, bestDest);
  return sample.valid ? bestDest : null;
}

/**
 * Full Fair AI Commander turn planner consuming EXCLUSIVELY `FactionView(side)`,
 * explicit `difficulty`, serializable `AiEpistemicMemory`, and its own `sfc32` PRNG
 * (`ADR-0001`, `ADR-0002`, `ADR-0005`).
 */
export function planAiTurnFromView(
  aiView: FactionView,
  difficulty: DifficultyPreset,
  memory: AiEpistemicMemory,
  prng: Prng,
): AiTurnPlan {
  const livingUnits = aiView.friendlyUnits.filter((u) => !u.destroyed);
  if (livingUnits.length === 0) {
    return { kind: 'hold_fire', unitId: null, preFireMoveDestination: null, aim: null };
  }

  const readyUnits = livingUnits.filter(
    (u) => !u.fireActionSpent && u.reloadCooldownTurns === 0,
  );

  // If no Unit can legally fire (e.g., solo MLRS on passive Reload Cooldown), perform Scoot-Only repositioning
  if (readyUnits.length === 0) {
    const mobileUnit = livingUnits.find((u) => !u.isPinned && u.remainingBudgetMeters >= 2) ?? null;
    if (mobileUnit) {
      const dest = chooseAiScootDestination(aiView, difficulty, mobileUnit, memory, prng, 'reposition');
      if (dest) {
        return {
          kind: 'hold_fire',
          unitId: mobileUnit.id,
          preFireMoveDestination: dest,
          aim: null,
        };
      }
    }
    return { kind: 'hold_fire', unitId: null, preFireMoveDestination: null, aim: null };
  }

  let regions = buildPrioritizedTargetRegions(aiView, difficulty);
  if (regions.length === 0) {
    // Zero Battlefield Intel (e.g., flat-terrain fixture with no Deployment Zone or radar contact)
    return { kind: 'hold_fire', unitId: null, preFireMoveDestination: null, aim: null };
  }
  if (AI_DIFFICULTY_PRESETS[difficulty].scootPrediction) {
    regions = applyScootPrediction(aiView, difficulty, regions, readyUnits, memory, prng);
  }

  // Evaluate prioritized intel regions in order until a strictly safe legal shot is found
  for (const region of regions) {
    const target2d = sampleTargetPointInRegion(aiView, difficulty, region, memory, prng);
    const orderedShooters = orderShootersForTarget(aiView, difficulty, readyUnits, region, target2d);

    // First pass: check direct firing from current position
    for (const shooter of orderedShooters) {
      const aim = findSafeAimForShooter(aiView, difficulty, shooter, target2d, prng);
      if (aim) {
        return {
          kind: 'fire',
          unitId: shooter.id,
          preFireMoveDestination: null,
          aim,
        };
      }
    }

    // Second pass: spend pre-fire Movement Budget to clear blocked arcs or get in range
    for (const shooter of orderedShooters) {
      const movedShot = findPreFireScootAndAim(aiView, difficulty, shooter, target2d, prng);
      if (movedShot) {
        return {
          kind: 'fire',
          unitId: shooter.id,
          preFireMoveDestination: movedShot.destination,
          aim: movedShot.aim,
        };
      }
    }
  }

  // No safe legal firing solution exists for any Unit -> Scoot Only reposition if mobile, else hold fire
  const fallbackMobile =
    readyUnits.find((u) => !u.isPinned && u.remainingBudgetMeters >= 2) ??
    livingUnits.find((u) => !u.isPinned && u.remainingBudgetMeters >= 2) ??
    null;
  if (fallbackMobile) {
    const dest = chooseAiScootDestination(
      aiView,
      difficulty,
      fallbackMobile,
      memory,
      prng,
      'reposition',
    );
    if (dest) {
      return {
        kind: 'hold_fire',
        unitId: fallbackMobile.id,
        preFireMoveDestination: dest,
        aim: null,
      };
    }
  }

  return { kind: 'hold_fire', unitId: null, preFireMoveDestination: null, aim: null };
}

/**
 * Records a clean-miss probed landing coordinate into serializable `AiEpistemicMemory`
 * strictly from AI's own observed `FactionView(side)` outcomes (never reading hidden opposing state).
 */
export function recordAiEmptyProbe(
  memory: AiEpistemicMemory,
  impactPoint: Vec2,
  maxRemembered: number | null,
  observation?: { readonly turnNumber: number; readonly clearRadiusMeters: number },
): void {
  memory.probedEmptySpots.push({ x: impactPoint.x, z: impactPoint.z, ...observation });
  if (maxRemembered !== null && memory.probedEmptySpots.length > maxRemembered) {
    const excess = memory.probedEmptySpots.length - maxRemembered;
    memory.probedEmptySpots.splice(0, excess);
  }
}

/**
 * Records the normalized displacement vector of an AI Unit's Scoot so Veteran AI avoids
 * repeating predictable straight-line tracks.
 */
export function recordAiScootDirection(
  memory: AiEpistemicMemory,
  unitId: UnitId,
  from: Vec2,
  to: Vec2,
): void {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dz);
  if (len > 1e-3) {
    memory.lastScootDirByUnit[unitId] = { x: dx / len, z: dz / len };
  }
}

/**
 * Balance-harness diagnostic (issue #74): explains why the AI would hold fire on this view.
 *
 * Pure and PRNG-free: it reads only the AI's own `FactionView` (ADR-0001) and probes the centre
 * of every prioritized target region instead of sampling, so it never perturbs a match. It is a
 * classifier for turns the planner already held on, not a predictor of whether it will hold.
 *
 * - `reloading`: no living Unit has a Fire Action available (Reload Cooldown or already spent).
 *   This is the deliberate Scoot-only turn.
 * - `no_intel`: a Unit could fire but the view holds no Impact Contact, Origin Zone or Deployment Zone.
 * - `out_of_reach`: intel exists, but no ready Unit has a ballistic solution to any region
 *   from where it stands.
 * - `guardrail`: solutions exist, but every one is rejected by the friendly-Splash / terrain-clip
 *   guardrails.
 */
export function diagnoseAiHoldFire(
  aiView: FactionView,
  difficulty: DifficultyPreset,
): AiHoldFireReason {
  const readyUnits = aiView.friendlyUnits.filter(
    (u) => !u.destroyed && !u.fireActionSpent && u.reloadCooldownTurns === 0,
  );
  if (readyUnits.length === 0) return 'reloading';

  const regions = buildPrioritizedTargetRegions(aiView, difficulty);
  if (regions.length === 0) return 'no_intel';

  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  for (const region of regions) {
    const x = clampPlayable(region.center.x);
    const z = clampPlayable(region.center.z);
    const targetWorld: Vec3 = { x, y: sampleHeight(aiView.terrain.heights, x, z), z };
    for (const shooter of readyUnits) {
      for (const elDeg of AIM_ELEVATIONS_DEG) {
        if (
          solveWindCompensatedAim(
            aiView,
            shooter,
            targetWorld,
            elDeg,
            preset.windCompensationFactor,
          )
        ) {
          return 'guardrail';
        }
      }
    }
  }
  return 'out_of_reach';
}

// ---------------------------------------------------------------------------
// External Fair AI Commander (ADR-0001, ADR-0005)
// ---------------------------------------------------------------------------

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function serializeAiMemory(memory: AiEpistemicMemory): JsonObject {
  const lastScootDirByUnit: Record<string, JsonObject> = {};
  for (const [unitId, dir] of Object.entries(memory.lastScootDirByUnit)) {
    lastScootDirByUnit[unitId] = { x: dir.x, z: dir.z };
  }
  return {
    probedEmptySpots: memory.probedEmptySpots.map((pt) => ({
      x: pt.x,
      z: pt.z,
      ...(pt.turnNumber !== undefined ? { turnNumber: pt.turnNumber } : {}),
      ...(pt.clearRadiusMeters !== undefined ? { clearRadiusMeters: pt.clearRadiusMeters } : {}),
    })),
    lastScootDirByUnit,
  };
}

function deserializeAiMemory(value: JsonValue | undefined): AiEpistemicMemory {
  if (!isJsonObject(value)) return createEmptyAiMemory();
  const probedEmptySpots: AiEmptyProbe[] = [];
  if (Array.isArray(value.probedEmptySpots)) {
    for (const item of value.probedEmptySpots) {
      if (!isJsonObject(item)) continue;
      const x = Number(item.x);
      const z = Number(item.z);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        const turnNumber = Number(item.turnNumber);
        const clearRadiusMeters = Number(item.clearRadiusMeters);
        probedEmptySpots.push({
          x,
          z,
          ...(item.turnNumber !== undefined && Number.isFinite(turnNumber) ? { turnNumber } : {}),
          ...(item.clearRadiusMeters !== undefined && Number.isFinite(clearRadiusMeters)
            ? { clearRadiusMeters }
            : {}),
        });
      }
    }
  }
  const lastScootDirByUnit: Record<UnitId, Vec2> = {};
  if (isJsonObject(value.lastScootDirByUnit)) {
    for (const [unitId, dirVal] of Object.entries(value.lastScootDirByUnit)) {
      if (!isJsonObject(dirVal)) continue;
      const x = Number(dirVal.x);
      const z = Number(dirVal.z);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        lastScootDirByUnit[unitId] = { x, z };
      }
    }
  }
  return { probedEmptySpots, lastScootDirByUnit };
}

function buildAiCommander(
  side: FactionSide,
  difficulty: DifficultyPreset,
  seed: number,
  prng: Prng,
  memory: AiEpistemicMemory,
): AiCommander {
  return {
    side,
    difficulty,

    playTurn(engine: MatchEngine): AiTurnSummary {
      if (engine.isMatchOver() !== null) {
        return { acted: false, fired: false, scooted: false };
      }
      const initialView = engine.getFactionView(side);
      if (initialView.activeSide !== side || initialView.matchOutcome !== null) {
        return { acted: false, fired: false, scooted: false };
      }

      const preset = AI_DIFFICULTY_PRESETS[difficulty];
      const plan = planAiTurnFromView(initialView, difficulty, memory, prng);
      let fired = false;
      let scooted = false;

      // 1. Optional pre-fire Scoot or Scoot-Only repositioning
      if (plan.unitId !== null && plan.preFireMoveDestination !== null) {
        const beforeUnit = initialView.friendlyUnits.find(
          (u) => u.id === plan.unitId && !u.destroyed,
        );
        if (beforeUnit) {
          const fromPos: Vec2 = { x: beforeUnit.position.x, z: beforeUnit.position.z };
          const moveRes = engine.dispatch(side, {
            type: 'move',
            unitId: plan.unitId,
            destination: plan.preFireMoveDestination,
          });
          if (moveRes.ok) {
            scooted = true;
            const afterUnit = moveRes.view.friendlyUnits.find((u) => u.id === plan.unitId);
            if (afterUnit) {
              recordAiScootDirection(memory, plan.unitId, fromPos, {
                x: afterUnit.position.x,
                z: afterUnit.position.z,
              });
            }
          }
        }
      }

      // 2. Optional Fire Action + epistemic memory update + post-fire Scoot
      if (
        plan.kind === 'fire' &&
        plan.unitId !== null &&
        plan.aim !== null &&
        engine.isMatchOver() === null
      ) {
        const preFireView = engine.getFactionView(side);
        const shooterUnit = preFireView.friendlyUnits.find(
          (u) =>
            u.id === plan.unitId &&
            !u.destroyed &&
            u.reloadCooldownTurns === 0 &&
            !u.fireActionSpent,
        );
        if (shooterUnit) {
          const preContactIds = new Set(preFireView.intel.impactContacts.map((c) => c.id));
          const preWreckIds = new Set(preFireView.destroyedWrecks.map((w) => w.id));

          const fireRes = engine.dispatch(side, {
            type: 'fire',
            unitId: shooterUnit.id,
            aim: plan.aim,
          });

          if (fireRes.ok) {
            fired = true;
            const postFireView = fireRes.view;
            const confirmedHit =
              postFireView.intel.impactContacts.some((c) => !preContactIds.has(c.id)) ||
              postFireView.destroyedWrecks.some((w) => !preWreckIds.has(w.id));

            if (!confirmedHit) {
              // Compute centroid of non-OOB landing points strictly from own `fire` DispatchResult.timeline
              let sumX = 0;
              let sumZ = 0;
              let count = 0;
              for (const evt of fireRes.timeline.events) {
                if (evt.type === 'projectile_impacted' && !evt.outOfBounds) {
                  sumX += evt.position.x;
                  sumZ += evt.position.z;
                  count += 1;
                }
              }
              if (count > 0) {
                recordAiEmptyProbe(
                  memory,
                  { x: sumX / count, z: sumZ / count },
                  preset.maxRememberedEmptyProbes,
                  {
                    turnNumber: preFireView.turnNumber,
                    clearRadiusMeters: UNIT_PROFILES[shooterUnit.unitClass].splashRadiusMeters,
                  },
                );
              }
            }

            // Disciplined own-history post-fire Scoot (ADR-0001 / ADR-0002)
            if (postFireView.matchOutcome === null && engine.isMatchOver() === null) {
              const postFireUnit = postFireView.friendlyUnits.find(
                (u) => u.id === shooterUnit.id && !u.destroyed && !u.isPinned,
              );
              if (postFireUnit) {
                const postDest = chooseAiScootDestination(
                  postFireView,
                  difficulty,
                  postFireUnit,
                  memory,
                  prng,
                  'post_fire',
                );
                if (postDest) {
                  const fromPos: Vec2 = {
                    x: postFireUnit.position.x,
                    z: postFireUnit.position.z,
                  };
                  const scootRes = engine.dispatch(side, {
                    type: 'move',
                    unitId: postFireUnit.id,
                    destination: postDest,
                  });
                  if (scootRes.ok) {
                    scooted = true;
                    const movedUnit = scootRes.view.friendlyUnits.find(
                      (u) => u.id === postFireUnit.id,
                    );
                    if (movedUnit) {
                      recordAiScootDirection(memory, postFireUnit.id, fromPos, {
                        x: movedUnit.position.x,
                        z: movedUnit.position.z,
                      });
                    }
                  }
                }
              }
            }
          }
        }
      }

      // 3. Conclude turn if match is still live
      if (engine.isMatchOver() === null) {
        engine.dispatch(side, { type: 'end_turn' });
      }

      return { acted: true, fired, scooted };
    },

    exportSnapshot(): AiCommanderSnapshot {
      return {
        version: 1,
        side,
        difficulty,
        seed,
        prngState: prng.getState(),
        memory: serializeAiMemory(memory),
      };
    },
  };
}

export function createAiCommanderImpl(config: AiCommanderConfig): AiCommander {
  const difficulty = config.difficulty ?? DEFAULT_DIFFICULTY_PRESET;
  const seed = normalizeSeed(config.seed);
  // Side-salted deterministic `sfc32` stream so opposing AI commanders never share rolls (ADR-0005).
  const saltedSeed = normalizeSeed(`ai-commander:${config.side}:${seed}`);
  const prng = createPrng(saltedSeed);
  return buildAiCommander(config.side, difficulty, seed, prng, createEmptyAiMemory());
}

export function restoreAiCommanderImpl(snapshot: AiCommanderSnapshot): AiCommander {
  if (snapshot.version !== 1) {
    throw new Error(
      `Unsupported AiCommanderSnapshot version: ${String((snapshot as { version?: unknown }).version)}. Expected 1.`,
    );
  }
  const side: FactionSide = snapshot.side === 'south' ? 'south' : 'north';
  const difficulty: DifficultyPreset =
    snapshot.difficulty === 'recruit'
      ? 'recruit'
      : snapshot.difficulty === 'veteran'
        ? 'veteran'
        : 'standard';
  const prng = restorePrng(snapshot.prngState);
  const memory = deserializeAiMemory(snapshot.memory);
  return buildAiCommander(side, difficulty, snapshot.seed, prng, memory);
}
