import {
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  SPAWN_FAIRNESS_CONFIG,
  UNIT_PROFILES,
  type BattlefieldArchetype,
  type DeploymentZoneIntel,
  type UnitClass,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import {
  computeInitialVelocity,
  computeMuzzleSpeed,
  evaluateParabola,
  normalizeAzimuthDeg,
  traceBallisticImpact,
} from './ballistics';
import { createPrng, type Prng } from './prng';
import { CELL_SIZE, GRID_CELLS, GRID_VERTICES, HALF_WORLD, sampleHeight } from './terrain';
import {
  computeCellSlopeTanSq,
  deriveSubSeed,
  generateHeightmap,
  pickBattlefieldArchetype,
} from './terrain-gen';

export interface BatterySpawns {
  readonly howitzer: Vec2;
  readonly mlrs: Vec2;
}

export interface GeneratedBattlefield {
  readonly archetype: BattlefieldArchetype;
  readonly heights: Float32Array;
  readonly northSpawns: BatterySpawns;
  readonly southSpawns: BatterySpawns;
  readonly northDeploymentZone: DeploymentZoneIntel;
  readonly southDeploymentZone: DeploymentZoneIntel;
  readonly usedGoldenFallback: boolean;
}

const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord; // -120
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord; // 120
const PLAYABLE_MIN_CELL = Math.round((PLAYABLE_MIN + HALF_WORLD) / CELL_SIZE); // 4
const PLAYABLE_MAX_CELL = Math.round((PLAYABLE_MAX + HALF_WORLD) / CELL_SIZE) - 1; // 123
const SPAWN_MIN = PLAYABLE_MIN + SPAWN_FAIRNESS_CONFIG.playableInsetMeters; // -108
const SPAWN_MAX = PLAYABLE_MAX - SPAWN_FAIRNESS_CONFIG.playableInsetMeters; // 108
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const ZERO_WIND: Vec2 = { x: 0, z: 0 };
const MAX_TRAVERSABLE_TAN_SQ = Math.pow(
  Math.tan(BATTLEFIELD_CONFIG.maxTraversableSlopeDeg * DEG_TO_RAD),
  2,
);
const MAX_PAD_TAN_SQ = Math.pow(
  Math.tan(SPAWN_FAIRNESS_CONFIG.spawnPadMaxSlopeDeg * DEG_TO_RAD),
  2,
);

/** Unit-tested golden fallback seeds per archetype (guaranteed valid on reroll 0). */
const GOLDEN_FALLBACK_SEEDS: Readonly<Record<BattlefieldArchetype, number>> = {
  central_ridge_passes: 330001,
  twin_ridges_valley: 330002,
  rolling_highlands: 330003,
};

const CLEARANCE_CANDIDATE_ELEVATIONS = [45, 55, 65, 72, 75, 35, 25, 18] as const;

interface CandidatePoint {
  readonly ix: number;
  readonly iz: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface ScootRoomResult {
  readonly areaSqMeters: number;
  readonly hasSeparatedEscapePair: boolean;
}

function computeSteepPlayableFraction(slopeTanSq: Float32Array): number {
  let steep = 0;
  let total = 0;
  for (let iz = PLAYABLE_MIN_CELL; iz <= PLAYABLE_MAX_CELL; iz += 1) {
    const row = iz * GRID_CELLS;
    for (let ix = PLAYABLE_MIN_CELL; ix <= PLAYABLE_MAX_CELL; ix += 1) {
      total += 1;
      if (slopeTanSq[row + ix]! > MAX_TRAVERSABLE_TAN_SQ) {
        steep += 1;
      }
    }
  }
  return steep / total;
}

function isSpawnPadValid(slopeTanSq: Float32Array, x: number, z: number): boolean {
  const radius = SPAWN_FAIRNESS_CONFIG.spawnPadRadiusMeters;
  const radiusSq = radius * radius;
  const minIx = Math.max(0, Math.floor((x - radius + HALF_WORLD) / CELL_SIZE));
  const maxIx = Math.min(GRID_CELLS - 1, Math.floor((x + radius + HALF_WORLD) / CELL_SIZE));
  const minIz = Math.max(0, Math.floor((z - radius + HALF_WORLD) / CELL_SIZE));
  const maxIz = Math.min(GRID_CELLS - 1, Math.floor((z + radius + HALF_WORLD) / CELL_SIZE));

  for (let iz = minIz; iz <= maxIz; iz += 1) {
    const cz = -HALF_WORLD + (iz + 0.5) * CELL_SIZE;
    const dz = cz - z;
    const dzSq = dz * dz;
    const row = iz * GRID_CELLS;
    for (let ix = minIx; ix <= maxIx; ix += 1) {
      const cx = -HALF_WORLD + (ix + 0.5) * CELL_SIZE;
      const dx = cx - x;
      if (dx * dx + dzSq <= radiusSq) {
        if (slopeTanSq[row + ix]! > MAX_PAD_TAN_SQ) {
          return false;
        }
      }
    }
  }
  return true;
}

function pickRandomValidPad(
  prng: Prng,
  heights: Float32Array,
  slopes: Float32Array,
  zMin: number,
  zMax: number,
  padCache: Map<number, boolean>,
): CandidatePoint | null {
  const xSpan = SPAWN_MAX - SPAWN_MIN;
  const zSpan = zMax - zMin;
  for (let tries = 0; tries < 48; tries += 1) {
    // Snap to 2 m grid centers for crisp pad validation caching
    const x = SPAWN_MIN + Math.floor(prng.next() * (xSpan / 2 + 1)) * 2;
    const z = zMin + Math.floor(prng.next() * (zSpan / 2 + 1)) * 2;
    const ix = Math.floor((x + HALF_WORLD) / CELL_SIZE);
    const iz = Math.floor((z + HALF_WORLD) / CELL_SIZE);
    const key = iz * GRID_CELLS + ix;
    let ok = padCache.get(key);
    if (ok === undefined) {
      ok = isSpawnPadValid(slopes, x, z);
      padCache.set(key, ok);
    }
    if (ok) {
      return { ix, iz, x, y: sampleHeight(heights, x, z), z };
    }
  }
  return null;
}

function pickRandomPair(
  prng: Prng,
  heights: Float32Array,
  slopes: Float32Array,
  zMin: number,
  zMax: number,
  padCache: Map<number, boolean>,
): [CandidatePoint, CandidatePoint] | null {
  const minS = SPAWN_FAIRNESS_CONFIG.friendlyUnitMinSpacingMeters;
  const maxS = SPAWN_FAIRNESS_CONFIG.friendlyUnitMaxSpacingMeters;

  for (let tries = 0; tries < 16; tries += 1) {
    const a = pickRandomValidPad(prng, heights, slopes, zMin, zMax, padCache);
    if (!a) return null;

    // Sample partner directly inside the [45, 65] m annulus around `a`
    for (let pTry = 0; pTry < 24; pTry += 1) {
      const dist = minS + prng.next() * (maxS - minS);
      const angle = prng.next() * Math.PI * 2;
      const bx = Math.round((a.x + Math.cos(angle) * dist) / 2) * 2;
      const bz = Math.round((a.z + Math.sin(angle) * dist) / 2) * 2;
      if (bx < SPAWN_MIN || bx > SPAWN_MAX || bz < zMin || bz > zMax) continue;
      const actualDist = Math.hypot(bx - a.x, bz - a.z);
      if (actualDist < minS || actualDist > maxS) continue;

      const bIx = Math.floor((bx + HALF_WORLD) / CELL_SIZE);
      const bIz = Math.floor((bz + HALF_WORLD) / CELL_SIZE);
      const bKey = bIz * GRID_CELLS + bIx;
      let ok = padCache.get(bKey);
      if (ok === undefined) {
        ok = isSpawnPadValid(slopes, bx, bz);
        padCache.set(bKey, ok);
      }
      if (ok) {
        return [a, { ix: bIx, iz: bIz, x: bx, y: sampleHeight(heights, bx, bz), z: bz }];
      }
    }
  }
  return null;
}

// Reusable scratch buffers for zero-GC BFS/Dijkstra Scoot room checks
const scootDistBuf = new Float32Array(GRID_CELLS * GRID_CELLS);
const heapIdxBuf = new Int32Array(GRID_CELLS * GRID_CELLS);
const heapDistBuf = new Float32Array(GRID_CELLS * GRID_CELLS);

function evaluateScootRoom(
  heights: Float32Array,
  slopeTanSq: Float32Array,
  spawn: Vec2,
  unitClass: UnitClass,
): ScootRoomResult {
  const profile = UNIT_PROFILES[unitClass];
  const budget = profile.movementBudgetMeters;
  const lockResetRadius = profile.scootClearanceDistanceMeters;
  const lockResetRadiusSq = lockResetRadius * lockResetRadius;

  const startIx = Math.min(
    PLAYABLE_MAX_CELL,
    Math.max(PLAYABLE_MIN_CELL, Math.floor((spawn.x + HALF_WORLD) / CELL_SIZE)),
  );
  const startIz = Math.min(
    PLAYABLE_MAX_CELL,
    Math.max(PLAYABLE_MIN_CELL, Math.floor((spawn.z + HALF_WORLD) / CELL_SIZE)),
  );
  const startIdx = startIz * GRID_CELLS + startIx;
  if (slopeTanSq[startIdx]! > MAX_TRAVERSABLE_TAN_SQ) {
    return { areaSqMeters: 0, hasSeparatedEscapePair: false };
  }

  // Only reset the bounding window around the spawn that could possibly be reached
  const cellSpan = Math.ceil(budget / CELL_SIZE) + 2;
  const winMinIx = Math.max(PLAYABLE_MIN_CELL, startIx - cellSpan);
  const winMaxIx = Math.min(PLAYABLE_MAX_CELL, startIx + cellSpan);
  const winMinIz = Math.max(PLAYABLE_MIN_CELL, startIz - cellSpan);
  const winMaxIz = Math.min(PLAYABLE_MAX_CELL, startIz + cellSpan);

  for (let iz = winMinIz; iz <= winMaxIz; iz += 1) {
    const row = iz * GRID_CELLS;
    for (let ix = winMinIx; ix <= winMaxIx; ix += 1) {
      scootDistBuf[row + ix] = Number.POSITIVE_INFINITY;
    }
  }

  let heapSize = 0;
  const push = (idx: number, d: number): void => {
    let i = heapSize;
    heapSize += 1;
    heapIdxBuf[i] = idx;
    heapDistBuf[i] = d;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapDistBuf[p]! <= heapDistBuf[i]!) break;
      const ti = heapIdxBuf[p]!;
      const td = heapDistBuf[p]!;
      heapIdxBuf[p] = heapIdxBuf[i]!;
      heapDistBuf[p] = heapDistBuf[i]!;
      heapIdxBuf[i] = ti;
      heapDistBuf[i] = td;
      i = p;
    }
  };
  const pop = (): number => {
    const top = heapIdxBuf[0]!;
    heapSize -= 1;
    if (heapSize > 0) {
      heapIdxBuf[0] = heapIdxBuf[heapSize]!;
      heapDistBuf[0] = heapDistBuf[heapSize]!;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heapSize && heapDistBuf[l]! < heapDistBuf[smallest]!) smallest = l;
        if (r < heapSize && heapDistBuf[r]! < heapDistBuf[smallest]!) smallest = r;
        if (smallest === i) break;
        const ti = heapIdxBuf[smallest]!;
        const td = heapDistBuf[smallest]!;
        heapIdxBuf[smallest] = heapIdxBuf[i]!;
        heapDistBuf[smallest] = heapDistBuf[i]!;
        heapIdxBuf[i] = ti;
        heapDistBuf[i] = td;
        i = smallest;
      }
    }
    return top;
  };

  scootDistBuf[startIdx] = 0;
  push(startIdx, 0);

  const horizOrthSq = CELL_SIZE * CELL_SIZE;
  const horizDiagSq = CELL_SIZE * CELL_SIZE * 2;
  const dirs = [
    [-1, 0, horizOrthSq],
    [1, 0, horizOrthSq],
    [0, -1, horizOrthSq],
    [0, 1, horizOrthSq],
    [-1, -1, horizDiagSq],
    [1, -1, horizDiagSq],
    [-1, 1, horizDiagSq],
    [1, 1, horizDiagSq],
  ] as const;

  let reachableCells = 0;
  const escapeAngles: number[] = [];

  while (heapSize > 0) {
    const cur = pop();
    const curD = scootDistBuf[cur]!;
    if (curD > budget) continue;

    reachableCells += 1;
    const cxIdx = cur % GRID_CELLS;
    const czIdx = (cur - cxIdx) / GRID_CELLS;
    const cx = -HALF_WORLD + (cxIdx + 0.5) * CELL_SIZE;
    const cz = -HALF_WORLD + (czIdx + 0.5) * CELL_SIZE;
    // Exact barycentric height at cell center (u=0.5, v=0.5 lies on b-d diagonal)
    const cy = 0.5 * (heights[czIdx * GRID_VERTICES + cxIdx + 1]! + heights[(czIdx + 1) * GRID_VERTICES + cxIdx]!);

    const dxSpawn = cx - spawn.x;
    const dzSpawn = cz - spawn.z;
    if (dxSpawn * dxSpawn + dzSpawn * dzSpawn >= lockResetRadiusSq) {
      escapeAngles.push(Math.atan2(dxSpawn, -dzSpawn) * RAD_TO_DEG);
    }

    for (let k = 0; k < dirs.length; k += 1) {
      const [dx, dz, horizSq] = dirs[k]!;
      const nx = cxIdx + dx;
      const nz = czIdx + dz;
      if (nx < winMinIx || nx > winMaxIx || nz < winMinIz || nz > winMaxIz) continue;
      const nIdx = nz * GRID_CELLS + nx;
      if (slopeTanSq[nIdx]! > MAX_TRAVERSABLE_TAN_SQ) continue;
      const wy =
        0.5 * (heights[nz * GRID_VERTICES + nx + 1]! + heights[(nz + 1) * GRID_VERTICES + nx]!);
      const dy = wy - cy;
      const nd = curD + Math.sqrt(horizSq + dy * dy);
      if (nd <= budget && nd < scootDistBuf[nIdx]!) {
        scootDistBuf[nIdx] = nd;
        push(nIdx, nd);
      }
    }
  }

  let hasSeparatedEscapePair = false;
  if (escapeAngles.length >= SPAWN_FAIRNESS_CONFIG.minLockResetEscapePoints) {
    const minSep = SPAWN_FAIRNESS_CONFIG.minLockResetEscapeAzimuthSeparationDeg;
    outer: for (let i = 0; i < escapeAngles.length; i += 1) {
      const ai = escapeAngles[i]!;
      for (let j = i + 1; j < escapeAngles.length; j += 1) {
        const diff = Math.abs(escapeAngles[j]! - ai);
        if (Math.min(diff, 360 - diff) >= minSep) {
          hasSeparatedEscapePair = true;
          break outer;
        }
      }
    }
  }

  return {
    areaSqMeters: reachableCells * CELL_SIZE * CELL_SIZE,
    hasSeparatedEscapePair,
  };
}

