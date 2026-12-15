import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type DestroyedWreckView,
  type FactionSide,
  type FriendlyDamageReport,
  type MatchOutcome,
  type MatchResultKind,
  type UnitDestroyedEvent,
  type UnitId,
  type UnitProfile,
  type Vec3,
  type IntelId,
} from '../contracts/sim';
import type { InternalMatchState, InternalUnit } from './snapshot';
import { sampleHeight } from './terrain';

export interface UnitHitboxCylinder {
  readonly unitId: UnitId;
  readonly x: number;
  readonly baseY: number;
  readonly z: number;
  readonly radiusMeters: number;
  readonly heightMeters: number;
}

export interface UnitDamageOutcome {
  readonly damage: number;
  readonly directHit: boolean;
}

export interface OpposingHitInternal {
  readonly unitId: UnitId;
  readonly damage: number;
  readonly directHit: boolean;
  readonly survived: boolean;
}

export interface CombatResolutionResult {
  readonly friendlyDamage: readonly FriendlyDamageReport[];
  readonly destroyedUnits: readonly InternalUnit[];
  readonly damagedOpposingUnit: boolean;
  /** Internal-only opposing hit breakdown for ADR-0001 qualitative Impact Contact derivation. */
  readonly opposingHits: readonly OpposingHitInternal[];
}

/**
 * Default flat-terrain two-Unit Battery placement satisfying all v1 fairness invariants:
 * - Friendly spacing ~53.4 m (strictly 45–65 m)
 * - Opposing separation >= 145 m (strictly >= 140 m, <= 200 m MLRS reach)
 * - >= 12 m inside playable bounds [-108, +108]
 */
export function createDefaultBatteryUnits(): InternalUnit[] {
  const howitzer = UNIT_PROFILES.howitzer;
  const mlrs = UNIT_PROFILES.mlrs;

  return [
    {
      id: 'player-howitzer',
      side: 'player',
      unitClass: 'howitzer',
      x: -26,
      z: -80,
      hp: howitzer.maxHp,
      remainingBudgetMeters: howitzer.movementBudgetMeters,
      reloadCooldownTurns: 0,
      isPinned: false,
      fireActionSpent: false,
      counterBatteryLockLevel: 1,
      lastFiredPosition: null,
      destroyedOnTurn: null,
    },
    {
      id: 'player-mlrs',
      side: 'player',
      unitClass: 'mlrs',
      x: 26,
      z: -68,
      hp: mlrs.maxHp,
      remainingBudgetMeters: mlrs.movementBudgetMeters,
      reloadCooldownTurns: 0,
      isPinned: false,
      fireActionSpent: false,
      counterBatteryLockLevel: 1,
      lastFiredPosition: null,
      destroyedOnTurn: null,
    },
    {
      id: 'ai-howitzer',
      side: 'ai',
      unitClass: 'howitzer',
      x: 26,
      z: 80,
      hp: howitzer.maxHp,
      remainingBudgetMeters: howitzer.movementBudgetMeters,
      reloadCooldownTurns: 0,
      isPinned: false,
      fireActionSpent: false,
      counterBatteryLockLevel: 1,
      lastFiredPosition: null,
      destroyedOnTurn: null,
    },
    {
      id: 'ai-mlrs',
      side: 'ai',
      unitClass: 'mlrs',
      x: -26,
      z: 68,
      hp: mlrs.maxHp,
      remainingBudgetMeters: mlrs.movementBudgetMeters,
      reloadCooldownTurns: 0,
      isPinned: false,
      fireActionSpent: false,
      counterBatteryLockLevel: 1,
      lastFiredPosition: null,
      destroyedOnTurn: null,
    },
  ];
}

/** Build 3D hitbox cylinders for living Units only (Destroyed wrecks never intercept projectiles). */
export function buildLivingUnitHitboxes(
  units: readonly InternalUnit[],
  heights: Float32Array,
): UnitHitboxCylinder[] {
  const out: UnitHitboxCylinder[] = [];
  for (const unit of units) {
    if (unit.hp <= 0) continue;
    out.push({
      unitId: unit.id,
      x: unit.x,
      baseY: sampleHeight(heights, unit.x, unit.z),
      z: unit.z,
      radiusMeters: BATTLEFIELD_CONFIG.unitCollisionRadiusMeters,
      heightMeters: BATTLEFIELD_CONFIG.unitHitboxHeightMeters,
    });
  }
  return out;
}

