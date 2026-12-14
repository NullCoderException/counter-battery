import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  type AimPreviewResult,
  type AimSolution,
  type ClipRiskInfo,
  type FactionView,
  type UnitId,
  type UnitProfile,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import {
  intersectSegmentWithCylinder,
  isPointInsideCylinder,
  type UnitHitboxCylinder,
} from './combat';
import { CELL_SIZE, GRID_CELLS, GRID_VERTICES, HALF_WORLD, sampleHeight } from './terrain';

const DEG_TO_RAD = Math.PI / 180;
const MAX_FLIGHT_SEC = 30;
const BISECTION_STEPS = 28;

export interface BallisticImpactResult {
  readonly timeSec: number;
  readonly position: Vec3;
  readonly outOfBounds: boolean;
  readonly directHitUnitId: UnitId | null;
}

export function normalizeAzimuthDeg(azimuthDeg: number): number {
  const wrapped = azimuthDeg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped === 0 ? 0 : wrapped;
}

export function isValidAim(aim: AimSolution): boolean {
  if (
    !Number.isFinite(aim.azimuthDeg) ||
    !Number.isFinite(aim.elevationDeg) ||
    !Number.isFinite(aim.powerPct)
  ) {
    return false;
  }
  if (
    aim.elevationDeg < BALLISTICS_CONFIG.minElevationDeg ||
    aim.elevationDeg > BALLISTICS_CONFIG.maxElevationDeg
  ) {
    return false;
  }
  if (
    aim.powerPct < BALLISTICS_CONFIG.minPowerPct ||
    aim.powerPct > BALLISTICS_CONFIG.maxPowerPct
  ) {
    return false;
  }
  return true;
}

/** Linear `powerPct` [0, 100] -> `[minMuzzleSpeed, maxMuzzleSpeed]`. */
export function computeMuzzleSpeed(profile: UnitProfile, powerPct: number): number {
  const t = powerPct / 100;
  return (
    profile.minMuzzleSpeedMetersPerSec +
    t * (profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec)
  );
}

/**
 * Canonical compass azimuth basis (`0° = -Z`, `90° = +X`, `180° = +Z`, `270° = -X`):
 *   vx = sin(az) * cos(el) * speed
 *   vy = sin(el) * speed
 *   vz = -cos(az) * cos(el) * speed
 */
export function computeInitialVelocity(aim: AimSolution, speed: number): Vec3 {
  const az = normalizeAzimuthDeg(aim.azimuthDeg) * DEG_TO_RAD;
  const el = aim.elevationDeg * DEG_TO_RAD;
  const cosEl = Math.cos(el);
  return {
    x: Math.sin(az) * cosEl * speed,
    y: Math.sin(el) * speed,
    z: -Math.cos(az) * cosEl * speed,
  };
}

export function evaluateParabola(p0: Vec3, v0: Vec3, accel: Vec3, tau: number): Vec3 {
  const halfTauSq = 0.5 * tau * tau;
  return {
    x: p0.x + v0.x * tau + accel.x * halfTauSq,
    y: p0.y + v0.y * tau + accel.y * halfTauSq,
    z: p0.z + v0.z * tau + accel.z * halfTauSq,
  };
}

function clipSlab(
  p0: number,
  dp: number,
  minBound: number,
  maxBound: number,
  tMin: number,
  tMax: number,
): [number, number] | null {
  if (Math.abs(dp) < 1e-12) {
    if (p0 < minBound || p0 > maxBound) return null;
    return [tMin, tMax];
  }
  let t1 = (minBound - p0) / dp;
  let t2 = (maxBound - p0) / dp;
  if (t1 > t2) {
    const tmp = t1;
    t1 = t2;
    t2 = tmp;
  }
  const nextMin = Math.max(tMin, t1);
  const nextMax = Math.min(tMax, t2);
  if (nextMin > nextMax) return null;
  return [nextMin, nextMax];
}

