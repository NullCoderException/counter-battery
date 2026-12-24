import {
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  SPAWN_FAIRNESS_CONFIG,
  UNIT_PROFILES,
  isArmed,
  type BatteryRoster,
  type BattlefieldArchetype,
  type DeploymentZoneIntel,
  type UnitClass,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import { placeInFormation, type SideRosters, type UnitPlacement } from './battery';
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

export interface GeneratedBattlefield {
  readonly archetype: BattlefieldArchetype;
  readonly heights: Float32Array;
  readonly northSpawns: readonly UnitPlacement[];
  readonly southSpawns: readonly UnitPlacement[];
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

/** Unit-tested golden fallback seeds per archetype (valid on reroll 0 for the default roster). */
const GOLDEN_FALLBACK_SEEDS: Readonly<Record<BattlefieldArchetype, number>> = {
  central_ridge_passes: 330001,
  twin_ridges_valley: 330002,
  rolling_highlands: 330003,
};

/** The first golden seed always suits the default roster; a four-Unit roster can need a later one. */
const GOLDEN_FALLBACK_TRIES = 8;

/** North start points of the flat synthetic fallback for one or two Units. */
const FALLBACK_PAIR: readonly Vec2[] = [
  { x: -28, z: -84 },
  { x: 26, z: -72 },
];

const CLEARANCE_CANDIDATE_ELEVATIONS = [45, 55, 65, 72, 75, 35, 25, 18] as const;

interface CandidatePoint {
  readonly ix: number;
  readonly iz: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A roster Unit on the pad it was given. */
interface PlacedUnit {
  readonly unitClass: UnitClass;
  readonly point: CandidatePoint;
}

/** Placement rules that differ by Unit class. The weapon rules apply to armed classes only. */
interface ClassSpawnRule {
  /** Longest distance to the nearest opposing Unit; such a class takes the forward pads first. */
  readonly maxTargetRangeMeters: number | null;
  /** Which opposing Units it must have a clear zero-wind shot to. */
  readonly clearShotTo: 'every_opposing' | 'any_opposing';
  /** Share of the opposing Deployment Zone it must be able to hit. */
  readonly minDeploymentZoneReach: number;
}

const CLASS_SPAWN_RULES: Readonly<Record<UnitClass, ClassSpawnRule>> = {
  howitzer: {
    maxTargetRangeMeters: null,
    clearShotTo: 'every_opposing',
    minDeploymentZoneReach: 0,
  },
  mlrs: {
    maxTargetRangeMeters: SPAWN_FAIRNESS_CONFIG.mlrsMaxTargetRangeMeters,
    clearShotTo: 'any_opposing',
    minDeploymentZoneReach: SPAWN_FAIRNESS_CONFIG.mlrsDeploymentZoneMinReachableFraction,
  },
  radar: {
    maxTargetRangeMeters: null,
    clearShotTo: 'any_opposing',
    minDeploymentZoneReach: 0,
  },
};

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

/**
 * Picks `count` valid pads for one Battery: every pad 45 to 65 m from the first one and at least
 * 45 m from all the others.
 *
 * The order of PRNG draws here decides every spawn of a seed, so changing it changes every
 * existing match.
 */
function pickRandomFormation(
  count: number,
  prng: Prng,
  heights: Float32Array,
  slopes: Float32Array,
  zMin: number,
  zMax: number,
  padCache: Map<number, boolean>,
): readonly CandidatePoint[] | null {
  for (let tries = 0; tries < 16; tries += 1) {
    const lead = pickRandomValidPad(prng, heights, slopes, zMin, zMax, padCache);
    if (!lead) return null;

    const formation = [lead];
    while (formation.length < count) {
      const next = pickRandomPartner(formation, prng, heights, slopes, zMin, zMax, padCache);
      if (!next) break;
      formation.push(next);
    }
    if (formation.length === count) return formation;
  }
  return null;
}

function pickRandomPartner(
  formation: readonly CandidatePoint[],
  prng: Prng,
  heights: Float32Array,
  slopes: Float32Array,
  zMin: number,
  zMax: number,
  padCache: Map<number, boolean>,
): CandidatePoint | null {
  const minS = SPAWN_FAIRNESS_CONFIG.friendlyUnitMinSpacingMeters;
  const maxS = SPAWN_FAIRNESS_CONFIG.friendlyUnitMaxSpacingMeters;
  const lead = formation[0]!;

  // Sample directly inside the [45, 65] m annulus around the lead Unit
  for (let tries = 0; tries < 24; tries += 1) {
    const dist = minS + prng.next() * (maxS - minS);
    const angle = prng.next() * Math.PI * 2;
    // `+ 0` turns -0 into 0, which a snapshot round trip would do anyway.
    const x = Math.round((lead.x + Math.cos(angle) * dist) / 2) * 2 + 0;
    const z = Math.round((lead.z + Math.sin(angle) * dist) / 2) * 2 + 0;
    if (x < SPAWN_MIN || x > SPAWN_MAX || z < zMin || z > zMax) continue;
    if (Math.hypot(x - lead.x, z - lead.z) > maxS) continue;
    if (formation.some((p) => Math.hypot(x - p.x, z - p.z) < minS)) continue;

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

/**
 * Picks a Deployment Zone centre with every Unit at least 3 m inside the zone, or `null` when the
 * Units are spread too far apart for one zone (never the case for one or two Units).
 */
function sampleDeploymentZoneCenter(prng: Prng, units: readonly Vec2[]): Vec2 | null {
  const maxDist =
    COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters -
    COUNTER_BATTERY_CONFIG.deploymentZoneInteriorMarginMeters; // 57 m
  const maxDistSq = maxDist * maxDist;
  const containsAll = (cx: number, cz: number): boolean =>
    units.every((u) => (cx - u.x) * (cx - u.x) + (cz - u.z) * (cz - u.z) <= maxDistSq);

  // Tight bounding box of the intersection of the 57 m disks, clamped to playable bounds [-120, 120]
  const xs = units.map((u) => u.x);
  const zs = units.map((u) => u.z);
  const minX = Math.max(PLAYABLE_MIN, Math.max(...xs) - maxDist);
  const maxX = Math.min(PLAYABLE_MAX, Math.min(...xs) + maxDist);
  const minZ = Math.max(PLAYABLE_MIN, Math.max(...zs) - maxDist);
  const maxZ = Math.min(PLAYABLE_MAX, Math.min(...zs) + maxDist);
  if (minX > maxX || minZ > maxZ) return null;

  for (let attempt = 0; attempt < 64; attempt += 1) {
    const cx = minX + prng.next() * (maxX - minX);
    const cz = minZ + prng.next() * (maxZ - minZ);
    if (containsAll(cx, cz)) return { x: cx, z: cz };
  }

  // Deterministic fallback; for two Units it is their midpoint, at most 32.5 m from both
  const center = centroid(units);
  return containsAll(center.x, center.z) ? center : null;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function centroid(points: readonly Vec2[]): Vec2 {
  return { x: mean(points.map((p) => p.x)), z: mean(points.map((p) => p.z)) };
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

/**
 * Gives each roster Unit a pad. Classes with a target-range limit choose first and take the most
 * forward pad within reach of an opposing pad. The other firing Units take the most forward pads
 * left, and unarmed Units (the Radar Truck) the rearmost, so the truck never starts ahead of the
 * Howitzer. Only an MLRS that has no nearer pad in reach can start behind it.
 * The result is in roster order, or `null` when a range-limited Unit has no pad in reach.
 */
function assignPads(
  roster: BatteryRoster,
  pads: readonly CandidatePoint[],
  opposingPads: readonly CandidatePoint[],
  forwardSign: 1 | -1,
): readonly PlacedUnit[] | null {
  const free = [...pads].sort((a, b) => (b.z - a.z) * forwardSign);
  const assigned = new Map<number, CandidatePoint>();

  for (const [i, unitClass] of roster.entries()) {
    const maxRange = CLASS_SPAWN_RULES[unitClass].maxTargetRangeMeters;
    if (maxRange === null) continue;
    const pick = free.findIndex(
      (p) => Math.min(...opposingPads.map((o) => Math.hypot(p.x - o.x, p.z - o.z))) <= maxRange,
    );
    if (pick < 0) return null;
    assigned.set(i, free.splice(pick, 1)[0]!);
  }
  for (const armed of [true, false]) {
    for (const [i, unitClass] of roster.entries()) {
      if (!assigned.has(i) && isArmed(unitClass) === armed) assigned.set(i, free.shift()!);
    }
  }
  return roster.map((unitClass, i) => ({ unitClass, point: assigned.get(i)! }));
}

function hasRequiredClearShots(
  heights: Float32Array,
  unit: PlacedUnit,
  opposing: readonly PlacedUnit[],
): boolean {
  const canHit = (target: PlacedUnit): boolean =>
    hasUnobstructedZeroWindShot(heights, unit.point, unit.unitClass, target.point);
  return CLASS_SPAWN_RULES[unit.unitClass].clearShotTo === 'every_opposing'
    ? opposing.every(canHit)
    : opposing.some(canHit);
}

function canReachDeploymentZone(
  heights: Float32Array,
  unit: PlacedUnit,
  zonePoints: readonly Vec3[],
): boolean {
  const needed = Math.ceil(
    zonePoints.length * CLASS_SPAWN_RULES[unit.unitClass].minDeploymentZoneReach,
  );
  let hits = 0;
  for (let i = 0; i < zonePoints.length; i += 1) {
    if (hits >= needed) break;
    if (hits + (zonePoints.length - i) < needed) break;
    if (hasUnobstructedZeroWindShot(heights, unit.point, unit.unitClass, zonePoints[i]!)) {
      hits += 1;
    }
  }
  return hits >= needed;
}

function toPlacements(units: readonly PlacedUnit[]): UnitPlacement[] {
  return units.map((u) => ({ unitClass: u.unitClass, position: { x: u.point.x, z: u.point.z } }));
}

function tryPlaceOnHeightmap(
  heights: Float32Array,
  slopes: Float32Array,
  prng: Prng,
  rosters: SideRosters,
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
    const northPads = pickRandomFormation(
      rosters.north.length, prng, heights, slopes, SPAWN_MIN, -42, padCache,
    );
    if (!northPads) continue;
    const southPads = pickRandomFormation(
      rosters.south.length, prng, heights, slopes, 42, SPAWN_MAX, padCache,
    );
    if (!southPads) continue;

    // Elevation parity <= 8 m
    const northMeanY = mean(northPads.map((p) => p.y));
    const southMeanY = mean(southPads.map((p) => p.y));
    if (Math.abs(northMeanY - southMeanY) > maxElevDiff) continue;

    // Opposing separation >= 140 m across every opposing pair
    const tooClose = northPads.some((n) =>
      southPads.some((s) => Math.hypot(n.x - s.x, n.z - s.z) < minOppSep),
    );
    if (tooClose) continue;

    const north = assignPads(rosters.north, northPads, southPads, 1);
    if (!north) continue;
    const south = assignPads(rosters.south, southPads, northPads, -1);
    if (!south) continue;

    // BFS Scoot room + >= 2 lock-reset escape points separated by >= 60°
    const hasScootRoom = ({ point, unitClass }: PlacedUnit): boolean => {
      const res = getScoot(point, unitClass);
      return (
        res.areaSqMeters >= SPAWN_FAIRNESS_CONFIG.minScootAreaSqMeters[unitClass] &&
        res.hasSeparatedEscapePair
      );
    };
    if (!north.every(hasScootRoom) || !south.every(hasScootRoom)) continue;

    // Sample Turn 1 60 m Deployment Zones (North sees South zone; South sees North zone)
    const northDzCenter = sampleDeploymentZoneCenter(prng, southPads);
    if (!northDzCenter) continue;
    const southDzCenter = sampleDeploymentZoneCenter(prng, northPads);
    if (!southDzCenter) continue;

    // Weapon-only checks from here on
    const northArmed = north.filter((u) => isArmed(u.unitClass));
    const southArmed = south.filter((u) => isArmed(u.unitClass));

    // 45° forward lip clearance >= 25 m horizontally
    if (
      !northArmed.every((u) =>
        hasForwardLipClearance(heights, u.point, u.unitClass, 180, northDzCenter),
      ) ||
      !southArmed.every((u) =>
        hasForwardLipClearance(heights, u.point, u.unitClass, 0, southDzCenter),
      )
    ) {
      continue;
    }

    // Zero-wind analytical ballistic clearance to opposing Units
    if (
      !northArmed.every((u) => hasRequiredClearShots(heights, u, south)) ||
      !southArmed.every((u) => hasRequiredClearShots(heights, u, north))
    ) {
      continue;
    }

    // Reach into the opposing Deployment Zone
    const northDzPoints = sampleDeploymentZonePoints(northDzCenter, dzRadius, heights);
    if (!northArmed.every((u) => canReachDeploymentZone(heights, u, northDzPoints))) continue;
    const southDzPoints = sampleDeploymentZonePoints(southDzCenter, dzRadius, heights);
    if (!southArmed.every((u) => canReachDeploymentZone(heights, u, southDzPoints))) continue;

    return {
      northSpawns: toPlacements(north),
      southSpawns: toPlacements(south),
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
  rosters: SideRosters,
): GeneratedBattlefield | null {
  for (let reroll = 0; reroll < SPAWN_FAIRNESS_CONFIG.maxHeightmapRerolls; reroll += 1) {
    const heights = generateHeightmap(seed, archetype, reroll);
    const slopeTanSq = computeCellSlopeTanSq(heights);
    const spawnPrng = createPrng(deriveSubSeed(seed, reroll * 97 + 13));
    const placed = tryPlaceOnHeightmap(heights, slopeTanSq, spawnPrng, rosters);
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
  rosters: SideRosters,
  preferredArchetype?: BattlefieldArchetype,
): GeneratedBattlefield {
  const archetypePrng = createPrng(deriveSubSeed(seed, 0));
  const archetype = preferredArchetype ?? pickBattlefieldArchetype(archetypePrng);

  const primary = generateWithRetries(seed, archetype, rosters);
  if (primary) {
    return primary;
  }

  // Deterministic unit-tested golden fallback (never throws)
  const goldenSeed = GOLDEN_FALLBACK_SEEDS[archetype];
  for (let i = 0; i < GOLDEN_FALLBACK_TRIES; i += 1) {
    const fallback = generateWithRetries(goldenSeed + i, archetype, rosters);
    if (fallback) {
      return {
        ...fallback,
        usedGoldenFallback: true,
      };
    }
  }

  // Flat synthetic fallback: unreachable for the default roster, last resort for any other
  const northSpawns = placeInFormation('north', rosters.north, FALLBACK_PAIR);
  const southSpawns = placeInFormation('south', rosters.south, FALLBACK_PAIR);
  const zoneAround = (id: string, spawns: readonly UnitPlacement[]): DeploymentZoneIntel => ({
    id,
    center: centroid(spawns.map((s) => s.position)),
    radiusMeters: COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters,
    createdOnTurn: 1,
  });
  return {
    archetype,
    heights: new Float32Array((GRID_CELLS + 1) * (GRID_CELLS + 1)),
    northSpawns,
    southSpawns,
    northDeploymentZone: zoneAround('deploy-zone-south', southSpawns),
    southDeploymentZone: zoneAround('deploy-zone-north', northSpawns),
    usedGoldenFallback: true,
  };
}