export function isPointInsideCylinder(p: Vec3, cyl: UnitHitboxCylinder): boolean {
  const dx = p.x - cyl.x;
  const dz = p.z - cyl.z;
  return (
    dx * dx + dz * dz <= cyl.radiusMeters * cyl.radiusMeters &&
    p.y >= cyl.baseY &&
    p.y <= cyl.baseY + cyl.heightMeters
  );
}

/**
 * Exact continuous intersection of segment `p(s) = pA + s * (pB - pA)` for `s in [sStart, sEnd]`
 * against a vertical finite cylinder (`radiusMeters` around `(x, z)`, `y in [baseY, baseY + heightMeters]`).
 */
export function intersectSegmentWithCylinder(
  pA: Vec3,
  pB: Vec3,
  sStart: number,
  sEnd: number,
  cyl: UnitHitboxCylinder,
): [number, number] | null {
  const ox = pA.x - cyl.x;
  const oz = pA.z - cyl.z;
  const dx = pB.x - pA.x;
  const dz = pB.z - pA.z;
  const rSq = cyl.radiusMeters * cyl.radiusMeters;

  const a = dx * dx + dz * dz;
  const b = 2 * (ox * dx + oz * dz);
  const c = ox * ox + oz * oz - rSq;

  let sMin = sStart;
  let sMax = sEnd;

  if (a < 1e-12) {
    if (c > 0) return null;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtDisc = Math.sqrt(disc);
    const inv2a = 1 / (2 * a);
    const t0 = (-b - sqrtDisc) * inv2a;
    const t1 = (-b + sqrtDisc) * inv2a;
    sMin = Math.max(sMin, t0);
    sMax = Math.min(sMax, t1);
    if (sMin > sMax) return null;
  }

  const dy = pB.y - pA.y;
  const minY = cyl.baseY;
  const maxY = cyl.baseY + cyl.heightMeters;
  if (Math.abs(dy) < 1e-12) {
    if (pA.y < minY || pA.y > maxY) return null;
  } else {
    let ty0 = (minY - pA.y) / dy;
    let ty1 = (maxY - pA.y) / dy;
    if (ty0 > ty1) {
      const tmp = ty0;
      ty0 = ty1;
      ty1 = tmp;
    }
    sMin = Math.max(sMin, ty0);
    sMax = Math.min(sMax, ty1);
    if (sMin > sMax) return null;
  }

  return [sMin, sMax];
}

/**
 * Mutually exclusive direct hit vs. pure 3D radial Splash measured to Unit ground-base `(x, terrainY, z)`.
 * Integer damage via `Math.round`, 0 outside `splashRadiusMeters`.
 */
export function computeImpactDamage(
  impactPos: Vec3,
  isDirectCylinderHit: boolean,
  unitGroundBase: Vec3,
  profile: UnitProfile,
): UnitDamageOutcome {
  const dist3d = Math.hypot(
    impactPos.x - unitGroundBase.x,
    impactPos.y - unitGroundBase.y,
    impactPos.z - unitGroundBase.z,
  );

  if (isDirectCylinderHit || dist3d <= profile.directHitRadiusMeters) {
    return {
      damage: Math.round(profile.directHitDamage),
      directHit: true,
    };
  }

  if (dist3d <= profile.splashRadiusMeters) {
    const span = profile.splashRadiusMeters - profile.directHitRadiusMeters;
    const t = span > 0 ? Math.max(0, Math.min(1, (dist3d - profile.directHitRadiusMeters) / span)) : 0;
    const raw = profile.splashMaxDamage + t * (profile.splashMinDamage - profile.splashMaxDamage);
    return {
      damage: Math.round(raw),
      directHit: false,
    };
  }

  return { damage: 0, directHit: false };
}

/**
 * Resolves impact damage against ALL living Units (self-damage and friendly fire enabled)
 * using pre-crater Unit ground-base coordinates.
 * Emits exact HP deltas strictly for `viewerSide` (ADR-0001).
 */