function hasUnobstructedZeroWindShot(
  heights: Float32Array,
  origin: Vec3,
  unitClass: UnitClass,
  target: Vec3,
): boolean {
  const profile = UNIT_PROFILES[unitClass];
  const dx = target.x - origin.x;
  const dz = target.z - origin.z;
  const range = Math.sqrt(dx * dx + dz * dz);
  if (range < 1) return false;
  const dy = target.y - origin.y;
  const azDeg = normalizeAzimuthDeg(Math.atan2(dx, -dz) * RAD_TO_DEG);
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const accel: Vec3 = { x: 0, y: -g, z: 0 };
  const speedSpan = profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec;

  for (let i = 0; i < CLEARANCE_CANDIDATE_ELEVATIONS.length; i += 1) {
    const elDeg = CLEARANCE_CANDIDATE_ELEVATIONS[i]!;
    const el = elDeg * DEG_TO_RAD;
    const cosEl = Math.cos(el);
    const denom = range * Math.tan(el) - dy;
    if (denom <= 0.01) continue;
    const vSq = (g * range * range) / (2 * cosEl * cosEl * denom);
    if (vSq <= 0) continue;
    const speed = Math.sqrt(vSq);
    const powerPct = ((speed - profile.minMuzzleSpeedMetersPerSec) / speedSpan) * 100;
    if (powerPct < 0 || powerPct > SPAWN_FAIRNESS_CONFIG.clearanceMaxPowerPct) continue;

    const v0 = computeInitialVelocity(
      { azimuthDeg: azDeg, elevationDeg: elDeg, powerPct },
      speed,
    );

    // Fast coarse clearance pre-check (rejects ridge-blocked elevations without full DDA)
    const flightTime = range / (speed * cosEl);
    let coarseBlocked = false;
    const coarseSteps = 18;
    for (let s = 1; s < coarseSteps; s += 1) {
      const t = (flightTime * s) / coarseSteps;
      const p = evaluateParabola(origin, v0, accel, t);
      if (p.y <= sampleHeight(heights, p.x, p.z)) {
        coarseBlocked = true;
        break;
      }
    }
    if (coarseBlocked) continue;

    // Exact authoritative continuous DDA confirmation
    const impact = traceBallisticImpact(origin, v0, ZERO_WIND, heights);
    if (!impact.outOfBounds) {
      const ex = impact.position.x - target.x;
      const ez = impact.position.z - target.z;
      if (ex * ex + ez * ez <= 6.25) {
        return true;
      }
    }
  }
  return false;
}

