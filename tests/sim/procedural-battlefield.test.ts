import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  SPAWN_FAIRNESS_CONFIG,
  UNIT_PROFILES,
  type BattlefieldArchetype,
  type FactionView,
  type FriendlyUnitView,
  type MatchSnapshot,
  type Vec2,
  type Vec3,
} from '../../src/contracts/sim';
import { createMatch, previewAim, restoreMatch } from '../../src/sim';

const ARCHETYPES: readonly BattlefieldArchetype[] = [
  'central_ridge_passes',
  'twin_ridges_valley',
  'rolling_highlands',
];

const COLS = BATTLEFIELD_CONFIG.gridVertices;
const CELLS = BATTLEFIELD_CONFIG.gridCells;
const CELL = BATTLEFIELD_CONFIG.cellSizeMeters;
const HALF = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
const PLAYABLE_MIN_CELL = (BATTLEFIELD_CONFIG.playableMinCoord + HALF) / CELL; // 4
const PLAYABLE_MAX_CELL = (BATTLEFIELD_CONFIG.playableMaxCoord + HALF) / CELL - 1; // 123
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function sampleHeightBarycentric(heights: Float32Array, x: number, z: number): number {
  const cx = Math.max(-HALF, Math.min(HALF, x));
  const cz = Math.max(-HALF, Math.min(HALF, z));
  const gx = (cx + HALF) / CELL;
  const gz = (cz + HALF) / CELL;
  const ix = Math.min(CELLS - 1, Math.max(0, Math.floor(gx)));
  const iz = Math.min(CELLS - 1, Math.max(0, Math.floor(gz)));
  const u = gx - ix;
  const v = gz - iz;
  const r0 = iz * COLS;
  const r1 = (iz + 1) * COLS;
  const ha = heights[r0 + ix]!;
  const hd = heights[r0 + ix + 1]!;
  const hb = heights[r1 + ix]!;
  const hc = heights[r1 + ix + 1]!;
  if (u + v <= 1) {
    return ha + u * (hd - ha) + v * (hb - ha);
  }
  return hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
}

function computeCellMaxSlopeDeg(heights: Float32Array, ix: number, iz: number): number {
  const r0 = iz * COLS;
  const r1 = (iz + 1) * COLS;
  const ha = heights[r0 + ix]!;
  const hd = heights[r0 + ix + 1]!;
  const hb = heights[r1 + ix]!;
  const hc = heights[r1 + ix + 1]!;
  const grad1 = Math.hypot(hd - ha, hb - ha) / CELL;
  const grad2 = Math.hypot(hc - hb, hc - hd) / CELL;
  return Math.atan(Math.max(grad1, grad2)) * RAD_TO_DEG;
}

function buildSlopeGrid(heights: Float32Array): Float32Array {
  const slopes = new Float32Array(CELLS * CELLS);
  for (let iz = 0; iz < CELLS; iz += 1) {
    for (let ix = 0; ix < CELLS; ix += 1) {
      slopes[iz * CELLS + ix] = computeCellMaxSlopeDeg(heights, ix, iz);
    }
  }
  return slopes;
}

function computeSteepPlayableFraction(slopes: Float32Array): number {
  let steep = 0;
  let total = 0;
  for (let iz = PLAYABLE_MIN_CELL; iz <= PLAYABLE_MAX_CELL; iz += 1) {
    for (let ix = PLAYABLE_MIN_CELL; ix <= PLAYABLE_MAX_CELL; ix += 1) {
      total += 1;
      if (slopes[iz * CELLS + ix]! > BATTLEFIELD_CONFIG.maxTraversableSlopeDeg) {
        steep += 1;
      }
    }
  }
  return steep / total;
}

