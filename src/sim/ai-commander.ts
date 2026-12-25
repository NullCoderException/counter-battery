import {
  AI_DIFFICULTY_PRESETS,
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  CHAFF_CONFIG,
  COUNTER_BATTERY_CONFIG,
  DEFAULT_DIFFICULTY_PRESET,
  UNIT_PROFILES,
  fireActionPipCost,
  hasRadar,
  isArmed,
  type AiCommander,
  type AiCommanderConfig,
  type AiCommanderSnapshot,
  type AiHoldFireReason,
  type AiTurnSummary,
  type AimSolution,
  type ChaffCloudView,
  type CounterBatteryLockLevel,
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
import { chaffMultiplierAt, isInsideChaff } from './chaff';
import type { UnitHitboxCylinder } from './combat';
import { computeOriginZoneRadiusMeters, overclockMultiplierAt } from './origin-zone-radius';
import { createPrng, normalizeSeed, restorePrng, type Prng } from './prng';
import { computeRidgeMultiplier, seesOpposingOverclock } from './radar-masking';
import { computeScootFieldImpl, sampleScootPathImpl } from './scoot';
import {
  CELL_SIZE,
  GRID_CELLS,
  GRID_VERTICES,
  HALF_WORLD,
  computePlayableMeanElevation,
  sampleHeight,
} from './terrain';
import { computeUnitWindAccel } from './wind';

/**
 * Serializable, strictly ADR-0001-compliant AI epistemic memory.
 *
 * INVARIANTS:
 * - NEVER stores hidden opposing Unit coordinates, HP, rack state, or Command Pips.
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

/** A safe firing solution for one Unit, and how much the AI trusts the intel behind it. */
export interface AiShot {
  readonly unitId: UnitId;
  readonly aim: AimSolution;
  /** Worth of the shot, about 0.2 (a blind probe) to 1.5 (a Unit known to sit still). */
  readonly worth: number;
  /** Set when the Unit has to Scoot here first to get a clear arc (the move costs a Command Pip). */
  readonly preFireMoveDestination: Vec2 | null;
}

/**
 * One step of a turn plan. A `scoot` names only the Unit: its destination is chosen when the
 * step runs, from the view after any Fire Action before it.
 */
export type AiPlanStep =
  | { readonly type: 'fire'; readonly shot: AiShot }
  | { readonly type: 'chaff'; readonly unitId: UnitId; readonly aim: AimSolution }
  | { readonly type: 'reload'; readonly unitId: UnitId }
  | { readonly type: 'overclock'; readonly unitId: UnitId }
  | { readonly type: 'scoot'; readonly unitId: UnitId };

/** What the AI means to do with its Command Pips this turn, in order. Empty means hold. */
export interface AiTurnPlan {
  readonly steps: readonly AiPlanStep[];
}

interface TargetRegion {
  readonly kind: 'impact_contact' | 'origin_zone' | 'deployment_zone';
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly isPinpoint: boolean;
  readonly isTurn1BlindProbe: boolean;
  readonly priorityScore: number;
  /** Ladder score to judge a shot's worth by, when `priorityScore` carries a bonus that says nothing about confidence. */
  readonly worthScore?: number;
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

    // Never Splash any living friendly Unit (extra safety buffer for dispersion)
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

  // 2. For Fire Actions with dispersion, verify all 8 extreme corners + axis extremes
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
 * Command Pip deduction (`Standard` / `Veteran`, issue #111, ADR-0006).
 *
 * Every Fire Action and every Overclock plots a Fresh (`ageTurns === 0`) Origin Zone tagged with the
 * class of its Unit, and what each costs is public. A Unit starts its turn with no Movement Budget.
 * So when the Fresh Origin Zones of the opponent's last turn add up to its whole Command Pool, no
 * Pip was left for a Scoot: no opposing Unit has moved
 * since the AI last looked. Everything read here is in the AI's own `FactionView`.
 */
export function opponentSpentEveryPipFiring(view: FactionView): boolean {
  const spent = view.intel.originZones
    .filter((z) => z.ageTurns === 0)
    .reduce((sum, z) => sum + (hasRadar(z.unitClass) ? 1 : fireActionPipCost(z.unitClass)), 0);
  return spent >= view.commandPipsPerTurn;
}

/** An Impact Contact from the AI's last turn marks a Unit that has not moved since (see above). */
export function isImpactContactDeducedStationary(
  contact: ImpactContactIntel,
  view: FactionView,
): boolean {
  return contact.ageTurns <= 1 && opponentSpentEveryPipFiring(view);
}

/**
 * Implements the #20 Section 6 intel priority ladder strictly from `aiView.intel`:
 * (1) High-confidence recent Impact Contacts (boosted by Command Pip deduction on Standard/Veteran)
 * (2) Fresh Lock L2-3 and tight Fresh MLRS Origin Zones
 * (3) Fresh wide Howitzer Origin Zones
 *     (an EM Origin Zone ranks here too, plus the preset's `emZoneFocus`)
 * (4) Aging intel (Contacts + Origin Zones)
 * (5) Turn 1 Deployment Zone and Stale Origin Zones (expanded by the source Unit's Movement Budget, +18m Howitzer / +28m MLRS, when only Stale exists)
 */
function buildPrioritizedTargetRegions(
  view: FactionView,
  difficulty: DifficultyPreset,
): TargetRegion[] {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const regions: TargetRegion[] = [];
  const hasFreshOrAgingIntel =
    view.intel.impactContacts.some((c) => c.freshness !== 'stale') ||
    view.intel.originZones.some((z) => z.freshness !== 'stale');

  // Impact Contacts (Tier 1 for recent <= 1 turn, Tier 4 for older Aging)
  for (const ic of view.intel.impactContacts) {
    const deduced = preset.commandPipDeduction && isImpactContactDeducedStationary(ic, view);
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

  const focus = (zone: OriginZoneIntel): number => (hasRadar(zone.unitClass) ? preset.emZoneFocus : 0);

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
        priorityScore: baseScore + focus(oz),
        worthScore: baseScore,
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
        priorityScore: baseScore + focus(oz),
        worthScore: baseScore,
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
 * Role-matched Howitzer vs. MLRS ordering (#20 Section 6):
 * - MLRS preferred for in-range area saturation of wider uncertain zones when mobile.
 * - Howitzer preferred for >235m range, pinpoint targets, Turn 1 low-signature probing, or when the MLRS is Pinned.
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
 * opening rounds means it cleared the ring before this shot, so it probably scoots again. A Radar
 * Truck Overclocks seldom and has the guns to share its Command Pips with, so its zone says less.
 */
const SCOOT_PREDICTION_STAY_CHANCE = {
  locked: 0.6,
  opening: 0.3,
  scooting: 0.05,
  radarTruck: 0.5,
} as const;
const SCOOT_PREDICTION_OPENING_ROUNDS = 2;
/**
 * A Fresh zone's Unit is taken to be at most one Movement Budget away: a Howitzer's side has a Pip
 * for a second leg, but more often spends it elsewhere. Each turn a zone has aged, its Unit had a full Pool and has not fired: this is the assumed
 * chance per such turn that it drove one more leg.
 */
const SCOOT_PREDICTION_EXTRA_LEG_CHANCE = 0.25;
/** Share of a clean miss's Splash radius treated as proven empty (the rest allows for terrain height). */
const SCOOT_PREDICTION_PROBE_CLEAR_FRACTION = 0.9;
/** Extra reach credited to a gun that fires several projectiles for its dispersion when scoring an aim point. */
const SCOOT_PREDICTION_SALVO_REACH_METERS = 5;
/** A guess at the edge of the blast counts this much less than one at its centre (Splash falloff). */
const SCOOT_PREDICTION_EDGE_DISCOUNT = 0.5;
/** Ranking of predicted zones: above unpredicted zones, below recent Impact Contacts. */
const SCOOT_PREDICTION_BASE_SCORE = 700;
const SCOOT_PREDICTION_COVERAGE_SCORE = 250;
const SCOOT_PREDICTION_MLRS_FOCUS_SCORE = 100;

/** An Origin Zone this much wider than its class and Lock Level explain was widened by something. */
const RIDGE_READ_MIN_MULTIPLIER = 1.03;
/**
 * How far off a spot's Radar Masking may be and still explain a zone: wide enough to say "behind that
 * ridge" and not to trace a contour line, and to allow for Craters dug since.
 */
const RIDGE_READ_TOLERANCE = 0.12;
/** A guess that the zone's width speaks against still counts this much. */
const RIDGE_READ_MIN_WEIGHT = 0.08;

/**
 * What an abnormally wide Origin Zone says about where its Unit fired (issues #106 and #107): a
 * weight for any spot, by how well the Radar Masking there and the Chaff Clouds in the air explain
 * the width. `null` when the width says nothing.
 *
 * It compares only what the AI's own `FactionView` shows, the zone and the terrain, with the public
 * radius rules. The width of a zone plotted under Acoustic Fallback is divided by that factor first.
 */
function readZoneWidening(
  view: FactionView,
  zone: OriginZoneIntel,
): ((x: number, z: number) => number) | null {
  const cfg = COUNTER_BATTERY_CONFIG;
  const plain = computeOriginZoneRadiusMeters({
    unitClass: zone.unitClass,
    lockLevel: zone.lockLevel,
    observerHasRadar: true,
    overclockMultiplier: null,
  });
  let widening = zone.radiusMeters / plain;
  const radarStands = view.friendlyUnits.some((u) => hasRadar(u.unitClass) && !u.destroyed);
  // Fallback never tightens with the Lock, and widens by more than any ridge does.
  const fallback = cfg.acousticFallbackMultiplier;
  const onFallback = !radarStands && zone.lockLevel === 1 && widening >= fallback - 1e-6;
  if (onFallback) widening /= fallback;
  if (widening < RIDGE_READ_MIN_MULTIPLIER) return null;

  // A cloud that has blown away since can still be read from a width that no ridge explains.
  const clouds = view.chaffClouds.filter((c) => c.createdOnTurn <= zone.createdOnTurn);
  if (
    clouds.length === 0 &&
    (radarStands || onFallback) &&
    widening > cfg.ridgeMaskingMaxMultiplier + RIDGE_READ_TOLERANCE
  ) {
    widening /= CHAFF_CONFIG.originZoneMultiplier;
    if (widening < RIDGE_READ_MIN_MULTIPLIER) return null;
  }

  const side = view.viewerSide === 'north' ? 'south' : 'north';
  // Under the shared cap a deeper ridge looks the same as one that just reaches it.
  const most = cfg.maxOriginZoneWideningMultiplier / (onFallback ? fallback : 1);
  const fit = (multiplier: number): number => {
    const miss = (Math.min(most, multiplier) - widening) / RIDGE_READ_TOLERANCE;
    return Math.max(RIDGE_READ_MIN_WEIGHT, Math.exp(-0.5 * miss * miss));
  };
  return (x, z) => {
    const ridge = computeRidgeMultiplier(view.terrain.heights, x, z, side);
    const covering = clouds.filter((c) => isInsideChaff([c], { x, z }));
    const screened = ridge * chaffMultiplierAt(covering, { x, z });
    // A cloud from the turn of the shot may have burst just after it, so either reading will do.
    const mayPredate = covering.every((c) => c.createdOnTurn === zone.createdOnTurn);
    return mayPredate ? Math.max(fit(ridge), fit(screened)) : fit(screened);
  };
}

/**
 * Scoot prediction (issue #75, `AiDifficultyConfig.scootPrediction`): estimates where the Unit behind
 * an Origin Zone is now and picks the aim point that covers most of that estimate.
 *
 * Fair by construction (ADR-0001, ADR-0002). Inputs are one current Origin Zone from
 * `FactionView(side)`, the rules every player knows (the firing point lies inside the zone; a Unit
 * that scoots to reset its lock ends between its lock-reset ring and its Movement Budget away; a
 * Fire Action leaves few Command Pips, so one top-up is assumed), the visible terrain and wrecks, and
 * the AI's own clean misses since the zone appeared. It never reads a
 * hidden position and never combines the zone with a superseded one.
 *
 * With `readsRidgeMasking`, guesses whose firing point explains an unusually wide zone weigh more,
 * by a ridge or by a Chaff Cloud.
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
  // Command Pip deduction: a Fresh zone whose side spent every Pip firing still holds its Unit.
  const knownStationary =
    preset.commandPipDeduction && zone.ageTurns === 0 && opponentSpentEveryPipFiring(view);
  const stayChance = knownStationary
    ? 1
    : zone.lockLevel > 1
      ? SCOOT_PREDICTION_STAY_CHANCE.locked
      : hasRadar(zone.unitClass)
        ? SCOOT_PREDICTION_STAY_CHANCE.radarTruck
      : zone.createdOnTurn <= SCOOT_PREDICTION_OPENING_ROUNDS
        ? SCOOT_PREDICTION_STAY_CHANCE.opening
        : SCOOT_PREDICTION_STAY_CHANCE.scooting;
  const extraLegChance = Math.min(0.6, zone.ageTurns * SCOOT_PREDICTION_EXTRA_LEG_CHANCE);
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

  const ridgeFit = preset.readsRidgeMasking ? readZoneWidening(view, zone) : null;

  const xs: number[] = [];
  const zs: number[] = [];
  const weights: number[] = [];
  for (let i = 0; i < SCOOT_PREDICTION_SAMPLES; i += 1) {
    // Always draw the same eight numbers so the PRNG stream does not depend on which guesses survive.
    const fireAngle = prng.next() * Math.PI * 2;
    const fireDist = Math.sqrt(prng.next()) * zone.radiusMeters;
    const stays = prng.next() < stayChance;
    const scootAngle = prng.next() * Math.PI * 2;
    const scootDist = minScoot + prng.next() * (maxScoot - minScoot);
    const extraLeg = prng.next() < extraLegChance;
    const extraAngle = prng.next() * Math.PI * 2;
    const extraDist = prng.next() * maxScoot;

    const fireX = zone.center.x + Math.cos(fireAngle) * fireDist;
    const fireZ = zone.center.z + Math.sin(fireAngle) * fireDist;
    let x = fireX;
    let z = fireZ;
    if (!stays) {
      x += Math.cos(scootAngle) * scootDist;
      z += Math.sin(scootAngle) * scootDist;
      if (extraLeg) {
        x += Math.cos(extraAngle) * extraDist;
        z += Math.sin(extraAngle) * extraDist;
      }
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
    weights.push(ridgeFit ? ridgeFit(fireX, fireZ) : 1);
  }
  if (xs.length < SCOOT_PREDICTION_MIN_SAMPLES) return null;

  let bestScore = -1;
  let target: Vec2 = { x: clampPlayable(xs[0]!), z: clampPlayable(zs[0]!) };
  // The likeliest guesses are tried as aim points. The sort is stable, so without a ridge to read
  // they are simply the first ones drawn.
  const candidates = xs
    .map((_, i) => i)
    .sort((a, b) => weights[b]! - weights[a]!)
    .slice(0, SCOOT_PREDICTION_AIM_CANDIDATES);
  let totalWeight = 0;
  for (const weight of weights) totalWeight += weight;
  for (const c of candidates) {
    const cx = clampPlayable(xs[c]!);
    const cz = clampPlayable(zs[c]!);
    let score = 0;
    for (let i = 0; i < xs.length; i += 1) {
      const d = Math.hypot(xs[i]! - cx, zs[i]! - cz);
      if (d < blastRadiusMeters) {
        score += weights[i]! * (1 - SCOOT_PREDICTION_EDGE_DISCOUNT * (d / blastRadiusMeters));
      }
    }
    if (score > bestScore) {
      bestScore = score;
      target = { x: cx, z: cz };
    }
  }
  return { target, coverage: bestScore / totalWeight };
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
    const worthScore =
      SCOOT_PREDICTION_BASE_SCORE + SCOOT_PREDICTION_COVERAGE_SCORE * predicted.coverage;
    return {
      ...region,
      predictedTarget: predicted.target,
      worthScore,
      priorityScore:
        worthScore +
        (preset.mlrsFocus && zone.unitClass === 'mlrs' ? SCOOT_PREDICTION_MLRS_FOCUS_SCORE : 0) +
        (hasRadar(zone.unitClass) ? preset.emZoneFocus : 0),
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
  if (shooter.isPinned) return null;

  const field = computeScootFieldImpl(view, shooter.id);
  if (field.isPinned || field.reachBudgetMeters < 4) return null;

  const siblings = livingSiblings(view, shooter.id);
  const maxCost = field.reachBudgetMeters;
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
 * - Repositioning a Unit that is exposed or has no shot
 *
 * `freeOnly` keeps to Movement Budget already bought, so the Scoot costs no Command Pip.
 * Whether to Scoot at all is the turn plan's decision (`planAiTurnFromView`).
 */
export function chooseAiScootDestination(
  view: FactionView,
  difficulty: DifficultyPreset,
  unit: FriendlyUnitView,
  memory: AiEpistemicMemory,
  prng: Prng,
  freeOnly = false,
): Vec2 | null {
  if (unit.destroyed || unit.isPinned) return null;

  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const field = computeScootFieldImpl(view, unit.id);
  const maxCost = freeOnly ? field.remainingBudgetMeters : field.reachBudgetMeters;
  if (field.isPinned || maxCost < 2) return null;

  const siblings = livingSiblings(view, unit.id);
  const prevDir = memory.lastScootDirByUnit[unit.id] ?? null;
  const anchor = unit.lastFiredPosition ?? { x: unit.position.x, z: unit.position.z };
  const clearanceDist = unit.scootClearanceRadiusMeters;

  // High ground sharpens a Radar Truck's next Overclock; the guns do not care.
  const highGroundWeight = hasRadar(unit.unitClass) ? RADAR_HIGH_GROUND_WEIGHT : 0;

  const maxRidgeGain = COUNTER_BATTERY_CONFIG.ridgeMaskingMaxMultiplier - 1;
  const ridgeScorePerMultiplier = maxRidgeGain > 0 ? preset.ridgeCoverWeight / maxRidgeGain : 0;

  const lastingClouds = cloudsNextTurn(view);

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
        score +=
          110 + preset.scootDistanceWeight * Math.min(18, (distFromAnchor - clearanceDist) * 1.1);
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

      // Standard / Veteran: the next shot from behind a ridge or inside Chaff gives the opponent a wider Origin Zone
      if (ridgeScorePerMultiplier > 0) {
        const ridge = computeRidgeMultiplier(view.terrain.heights, x, z, unit.side);
        const cover = Math.min(
          COUNTER_BATTERY_CONFIG.maxOriginZoneWideningMultiplier,
          ridge * chaffMultiplierAt(lastingClouds, { x, z }),
        );
        score += (cover - 1) * ridgeScorePerMultiplier;
      }

      // Veteran: avoid predictable straight-line Scoot tracks
      if (preset.avoidPredictableTracks && prevDir && distFromCurr > 2) {
        const dirX = (x - unit.position.x) / distFromCurr;
        const dirZ = (z - unit.position.z) / distFromCurr;
        const dot = dirX * prevDir.x + dirZ * prevDir.z;
        // Penalize continuing straight (+1) or reversing identically (-1); reward perpendicular turns (dot ~ 0)
        score -= Math.abs(dot) * TRACK_REPEAT_PENALTY;
      }

      if (highGroundWeight > 0) {
        score += (sampleHeight(view.terrain.heights, x, z) - unit.position.y) * highGroundWeight;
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

// ---------------------------------------------------------------------------
// Whole-turn planning (issue #111, ADR-0006)
// ---------------------------------------------------------------------------

/** Ladder score at which the AI counts a target as high-confidence, as a fraction of 1000. */
const HIGH_CONFIDENCE_SHOT = 0.8;
/** Extra worth per point of confidence above that: what makes a second Fire Action worth its risk. */
const HIGH_CONFIDENCE_BONUS = 2;
/** A shot by the Unit that suits its target less (`orderShootersForTarget`) is worth this much of it. */
const ROLE_MISMATCH_WORTH = 0.9;
/** Worth of ending the turn with a rack loaded that started it empty. */
const RELOAD_WORTH = 0.3;
/** Added when that rack is the only loaded weapon the Battery would have next turn. */
const SOLE_WEAPON_RELOAD_BONUS = 0.3;
/** An Origin Zone this wide costs 1 exposure; tighter zones cost more, wider ones less. */
const EXPOSURE_REFERENCE_RADIUS_METERS = 15;
/** A Unit still inside a zone it gave away on an earlier turn: the opponent's fix on it has aged. */
const STALE_EXPOSURE_WEIGHT = 0.5;
/** A Unit that has already been hit is one the opponent has found. */
const DAMAGED_EXPOSURE_FACTOR = 1.5;
/**
 * How much Veteran dislikes a Scoot along the line of its last one. Strong enough to break ties
 * between similar spots, not to send a Unit to clearly worse ground.
 */
const TRACK_REPEAT_PENALTY = 10;
/** Score per metre climbed when a Radar Truck picks a Scoot destination. */
const RADAR_HIGH_GROUND_WEIGHT = 2.5;
/** A Radar Truck has the fewest hit points in the Battery and cannot shoot back. */
const RADAR_TRUCK_EXPOSURE_FACTOR = 1.1;
/** What an Overclock is worth against an opponent without a Howitzer, whose zones are tight anyway. */
const OVERCLOCK_MLRS_ONLY_FACTOR = 0.6;
/** A Battery down to its last firing Unit has nothing to protect by hiding: it must trade to win. */
const LAST_UNIT_EXPOSURE_FACTOR = 0.5;

function shotWorth(region: TargetRegion): number {
  const confidence = Math.max(0.1, Math.min(1.1, (region.worthScore ?? region.priorityScore) / 1000));
  return confidence + Math.max(0, confidence - HIGH_CONFIDENCE_SHOT) * HIGH_CONFIDENCE_BONUS;
}

/** Lock Level the Unit's next Fire Action from where it stands would give its Origin Zone. */
function nextLockLevel(unit: FriendlyUnitView): CounterBatteryLockLevel {
  if (unit.lastFiredPosition === null || unit.lockResetCleared) return 1;
  return unit.counterBatteryLockLevel === 1 ? 2 : 3;
}

/**
 * What the AI knows of the opposing radar: a wreck means it is on Acoustic Fallback, and a Fresh EM
 * Origin Zone that it is Overclocked for this very turn.
 */
type OpposingRadar = 'passive' | 'overclocked' | 'lost';

function readOpposingRadar(view: FactionView): OpposingRadar {
  if (!view.opposingUnits.some((u) => hasRadar(u.unitClass) && u.visibility === 'hidden')) {
    return 'lost';
  }
  return seesOpposingOverclock(view) ? 'overclocked' : 'passive';
}

/**
 * How badly placed a Unit is if it ends the turn where it stands, from the size of the Origin
 * Zone the opponent holds on it (its own Lock Level and class say how big: ADR-0002). Radar Masking
 * is left out on purpose: an AI that trusts its cover sits still too long, and lost 5 to 10 points on
 * Standard for it (issue #106).
 */
function exposureOf(
  unit: FriendlyUnitView,
  emitsThisTurn: boolean,
  opposingRadar: OpposingRadar,
): number {
  let level: CounterBatteryLockLevel;
  let weight: number;
  if (emitsThisTurn) {
    level = nextLockLevel(unit);
    weight = 1;
  } else if (unit.lastFiredPosition !== null && !unit.lockResetCleared) {
    level = unit.counterBatteryLockLevel;
    // Guns draw fresh fire elsewhere. A truck's zone stays the best fix on it until it moves.
    weight = hasRadar(unit.unitClass) ? 1 : STALE_EXPOSURE_WEIGHT;
  } else {
    return 0;
  }
  const radius = computeOriginZoneRadiusMeters({
    unitClass: unit.unitClass,
    lockLevel: level,
    observerHasRadar: opposingRadar !== 'lost',
    // How high the opposing truck stands is hidden, so assume no high-ground bonus.
    overclockMultiplier:
      opposingRadar === 'overclocked' && emitsThisTurn && isArmed(unit.unitClass)
        ? overclockMultiplierAt(0)
        : null,
  });
  return (
    weight *
    (EXPOSURE_REFERENCE_RADIUS_METERS / radius) *
    (unit.hp < unit.maxHp ? DAMAGED_EXPOSURE_FACTOR : 1) *
    (hasRadar(unit.unitClass) ? RADAR_TRUCK_EXPOSURE_FACTOR : 1)
  );
}

/** Worth of Overclocking `truck` from where it stands: more on high ground, less against an MLRS alone. */
function overclockWorth(
  view: FactionView,
  difficulty: DifficultyPreset,
  truck: FriendlyUnitView,
): number {
  const base = AI_DIFFICULTY_PRESETS[difficulty].overclockWorth;
  if (base <= 0) return 0;
  const multiplier = overclockMultiplierAt(
    truck.position.y - computePlayableMeanElevation(view.terrain.initialHeights),
  );
  const facesHowitzer = view.opposingUnits.some(
    (u) => u.unitClass === 'howitzer' && u.visibility === 'hidden',
  );
  return (
    base *
    ((1 - multiplier) / (1 - overclockMultiplierAt(0))) *
    (facesHowitzer ? 1 : OVERCLOCK_MLRS_ONLY_FACTOR)
  );
}

/**
 * Finds a safe shot for as many of `shooters` as possible, working down the intel ladder. A Unit
 * takes the first region it can hit, so two Units usually share the best target.
 */
function collectShots(
  view: FactionView,
  difficulty: DifficultyPreset,
  shooters: readonly FriendlyUnitView[],
  regions: readonly TargetRegion[],
  memory: AiEpistemicMemory,
  prng: Prng,
): Map<UnitId, AiShot> {
  const shots = new Map<UnitId, AiShot>();
  for (const region of regions) {
    const pending = shooters.filter((u) => !shots.has(u.id));
    if (pending.length === 0) break;
    const target2d = sampleTargetPointInRegion(view, difficulty, region, memory, prng);
    const ordered = orderShootersForTarget(view, difficulty, pending, region, target2d);
    ordered.forEach((shooter, rank) => {
      const aim = findSafeAimForShooter(view, difficulty, shooter, target2d, prng);
      if (!aim) return;
      shots.set(shooter.id, {
        unitId: shooter.id,
        aim,
        worth: shotWorth(region) * (rank === 0 ? 1 : ROLE_MISMATCH_WORTH),
        preFireMoveDestination: null,
      });
    });
  }
  return shots;
}

/** No Unit has an arc from where it stands: the first shot that a pre-fire Scoot opens, if any. */
function findMovedShot(
  view: FactionView,
  difficulty: DifficultyPreset,
  shooters: readonly FriendlyUnitView[],
  regions: readonly TargetRegion[],
  memory: AiEpistemicMemory,
  prng: Prng,
): AiShot | null {
  for (const region of regions) {
    const target2d = sampleTargetPointInRegion(view, difficulty, region, memory, prng);
    for (const shooter of orderShootersForTarget(view, difficulty, shooters, region, target2d)) {
      const moved = findPreFireScootAndAim(view, difficulty, shooter, target2d, prng);
      if (moved) {
        return {
          unitId: shooter.id,
          aim: moved.aim,
          worth: shotWorth(region),
          preFireMoveDestination: moved.destination,
        };
      }
    }
  }
  return null;
}

/** Clouds, either side's, that still hang over a Unit when its side fires on its next turn. */
function cloudsNextTurn(view: FactionView): ChaffCloudView[] {
  return view.chaffClouds.filter((c) => c.lastTurn > view.turnNumber);
}

/** A Chaff round worth firing: where it goes, and which guns its cloud hides. */
interface ChaffScreen {
  readonly unitId: UnitId;
  readonly aim: AimSolution;
  readonly worth: number;
  readonly covered: ReadonlySet<UnitId>;
}

/** The MLRS has the fewest hit points of the guns and gives off the tightest zone. */
const CHAFF_CLASS_WEIGHT = { mlrs: 1, howitzer: 0.7 } as const;
/** A gun the opponent has no recent fix on gains this much of what an exposed one does. */
const CHAFF_UNEXPOSED_WEIGHT = 0.4;
/** Intel at least this tight is worth a shell now rather than a cloud for later. */
const CHAFF_SURE_TARGET_RADIUS_METERS = 12;
/** A gun this close to the rim of a cloud would leave it on its next Scoot. */
const CHAFF_RIM_MARGIN_METERS = 6;
/** Bursts are tried over each gun, between two of them, and at this distance around each. */
const CHAFF_OFFSET_METERS = 24;
const CHAFF_OFFSET_DIRECTIONS = 8;

/**
 * The best Chaff round open to the AI (issue #107), or `null`. It screens the Battery's own living
 * guns for the shots of the next turns, so everything it reads is on the AI's own side of the
 * `FactionView`. The burst is traced with the full wind, so the AI knows whom its cloud will cover.
 *
 * The usual friendly-Splash guardrail does not apply: a Chaff round hurts nobody. Uses no PRNG draw.
 */
function planChaffScreen(
  view: FactionView,
  difficulty: DifficultyPreset,
  opposingRadar: OpposingRadar,
): ChaffScreen | null {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  if (preset.chaffWorth <= 0) return null;
  const shooter = view.friendlyUnits.find(
    (u) => !u.destroyed && !u.fireActionSpent && u.remainingChaffRounds > 0,
  );
  if (!shooter) return null;

  const cfg = COUNTER_BATTERY_CONFIG;
  const fallback = opposingRadar === 'lost' ? cfg.acousticFallbackMultiplier : 1;
  const lasting = cloudsNextTurn(view);
  const needs = view.friendlyUnits.flatMap((unit) => {
    if (unit.destroyed || !isArmed(unit.unitClass) || isInsideChaff(lasting, unit.position)) return [];
    // Under the shared cap Chaff adds little to a deep ridge or to Acoustic Fallback.
    const { x, z } = unit.position;
    const without = Math.min(
      cfg.maxOriginZoneWideningMultiplier,
      fallback * computeRidgeMultiplier(view.terrain.heights, x, z, unit.side),
    );
    const widened = Math.min(
      cfg.maxOriginZoneWideningMultiplier,
      without * CHAFF_CONFIG.originZoneMultiplier,
    );
    const gain = (widened / without - 1) / Math.max(1e-6, CHAFF_CONFIG.originZoneMultiplier - 1);
    const exposed =
      unit.hp < unit.maxHp || (unit.lastFiredPosition !== null && !unit.lockResetCleared);
    const classWeight = CHAFF_CLASS_WEIGHT[unit.unitClass === 'mlrs' ? 'mlrs' : 'howitzer'];
    const need = gain * classWeight * (exposed ? 1 : CHAFF_UNEXPOSED_WEIGHT);
    return [{ id: unit.id, x, z, exposed, need }];
  });
  if (!needs.some((n) => n.exposed && n.need > 0)) return null;

  const spots: Vec2[] = needs.map(({ x, z }) => ({ x, z }));
  needs.forEach((a, i) => {
    for (const b of needs.slice(i + 1)) spots.unshift({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 });
  });
  for (const { x, z } of needs) {
    for (let i = 0; i < CHAFF_OFFSET_DIRECTIONS; i += 1) {
      const angle = (i / CHAFF_OFFSET_DIRECTIONS) * Math.PI * 2;
      spots.push({
        x: x + Math.cos(angle) * CHAFF_OFFSET_METERS,
        z: z + Math.sin(angle) * CHAFF_OFFSET_METERS,
      });
    }
  }

  const { heights } = view.terrain;
  const { x: sx, z: sz } = shooter.position;
  const origin: Vec3 = { x: sx, y: sampleHeight(heights, sx, sz), z: sz };
  const wind = computeUnitWindAccel(view.wind, shooter.unitClass);
  let best: ChaffScreen | null = null;
  for (const spot of spots) {
    const x = clampPlayable(spot.x);
    const z = clampPlayable(spot.z);
    const target: Vec3 = { x, y: sampleHeight(heights, x, z), z };
    for (const elDeg of AIM_ELEVATIONS_DEG) {
      const aim = solveWindCompensatedAim(view, shooter, target, elDeg, preset.windCompensationFactor);
      if (!aim) continue;
      const speed = computeMuzzleSpeed(UNIT_PROFILES[shooter.unitClass], aim.powerPct);
      const burst = traceBallisticImpact(
        origin,
        computeInitialVelocity(aim, speed),
        wind,
        heights,
        [],
        shooter.id,
      );
      if (burst.outOfBounds) continue;
      const covered = needs.filter(
        (n) =>
          Math.hypot(n.x - burst.position.x, n.z - burst.position.z) <=
          CHAFF_CONFIG.cloudRadiusMeters - CHAFF_RIM_MARGIN_METERS,
      );
      if (!covered.some((n) => n.exposed)) break;
      const worth = preset.chaffWorth * covered.reduce((sum, n) => sum + n.need, 0);
      if (worth > (best?.worth ?? 0)) {
        best = { unitId: shooter.id, aim, worth, covered: new Set(covered.map((n) => n.id)) };
      }
      break;
    }
  }
  return best;
}

/** Where a plan leaves one Unit. Two plans that leave every Unit alike are the same plan. */
interface PlannedUnitState {
  /** Fired, Chaff included, or Overclocked if it is a Radar Truck. Each gives off an Origin Zone. */
  emitted: boolean;
  /** Its Fire Action for the turn is spent. A Chaff round leaves it (issue #136). */
  fired: boolean;
  loaded: boolean;
  /** Out of its Origin Zone by the end of the turn: it Scooted and has not fired since, or drives `freeBudget`. */
  cleared: boolean;
  /** A Movement Budget that came with a Manual Reload, driven for free once the turn's orders are done. */
  freeBudget: boolean;
}

interface PlanDraft {
  readonly steps: readonly AiPlanStep[];
  readonly units: ReadonlyMap<UnitId, PlannedUnitState>;
  /** Worth of the plan's Fire Actions, Chaff and Overclock. */
  readonly emissionWorth: number;
  /** The plan opens with the Chaff round, so shots after it are fired from inside the cloud. */
  readonly screened: boolean;
}

/**
 * Full Fair AI Commander turn planner consuming EXCLUSIVELY `FactionView(side)`,
 * explicit `difficulty`, serializable `AiEpistemicMemory`, and its own `sfc32` PRNG
 * (`ADR-0001`, `ADR-0002`, `ADR-0005`).
 *
 * It lists every way to spend the turn's Command Pips on Fire Actions, Manual Reloads, Scoots and an
 * Overclock, with or without a Chaff round to open with, the shorter ones included, and takes the one worth most: the worth of its shots, Chaff and Overclock and of a rack
 * reloaded for next turn, less `exposureAversion` times the exposure of every Unit it leaves inside
 * an Origin Zone, plus up to `planNoise` of misjudgement.
 */
export function planAiTurnFromView(
  aiView: FactionView,
  difficulty: DifficultyPreset,
  memory: AiEpistemicMemory,
  prng: Prng,
): AiTurnPlan {
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  const livingUnits = aiView.friendlyUnits.filter((u) => !u.destroyed);
  const pips = aiView.remainingCommandPips;
  if (livingUnits.length === 0 || pips < 1) return { steps: [] };

  // An empty rack can be reloaded this turn, so it still gets a shot worked out.
  const shooters = livingUnits.filter(
    (u) => isArmed(u.unitClass) && !u.fireActionSpent,
  );
  let regions = buildPrioritizedTargetRegions(aiView, difficulty);
  if (preset.scootPrediction && regions.length > 0) {
    regions = applyScootPrediction(aiView, difficulty, regions, shooters, memory, prng);
  }
  const shots = collectShots(aiView, difficulty, shooters, regions, memory, prng);

  const opposingRadar = readOpposingRadar(aiView);
  const start = new Map<UnitId, PlannedUnitState>(
    livingUnits.map((u) => [u.id, { emitted: false, fired: false, loaded: !u.needsReload, cleared: false, freeBudget: false }]),
  );
  // A gun that can answer a sure hit has no reason to hide.
  const hasKillShot =
    shots.size > 0 &&
    regions.some((r) =>
      r.kind === 'impact_contact'
        ? r.priorityScore >= HIGH_CONFIDENCE_SHOT * 1000
        : r.originZone !== undefined &&
          r.originZone.freshness !== 'stale' &&
          r.originZone.radiusMeters <= CHAFF_SURE_TARGET_RADIUS_METERS,
    );
  const screen = hasKillShot ? null : planChaffScreen(aiView, difficulty, opposingRadar);
  const exposureAt = (unit: FriendlyUnitView, state: PlannedUnitState, screened: boolean): number => {
    if (state.cleared) return 0;
    // The round that makes the cloud is not hidden by it. What the Howitzer fires after it is.
    const emittedInside =
      state.emitted && (unit.id !== screen?.unitId || (state.fired && !CHAFF_CONFIG.spendsFireAction));
    const hidden = screened && emittedInside && screen?.covered.has(unit.id);
    return (
      exposureOf(unit, state.emitted, opposingRadar) /
      (hidden ? CHAFF_CONFIG.originZoneMultiplier : 1)
    );
  };
  const mayOverclock = !livingUnits.some((u) => u.overclocked);

  // Depth-first over the Pips: each draft is extended by every action still open to it.
  const drafts = new Map<string, PlanDraft>();
  const visit = (draft: PlanDraft, pipsLeft: number): void => {
    const key = `${draft.screened ? 's' : ''}${livingUnits
      .map((u) => {
        const st = draft.units.get(u.id)!;
        return `${st.emitted ? 'e' : '-'}${st.fired ? 'f' : '-'}${st.loaded ? 'l' : '-'}${st.cleared ? 'c' : '-'}`;
      })
      .join('|')}`;
    if (!drafts.has(key)) drafts.set(key, draft);
    if (pipsLeft < 1) return;

    for (const unit of livingUnits) {
      const st = draft.units.get(unit.id)!;
      const extend = (step: AiPlanStep, next: PlannedUnitState, worth = 0, pipCost = 1): void => {
        if (pipCost > pipsLeft) return;
        const units = new Map(draft.units);
        units.set(unit.id, next);
        visit(
          {
            steps: [...draft.steps, step],
            units,
            emissionWorth: draft.emissionWorth + worth,
            screened: draft.screened || step.type === 'chaff',
          },
          pipsLeft - pipCost,
        );
      };
      if (screen?.unitId === unit.id && draft.steps.length === 0) {
        extend(
          { type: 'chaff', unitId: unit.id, aim: screen.aim },
          { ...st, emitted: true, fired: CHAFF_CONFIG.spendsFireAction },
          screen.worth,
        );
      }
      const shot = shots.get(unit.id);
      if (shot && st.loaded && !st.fired) {
        const emptied = UNIT_PROFILES[unit.unitClass].requiresManualReload;
        extend(
          { type: 'fire', shot },
          { ...st, emitted: true, fired: true, loaded: !emptied, cleared: st.freeBudget },
          shot.worth * (unit.unitClass === 'mlrs' ? preset.salvoWorth : 1),
          fireActionPipCost(unit.unitClass),
        );
      }
      if (!st.loaded) {
        const freeBudget = !st.emitted && !unit.isPinned;
        extend(
          { type: 'reload', unitId: unit.id },
          { ...st, loaded: true, cleared: st.cleared || freeBudget, freeBudget },
        );
      }
      if (
        hasRadar(unit.unitClass) &&
        mayOverclock &&
        // Never instead of a shot that is open: the Pip it takes is the one a Scoot would get.
        (shots.size === 0 || livingUnits.some((u) => isArmed(u.unitClass) && draft.units.get(u.id)!.emitted)) &&
        !livingUnits.some((u) => hasRadar(u.unitClass) && draft.units.get(u.id)!.emitted)
      ) {
        extend(
          { type: 'overclock', unitId: unit.id },
          { ...st, emitted: true, cleared: false },
          overclockWorth(aiView, difficulty, unit),
        );
      }
      if (!unit.isPinned && !st.cleared && exposureAt(unit, st, draft.screened) > 0) {
        extend({ type: 'scoot', unitId: unit.id }, { ...st, cleared: true });
      }
    }
  };
  visit({ steps: [], units: start, emissionWorth: 0, screened: false }, pips);

  const lastUnitFactor = livingUnits.filter((u) => isArmed(u.unitClass)).length === 1 ? LAST_UNIT_EXPOSURE_FACTOR : 1;
  let best: PlanDraft | null = null;
  let bestWorth = Number.NEGATIVE_INFINITY;
  for (const draft of drafts.values()) {
    let worth = draft.emissionWorth;
    let exposure = 0;
    let loadedWeapons = 0;
    let reloadedRacks = 0;
    for (const unit of livingUnits) {
      const st = draft.units.get(unit.id)!;
      exposure += exposureAt(unit, st, draft.screened);
      if (isArmed(unit.unitClass) && st.loaded) loadedWeapons += 1;
      if (unit.needsReload && st.loaded) reloadedRacks += 1;
    }
    if (reloadedRacks > 0) {
      worth += RELOAD_WORTH * reloadedRacks;
      if (loadedWeapons === reloadedRacks) worth += SOLE_WEAPON_RELOAD_BONUS;
    }
    worth -= preset.exposureAversion * lastUnitFactor * exposure;
    // Always one draw per distinct plan, so the stream does not depend on which plan wins.
    worth += prng.next() * preset.planNoise;
    if (worth > bestWorth) {
      bestWorth = worth;
      best = draft;
    }
  }

  if (best && best.steps.length > 0) return { steps: best.steps };

  // Nothing worth a Pip from here. If no Unit has an arc at all, a pre-fire Scoot may open one;
  // failing that, moving a Unit changes the geometry for next turn.
  if (shots.size === 0 && regions.length > 0) {
    const loaded = shooters.filter((u) => !u.needsReload);
    const moved =
      pips >= 2 ? findMovedShot(aiView, difficulty, loaded, regions, memory, prng) : null;
    if (moved) return { steps: [{ type: 'fire', shot: moved }] };
    const mobile = shooters.find((u) => !u.isPinned) ?? livingUnits.find((u) => !u.isPinned);
    if (mobile) return { steps: [{ type: 'scoot', unitId: mobile.id }] };
  }
  return { steps: [] };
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
 * Balance-harness diagnostic (issues #74 and #111): explains why the AI held fire on a turn.
 *
 * Pure and PRNG-free: it reads only the view the AI planned on (ADR-0001) and what the AI then
 * did, and probes the centre of every prioritized target region instead of sampling, so it never
 * perturbs a match. It is a classifier for turns the planner already held on, not a predictor of
 * whether it will hold.
 *
 * Unable to shoot:
 * - `no_intel`: the view holds no Impact Contact, Origin Zone or Deployment Zone.
 * - `out_of_reach`: intel exists, but no Unit has a ballistic solution to any region from where
 *   it stands.
 * - `guardrail`: solutions exist, but the friendly-Splash / terrain-clip guardrails reject them.
 *
 * Chose not to (a safe shot was there; an empty rack does not count as unable, since a Manual
 * Reload and a Fire Action fit in one turn):
 * - `chose_chaff`: the Howitzer fired Chaff and no gun fired at the enemy.
 * - `chose_reload`: the turn went on a Manual Reload, with or without a Scoot.
 * - `chose_overclock`: the turn went on an Overclock, with or without a Scoot.
 * - `chose_scoot`: the turn went on Scoots alone.
 */
export function diagnoseAiHoldFire(
  aiView: FactionView,
  difficulty: DifficultyPreset,
  turn: Pick<AiTurnSummary, 'reloaded' | 'overclocked' | 'firedChaff'>,
): AiHoldFireReason {
  const regions = buildPrioritizedTargetRegions(aiView, difficulty);
  if (regions.length === 0) return 'no_intel';

  const shooters = aiView.friendlyUnits.filter(
    (u) => !u.destroyed && isArmed(u.unitClass),
  );
  const preset = AI_DIFFICULTY_PRESETS[difficulty];
  let solvable = false;
  for (const region of regions) {
    const x = clampPlayable(region.center.x);
    const z = clampPlayable(region.center.z);
    const targetWorld: Vec3 = { x, y: sampleHeight(aiView.terrain.heights, x, z), z };
    for (const shooter of shooters) {
      for (const elDeg of AIM_ELEVATIONS_DEG) {
        const aim = solveWindCompensatedAim(
          aiView,
          shooter,
          targetWorld,
          elDeg,
          preset.windCompensationFactor,
        );
        if (!aim) continue;
        solvable = true;
        if (isAiAimStrictlySafe(aiView, shooter, aim, { x, z })) {
          if (turn.firedChaff) return 'chose_chaff';
          if (turn.reloaded) return 'chose_reload';
          return turn.overclocked ? 'chose_overclock' : 'chose_scoot';
        }
      }
    }
  }
  return solvable ? 'guardrail' : 'out_of_reach';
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
      const idle: AiTurnSummary = {
        acted: false,
        fired: false,
        scooted: false,
        reloaded: false,
        overclocked: false,
        firedChaff: false,
      };
      if (engine.isMatchOver() !== null) return idle;
      let view = engine.getFactionView(side);
      if (view.activeSide !== side || view.matchOutcome !== null) return idle;

      const preset = AI_DIFFICULTY_PRESETS[difficulty];
      const plan = planAiTurnFromView(view, difficulty, memory, prng);
      let fired = false;
      let scooted = false;
      let reloaded = false;
      let overclocked = false;
      let firedChaff = false;

      const move = (unitId: UnitId, destination: Vec2): boolean => {
        const before = view.friendlyUnits.find((u) => u.id === unitId);
        const res = engine.dispatch(side, { type: 'move', unitId, destination });
        if (!res.ok || !before) return false;
        view = res.view;
        scooted = true;
        const after = view.friendlyUnits.find((u) => u.id === unitId);
        if (after) {
          recordAiScootDirection(
            memory,
            unitId,
            { x: before.position.x, z: before.position.z },
            { x: after.position.x, z: after.position.z },
          );
        }
        return true;
      };

      /** Scoots `unitId` from where the current view has it; `freeOnly` spends no Command Pip. */
      const scoot = (unitId: UnitId, freeOnly: boolean): void => {
        const unit = view.friendlyUnits.find((u) => u.id === unitId && !u.destroyed);
        if (!unit) return;
        const destination = chooseAiScootDestination(view, difficulty, unit, memory, prng, freeOnly);
        if (destination) move(unitId, destination);
      };

      const fire = (shot: AiShot): void => {
        if (shot.preFireMoveDestination && !move(shot.unitId, shot.preFireMoveDestination)) return;
        const shooter = view.friendlyUnits.find(
          (u) => u.id === shot.unitId && !u.destroyed && !u.needsReload && !u.fireActionSpent,
        );
        if (!shooter) return;
        const preContactIds = new Set(view.intel.impactContacts.map((c) => c.id));
        const preWreckIds = new Set(view.destroyedWrecks.map((w) => w.id));
        const turnNumber = view.turnNumber;

        const res = engine.dispatch(side, { type: 'fire', unitId: shooter.id, aim: shot.aim });
        if (!res.ok) return;
        fired = true;
        view = res.view;

        const confirmedHit =
          view.intel.impactContacts.some((c) => !preContactIds.has(c.id)) ||
          view.destroyedWrecks.some((w) => !preWreckIds.has(w.id));
        if (confirmedHit) return;

        // Centroid of the in-bounds landing points, strictly from the AI's own `fire` timeline.
        let sumX = 0;
        let sumZ = 0;
        let count = 0;
        for (const evt of res.timeline.events) {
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
              turnNumber,
              clearRadiusMeters: UNIT_PROFILES[shooter.unitClass].splashRadiusMeters,
            },
          );
        }
      };

      for (const step of plan.steps) {
        if (engine.isMatchOver() !== null) break;
        if (step.type === 'fire') {
          fire(step.shot);
        } else if (step.type === 'chaff') {
          // Lands on the AI's own guns, so unlike a miss it says nothing about where the enemy is not.
          const res = engine.dispatch(side, {
            type: 'fire',
            unitId: step.unitId,
            aim: step.aim,
            ordnanceType: 'howitzer_chaff_155mm',
          });
          if (res.ok) {
            firedChaff = true;
            view = res.view;
          }
        } else if (step.type === 'reload') {
          const res = engine.dispatch(side, { type: 'reload', unitId: step.unitId });
          if (res.ok) {
            reloaded = true;
            view = res.view;
          }
        } else if (step.type === 'overclock') {
          const res = engine.dispatch(side, { type: 'overclock_radar', unitId: step.unitId });
          if (res.ok) {
            overclocked = true;
            view = res.view;
          }
        } else {
          scoot(step.unitId, false);
        }
      }

      // A Manual Reload or a pre-fire Scoot can leave Movement Budget bought and unspent: drive it for
      // free rather than sit inside the Origin Zone a shot gave away (`reload -> fire -> move`).
      if (engine.isMatchOver() === null) {
        for (const unit of view.friendlyUnits) {
          if (
            !unit.destroyed &&
            !unit.isPinned &&
            unit.remainingBudgetMeters >= 2 &&
            unit.lastFiredPosition !== null &&
            !unit.lockResetCleared
          ) {
            scoot(unit.id, true);
          }
        }
      }

      // The turn ends only on an explicit `end_turn`, also when the Pips have run out.
      if (engine.isMatchOver() === null) {
        engine.dispatch(side, { type: 'end_turn' });
      }

      return { acted: true, fired, scooted, reloaded, overclocked, firedChaff };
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