function hasForwardLipClearance(
  heights: Float32Array,
  origin: Vec3,
  unitClass: UnitClass,
  forwardAzimuthDeg: number,
  opposingZoneCenter: Vec2,
): boolean {
  const profile = UNIT_PROFILES[unitClass];
  const elDeg = SPAWN_FAIRNESS_CONFIG.muzzleForwardArcDeg;
  const minClear = SPAWN_FAIRNESS_CONFIG.muzzleForwardClearanceMeters;
  const speed = computeMuzzleSpeed(profile, 50);

  const dxZone = opposingZoneCenter.x - origin.x;
  const dzZone = opposingZoneCenter.z - origin.z;
  const azToZone = normalizeAzimuthDeg(Math.atan2(dxZone, -dzZone) * RAD_TO_DEG);

  const azimuths = [forwardAzimuthDeg, azToZone];
  for (const azDeg of azimuths) {
    const v0 = computeInitialVelocity({ azimuthDeg: azDeg, elevationDeg: elDeg, powerPct: 50 }, speed);
    const impact = traceBallisticImpact(origin, v0, ZERO_WIND, heights);
    if (!impact.outOfBounds) {
      const horiz = Math.hypot(impact.position.x - origin.x, impact.position.z - origin.z);
      if (horiz < minClear) {
        return false;
      }
    }
  }
  return true;
}