function maxPadSlopeDeg(slopes: Float32Array, x: number, z: number, radius: number): number {
  const minIx = Math.max(0, Math.floor((x - radius + HALF) / CELL));
  const maxIx = Math.min(CELLS - 1, Math.floor((x + radius + HALF) / CELL));
  const minIz = Math.max(0, Math.floor((z - radius + HALF) / CELL));
  const maxIz = Math.min(CELLS - 1, Math.floor((z + radius + HALF) / CELL));
  let maxSlope = 0;
  for (let iz = minIz; iz <= maxIz; iz += 1) {
    const cz = -HALF + (iz + 0.5) * CELL;
    for (let ix = minIx; ix <= maxIx; ix += 1) {
      const cx = -HALF + (ix + 0.5) * CELL;
      if (Math.hypot(cx - x, cz - z) <= radius) {
        const s = slopes[iz * CELLS + ix]!;
        if (s > maxSlope) maxSlope = s;
      }
    }
  }
  return maxSlope;
}

function measureBfsScootRoom(
  heights: Float32Array,
  slopes: Float32Array,
  spawn: Vec2,
  budgetMeters: number,
  lockResetRadius: number,
): { areaSqMeters: number; hasSeparatedEscapePair: boolean } {
  const startIx = Math.min(
    PLAYABLE_MAX_CELL,
    Math.max(PLAYABLE_MIN_CELL, Math.floor((spawn.x + HALF) / CELL)),
  );
  const startIz = Math.min(
    PLAYABLE_MAX_CELL,
    Math.max(PLAYABLE_MIN_CELL, Math.floor((spawn.z + HALF) / CELL)),
  );
  const dist = new Float32Array(CELLS * CELLS);
  dist.fill(Number.POSITIVE_INFINITY);

  // Small binary min-heap Dijkstra over 8-connected playable <= 32° cells using 3D surface step distance
  const heapIdx: number[] = [];
  const heapDist: number[] = [];
  const push = (idx: number, d: number): void => {
    let i = heapIdx.length;
    heapIdx.push(idx);
    heapDist.push(d);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapDist[p]! <= heapDist[i]!) break;
      const ti = heapIdx[p]!;
      const td = heapDist[p]!;
      heapIdx[p] = heapIdx[i]!;
      heapDist[p] = heapDist[i]!;
      heapIdx[i] = ti;
      heapDist[i] = td;
      i = p;
    }
  };
  const pop = (): number => {
    const top = heapIdx[0]!;
    const lastIdx = heapIdx.pop()!;
    const lastDist = heapDist.pop()!;
    if (heapIdx.length > 0) {
      heapIdx[0] = lastIdx;
      heapDist[0] = lastDist;
      let i = 0;
      const n = heapIdx.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && heapDist[l]! < heapDist[smallest]!) smallest = l;
        if (r < n && heapDist[r]! < heapDist[smallest]!) smallest = r;
        if (smallest === i) break;
        const ti = heapIdx[smallest]!;
        const td = heapDist[smallest]!;
        heapIdx[smallest] = heapIdx[i]!;
        heapDist[smallest] = heapDist[i]!;
        heapIdx[i] = ti;
        heapDist[i] = td;
        i = smallest;
      }
    }
    return top;
  };

  const startIdx = startIz * CELLS + startIx;
  if (slopes[startIdx]! > BATTLEFIELD_CONFIG.maxTraversableSlopeDeg) {
    return { areaSqMeters: 0, hasSeparatedEscapePair: false };
  }
  dist[startIdx] = 0;
  push(startIdx, 0);

  const dirs = [
    [-1, 0, CELL],
    [1, 0, CELL],
    [0, -1, CELL],
    [0, 1, CELL],
    [-1, -1, CELL * Math.SQRT2],
    [1, -1, CELL * Math.SQRT2],
    [-1, 1, CELL * Math.SQRT2],
    [1, 1, CELL * Math.SQRT2],
  ] as const;

  let reachableCells = 0;
  const escapeAngles: number[] = [];

  while (heapIdx.length > 0) {
    const cur = pop();
    const curD = dist[cur]!;
    if (curD > budgetMeters) continue;

    reachableCells += 1;
    const cxIdx = cur % CELLS;
    const czIdx = (cur - cxIdx) / CELLS;
    const cx = -HALF + (cxIdx + 0.5) * CELL;
    const cz = -HALF + (czIdx + 0.5) * CELL;
    const cy = sampleHeightBarycentric(heights, cx, cz);

    const euclid = Math.hypot(cx - spawn.x, cz - spawn.z);
    if (euclid >= lockResetRadius) {
      escapeAngles.push(Math.atan2(cx - spawn.x, -(cz - spawn.z)) * RAD_TO_DEG);
    }

    for (const [dx, dz, horiz] of dirs) {
      const nx = cxIdx + dx;
      const nz = czIdx + dz;
      if (
        nx < PLAYABLE_MIN_CELL ||
        nx > PLAYABLE_MAX_CELL ||
        nz < PLAYABLE_MIN_CELL ||
        nz > PLAYABLE_MAX_CELL
      ) {
        continue;
      }
      const nIdx = nz * CELLS + nx;
      if (slopes[nIdx]! > BATTLEFIELD_CONFIG.maxTraversableSlopeDeg) continue;
      const wx = -HALF + (nx + 0.5) * CELL;
      const wz = -HALF + (nz + 0.5) * CELL;
      const wy = sampleHeightBarycentric(heights, wx, wz);
      const stepCost = Math.hypot(horiz, wy - cy);
      const nd = curD + stepCost;
      if (nd <= budgetMeters && nd < dist[nIdx]!) {
        dist[nIdx] = nd;
        push(nIdx, nd);
      }
    }
  }

  let hasSeparatedEscapePair = false;
  if (escapeAngles.length >= SPAWN_FAIRNESS_CONFIG.minLockResetEscapePoints) {
    escapeAngles.sort((a, b) => a - b);
    // Check if any two escape angles are separated by >= 60° (shortest circular arc)
    outer: for (let i = 0; i < escapeAngles.length; i += 1) {
      for (let j = i + 1; j < escapeAngles.length; j += 1) {
        const diff = Math.abs(escapeAngles[j]! - escapeAngles[i]!);
        const sep = Math.min(diff, 360 - diff);
        if (sep >= SPAWN_FAIRNESS_CONFIG.minLockResetEscapeAzimuthSeparationDeg) {
          hasSeparatedEscapePair = true;
          break outer;
        }
      }
    }
  }

  return {
    areaSqMeters: reachableCells * CELL * CELL,
    hasSeparatedEscapePair,
  };
}

