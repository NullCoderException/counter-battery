import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  type ClipRiskInfo,
  type ClipRiskReason,
  type FactionView,
  type FriendlyUnitView,
  type SolveAimResult,
  type UnitId,
  type Vec3,
} from '../contracts/sim';
import {
  evaluateParabola,
  normalizeAzimuthDeg,
  type BallisticImpactResult,
} from './ballistics';
import { sampleHeight } from './terrain';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Analytical zero-wind ballistic rough-in for 3D terrain drag (`solveAimForTarget`).
 * Computes canonical compass azimuth (`0° = -Z`, `90° = +X`) and linear `powerPct`
 * required to land at `targetWorldPos` given firing elevation `elevationDeg`.
 */
export function solveAimForTargetImpl(
  view: FactionView,
  unitId: UnitId,
  targetWorldPos: Vec3,
  elevationDeg: number,
): SolveAimResult {
  const unit = view.friendlyUnits.find((u) => u.id === unitId && !u.destroyed);
  if (!unit || !Number.isFinite(elevationDeg)) {
    return { azimuthDeg: 0, powerPct: 0, reachable: false };
  }

  const profile = UNIT_PROFILES[unit.unitClass];
  const clampedElDeg = clamp(
    elevationDeg,
    BALLISTICS_CONFIG.minElevationDeg,
    BALLISTICS_CONFIG.maxElevationDeg,
  );
  const elRad = clampedElDeg * DEG_TO_RAD;
  const originY = sampleHeight(view.terrain.heights, unit.position.x, unit.position.z);

  const dx = targetWorldPos.x - unit.position.x;
  const dz = targetWorldPos.z - unit.position.z;
  const dy = targetWorldPos.y - originY;
  const horizDist = Math.hypot(dx, dz);

  if (horizDist < 1e-4) {
    return {
      azimuthDeg: 0,
      powerPct: BALLISTICS_CONFIG.minPowerPct,
      reachable: false,
    };
  }

  const azimuthDeg = normalizeAzimuthDeg(Math.atan2(dx, -dz) * RAD_TO_DEG);
  const cosEl = Math.cos(elRad);
  const tanEl = Math.tan(elRad);
  const denom = 2 * cosEl * cosEl * (horizDist * tanEl - dy);

  if (denom <= 1e-9) {
    return {
      azimuthDeg,
      powerPct: BALLISTICS_CONFIG.maxPowerPct,
      reachable: false,
    };
  }

  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const requiredSpeed = Math.sqrt((g * horizDist * horizDist) / denom);
  const speedSpan = profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec;
  const rawPowerPct =
    speedSpan > 0
      ? ((requiredSpeed - profile.minMuzzleSpeedMetersPerSec) / speedSpan) * 100
      : 0;

  const reachable =
    rawPowerPct >= BALLISTICS_CONFIG.minPowerPct - 1e-6 &&
    rawPowerPct <= BALLISTICS_CONFIG.maxPowerPct + 1e-6;
  const powerPct = clamp(
    rawPowerPct,
    BALLISTICS_CONFIG.minPowerPct,
    BALLISTICS_CONFIG.maxPowerPct,
  );

  return {
    azimuthDeg,
    powerPct,
    reachable,
  };
}

/**
 * Evaluates intervening ridge clip and friendly/self Splash hazards for a wind-uncorrected
 * gravity parabola preview. `hasSplash` is false for Chaff, which may burst right over a friendly.
 */
export function evaluatePreviewClipRisk(
  view: FactionView,
  unit: FriendlyUnitView,
  origin: Vec3,
  v0: Vec3,
  impact: BallisticImpactResult,
  hasSplash = true,
): ClipRiskInfo {
  const profile = UNIT_PROFILES[unit.unitClass];
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const accel: Vec3 = { x: 0, y: -g, z: 0 };
  const heights = view.terrain.heights;

  let terrainClip = false;
  let terrainClipPoint: Vec3 | null = null;

  if (!impact.outOfBounds && impact.timeSec > 0) {
    const tApex = v0.y / g;

    // 1. Ascending impact: projectile struck terrain before even reaching its apex
    if (impact.timeSec <= tApex + 1e-4) {
      terrainClip = true;
      terrainClipPoint = impact.position;
    }

    // 2. Early front-slope ridge clip: cut short high on an upward-facing ridge wall
    if (!terrainClip && impact.timeSec < tApex * 1.5 && impact.position.y > origin.y + 2.0) {
      const horizSpeed = Math.hypot(v0.x, v0.z);
      if (horizSpeed > 1e-4) {
        const dirX = v0.x / horizSpeed;
        const dirZ = v0.z / horizSpeed;
        const hBack = sampleHeight(
          heights,
          impact.position.x - dirX * 1.5,
          impact.position.z - dirZ * 1.5,
        );
        const hAhead = sampleHeight(
          heights,
          impact.position.x + dirX * 1.5,
          impact.position.z + dirZ * 1.5,
        );
        if ((hAhead - hBack) / 3.0 > 0.15) {
          terrainClip = true;
          terrainClipPoint = impact.position;
        }
      }
    }

    // 3. Grazing ridge crest: arc passes dangerously close (< 1.5 m) over an intervening elevated ridge
    if (!terrainClip) {
      const endCeiling = Math.max(origin.y, impact.position.y);
      const samples = 28;
      let minClearance = Number.POSITIVE_INFINITY;
      let closestCrestPoint: Vec3 | null = null;

      for (let i = 1; i < samples; i += 1) {
        const frac = i / samples;
        if (frac < 0.08 || frac > 0.88) continue;
        const t = impact.timeSec * frac;
        const pt = evaluateParabola(origin, v0, accel, t);
        const terrainH = sampleHeight(heights, pt.x, pt.z);
        if (terrainH > endCeiling + 1.5) {
          const clearance = pt.y - terrainH;
          if (clearance < 1.5 && clearance < minClearance) {
            minClearance = clearance;
            closestCrestPoint = { x: pt.x, y: terrainH, z: pt.z };
          }
        }
      }

      if (closestCrestPoint !== null) {
        terrainClip = true;
        terrainClipPoint = closestCrestPoint;
      }
    }
  }

  let friendlySplash = false;
  if (hasSplash && !impact.outOfBounds) {
    for (const friendly of view.friendlyUnits) {
      if (friendly.destroyed) continue;
      const dist = Math.hypot(
        impact.position.x - friendly.position.x,
        impact.position.y - friendly.position.y,
        impact.position.z - friendly.position.z,
      );
      if (dist <= profile.splashRadiusMeters) {
        friendlySplash = true;
        break;
      }
    }
  }

  let reason: ClipRiskReason = 'none';
  if (terrainClip && friendlySplash) {
    reason = 'both';
  } else if (terrainClip) {
    reason = 'terrain_clip';
  } else if (friendlySplash) {
    reason = 'friendly_splash';
  }

  const hasRisk = terrainClip || friendlySplash;
  const clipPoint = terrainClip
    ? terrainClipPoint
    : friendlySplash
      ? impact.position
      : null;

  return {
    hasRisk,
    reason,
    terrainClip,
    friendlySplash,
    clipPoint,
  };
}