export function resolveImpactDamage(
  state: InternalMatchState,
  impactPos: Vec3,
  directHitUnitId: UnitId | null,
  shooterSide: FactionSide,
  viewerSide: FactionSide,
  profile: UnitProfile,
): CombatResolutionResult {
  const friendlyDamage: FriendlyDamageReport[] = [];
  const destroyedUnits: InternalUnit[] = [];
  const opposingHits: OpposingHitInternal[] = [];
  let damagedOpposingUnit = false;

  for (const unit of state.units) {
    if (unit.hp <= 0) continue;

    const groundBase: Vec3 = {
      x: unit.x,
      y: sampleHeight(state.heights, unit.x, unit.z),
      z: unit.z,
    };
    const outcome = computeImpactDamage(
      impactPos,
      unit.id === directHitUnitId,
      groundBase,
      profile,
    );
    if (outcome.damage <= 0) continue;

    unit.hp = Math.max(0, unit.hp - outcome.damage);

    if (unit.side !== shooterSide) {
      damagedOpposingUnit = true;
      opposingHits.push({
        unitId: unit.id,
        damage: outcome.damage,
        directHit: outcome.directHit,
        survived: unit.hp > 0,
      });
    }

    if (unit.side === viewerSide) {
      friendlyDamage.push({
        unitId: unit.id,
        damage: outcome.damage,
        remainingHp: unit.hp,
        directHit: outcome.directHit,
      });
    }

    if (unit.hp === 0) {
      unit.destroyedOnTurn = state.turnNumber;
      destroyedUnits.push(unit);
    }
  }

  if (damagedOpposingUnit) {
    if (shooterSide === 'player') {
      state.playerHits += 1;
    } else {
      state.aiHits += 1;
    }
  }

  return {
    friendlyDamage,
    destroyedUnits,
    damagedOpposingUnit,
    opposingHits,
  };
}

export function buildWreckView(
  unit: InternalUnit,
  heights: Float32Array,
  fallbackTurn: number,
): DestroyedWreckView {
  return {
    id: unit.id,
    side: unit.side,
    unitClass: unit.unitClass,
    position: {
      x: unit.x,
      y: sampleHeight(heights, unit.x, unit.z),
      z: unit.z,
    },
    destroyedOnTurn: unit.destroyedOnTurn ?? fallbackTurn,
  };
}

export function buildUnitDestroyedEvents(
  destroyedUnits: readonly InternalUnit[],
  heights: Float32Array,
  timeSec: number,
  turnNumber: number,
  clearedImpactContactsByUnit?: ReadonlyMap<UnitId, readonly IntelId[]>,
  clearedOriginZoneByUnit?: ReadonlyMap<UnitId, IntelId>,
): UnitDestroyedEvent[] {
  return destroyedUnits.map((unit) => ({
    type: 'unit_destroyed',
    timeSec,
    wreck: buildWreckView(unit, heights, turnNumber),
    clearedImpactContactIds: clearedImpactContactsByUnit?.get(unit.id) ?? [],
    clearedOriginZoneId: clearedOriginZoneByUnit?.get(unit.id) ?? null,
  }));
}

export function buildDestroyedWrecks(
  units: readonly InternalUnit[],
  heights: Float32Array,
  fallbackTurn: number,
): DestroyedWreckView[] {
  const wrecks: DestroyedWreckView[] = [];
  for (const unit of units) {
    if (unit.hp <= 0) {
      wrecks.push(buildWreckView(unit, heights, fallbackTurn));
    }
  }
  return wrecks;
}

/**
 * Battery Annihilation win condition:
 * - Both batteries at 0 surviving Units -> 'draw'
 * - AI battery at 0 surviving Units -> 'victory'
 * - Player battery at 0 surviving Units -> 'defeat'
 * - Otherwise null (match continues)
 */
export function evaluateMatchOutcome(state: InternalMatchState): MatchOutcome | null {
  const playerUnits = state.units.filter((u) => u.side === 'player');
  const aiUnits = state.units.filter((u) => u.side === 'ai');

  // Preserve walking-skeleton fixtures that may only have player units when restored from legacy snapshots
  if (playerUnits.length === 0 || aiUnits.length === 0) {
    return null;
  }

  const playerAlive = playerUnits.filter((u) => u.hp > 0);
  const aiAlive = aiUnits.filter((u) => u.hp > 0);

  let result: MatchResultKind | null = null;
  if (playerAlive.length === 0 && aiAlive.length === 0) {
    result = 'draw';
  } else if (aiAlive.length === 0) {
    result = 'victory';
  } else if (playerAlive.length === 0) {
    result = 'defeat';
  }

  if (result === null) return null;

  return {
    result,
    stats: {
      turnsElapsed: state.turnNumber,
      playerShotsFired: state.playerShotsFired,
      playerHits: state.playerHits,
      aiShotsFired: state.aiShotsFired,
      aiHits: state.aiHits,
      cratersCarved: state.cratersCarved,
      survivingPlayerUnits: playerAlive.map((u) => ({
        id: u.id,
        unitClass: u.unitClass,
        hp: u.hp,
        maxHp: UNIT_PROFILES[u.unitClass].maxHp,
      })),
      seed: state.seed,
    },
  };
}