function hasUnobstructedSolutionViaPreview(
  view: FactionView,
  shooter: FriendlyUnitView,
  target: Vec3,
): boolean {
  const profile = UNIT_PROFILES[shooter.unitClass];
  const dx = target.x - shooter.position.x;
  const dz = target.z - shooter.position.z;
  const R = Math.hypot(dx, dz);
  const dy = target.y - shooter.position.y;
  if (R < 1) return false;
  const az = ((Math.atan2(dx, -dz) * RAD_TO_DEG) % 360 + 360) % 360;
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;

  const candidateElevations = [45, 55, 65, 72, 75, 35, 25, 18];
  for (const elDeg of candidateElevations) {
    const el = elDeg * DEG_TO_RAD;
    const cosEl = Math.cos(el);
    const denom = R * Math.tan(el) - dy;
    if (denom <= 0.01) continue;
    const vSq = (g * R * R) / (2 * cosEl * cosEl * denom);
    if (vSq <= 0) continue;
    const speed = Math.sqrt(vSq);
    const powerPct =
      ((speed - profile.minMuzzleSpeedMetersPerSec) /
        (profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec)) *
      100;
    if (powerPct < 0 || powerPct > SPAWN_FAIRNESS_CONFIG.clearanceMaxPowerPct) continue;

    const preview = previewAim(view, shooter.id, {
      azimuthDeg: az,
      elevationDeg: elDeg,
      powerPct,
    });
    if (preview.landingPoint && !preview.outOfBounds) {
      const err = Math.hypot(
        preview.landingPoint.x - target.x,
        preview.landingPoint.z - target.z,
      );
      if (err <= 3.0) {
        return true;
      }
    }
  }
  return false;
}