function sampleDeploymentZoneCenter(
  prng: Prng,
  unitA: Vec2,
  unitB: Vec2,
): Vec2 {
  const maxDist =
    COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters -
    COUNTER_BATTERY_CONFIG.deploymentZoneInteriorMarginMeters; // 57 m
  const maxDistSq = maxDist * maxDist;

  // Tight bounding box of intersection of two 57m disks clamped to playable bounds [-120, 120]
  const minX = Math.max(PLAYABLE_MIN, Math.max(unitA.x, unitB.x) - maxDist);
  const maxX = Math.min(PLAYABLE_MAX, Math.min(unitA.x, unitB.x) + maxDist);
  const minZ = Math.max(PLAYABLE_MIN, Math.max(unitA.z, unitB.z) - maxDist);
  const maxZ = Math.min(PLAYABLE_MAX, Math.min(unitA.z, unitB.z) + maxDist);

  for (let attempt = 0; attempt < 64; attempt += 1) {
    const cx = minX + prng.next() * (maxX - minX);
    const cz = minZ + prng.next() * (maxZ - minZ);
    const dASq = (cx - unitA.x) * (cx - unitA.x) + (cz - unitA.z) * (cz - unitA.z);
    if (dASq > maxDistSq) continue;
    const dBSq = (cx - unitB.x) * (cx - unitB.x) + (cz - unitB.z) * (cz - unitB.z);
    if (dBSq > maxDistSq) continue;
    return { x: cx, z: cz };
  }

  // Deterministic guaranteed midpoint fallback (always <= 32.5 m <= 57 m from both units)
  return {
    x: Math.max(PLAYABLE_MIN, Math.min(PLAYABLE_MAX, 0.5 * (unitA.x + unitB.x))),
    z: Math.max(PLAYABLE_MIN, Math.min(PLAYABLE_MAX, 0.5 * (unitA.z + unitB.z))),
  };
}