function bisectTerrainImpact(
  p0: Vec3,
  v0: Vec3,
  accel: Vec3,
  heights: Float32Array,
  tLoInitial: number,
  tHiInitial: number,
): number {
  let lo = tLoInitial;
  let hi = tHiInitial;
  for (let i = 0; i < BISECTION_STEPS; i += 1) {
    const mid = 0.5 * (lo + hi);
    const pMid = evaluateParabola(p0, v0, accel, mid);
    const clearance = pMid.y - sampleHeight(heights, pMid.x, pMid.z);
    if (clearance > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

function testTriangleSubSegment(
  p0: Vec3,
  v0: Vec3,
  accel: Vec3,
  heights: Float32Array,
  tStart: number,
  tEnd: number,
): number | null {
  const pA = evaluateParabola(p0, v0, accel, tStart);
  const pB = evaluateParabola(p0, v0, accel, tEnd);
  const fA = pA.y - sampleHeight(heights, pA.x, pA.z);
  const fB = pB.y - sampleHeight(heights, pB.x, pB.z);

  if (tStart === 0 && fA >= -1e-6 && fB > 0) {
    return null;
  }
  if (fA <= 0 && tStart > 0) {
    return tStart;
  }
  if (fB <= 0) {
    return bisectTerrainImpact(p0, v0, accel, heights, tStart, tEnd);
  }
  return null;
}

function checkCellChordImpact(
  p0: Vec3,
  v0: Vec3,
  accel: Vec3,
  heights: Float32Array,
  ix: number,
  iz: number,
  t0: number,
  dt: number,
  sEnter: number,
  sExit: number,
  gx0: number,
  gz0: number,
  dgx: number,
  dgz: number,
): number | null {
  const row0 = iz * GRID_VERTICES;
  const row1 = (iz + 1) * GRID_VERTICES;
  const maxCellH = Math.max(
    heights[row0 + ix] ?? 0,
    heights[row0 + ix + 1] ?? 0,
    heights[row1 + ix] ?? 0,
    heights[row1 + ix + 1] ?? 0,
  );

  const tEnter = t0 + sEnter * dt;
  const tExit = t0 + sExit * dt;
  const yEnter = evaluateParabola(p0, v0, accel, tEnter).y;
  const yExit = evaluateParabola(p0, v0, accel, tExit).y;
  if (Math.min(yEnter, yExit) > maxCellH + 1e-4) {
    return null;
  }

  const uEnter = gx0 + dgx * sEnter - ix;
  const vEnter = gz0 + dgz * sEnter - iz;
  const uExit = gx0 + dgx * sExit - ix;
  const vExit = gz0 + dgz * sExit - iz;

  const sumEnter = uEnter + vEnter;
  const sumExit = uExit + vExit;
  const dSum = sumExit - sumEnter;

  if (Math.abs(dSum) > 1e-12) {
    const alpha = (1 - sumEnter) / dSum;
    if (alpha > 1e-9 && alpha < 1 - 1e-9) {
      const sDiag = sEnter + alpha * (sExit - sEnter);
      const tDiag = t0 + sDiag * dt;
      const firstHit = testTriangleSubSegment(p0, v0, accel, heights, tEnter, tDiag);
      if (firstHit !== null) return firstHit;
      return testTriangleSubSegment(p0, v0, accel, heights, tDiag, tExit);
    }
  }

  return testTriangleSubSegment(p0, v0, accel, heights, tEnter, tExit);
}

/**
 * 2D Amanatides & Woo DDA traversal across the `128x128` grid for chord `[p(t0), p(t0 + dt)]`,
 * splitting each cell along the exact Three.js `u + v = 1` diagonal.
 */
function sweepChordAgainstTerrain(
  p0: Vec3,
  v0: Vec3,
  accel: Vec3,
  heights: Float32Array,
  t0: number,
  dt: number,
  sStart: number,
  sEnd: number,
): number | null {
  const pA = evaluateParabola(p0, v0, accel, t0);
  const pB = evaluateParabola(p0, v0, accel, t0 + dt);
  const gx0 = (pA.x + HALF_WORLD) / CELL_SIZE;
  const gz0 = (pA.z + HALF_WORLD) / CELL_SIZE;
  const gx1 = (pB.x + HALF_WORLD) / CELL_SIZE;
  const gz1 = (pB.z + HALF_WORLD) / CELL_SIZE;
  const dgx = gx1 - gx0;
  const dgz = gz1 - gz0;

  const startGx = gx0 + dgx * sStart;
  const startGz = gz0 + dgz * sStart;
  const endGx = gx0 + dgx * sEnd;
  const endGz = gz0 + dgz * sEnd;

  const stepX = dgx > 0 ? 1 : dgx < 0 ? -1 : 0;
  const stepZ = dgz > 0 ? 1 : dgz < 0 ? -1 : 0;

  let ix = Math.floor(startGx);
  let iz = Math.floor(startGz);
  if (stepX < 0 && startGx === ix && ix > 0) ix -= 1;
  if (stepZ < 0 && startGz === iz && iz > 0) iz -= 1;
  ix = Math.max(0, Math.min(GRID_CELLS - 1, ix));
  iz = Math.max(0, Math.min(GRID_CELLS - 1, iz));

  let endIx = Math.floor(endGx);
  let endIz = Math.floor(endGz);
  if (stepX < 0 && endGx === endIx && endIx > 0) endIx -= 1;
  if (stepZ < 0 && endGz === endIz && endIz > 0) endIz -= 1;
  endIx = Math.max(0, Math.min(GRID_CELLS - 1, endIx));
  endIz = Math.max(0, Math.min(GRID_CELLS - 1, endIz));

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dgx) : Number.POSITIVE_INFINITY;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dgz) : Number.POSITIVE_INFINITY;

  let tMaxX = Number.POSITIVE_INFINITY;
  if (stepX > 0) {
    tMaxX = (ix + 1 - gx0) / dgx;
  } else if (stepX < 0) {
    tMaxX = (ix - gx0) / dgx;
  }

  let tMaxZ = Number.POSITIVE_INFINITY;
  if (stepZ > 0) {
    tMaxZ = (iz + 1 - gz0) / dgz;
  } else if (stepZ < 0) {
    tMaxZ = (iz - gz0) / dgz;
  }

  let sCursor = sStart;
  const maxSteps = GRID_CELLS * 2 + 4;
  for (let iter = 0; iter < maxSteps; iter += 1) {
    const sNext = Math.min(sEnd, tMaxX, tMaxZ);
    const hit = checkCellChordImpact(
      p0,
      v0,
      accel,
      heights,
      ix,
      iz,
      t0,
      dt,
      sCursor,
      sNext,
      gx0,
      gz0,
      dgx,
      dgz,
    );
    if (hit !== null) return hit;

    if (sNext >= sEnd - 1e-12 || (ix === endIx && iz === endIz)) {
      break;
    }

    sCursor = sNext;
    if (tMaxX < tMaxZ) {
      ix += stepX;
      tMaxX += tDeltaX;
    } else if (tMaxZ < tMaxX) {
      iz += stepZ;
      tMaxZ += tDeltaZ;
    } else {
      ix += stepX;
      iz += stepZ;
      tMaxX += tDeltaX;
      tMaxZ += tDeltaZ;
    }

    if (ix < 0 || ix >= GRID_CELLS || iz < 0 || iz >= GRID_CELLS) {
      break;
    }
  }

  return null;
}

export function traceBallisticImpact(
  p0: Vec3,
  v0: Vec3,
  windAccel: Vec2,
  heights: Float32Array,
  unitHitboxes: readonly UnitHitboxCylinder[] = [],
  shooterUnitId: UnitId | null = null,
): BallisticImpactResult {
  const dt = BALLISTICS_CONFIG.fixedStepSec;
  const accel: Vec3 = {
    x: windAccel.x,
    y: -BALLISTICS_CONFIG.gravityMetersPerSecSq,
    z: windAccel.z,
  };
  const maxTicks = Math.ceil(MAX_FLIGHT_SEC / dt);
  let shooterCleared =
    shooterUnitId === null || !unitHitboxes.some((c) => c.unitId === shooterUnitId);

  for (let tick = 0; tick < maxTicks; tick += 1) {
    const t0 = tick * dt;
    const t1 = (tick + 1) * dt;
    const pA = evaluateParabola(p0, v0, accel, t0);
    const pB = evaluateParabola(p0, v0, accel, t1);

    const xClip = clipSlab(pA.x, pB.x - pA.x, -HALF_WORLD, HALF_WORLD, 0, 1);
    const xzClip = xClip
      ? clipSlab(pA.z, pB.z - pA.z, -HALF_WORLD, HALF_WORLD, xClip[0], xClip[1])
      : null;

    if (!xzClip) {
      return {
        timeSec: t0,
        position: pA,
        outOfBounds: true,
        directHitUnitId: null,
      };
    }

    const [sStart, sEnd] = xzClip;
    const terrainHit = sweepChordAgainstTerrain(p0, v0, accel, heights, t0, dt, sStart, sEnd);

    let earliestUnitHit: { timeSec: number; unitId: UnitId } | null = null;
    if (unitHitboxes.length > 0) {
      const pStart = evaluateParabola(p0, v0, accel, t0 + sStart * dt);
      for (const cyl of unitHitboxes) {
        if (cyl.unitId === shooterUnitId && !shooterCleared) {
          const interval = intersectSegmentWithCylinder(pA, pB, sStart, sEnd, cyl);
          if (isPointInsideCylinder(pStart, cyl)) {
            if (!interval || interval[1] < sEnd - 1e-9) {
              shooterCleared = true;
            }
            continue;
          }
          shooterCleared = true;
          if (!interval) continue;
          const hitTime = t0 + interval[0] * dt;
          if (!earliestUnitHit || hitTime < earliestUnitHit.timeSec) {
            earliestUnitHit = { timeSec: hitTime, unitId: cyl.unitId };
          }
          continue;
        }

        const interval = intersectSegmentWithCylinder(pA, pB, sStart, sEnd, cyl);
        if (!interval) continue;
        const hitTime = t0 + interval[0] * dt;
        if (!earliestUnitHit || hitTime < earliestUnitHit.timeSec) {
          earliestUnitHit = { timeSec: hitTime, unitId: cyl.unitId };
        }
      }
    }

    if (earliestUnitHit !== null && (terrainHit === null || earliestUnitHit.timeSec <= terrainHit)) {
      return {
        timeSec: earliestUnitHit.timeSec,
        position: evaluateParabola(p0, v0, accel, earliestUnitHit.timeSec),
        outOfBounds: false,
        directHitUnitId: earliestUnitHit.unitId,
      };
    }

    if (terrainHit !== null) {
      const hitPos = evaluateParabola(p0, v0, accel, terrainHit);
      return {
        timeSec: terrainHit,
        position: {
          x: hitPos.x,
          y: sampleHeight(heights, hitPos.x, hitPos.z),
          z: hitPos.z,
        },
        outOfBounds: false,
        directHitUnitId: null,
      };
    }

    if (sEnd < 1 - 1e-12) {
      const exitTime = t0 + sEnd * dt;
      return {
        timeSec: exitTime,
        position: evaluateParabola(p0, v0, accel, exitTime),
        outOfBounds: true,
        directHitUnitId: null,
      };
    }
  }

  const endPos = evaluateParabola(p0, v0, accel, MAX_FLIGHT_SEC);
  return {
    timeSec: MAX_FLIGHT_SEC,
    position: endPos,
    outOfBounds: true,
    directHitUnitId: null,
  };
}

export function computeAimPreview(
  view: FactionView,
  unitId: UnitId,
  aim: AimSolution,
): AimPreviewResult {
  const unit = view.friendlyUnits.find((u) => u.id === unitId);
  const noRisk: ClipRiskInfo = {
    hasRisk: false,
    reason: 'none',
    terrainClip: false,
    friendlySplash: false,
    clipPoint: null,
  };

  if (!unit || !isValidAim(aim)) {
    return {
      points: [],
      landingPoint: null,
      outOfBounds: false,
      clipRisk: noRisk,
      salvoDispersionRadiusMeters: null,
    };
  }

  const profile = UNIT_PROFILES[unit.unitClass];
  const speed = computeMuzzleSpeed(profile, aim.powerPct);
  const v0 = computeInitialVelocity(aim, speed);
  const zeroWind: Vec2 = { x: 0, z: 0 };
  const accel: Vec3 = { x: 0, y: -BALLISTICS_CONFIG.gravityMetersPerSecSq, z: 0 };
  const origin: Vec3 = {
    x: unit.position.x,
    y: sampleHeight(view.terrain.heights, unit.position.x, unit.position.z),
    z: unit.position.z,
  };

  const impact = traceBallisticImpact(origin, v0, zeroWind, view.terrain.heights);
  const sampleCount = Math.max(12, Math.min(80, Math.ceil(impact.timeSec * 20)));
  const points: Vec3[] = [];
  for (let i = 0; i <= sampleCount; i += 1) {
    const t = (impact.timeSec * i) / sampleCount;
    points.push(i === sampleCount ? impact.position : evaluateParabola(origin, v0, accel, t));
  }

  let friendlySplash = false;
  if (!impact.outOfBounds) {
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

  const clipRisk: ClipRiskInfo = {
    hasRisk: friendlySplash,
    reason: friendlySplash ? 'friendly_splash' : 'none',
    terrainClip: false,
    friendlySplash,
    clipPoint: friendlySplash ? impact.position : null,
  };

  return {
    points,
    landingPoint: impact.outOfBounds ? null : impact.position,
    outOfBounds: impact.outOfBounds,
    clipRisk,
    salvoDispersionRadiusMeters: unit.unitClass === 'mlrs' ? profile.splashRadiusMeters : null,
  };
}