function sampleDeploymentZonePoints(center: Vec2, radius: number, heights: Float32Array): Vec3[] {
  const pts: Vec3[] = [];
  const add = (x: number, z: number): void => {
    if (
      x >= BATTLEFIELD_CONFIG.playableMinCoord &&
      x <= BATTLEFIELD_CONFIG.playableMaxCoord &&
      z >= BATTLEFIELD_CONFIG.playableMinCoord &&
      z <= BATTLEFIELD_CONFIG.playableMaxCoord
    ) {
      pts.push({ x, y: sampleHeightBarycentric(heights, x, z), z });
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

function assertAllBattlefieldInvariants(playerView: FactionView, aiView: FactionView): void {
  const heights = playerView.terrain.heights;
  expect(heights.length).toBe(COLS * COLS);

  // Baseline heights within [0, 40] m and non-flat
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < heights.length; i += 1) {
    const h = heights[i]!;
    expect(Number.isFinite(h)).toBe(true);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  expect(minH).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.minElevationMeters - 1e-4);
  expect(maxH).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.maxElevationMeters + 1e-4);
  expect(maxH - minH).toBeGreaterThan(10);

  // Steep playable cell fraction <= 15%
  const slopes = buildSlopeGrid(heights);
  expect(computeSteepPlayableFraction(slopes)).toBeLessThanOrEqual(
    SPAWN_FAIRNESS_CONFIG.maxSteepPlayableCellFraction,
  );

  // Both sides have Howitzer + MLRS + Radar Truck
  expect(playerView.friendlyUnits).toHaveLength(3);
  expect(aiView.friendlyUnits).toHaveLength(3);
  const pHow = playerView.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
  const pMlrs = playerView.friendlyUnits.find((u) => u.unitClass === 'mlrs')!;
  const aHow = aiView.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
  const aMlrs = aiView.friendlyUnits.find((u) => u.unitClass === 'mlrs')!;
  expect(pHow).toBeDefined();
  expect(pMlrs).toBeDefined();
  expect(aHow).toBeDefined();
  expect(aMlrs).toBeDefined();
  const pRadar = playerView.friendlyUnits.find((u) => u.unitClass === 'radar')!;
  const aRadar = aiView.friendlyUnits.find((u) => u.unitClass === 'radar')!;
  expect(pRadar).toBeDefined();
  expect(aRadar).toBeDefined();

  // Canonical -Z (Player) vs +Z (AI) axis
  expect(pHow.position.z).toBeLessThan(0);
  expect(pMlrs.position.z).toBeLessThan(0);
  expect(aHow.position.z).toBeGreaterThan(0);
  expect(aMlrs.position.z).toBeGreaterThan(0);

  // Battery elevation parity ±8 m
  const playerMeanY = (pHow.position.y + pMlrs.position.y + pRadar.position.y) / 3;
  const aiMeanY = (aHow.position.y + aMlrs.position.y + aRadar.position.y) / 3;
  expect(Math.abs(playerMeanY - aiMeanY)).toBeLessThanOrEqual(
    SPAWN_FAIRNESS_CONFIG.maxBatteryMeanElevationDiffMeters + 1e-4,
  );

  // Wall clearance >= 12 m inside playable bounds ([-108, +108]) and 8 m pad <= 24°
  const minBound = BATTLEFIELD_CONFIG.playableMinCoord + SPAWN_FAIRNESS_CONFIG.playableInsetMeters;
  const maxBound = BATTLEFIELD_CONFIG.playableMaxCoord - SPAWN_FAIRNESS_CONFIG.playableInsetMeters;
  // The unarmed Radar Truck stands behind the Howitzer (issue #112). Only the MLRS can be further
  // back, when no pad ahead of it is within its range of the enemy.
  expect(pRadar.position.z).toBeLessThanOrEqual(pHow.position.z);
  expect(aRadar.position.z).toBeGreaterThanOrEqual(aHow.position.z);

  for (const unit of [pHow, pMlrs, pRadar, aHow, aMlrs, aRadar]) {
    expect(unit.position.x).toBeGreaterThanOrEqual(minBound);
    expect(unit.position.x).toBeLessThanOrEqual(maxBound);
    expect(unit.position.z).toBeGreaterThanOrEqual(minBound);
    expect(unit.position.z).toBeLessThanOrEqual(maxBound);
    expect(
      maxPadSlopeDeg(
        slopes,
        unit.position.x,
        unit.position.z,
        SPAWN_FAIRNESS_CONFIG.spawnPadRadiusMeters,
      ),
    ).toBeLessThanOrEqual(SPAWN_FAIRNESS_CONFIG.spawnPadMaxSlopeDeg + 1e-3);
  }

  // Friendly spacing: nobody closer than 45 m, and everyone has a neighbour within 65 m
  for (const battery of [
    [pHow, pMlrs, pRadar],
    [aHow, aMlrs, aRadar],
  ]) {
    for (const unit of battery) {
      const nearest = Math.min(
        ...battery
          .filter((other) => other !== unit)
          .map((o) => Math.hypot(o.position.x - unit.position.x, o.position.z - unit.position.z)),
      );
      expect(nearest).toBeGreaterThanOrEqual(
        SPAWN_FAIRNESS_CONFIG.friendlyUnitMinSpacingMeters - 1e-4,
      );
      expect(nearest).toBeLessThanOrEqual(
        SPAWN_FAIRNESS_CONFIG.friendlyUnitMaxSpacingMeters + 1e-4,
      );
    }
  }

  // Opposing separation >= 140 m
  for (const pu of [pHow, pMlrs, pRadar]) {
    for (const au of [aHow, aMlrs, aRadar]) {
      const d = Math.hypot(pu.position.x - au.position.x, pu.position.z - au.position.z);
      expect(d).toBeGreaterThanOrEqual(SPAWN_FAIRNESS_CONFIG.opposingUnitMinSeparationMeters - 1e-4);
    }
  }

  // Each MLRS has at least one opposing Unit within <= 200 m
  const nearestOpposing = (mlrs: typeof pMlrs, opposing: readonly (typeof pMlrs)[]) =>
    Math.min(
      ...opposing.map((o) =>
        Math.hypot(mlrs.position.x - o.position.x, mlrs.position.z - o.position.z),
      ),
    );
  const pMlrsMinOpp = nearestOpposing(pMlrs, [aHow, aMlrs, aRadar]);
  const aMlrsMinOpp = nearestOpposing(aMlrs, [pHow, pMlrs, pRadar]);
  expect(pMlrsMinOpp).toBeLessThanOrEqual(SPAWN_FAIRNESS_CONFIG.mlrsMaxTargetRangeMeters + 1e-4);
  expect(aMlrsMinOpp).toBeLessThanOrEqual(SPAWN_FAIRNESS_CONFIG.mlrsMaxTargetRangeMeters + 1e-4);

  // BFS Scoot room + >= 2 lock-reset escape points separated by >= 60°
  for (const unit of [pHow, pMlrs, pRadar, aHow, aMlrs, aRadar]) {
    const profile = UNIT_PROFILES[unit.unitClass];
    const scoot = measureBfsScootRoom(
      heights,
      slopes,
      unit.position,
      profile.movementBudgetMeters,
      profile.scootClearanceDistanceMeters,
    );
    expect(scoot.areaSqMeters).toBeGreaterThanOrEqual(
      SPAWN_FAIRNESS_CONFIG.minScootAreaSqMeters[unit.unitClass],
    );
    expect(scoot.hasSeparatedEscapePair).toBe(true);
  }

  // Turn 1 60m Deployment Zone containing every opposing Unit within <= 57m
  const maxUnitDist =
    COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters -
    COUNTER_BATTERY_CONFIG.deploymentZoneInteriorMarginMeters;

  const pDz = playerView.intel.deploymentZone;
  const aDz = aiView.intel.deploymentZone;
  expect(pDz).not.toBeNull();
  expect(aDz).not.toBeNull();
  expect(pDz!.radiusMeters).toBe(COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters);
  expect(aDz!.radiusMeters).toBe(COUNTER_BATTERY_CONFIG.deploymentZoneRadiusMeters);

  for (const dz of [pDz!, aDz!]) {
    expect(dz.center.x).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
    expect(dz.center.x).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    expect(dz.center.z).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
    expect(dz.center.z).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
  }
  for (const au of [aHow, aMlrs, aRadar]) {
    expect(Math.hypot(au.position.x - pDz!.center.x, au.position.z - pDz!.center.z)).toBeLessThanOrEqual(
      maxUnitDist + 1e-4,
    );
  }
  for (const pu of [pHow, pMlrs, pRadar]) {
    expect(Math.hypot(pu.position.x - aDz!.center.x, pu.position.z - aDz!.center.z)).toBeLessThanOrEqual(
      maxUnitDist + 1e-4,
    );
  }

  // Zero-wind ballistic clearance (15°-75°, <= 95% power)
  expect(hasUnobstructedSolutionViaPreview(playerView, pHow, aHow.position)).toBe(true);
  expect(hasUnobstructedSolutionViaPreview(playerView, pHow, aMlrs.position)).toBe(true);
  expect(hasUnobstructedSolutionViaPreview(aiView, aHow, pHow.position)).toBe(true);
  expect(hasUnobstructedSolutionViaPreview(aiView, aHow, pMlrs.position)).toBe(true);

  expect(
    hasUnobstructedSolutionViaPreview(playerView, pMlrs, aHow.position) ||
      hasUnobstructedSolutionViaPreview(playerView, pMlrs, aMlrs.position),
  ).toBe(true);
  expect(
    hasUnobstructedSolutionViaPreview(aiView, aMlrs, pHow.position) ||
      hasUnobstructedSolutionViaPreview(aiView, aMlrs, pMlrs.position),
  ).toBe(true);

  // MLRS >= 50% Deployment Zone coverage
  const pDzPts = sampleDeploymentZonePoints(pDz!.center, pDz!.radiusMeters, heights);
  const pMlrsReachableDz = pDzPts.filter((pt) =>
    hasUnobstructedSolutionViaPreview(playerView, pMlrs, pt),
  ).length;
  expect(pMlrsReachableDz / pDzPts.length).toBeGreaterThanOrEqual(
    SPAWN_FAIRNESS_CONFIG.mlrsDeploymentZoneMinReachableFraction,
  );

  const aDzPts = sampleDeploymentZonePoints(aDz!.center, aDz!.radiusMeters, heights);
  const aMlrsReachableDz = aDzPts.filter((pt) =>
    hasUnobstructedSolutionViaPreview(aiView, aMlrs, pt),
  ).length;
  expect(aMlrsReachableDz / aDzPts.length).toBeGreaterThanOrEqual(
    SPAWN_FAIRNESS_CONFIG.mlrsDeploymentZoneMinReachableFraction,
  );

  // 45° forward lip clearance >= 25 m horizontally
  for (const [view, unit, forwardAz] of [
    [playerView, pHow, 180],
    [playerView, pMlrs, 180],
    [aiView, aHow, 0],
    [aiView, aMlrs, 0],
  ] as const) {
    const preview = previewAim(view, unit.id, {
      azimuthDeg: forwardAz,
      elevationDeg: SPAWN_FAIRNESS_CONFIG.muzzleForwardArcDeg,
      powerPct: 50,
    });
    if (preview.landingPoint && !preview.outOfBounds) {
      const horiz = Math.hypot(
        preview.landingPoint.x - unit.position.x,
        preview.landingPoint.z - unit.position.z,
      );
      expect(horiz).toBeGreaterThanOrEqual(SPAWN_FAIRNESS_CONFIG.muzzleForwardClearanceMeters);
    }
  }
}

describe('Procedural 3D battlefields & fair Battery spawns (public src/sim seam, #33)', () => {
  it('generates deterministic, reproducible battlefields across all 3 archetypes and string/numeric seeds', () => {
    for (const archetype of ARCHETYPES) {
      const a = createMatch({ seed: 'alpha-ridge-42', archetype });
      const b = createMatch({ seed: 'alpha-ridge-42', archetype });
      expect(a.getFactionView('north')).toEqual(b.getFactionView('north'));
      expect(a.getFactionView('south')).toEqual(b.getFactionView('south'));
      expect(a.getFactionView('north').archetype).toBe(archetype);
    }

    // Different seeds produce genuinely distinct terrains (not falling back to a single golden map)
    const uniqueSignatures = new Set<string>();
    for (let s = 1; s <= 15; s += 1) {
      const h = createMatch({ seed: s, archetype: 'central_ridge_passes' }).getFactionView('north').terrain.heights;
      uniqueSignatures.add(`${h[1000]!.toFixed(3)},${h[8320]!.toFixed(3)},${h[14000]!.toFixed(3)}`);
    }
    expect(uniqueSignatures.size).toBe(15);

    // Without archetype override, seed deterministically selects across all 3 macro archetypes
    const seen = new Set<string>();
    for (let seed = 1; seed <= 30; seed += 1) {
      const view = createMatch({ seed }).getFactionView('north');
      seen.add(view.archetype);
    }
    expect(seen.has('central_ridge_passes')).toBe(true);
    expect(seen.has('twin_ridges_valley')).toBe(true);
    expect(seen.has('rolling_highlands')).toBe(true);
  });

  it('enforces ADR-0001 Fog of War and round-trips procedural state & Deployment Zones through restoreMatch', () => {
    const engine = createMatch({ seed: 1337, archetype: 'central_ridge_passes' });
    const northView = engine.getFactionView('north');
    const southView = engine.getFactionView('south');

    expect(northView.opposingUnits).toHaveLength(3);
    for (const opp of northView.opposingUnits) {
      expect(opp.visibility).toBe('hidden');
      expect(Object.keys(opp).sort()).toEqual(['id', 'unitClass', 'visibility']);
    }

    const parsed = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    const restored = restoreMatch(parsed);
    expect(restored.getFactionView('north')).toEqual(northView);
    expect(restored.getFactionView('south')).toEqual(southView);
  });

  it(
    'fuzzes 240 seeds across all 3 archetypes verifying every #20 spawn & fairness invariant within <25ms average budget',
    () => {
      let totalGenMs = 0;
      const totalSeeds = 240;

      for (let i = 0; i < totalSeeds; i += 1) {
        const archetype = ARCHETYPES[i % ARCHETYPES.length]!;
        const seed = i < 200 ? i + 1 : `fuzz-seed-${i}`;
        const t0 = performance.now();
        const engine = createMatch({ seed, archetype });
        totalGenMs += performance.now() - t0;
        const northView = engine.getFactionView('north');
        const southView = engine.getFactionView('south');
        assertAllBattlefieldInvariants(northView, southView);
      }

      const avgGenMs = totalGenMs / totalSeeds;
      expect(avgGenMs).toBeLessThan(25);
    },
    45_000,
  );
});