function sampleDeploymentZonePoints(center: Vec2, radius: number, heights: Float32Array): Vec3[] {
  const pts: Vec3[] = [];
  const add = (x: number, z: number): void => {
    if (x >= PLAYABLE_MIN && x <= PLAYABLE_MAX && z >= PLAYABLE_MIN && z <= PLAYABLE_MAX) {
      pts.push({ x, y: sampleHeight(heights, x, z), z });
    }
  };
  add(center.x, center.z);
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3;
    add(center.x + Math.cos(a) * radius * 0.45, center.z + Math.sin(a) * radius * 0.45);
  }
  for (let i = 0; i < 12; i += 1) {
    const a = (i * Math.PI) / 6;
    add(center.x + Math.cos(a) * radius * 0.82, center.z + Math.sin(a) * radius * 0.82);
  }
  return pts;
}

function assignBatteryRoles(
  pair: readonly [CandidatePoint, CandidatePoint],
  opposingPair: readonly [CandidatePoint, CandidatePoint],
  forwardSign: 1 | -1,
): { howitzer: CandidatePoint; mlrs: CandidatePoint } | null {
  const maxMlrsRange = SPAWN_FAIRNESS_CONFIG.mlrsMaxTargetRangeMeters;
  const minDistToOpp = (p: CandidatePoint): number =>
    Math.min(
      Math.hypot(p.x - opposingPair[0].x, p.z - opposingPair[0].z),
      Math.hypot(p.x - opposingPair[1].x, p.z - opposingPair[1].z),
    );

  // Assign MLRS to the forward-capable slot (larger forwardSign * z) when depths differ
  const [p0, p1] = pair;
  const p0Forward = p0.z * forwardSign >= p1.z * forwardSign;
  const preferredOrder: readonly [CandidatePoint, CandidatePoint][] = p0Forward
    ? [
        [p1, p0],
        [p0, p1],
      ]
    : [
        [p0, p1],
        [p1, p0],
      ];

  for (const [how, mlrs] of preferredOrder) {
    if (minDistToOpp(mlrs) <= maxMlrsRange) {
      return { howitzer: how, mlrs };
    }
  }
  return null;
}

function tryPlaceOnHeightmap(
  heights: Float32Array,
  slopes: Float32Array,
  prng: Prng,
): Omit<GeneratedBattlefield, 'archetype' | 'heights' | 'usedGoldenFallback'> | null {
  if (computeSteepPlayableFraction(slopes) > SPAWN_FAIRNESS_CONFIG.maxSteepPlayableCellFraction) {
    return null;
  }

  // -Z (North) candidates in [-108, -42], +Z (South) candidates in [42, +108]
  const padCache = new Map<number, boolean>();

  const scootCache = new Map<string, ScootRoomResult>();
  const getScoot = (p: CandidatePoint, unitClass: UnitClass): ScootRoomResult => {
    const key = `${unitClass}:${p.ix},${p.iz}`;
    let cached = scootCache.get(key);
    if (!cached) {
      cached = evaluateScootRoom(heights, slopes, p, unitClass);
      scootCache.set(key, cached);
    }
    return cached;
  };

  const minOppSep = SPAWN_FAIRNESS_CONFIG.opposingUnitMinSeparationMeters;
  const maxElevDiff = SPAWN_FAIRNESS_CONFIG.maxBatteryMeanElevationDiffMeters;
  const dzRadius = COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters;

  for (let attempt = 0; attempt < SPAWN_FAIRNESS_CONFIG.maxSpawnAttemptsPerHeightmap; attempt += 1) {
    const northPair = pickRandomPair(prng, heights, slopes, SPAWN_MIN, -42, padCache);
    if (!northPair) continue;
    const southPair = pickRandomPair(prng, heights, slopes, 42, SPAWN_MAX, padCache);
    if (!southPair) continue;

    // Elevation parity <= 8 m
    const northMeanY = 0.5 * (northPair[0].y + northPair[1].y);
    const southMeanY = 0.5 * (southPair[0].y + southPair[1].y);
    if (Math.abs(northMeanY - southMeanY) > maxElevDiff) continue;

    // Opposing separation >= 140 m across all 4 pairs
    let sepOk = true;
    for (let i = 0; i < 2 && sepOk; i += 1) {
      for (let j = 0; j < 2; j += 1) {
        const d = Math.hypot(
          northPair[i]!.x - southPair[j]!.x,
          northPair[i]!.z - southPair[j]!.z,
        );
        if (d < minOppSep) {
          sepOk = false;
          break;
        }
      }
    }
    if (!sepOk) continue;

    // Assign MLRS to forward-capable slot with <= 200 m reach
    const nRoles = assignBatteryRoles(northPair, southPair, 1);
    if (!nRoles) continue;
    const sRoles = assignBatteryRoles(southPair, northPair, -1);
    if (!sRoles) continue;

    // BFS Scoot room + >= 2 lock-reset escape points separated by >= 60°
    const scootChecks: readonly [CandidatePoint, UnitClass][] = [
      [nRoles.howitzer, 'howitzer'],
      [nRoles.mlrs, 'mlrs'],
      [sRoles.howitzer, 'howitzer'],
      [sRoles.mlrs, 'mlrs'],
    ];
    let scootOk = true;
    for (const [pt, cls] of scootChecks) {
      const res = getScoot(pt, cls);
      if (
        res.areaSqMeters < SPAWN_FAIRNESS_CONFIG.minScootAreaSqMeters[cls] ||
        !res.hasSeparatedEscapePair
      ) {
        scootOk = false;
        break;
      }
    }
    if (!scootOk) continue;

    // Sample Turn 1 60 m Deployment Zones (North sees South zone; South sees North zone)
    const northDzCenter = sampleDeploymentZoneCenter(prng, sRoles.howitzer, sRoles.mlrs);
    const southDzCenter = sampleDeploymentZoneCenter(prng, nRoles.howitzer, nRoles.mlrs);

    // 45° forward lip clearance >= 25 m horizontally
    if (
      !hasForwardLipClearance(heights, nRoles.howitzer, 'howitzer', 180, northDzCenter) ||
      !hasForwardLipClearance(heights, nRoles.mlrs, 'mlrs', 180, northDzCenter) ||
      !hasForwardLipClearance(heights, sRoles.howitzer, 'howitzer', 0, southDzCenter) ||
      !hasForwardLipClearance(heights, sRoles.mlrs, 'mlrs', 0, southDzCenter)
    ) {
      continue;
    }

    // Zero-wind analytical ballistic clearance: Howitzer -> both opposing Units
    if (
      !hasUnobstructedZeroWindShot(heights, nRoles.howitzer, 'howitzer', sRoles.howitzer) ||
      !hasUnobstructedZeroWindShot(heights, nRoles.howitzer, 'howitzer', sRoles.mlrs) ||
      !hasUnobstructedZeroWindShot(heights, sRoles.howitzer, 'howitzer', nRoles.howitzer) ||
      !hasUnobstructedZeroWindShot(heights, sRoles.howitzer, 'howitzer', nRoles.mlrs)
    ) {
      continue;
    }

    // MLRS -> at least 1 opposing Unit
    const nMlrsHitsOpp =
      hasUnobstructedZeroWindShot(heights, nRoles.mlrs, 'mlrs', sRoles.howitzer) ||
      hasUnobstructedZeroWindShot(heights, nRoles.mlrs, 'mlrs', sRoles.mlrs);
    if (!nMlrsHitsOpp) continue;

    const sMlrsHitsOpp =
      hasUnobstructedZeroWindShot(heights, sRoles.mlrs, 'mlrs', nRoles.howitzer) ||
      hasUnobstructedZeroWindShot(heights, sRoles.mlrs, 'mlrs', nRoles.mlrs);
    if (!sMlrsHitsOpp) continue;

    // MLRS -> >= 50% of sample points inside opposing Deployment Zone
    const nDzPts = sampleDeploymentZonePoints(northDzCenter, dzRadius, heights);
    const nNeeded = Math.ceil(
      nDzPts.length * SPAWN_FAIRNESS_CONFIG.mlrsDeploymentZoneMinReachableFraction,
    );
    let nHits = 0;
    for (let i = 0; i < nDzPts.length; i += 1) {
      if (hasUnobstructedZeroWindShot(heights, nRoles.mlrs, 'mlrs', nDzPts[i]!)) {
        nHits += 1;
      }
      if (nHits >= nNeeded) break;
      if (nHits + (nDzPts.length - 1 - i) < nNeeded) break;
    }
    if (nHits < nNeeded) continue;

    const sDzPts = sampleDeploymentZonePoints(southDzCenter, dzRadius, heights);
    const sNeeded = Math.ceil(
      sDzPts.length * SPAWN_FAIRNESS_CONFIG.mlrsDeploymentZoneMinReachableFraction,
    );
    let sHits = 0;
    for (let i = 0; i < sDzPts.length; i += 1) {
      if (hasUnobstructedZeroWindShot(heights, sRoles.mlrs, 'mlrs', sDzPts[i]!)) {
        sHits += 1;
      }
      if (sHits >= sNeeded) break;
      if (sHits + (sDzPts.length - 1 - i) < sNeeded) break;
    }
    if (sHits < sNeeded) continue;

    return {
      northSpawns: {
        howitzer: { x: nRoles.howitzer.x, z: nRoles.howitzer.z },
        mlrs: { x: nRoles.mlrs.x, z: nRoles.mlrs.z },
      },
      southSpawns: {
        howitzer: { x: sRoles.howitzer.x, z: sRoles.howitzer.z },
        mlrs: { x: sRoles.mlrs.x, z: sRoles.mlrs.z },
      },
      northDeploymentZone: {
        id: 'deploy-zone-south',
        center: northDzCenter,
        radiusMeters: dzRadius,
        createdOnTurn: 1,
      },
      southDeploymentZone: {
        id: 'deploy-zone-north',
        center: southDzCenter,
        radiusMeters: dzRadius,
        createdOnTurn: 1,
      },
    };
  }

  return null;
}

function generateWithRetries(
  seed: number,
  archetype: BattlefieldArchetype,
): GeneratedBattlefield | null {
  for (let reroll = 0; reroll < SPAWN_FAIRNESS_CONFIG.maxHeightmapRerolls; reroll += 1) {
    const heights = generateHeightmap(seed, archetype, reroll);
    const slopeTanSq = computeCellSlopeTanSq(heights);
    const spawnPrng = createPrng(deriveSubSeed(seed, reroll * 97 + 13));
    const placed = tryPlaceOnHeightmap(heights, slopeTanSq, spawnPrng);
    if (placed) {
      return {
        archetype,
        heights,
        ...placed,
        usedGoldenFallback: false,
      };
    }
  }
  return null;
}

/**
 * Generates a deterministic procedural battlefield across the requested (or seed-derived)
 * macro archetype using bounded `20 × 8` retries with a golden-seed fallback (never throws).
 */
export function generateFairBattlefield(
  seed: number,
  preferredArchetype?: BattlefieldArchetype,
): GeneratedBattlefield {
  const archetypePrng = createPrng(deriveSubSeed(seed, 0));
  const archetype = preferredArchetype ?? pickBattlefieldArchetype(archetypePrng);

  const primary = generateWithRetries(seed, archetype);
  if (primary) {
    return primary;
  }

  // Deterministic unit-tested golden fallback (never throws)
  const goldenSeed = GOLDEN_FALLBACK_SEEDS[archetype];
  const fallback = generateWithRetries(goldenSeed, archetype);
  if (fallback) {
    return {
      ...fallback,
      usedGoldenFallback: true,
    };
  }

  // Ultra-defensive synthetic fallback (unreachable given tested golden seeds)
  const flatHeights = new Float32Array((GRID_CELLS + 1) * (GRID_CELLS + 1));
  return {
    archetype,
    heights: flatHeights,
    northSpawns: { howitzer: { x: -28, z: -84 }, mlrs: { x: 26, z: -72 } },
    southSpawns: { howitzer: { x: 28, z: 84 }, mlrs: { x: -26, z: 72 } },
    northDeploymentZone: {
      id: 'deploy-zone-south',
      center: { x: 0, z: 78 },
      radiusMeters: COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters,
      createdOnTurn: 1,
    },
    southDeploymentZone: {
      id: 'deploy-zone-north',
      center: { x: 0, z: -78 },
      radiusMeters: COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters,
      createdOnTurn: 1,
    },
    usedGoldenFallback: true,
  };
}
