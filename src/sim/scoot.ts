import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type CommandRejectionCode,
  type FactionSide,
  type FactionView,
  type ResolutionTimeline,
  type ScootField,
  type ScootPathSample,
  type SteepEdge,
  type UnitClass,
  type UnitId,
  type UnitMovedEvent,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import { recordScoot, recordTurnUnits } from './history';
import type { InternalMatchState, InternalUnit } from './snapshot';
import { CELL_SIZE, GRID_CELLS, GRID_VERTICES, HALF_WORLD, sampleHeight } from './terrain';

const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord;
const PLAYABLE_MIN_CELL = Math.round((PLAYABLE_MIN + HALF_WORLD) / CELL_SIZE); // 4
const PLAYABLE_MAX_CELL = Math.round((PLAYABLE_MAX + HALF_WORLD) / CELL_SIZE) - 1; // 123
const TOTAL_CELLS = GRID_CELLS * GRID_CELLS;
const INV_CELL_SQ = 1 / (CELL_SIZE * CELL_SIZE);
const DEG_TO_RAD = Math.PI / 180;
const MAX_TRAVERSABLE_TAN = Math.tan(BATTLEFIELD_CONFIG.maxTraversableSlopeDeg * DEG_TO_RAD);
const MAX_TRAVERSABLE_TAN_SQ = MAX_TRAVERSABLE_TAN * MAX_TRAVERSABLE_TAN;
const SLOPE_EPS = 1e-7;
const ROUGH_THRESHOLD = BATTLEFIELD_CONFIG.craterRoughThresholdMeters;
const ROUGH_MULT = BATTLEFIELD_CONFIG.craterRoughCostMultiplier;
const MIN_CLEARANCE = BATTLEFIELD_CONFIG.unitCollisionRadiusMeters * 2; // 5.0 m center-to-center
const MIN_CLEARANCE_SQ = MIN_CLEARANCE * MIN_CLEARANCE;
const BUDGET_EPS = 1e-5;

const MOVE_SPEED_METERS_PER_SEC: Readonly<Record<UnitClass, number>> = {
  howitzer: 18,
  mlrs: 26,
  radar: 32,
};

const DX_8 = new Int8Array([-1, 1, 0, 0, -1, 1, -1, 1]);
const DZ_8 = new Int8Array([0, 0, -1, 1, -1, -1, 1, 1]);
const IS_DIAG_8 = new Uint8Array([0, 0, 0, 0, 1, 1, 1, 1]);
const HORIZ_SQ_8 = new Float32Array([
  CELL_SIZE * CELL_SIZE,
  CELL_SIZE * CELL_SIZE,
  CELL_SIZE * CELL_SIZE,
  CELL_SIZE * CELL_SIZE,
  CELL_SIZE * CELL_SIZE * 2,
  CELL_SIZE * CELL_SIZE * 2,
  CELL_SIZE * CELL_SIZE * 2,
  CELL_SIZE * CELL_SIZE * 2,
]);
const HORIZ_DIST_8 = new Float32Array([
  CELL_SIZE,
  CELL_SIZE,
  CELL_SIZE,
  CELL_SIZE,
  CELL_SIZE * Math.SQRT2,
  CELL_SIZE * Math.SQRT2,
  CELL_SIZE * Math.SQRT2,
  CELL_SIZE * Math.SQRT2,
]);
const INFINITY_COST_TEMPLATE = new Float32Array(TOTAL_CELLS).fill(Number.POSITIVE_INFINITY);

// Reusable module-level scratch buffers for zero-GC <1 ms Dijkstra passes
const scratchDist = new Float32Array(TOTAL_CELLS);
const scratchParent = new Int32Array(TOTAL_CELLS);
const scratchCellY = new Float32Array(TOTAL_CELLS);
const scratchHeapIdx = new Int32Array(TOTAL_CELLS * 2);
const scratchHeapDist = new Float32Array(TOTAL_CELLS * 2);
const scratchSteep = new Uint8Array(TOTAL_CELLS);
const scratchBlocked = new Uint8Array(TOTAL_CELLS);
const scratchImpassable = new Uint8Array(TOTAL_CELLS);
const scratchVisited = new Uint8Array(TOTAL_CELLS);
const scratchQueue = new Int32Array(TOTAL_CELLS);
const TOTAL_VERTS = GRID_VERTICES * GRID_VERTICES;
const scratchEdgeOut0 = new Int32Array(TOTAL_VERTS);
const scratchEdgeOut1 = new Int32Array(TOTAL_VERTS);
const scratchEdgeCount = new Uint8Array(TOTAL_VERTS);
const scratchActiveVerts = new Int32Array(TOTAL_CELLS);

interface InternalScootFieldData {
  readonly startIdx: number;
  readonly origin3D: Vec3;
  readonly heights: Float32Array;
  readonly obstacles: readonly Vec2[];
  readonly traversalObstacles: readonly Vec2[];
  readonly winMinIx: number;
  readonly winMaxIx: number;
  readonly winMinIz: number;
  readonly winMaxIz: number;
  readonly winWidth: number;
  /** Local window predecessor indices (global cell index, or -1 if unreached). */
  readonly winParent: Int32Array;
  /** Local window Dijkstra distance (up to budget + sub-cell margin). */
  readonly winDist: Float32Array;
  /** Local window steep flag (`1` if cell slope > 32°). */
  readonly winSteep: Uint8Array;
}

const FIELD_CACHE = new WeakMap<ScootField, InternalScootFieldData>();

export function isInsidePlayableCoords(x: number, z: number): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(z) &&
    x >= PLAYABLE_MIN &&
    x <= PLAYABLE_MAX &&
    z >= PLAYABLE_MIN &&
    z <= PLAYABLE_MAX
  );
}

function worldToCellCoord(v: number): number {
  return Math.min(GRID_CELLS - 1, Math.max(0, Math.floor((v + HALF_WORLD) / CELL_SIZE)));
}

function cellCenterCoord(i: number): number {
  return -HALF_WORLD + (i + 0.5) * CELL_SIZE;
}

function cellCenterHeight(heights: Float32Array, ix: number, iz: number): number {
  return (
    0.5 *
    ((heights[iz * GRID_VERTICES + ix + 1] ?? 0) + (heights[(iz + 1) * GRID_VERTICES + ix] ?? 0))
  );
}

function isCellSteep(heights: Float32Array, ix: number, iz: number): boolean {
  const r0 = iz * GRID_VERTICES;
  const r1 = (iz + 1) * GRID_VERTICES;
  const ha = heights[r0 + ix] ?? 0;
  const hd = heights[r0 + ix + 1] ?? 0;
  const hb = heights[r1 + ix] ?? 0;
  const hc = heights[r1 + ix + 1] ?? 0;
  const dx1 = hd - ha;
  const dz1 = hb - ha;
  const g1Sq = (dx1 * dx1 + dz1 * dz1) * INV_CELL_SQ;
  if (g1Sq > MAX_TRAVERSABLE_TAN_SQ + SLOPE_EPS) return true;
  const dx2 = hc - hb;
  const dz2 = hc - hd;
  const g2Sq = (dx2 * dx2 + dz2 * dz2) * INV_CELL_SQ;
  return g2Sq > MAX_TRAVERSABLE_TAN_SQ + SLOPE_EPS;
}

function isStepSlopeSteep(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const horizSq = dx * dx + dz * dz;
  if (horizSq <= 1e-10) return false;
  const dy = by - ay;
  return dy * dy > (MAX_TRAVERSABLE_TAN_SQ + SLOPE_EPS) * horizSq;
}

function collidesWithObstacles(x: number, z: number, obstacles: readonly Vec2[]): boolean {
  for (let i = 0; i < obstacles.length; i += 1) {
    const obs = obstacles[i]!;
    const dx = x - obs.x;
    const dz = z - obs.z;
    if (dx * dx + dz * dz < MIN_CLEARANCE_SQ - 1e-5) {
      return true;
    }
  }
  return false;
}

/**
 * Drops obstacles the moving Unit already overlaps at `origin` (which can happen when a hidden
 * opposing Unit sharing its footprint becomes a visible Destroyed wreck) so the Unit can Scoot
 * clear instead of becoming permanently Pinned. Destinations are still checked against every
 * obstacle so a Scoot cannot end overlapping a wreck.
 */
function filterTraversalObstacles(origin: Vec2, obstacles: readonly Vec2[]): readonly Vec2[] {
  let hasOverlap = false;
  for (let i = 0; i < obstacles.length; i += 1) {
    const obs = obstacles[i]!;
    const dx = origin.x - obs.x;
    const dz = origin.z - obs.z;
    if (dx * dx + dz * dz < MIN_CLEARANCE_SQ - 1e-5) {
      hasOverlap = true;
      break;
    }
  }
  if (!hasOverlap) return obstacles;
  return obstacles.filter((obs) => {
    const dx = origin.x - obs.x;
    const dz = origin.z - obs.z;
    return dx * dx + dz * dz >= MIN_CLEARANCE_SQ - 1e-5;
  });
}

function segmentCost(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  roughA: number,
  roughB: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const dist3d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const multA = roughA !== 0 ? ROUGH_MULT : 1.0;
  const multB = roughB !== 0 ? ROUGH_MULT : 1.0;
  return dist3d * 0.5 * (multA + multB);
}

function extractPerimeterPolylines(
  costGrid: Float32Array,
  budget: number,
  winMinIx: number,
  winMaxIx: number,
  winMinIz: number,
  winMaxIz: number,
): readonly (readonly Vec2[])[] {
  const budgetLimit = budget + BUDGET_EPS;
  let activeVertCount = 0;

  const addEdge = (v0: number, v1: number): void => {
    const cnt = scratchEdgeCount[v0]!;
    if (cnt === 0) {
      scratchActiveVerts[activeVertCount++] = v0;
      scratchEdgeOut0[v0] = v1;
      scratchEdgeCount[v0] = 1;
    } else if (cnt === 1) {
      scratchEdgeOut1[v0] = v1;
      scratchEdgeCount[v0] = 2;
    }
  };

  for (let iz = winMinIz; iz <= winMaxIz; iz += 1) {
    const row = iz * GRID_CELLS;
    const vRow0 = iz * GRID_VERTICES;
    const vRow1 = vRow0 + GRID_VERTICES;
    for (let ix = winMinIx; ix <= winMaxIx; ix += 1) {
      const idx = row + ix;
      if (costGrid[idx]! > budgetLimit) continue;

      const vTL = vRow0 + ix;
      const vTR = vTL + 1;
      const vBL = vRow1 + ix;
      const vBR = vBL + 1;

      if (iz === PLAYABLE_MIN_CELL || costGrid[idx - GRID_CELLS]! > budgetLimit) addEdge(vTL, vTR);
      if (ix === PLAYABLE_MAX_CELL || costGrid[idx + 1]! > budgetLimit) addEdge(vTR, vBR);
      if (iz === PLAYABLE_MAX_CELL || costGrid[idx + GRID_CELLS]! > budgetLimit) addEdge(vBR, vBL);
      if (ix === PLAYABLE_MIN_CELL || costGrid[idx - 1]! > budgetLimit) addEdge(vBL, vTL);
    }
  }

  if (activeVertCount === 0) return [];

  const polylines: Vec2[][] = [];

  for (let a = 0; a < activeVertCount; a += 1) {
    const startV = scratchActiveVerts[a]!;
    while (scratchEdgeCount[startV]! > 0) {
      const ringVerts: number[] = [startV];
      let cur = startV;
      let prevDx = 0;
      let prevDz = 0;

      while (true) {
        const cnt = scratchEdgeCount[cur]!;
        if (cnt === 0) break;

        let next: number;
        if (cnt === 1) {
          next = scratchEdgeOut0[cur]!;
          scratchEdgeCount[cur] = 0;
        } else {
          // Saddle vertex (2 outgoing edges): prefer sharpest right turn
          const curX = cur % GRID_VERTICES;
          const curZ = (cur - curX) / GRID_VERTICES;
          const rightDx = -prevDz;
          const rightDz = prevDx;
          const n0 = scratchEdgeOut0[cur]!;
          const n1 = scratchEdgeOut1[cur]!;
          const n1x = n1 % GRID_VERTICES;
          const n1z = (n1 - n1x) / GRID_VERTICES;
          if ((prevDx !== 0 || prevDz !== 0) && n1x - curX === rightDx && n1z - curZ === rightDz) {
            next = n1;
            scratchEdgeCount[cur] = 1;
          } else {
            next = n0;
            scratchEdgeOut0[cur] = n1;
            scratchEdgeCount[cur] = 1;
          }
        }

        const curX = cur % GRID_VERTICES;
        const curZ = (cur - curX) / GRID_VERTICES;
        const nextX = next % GRID_VERTICES;
        const nextZ = (next - nextX) / GRID_VERTICES;
        prevDx = nextX - curX;
        prevDz = nextZ - curZ;

        ringVerts.push(next);
        cur = next;
        if (cur === startV) break;
      }

      if (ringVerts.length >= 4 && ringVerts[ringVerts.length - 1] === startV) {
        const simplified: Vec2[] = [];
        const uniqueCount = ringVerts.length - 1;
        for (let i = 0; i < uniqueCount; i += 1) {
          const prevV = ringVerts[(i - 1 + uniqueCount) % uniqueCount]!;
          const currV = ringVerts[i]!;
          const nextV = ringVerts[(i + 1) % uniqueCount]!;

          const px = prevV % GRID_VERTICES;
          const pz = (prevV - px) / GRID_VERTICES;
          const cx = currV % GRID_VERTICES;
          const cz = (currV - cx) / GRID_VERTICES;
          const nx = nextV % GRID_VERTICES;
          const nz = (nextV - nx) / GRID_VERTICES;

          const cross = (cx - px) * (nz - cz) - (cz - pz) * (nx - cx);
          if (cross !== 0) {
            simplified.push({
              x: -HALF_WORLD + cx * CELL_SIZE,
              z: -HALF_WORLD + cz * CELL_SIZE,
            });
          }
        }
        if (simplified.length >= 3) {
          simplified.push({ ...simplified[0]! });
          polylines.push(simplified);
        }
      }
    }
  }

  return polylines;
}

function extractSteepEdges(
  costGrid: Float32Array,
  budget: number,
  heights: Float32Array,
  winMinIx: number,
  winMaxIx: number,
  winMinIz: number,
  winMaxIz: number,
  startIdx: number,
  isPinned: boolean,
): readonly SteepEdge[] {
  const edges: SteepEdge[] = [];
  const ortho = [
    { dx: 0, dz: -1, axOff: 0, azOff: 0, bxOff: 1, bzOff: 0 }, // North
    { dx: 1, dz: 0, axOff: 1, azOff: 0, bxOff: 1, bzOff: 1 }, // East
    { dx: 0, dz: 1, axOff: 1, azOff: 1, bxOff: 0, bzOff: 1 }, // South
    { dx: -1, dz: 0, axOff: 0, azOff: 1, bxOff: 0, bzOff: 0 }, // West
  ] as const;

  for (let iz = winMinIz; iz <= winMaxIz; iz += 1) {
    for (let ix = winMinIx; ix <= winMaxIx; ix += 1) {
      const idx = iz * GRID_CELLS + ix;
      const isIncluded = isPinned
        ? idx === startIdx
        : (costGrid[idx] ?? Number.POSITIVE_INFINITY) <= budget + BUDGET_EPS;
      if (!isIncluded) continue;

      const cx = cellCenterCoord(ix);
      const cz = cellCenterCoord(iz);
      const cy = cellCenterHeight(heights, ix, iz);

      for (let d = 0; d < 4; d += 1) {
        const dir = ortho[d]!;
        const nix = ix + dir.dx;
        const niz = iz + dir.dz;
        if (
          nix < PLAYABLE_MIN_CELL ||
          nix > PLAYABLE_MAX_CELL ||
          niz < PLAYABLE_MIN_CELL ||
          niz > PLAYABLE_MAX_CELL
        ) {
          continue;
        }
        const nIdx = niz * GRID_CELLS + nix;
        const ncx = cellCenterCoord(nix);
        const ncz = cellCenterCoord(niz);
        const ncy = cellCenterHeight(heights, nix, niz);
        if (scratchSteep[nIdx] === 1 || isStepSlopeSteep(cx, cy, cz, ncx, ncy, ncz)) {
          edges.push({
            a: {
              x: -HALF_WORLD + (ix + dir.axOff) * CELL_SIZE,
              z: -HALF_WORLD + (iz + dir.azOff) * CELL_SIZE,
            },
            b: {
              x: -HALF_WORLD + (ix + dir.bxOff) * CELL_SIZE,
              z: -HALF_WORLD + (iz + dir.bzOff) * CELL_SIZE,
            },
          });
        }
      }
    }
  }

  return edges;
}

interface CoreScootParams {
  readonly unitId: UnitId;
  readonly origin: Vec2;
  /** Movement Budget already bought this turn. */
  readonly remainingBudgetMeters: number;
  /** Budget one more Command Pip would add; 0 when the side has none left. */
  readonly topUpBudgetMeters: number;
  readonly lastFiredPosition: Vec2 | null;
  readonly scootClearanceRadiusMeters: number;
  readonly initialHeights: Float32Array;
  readonly heights: Float32Array;
  readonly obstacles: readonly Vec2[];
}

function buildScootFieldCore(params: CoreScootParams): ScootField {
  const {
    unitId,
    origin,
    remainingBudgetMeters,
    topUpBudgetMeters,
    lastFiredPosition,
    scootClearanceRadiusMeters,
    initialHeights,
    heights,
    obstacles,
  } = params;

  const freeBudget = Math.max(0, remainingBudgetMeters);
  const topUpBudget = Math.max(0, topUpBudgetMeters);
  // The search reaches as far as one top-up allows; `sampleScootPathImpl` says what a path costs.
  const budget = freeBudget + topUpBudget;
  const startIx = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(origin.x)));
  const startIz = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(origin.z)));
  const startIdx = startIz * GRID_CELLS + startIx;
  const originY = sampleHeight(heights, origin.x, origin.z);
  const origin3D: Vec3 = { x: origin.x, y: originY, z: origin.z };

  const roughMask = new Uint8Array(TOTAL_CELLS);
  const costGrid = new Float32Array(TOTAL_CELLS);
  costGrid.set(INFINITY_COST_TEMPLATE);

  const searchLimit = budget > 0 ? budget + CELL_SIZE * 1.5 : 0;
  const cellSpan = Math.max(2, Math.ceil(searchLimit / CELL_SIZE) + 1);
  const winMinIx = Math.max(PLAYABLE_MIN_CELL, startIx - cellSpan);
  const winMaxIx = Math.min(PLAYABLE_MAX_CELL, startIx + cellSpan);
  const winMinIz = Math.max(PLAYABLE_MIN_CELL, startIz - cellSpan);
  const winMaxIz = Math.min(PLAYABLE_MAX_CELL, startIz + cellSpan);
  const winWidth = winMaxIx - winMinIx + 1;
  const winHeight = winMaxIz - winMinIz + 1;

  // Populate rough, steep, and cell center heights strictly inside the bounded search window
  const steepMinIx = Math.max(PLAYABLE_MIN_CELL, winMinIx - 1);
  const steepMaxIx = Math.min(PLAYABLE_MAX_CELL, winMaxIx + 1);
  const steepMinIz = Math.max(PLAYABLE_MIN_CELL, winMinIz - 1);
  const steepMaxIz = Math.min(PLAYABLE_MAX_CELL, winMaxIz + 1);
  let steepCountInWindow = 0;
  let roughCountInWindow = 0;
  const roughThresh = ROUGH_THRESHOLD - 1e-6;
  const slopeTanLimit = MAX_TRAVERSABLE_TAN_SQ + SLOPE_EPS;

  for (let iz = steepMinIz; iz <= steepMaxIz; iz += 1) {
    const row = iz << 7;
    const vRow0 = iz * GRID_VERTICES;
    const vRow1 = vRow0 + GRID_VERTICES;
    for (let ix = steepMinIx; ix <= steepMaxIx; ix += 1) {
      const idx = row | ix;
      const ha = heights[vRow0 + ix]!;
      const hd = heights[vRow0 + ix + 1]!;
      const hb = heights[vRow1 + ix]!;
      const hc = heights[vRow1 + ix + 1]!;
      const curY = 0.5 * (hd + hb);
      scratchCellY[idx] = curY;

      const initY = 0.5 * (initialHeights[vRow0 + ix + 1]! + initialHeights[vRow1 + ix]!);
      if (Math.abs(curY - initY) >= roughThresh) {
        roughMask[idx] = 1;
        roughCountInWindow += 1;
      }

      const dx1 = hd - ha;
      const dz1 = hb - ha;
      const g1Sq = (dx1 * dx1 + dz1 * dz1) * INV_CELL_SQ;
      const dx2 = hc - hb;
      const dz2 = hc - hd;
      const g2Sq = (dx2 * dx2 + dz2 * dz2) * INV_CELL_SQ;
      const steep = (g1Sq > g2Sq ? g1Sq : g2Sq) > slopeTanLimit ? 1 : 0;
      scratchSteep[idx] = steep;
      scratchImpassable[idx] = steep;
      if (steep === 1) steepCountInWindow += 1;

      scratchDist[idx] = Number.POSITIVE_INFINITY;
      scratchParent[idx] = -1;
    }
  }

  // Stamp obstacle collision footprints in O(obstacles * 7x7) instead of scanning every cell
  const traversalObstacles = filterTraversalObstacles(origin, obstacles);
  const obsCellRad = Math.ceil(MIN_CLEARANCE / CELL_SIZE);
  for (let oi = 0; oi < traversalObstacles.length; oi += 1) {
    const obs = traversalObstacles[oi]!;
    const oix = worldToCellCoord(obs.x);
    const oiz = worldToCellCoord(obs.z);
    const oMinIx = Math.max(steepMinIx, oix - obsCellRad);
    const oMaxIx = Math.min(steepMaxIx, oix + obsCellRad);
    const oMinIz = Math.max(steepMinIz, oiz - obsCellRad);
    const oMaxIz = Math.min(steepMaxIz, oiz + obsCellRad);
    for (let iz = oMinIz; iz <= oMaxIz; iz += 1) {
      const cz = -HALF_WORLD + (iz + 0.5) * CELL_SIZE;
      const dz = cz - obs.z;
      const dzSq = dz * dz;
      const row = iz << 7;
      for (let ix = oMinIx; ix <= oMaxIx; ix += 1) {
        const idx = row | ix;
        if (idx === startIdx) continue;
        const cx = -HALF_WORLD + (ix + 0.5) * CELL_SIZE;
        const dx = cx - obs.x;
        if (dx * dx + dzSq < MIN_CLEARANCE_SQ - 1e-5) {
          scratchImpassable[idx] = 1;
        }
      }
    }
  }

  // Pinned detection (independent of remaining budget): true iff NO neighbor cell is traversable
  let hasTraversableNeighbor = false;
  for (let d = 0; d < 8; d += 1) {
    const dx = DX_8[d]!;
    const dz = DZ_8[d]!;
    const nix = startIx + dx;
    const niz = startIz + dz;
    if (
      nix < PLAYABLE_MIN_CELL ||
      nix > PLAYABLE_MAX_CELL ||
      niz < PLAYABLE_MIN_CELL ||
      niz > PLAYABLE_MAX_CELL
    ) {
      continue;
    }
    const nIdx = (niz << 7) | nix;
    if (scratchImpassable[nIdx] === 1) continue;
    if (IS_DIAG_8[d] === 1) {
      if (scratchImpassable[(startIz << 7) | nix] === 1 || scratchImpassable[(niz << 7) | startIx] === 1) {
        continue;
      }
    }
    const ncx = -HALF_WORLD + (nix + 0.5) * CELL_SIZE;
    const ncz = -HALF_WORLD + (niz + 0.5) * CELL_SIZE;
    const ncy = scratchCellY[nIdx]!;
    if (!isStepSlopeSteep(origin.x, originY, origin.z, ncx, ncy, ncz)) {
      hasTraversableNeighbor = true;
      break;
    }
  }

  const isPinned = !hasTraversableNeighbor;
  costGrid[startIdx] = 0;
  scratchDist[startIdx] = 0;

  if (!isPinned && budget > 0) {
    let heapSize = 1;
    scratchHeapIdx[0] = startIdx;
    scratchHeapDist[0] = 0;

    const budgetLimit = budget + BUDGET_EPS;
    const hasRough = roughCountInWindow > 0;

    while (heapSize > 0) {
      const curIdx: number = scratchHeapIdx[0]!;
      const poppedDist: number = scratchHeapDist[0]!;
      heapSize -= 1;
      if (heapSize > 0) {
        const lastIdx = scratchHeapIdx[heapSize]!;
        const lastDist = scratchHeapDist[heapSize]!;
        let i = 0;
        const halfHeap = heapSize >> 1;
        while (i < halfHeap) {
          let child = (i << 1) + 1;
          const right = child + 1;
          if (right < heapSize && scratchHeapDist[right]! < scratchHeapDist[child]!) {
            child = right;
          }
          if (lastDist <= scratchHeapDist[child]!) break;
          scratchHeapIdx[i] = scratchHeapIdx[child]!;
          scratchHeapDist[i] = scratchHeapDist[child]!;
          i = child;
        }
        scratchHeapIdx[i] = lastIdx;
        scratchHeapDist[i] = lastDist;
      }

      if (poppedDist > scratchDist[curIdx]! + 1e-9 || poppedDist > budgetLimit) continue;
      costGrid[curIdx] = poppedDist;

      const cix = curIdx & 127;
      const ciz = curIdx >> 7;
      const isStart = curIdx === startIdx;
      const cx = isStart ? origin.x : -HALF_WORLD + (cix + 0.5) * CELL_SIZE;
      const cz = isStart ? origin.z : -HALF_WORLD + (ciz + 0.5) * CELL_SIZE;
      const cy = isStart ? originY : scratchCellY[curIdx]!;
      const cMult = hasRough && roughMask[curIdx] === 1 ? ROUGH_MULT : 1.0;

      for (let d = 0; d < 8; d += 1) {
        const nix = cix + DX_8[d]!;
        const niz = ciz + DZ_8[d]!;
        if (nix < winMinIx || nix > winMaxIx || niz < winMinIz || niz > winMaxIz) continue;
        const nIdx = (niz << 7) | nix;
        if (scratchImpassable[nIdx] === 1) continue;

        if (IS_DIAG_8[d] === 1) {
          if (scratchImpassable[(ciz << 7) | nix] === 1 || scratchImpassable[(niz << 7) | cix] === 1) {
            continue;
          }
        }

        const ncy = scratchCellY[nIdx]!;
        const dy = ncy - cy;
        let dist3d: number;
        if (isStart) {
          const ddx = -HALF_WORLD + (nix + 0.5) * CELL_SIZE - cx;
          const ddz = -HALF_WORLD + (niz + 0.5) * CELL_SIZE - cz;
          const horizSq = ddx * ddx + ddz * ddz;
          if (dy !== 0 && dy * dy > slopeTanLimit * horizSq) continue;
          dist3d = Math.sqrt(horizSq + dy * dy);
        } else if (dy === 0) {
          dist3d = HORIZ_DIST_8[d]!;
        } else {
          const horizSq = HORIZ_SQ_8[d]!;
          if (dy * dy > slopeTanLimit * horizSq) continue;
          dist3d = Math.sqrt(horizSq + dy * dy);
        }

        let nextDist: number;
        if (hasRough) {
          const nMult = roughMask[nIdx] === 1 ? ROUGH_MULT : 1.0;
          nextDist = poppedDist + dist3d * 0.5 * (cMult + nMult);
        } else {
          nextDist = poppedDist + dist3d;
        }

        if (nextDist <= searchLimit && nextDist + 1e-9 < scratchDist[nIdx]!) {
          scratchDist[nIdx] = nextDist;
          scratchParent[nIdx] = curIdx;
          if (nextDist <= budgetLimit) {
            let hi = heapSize;
            heapSize += 1;
            while (hi > 0) {
              const p = (hi - 1) >> 1;
              if (scratchHeapDist[p]! <= nextDist) break;
              scratchHeapIdx[hi] = scratchHeapIdx[p]!;
              scratchHeapDist[hi] = scratchHeapDist[p]!;
              hi = p;
            }
            scratchHeapIdx[hi] = nIdx;
            scratchHeapDist[hi] = nextDist;
          }
        }
      }
    }
  }

  // Copy compact window arrays for O(path-length) hover queries without holding large full-grid copies
  const winSize = winWidth * winHeight;
  const winParent = new Int32Array(winSize);
  const winDist = new Float32Array(winSize);
  const winSteep = new Uint8Array(winSize);
  for (let lz = 0; lz < winHeight; lz += 1) {
    const gz = winMinIz + lz;
    const gRow = gz * GRID_CELLS;
    const lRow = lz * winWidth;
    for (let lx = 0; lx < winWidth; lx += 1) {
      const gIdx = gRow + winMinIx + lx;
      const lIdx = lRow + lx;
      winParent[lIdx] = scratchParent[gIdx]!;
      winDist[lIdx] = scratchDist[gIdx]!;
      winSteep[lIdx] = scratchSteep[gIdx]!;
    }
  }

  const perimeterPolylines =
    !isPinned && budget > 0
      ? extractPerimeterPolylines(costGrid, budget, winMinIx, winMaxIx, winMinIz, winMaxIz)
      : [];
  const steepEdges =
    steepCountInWindow > 0 || isPinned
      ? extractSteepEdges(
          costGrid,
          budget,
          heights,
          winMinIx,
          winMaxIx,
          winMinIz,
          winMaxIz,
          startIdx,
          isPinned,
        )
      : [];

  const field: ScootField = {
    unitId,
    origin: { x: origin.x, z: origin.z },
    gridCells: GRID_CELLS,
    cellSizeMeters: CELL_SIZE,
    remainingBudgetMeters: freeBudget,
    topUpBudgetMeters: topUpBudget,
    reachBudgetMeters: budget,
    costGrid,
    roughMask,
    steepEdges,
    perimeterPolylines,
    isPinned,
    lastFiredPosition: lastFiredPosition ? { ...lastFiredPosition } : null,
    scootClearanceRadiusMeters,
  };

  FIELD_CACHE.set(field, {
    startIdx,
    origin3D,
    heights,
    obstacles,
    traversalObstacles,
    winMinIx,
    winMaxIx,
    winMinIz,
    winMaxIz,
    winWidth,
    winParent,
    winDist,
    winSteep,
  });

  return field;
}

function collectViewObstacles(view: FactionView, excludeUnitId: UnitId): Vec2[] {
  const obstacles: Vec2[] = [];
  for (const u of view.friendlyUnits) {
    if (u.id === excludeUnitId || u.destroyed) continue;
    obstacles.push({ x: u.position.x, z: u.position.z });
  }
  for (const w of view.destroyedWrecks) {
    obstacles.push({ x: w.position.x, z: w.position.z });
  }
  return obstacles;
}

function collectAuthoritativeObstacles(
  state: InternalMatchState,
  mover: InternalUnit,
): Vec2[] {
  const obstacles: Vec2[] = [];
  for (const u of state.units) {
    if (u.id === mover.id) continue;
    // ADR-0001: hidden living opposing Units never block Scoots or Pinned checks;
    // only living friendly Units and visible Destroyed wrecks (either side) are obstacles.
    if (u.side !== mover.side && u.hp > 0) continue;
    obstacles.push({ x: u.x, z: u.z });
  }
  return obstacles;
}

/**
 * Pure FactionView-only `< 1 ms` 128×128 Dijkstra Scoot field computation (ADR-0001, ADR-0003).
 */
export function computeScootFieldImpl(view: FactionView, unitId: UnitId): ScootField {
  const unit = view.friendlyUnits.find((u) => u.id === unitId && !u.destroyed);
  if (!unit) {
    const emptyCost = new Float32Array(TOTAL_CELLS);
    emptyCost.fill(Number.POSITIVE_INFINITY);
    return {
      unitId,
      origin: { x: 0, z: 0 },
      gridCells: GRID_CELLS,
      cellSizeMeters: CELL_SIZE,
      remainingBudgetMeters: 0,
      topUpBudgetMeters: 0,
      reachBudgetMeters: 0,
      costGrid: emptyCost,
      roughMask: new Uint8Array(TOTAL_CELLS),
      steepEdges: [],
      perimeterPolylines: [],
      isPinned: true,
      lastFiredPosition: null,
      scootClearanceRadiusMeters: 0,
    };
  }

  return buildScootFieldCore({
    unitId: unit.id,
    origin: { x: unit.position.x, z: unit.position.z },
    remainingBudgetMeters: unit.remainingBudgetMeters,
    topUpBudgetMeters: view.remainingCommandPips >= 1 ? unit.movementBudgetMeters : 0,
    lastFiredPosition: unit.lastFiredPosition,
    scootClearanceRadiusMeters: unit.scootClearanceRadiusMeters,
    initialHeights: view.terrain.initialHeights,
    heights: view.terrain.heights,
    obstacles: collectViewObstacles(view, unit.id),
  });
}

function invalidSample(field: ScootField): ScootPathSample {
  return {
    valid: false,
    waypoints: [],
    costMeters: Number.POSITIVE_INFINITY,
    remainingBudgetMeters: field.remainingBudgetMeters,
    commandPipCost: 0,
    clearsScootLock: false,
  };
}

/**
 * What a path of `costMeters` spends: nothing while it fits the budget already bought, else one
 * Command Pip, whose top-up is added before the cost comes off (ADR-0006).
 */
function settleScootCost(
  field: ScootField,
  costMeters: number,
): Pick<ScootPathSample, 'remainingBudgetMeters' | 'commandPipCost'> {
  const needsTopUp = costMeters > field.remainingBudgetMeters + BUDGET_EPS;
  const available = field.remainingBudgetMeters + (needsTopUp ? field.topUpBudgetMeters : 0);
  const remaining = Math.max(0, available - costMeters);
  return {
    remainingBudgetMeters: remaining < 1e-4 ? 0 : remaining,
    commandPipCost: needsTopUp ? 1 : 0,
  };
}

/**
 * Evaluates a straight horizontal chord `(a -> b)` at fine sub-cell steps against
 * playable bounds, <= 32° cell & step slopes, obstacle clearance, and 1.75× rough terrain.
 * Returns exact terrain-weighted 3D cost, or `Infinity` if blocked.
 */
function evaluateTraversableChord(
  a: Vec3,
  b: Vec3,
  field: ScootField,
  internal: InternalScootFieldData,
): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const horizLen = Math.hypot(dx, dz);
  if (horizLen < 1e-6) return 0;

  const steps = Math.max(2, Math.ceil(horizLen / 0.5));
  const invSteps = 1 / steps;
  let totalCost = 0;
  let prevX = a.x;
  let prevY = a.y;
  let prevZ = a.z;

  for (let s = 1; s <= steps; s += 1) {
    const t = s * invSteps;
    const curX = a.x + dx * t;
    const curZ = a.z + dz * t;
    const curY = sampleHeight(internal.heights, curX, curZ);

    const midX = 0.5 * (prevX + curX);
    const midZ = 0.5 * (prevZ + curZ);
    if (!isInsidePlayableCoords(midX, midZ)) return Number.POSITIVE_INFINITY;
    if (collidesWithObstacles(midX, midZ, internal.traversalObstacles)) return Number.POSITIVE_INFINITY;

    const mix = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(midX)));
    const miz = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(midZ)));
    const mIdx = miz * GRID_CELLS + mix;

    if (mIdx !== internal.startIdx) {
      if (
        mix >= internal.winMinIx &&
        mix <= internal.winMaxIx &&
        miz >= internal.winMinIz &&
        miz <= internal.winMaxIz
      ) {
        const lIdx = (miz - internal.winMinIz) * internal.winWidth + (mix - internal.winMinIx);
        if (internal.winSteep[lIdx] === 1) return Number.POSITIVE_INFINITY;
      } else if (isCellSteep(internal.heights, mix, miz)) {
        return Number.POSITIVE_INFINITY;
      }
    }

    if (isStepSlopeSteep(prevX, prevY, prevZ, curX, curY, curZ)) {
      return Number.POSITIVE_INFINITY;
    }

    const segDist = Math.hypot(curX - prevX, curY - prevY, curZ - prevZ);
    const mult = field.roughMask[mIdx] === 1 ? ROUGH_MULT : 1.0;
    totalCost += segDist * mult;

    prevX = curX;
    prevY = curY;
    prevZ = curZ;
  }

  return totalCost;
}

/**
 * String-pulls a Dijkstra cell-center polyline into continuous terrain-hugging waypoints
 * whenever a direct chord is strictly obstacle/slope-safe and no more expensive than the
 * gridded detour (eliminating sub-cell zigzag bias while honoring 1.75× rough detours).
 */
function smoothDijkstraWaypoints(
  rawWaypoints: readonly Vec3[],
  rawCumulativeCosts: readonly number[],
  field: ScootField,
  internal: InternalScootFieldData,
): { waypoints: Vec3[]; costMeters: number } {
  const n = rawWaypoints.length;
  if (n <= 1) {
    return { waypoints: [...rawWaypoints], costMeters: 0 };
  }

  const anchors: Vec3[] = [rawWaypoints[0]!];
  let totalCost = 0;
  let i = 0;

  while (i < n - 1) {
    let bestJ = i + 1;
    let bestCost = rawCumulativeCosts[i + 1]! - rawCumulativeCosts[i]!;

    // Greedily try farthest reachable shortcut first (fast O(1) hit on open ground)
    for (let j = n - 1; j > i + 1; j -= 1) {
      const gridSubCost = rawCumulativeCosts[j]! - rawCumulativeCosts[i]!;
      const chordCost = evaluateTraversableChord(
        rawWaypoints[i]!,
        rawWaypoints[j]!,
        field,
        internal,
      );
      if (chordCost <= gridSubCost + 1e-4) {
        bestJ = j;
        bestCost = chordCost;
        break;
      }
    }

    // Even for adjacent segment, prefer exact continuous evaluation if cheaper & valid
    if (bestJ === i + 1) {
      const chordCost = evaluateTraversableChord(
        rawWaypoints[i]!,
        rawWaypoints[i + 1]!,
        field,
        internal,
      );
      if (chordCost < bestCost) {
        bestCost = chordCost;
      }
    }

    anchors.push(rawWaypoints[bestJ]!);
    totalCost += bestCost;
    i = bestJ;
  }

  // Resample long chords every ~CELL_SIZE so rendered paths and moving Units hug 3D slopes/craters
  const terrainWaypoints: Vec3[] = [anchors[0]!];
  for (let k = 1; k < anchors.length; k += 1) {
    const a = anchors[k - 1]!;
    const b = anchors[k]!;
    const horiz = Math.hypot(b.x - a.x, b.z - a.z);
    const segs = Math.max(1, Math.round(horiz / CELL_SIZE));
    for (let s = 1; s <= segs; s += 1) {
      const t = s / segs;
      const x = s === segs ? b.x : a.x + (b.x - a.x) * t;
      const z = s === segs ? b.z : a.z + (b.z - a.z) * t;
      const y = s === segs ? b.y : sampleHeight(internal.heights, x, z);
      terrainWaypoints.push({ x, y, z });
    }
  }

  return { waypoints: terrainWaypoints, costMeters: totalCost };
}

/**
 * O(path-length) 60 Hz hover path query against a cached `ScootField`.
 */
export function sampleScootPathImpl(field: ScootField, destination: Vec2): ScootPathSample {
  if (field.isPinned || !isInsidePlayableCoords(destination.x, destination.z)) {
    return invalidSample(field);
  }

  const internal = FIELD_CACHE.get(field);
  const destIx = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(destination.x)));
  const destIz = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(destination.z)));
  const destIdx = destIz * GRID_CELLS + destIx;

  const clearsLock =
    field.lastFiredPosition !== null &&
    Math.hypot(
      destination.x - field.lastFiredPosition.x,
      destination.z - field.lastFiredPosition.z,
    ) >=
      field.scootClearanceRadiusMeters - 1e-5;

  if (!internal) {
    // Graceful fallback if called with a synthetic ScootField constructed outside computeScootField
    const cost = field.costGrid[destIdx] ?? Number.POSITIVE_INFINITY;
    if (cost > field.reachBudgetMeters + BUDGET_EPS) {
      return invalidSample(field);
    }
    return {
      valid: true,
      waypoints: [
        { x: field.origin.x, y: 0, z: field.origin.z },
        { x: destination.x, y: 0, z: destination.z },
      ],
      costMeters: cost,
      ...settleScootCost(field, cost),
      clearsScootLock: clearsLock,
    };
  }

  if (
    destIx < internal.winMinIx ||
    destIx > internal.winMaxIx ||
    destIz < internal.winMinIz ||
    destIz > internal.winMaxIz
  ) {
    return invalidSample(field);
  }

  if (collidesWithObstacles(destination.x, destination.z, internal.obstacles)) {
    return invalidSample(field);
  }

  const lIdx = (destIz - internal.winMinIz) * internal.winWidth + (destIx - internal.winMinIx);
  if (internal.winSteep[lIdx] === 1 && destIdx !== internal.startIdx) {
    return invalidSample(field);
  }

  const destY = sampleHeight(internal.heights, destination.x, destination.z);
  const dest3D: Vec3 = { x: destination.x, y: destY, z: destination.z };

  if (destIdx === internal.startIdx) {
    if (
      isStepSlopeSteep(
        internal.origin3D.x,
        internal.origin3D.y,
        internal.origin3D.z,
        dest3D.x,
        dest3D.y,
        dest3D.z,
      )
    ) {
      return invalidSample(field);
    }
    const r = field.roughMask[destIdx] ?? 0;
    const cost = segmentCost(
      internal.origin3D.x,
      internal.origin3D.y,
      internal.origin3D.z,
      dest3D.x,
      dest3D.y,
      dest3D.z,
      r,
      r,
    );
    if (cost > field.reachBudgetMeters + BUDGET_EPS) {
      return invalidSample(field);
    }
    const waypoints: Vec3[] =
      cost < 1e-4 ? [internal.origin3D] : [internal.origin3D, dest3D];
    return {
      valid: true,
      waypoints,
      costMeters: cost,
      ...settleScootCost(field, cost),
      clearsScootLock: clearsLock,
    };
  }

  const prevIdx = internal.winParent[lIdx]!;
  if (prevIdx === -1) {
    return invalidSample(field);
  }

  // Backtrack predecessor chain in O(path-length)
  const cellChain: number[] = [];
  let cursor = prevIdx;
  let guard = 0;
  while (cursor !== -1 && cursor !== internal.startIdx && guard < TOTAL_CELLS) {
    cellChain.push(cursor);
    const cix = cursor % GRID_CELLS;
    const ciz = (cursor - cix) / GRID_CELLS;
    const cLIdx = (ciz - internal.winMinIz) * internal.winWidth + (cix - internal.winMinIx);
    cursor = internal.winParent[cLIdx]!;
    guard += 1;
  }

  const rawWaypoints: Vec3[] = [internal.origin3D];
  const rawCumulativeCosts: number[] = [0];
  let prevCellIdx = internal.startIdx;

  for (let i = cellChain.length - 1; i >= 0; i -= 1) {
    const idx = cellChain[i]!;
    const ix = idx % GRID_CELLS;
    const iz = (idx - ix) / GRID_CELLS;
    const wp: Vec3 = {
      x: cellCenterCoord(ix),
      y: cellCenterHeight(internal.heights, ix, iz),
      z: cellCenterCoord(iz),
    };
    const cLIdx = (iz - internal.winMinIz) * internal.winWidth + (ix - internal.winMinIx);
    rawWaypoints.push(wp);
    rawCumulativeCosts.push(internal.winDist[cLIdx]!);
    prevCellIdx = idx;
  }

  const lastAnchor = rawWaypoints[rawWaypoints.length - 1]!;
  if (isStepSlopeSteep(lastAnchor.x, lastAnchor.y, lastAnchor.z, dest3D.x, dest3D.y, dest3D.z)) {
    return invalidSample(field);
  }

  const finalSegCost = segmentCost(
    lastAnchor.x,
    lastAnchor.y,
    lastAnchor.z,
    dest3D.x,
    dest3D.y,
    dest3D.z,
    field.roughMask[prevCellIdx] ?? 0,
    field.roughMask[destIdx] ?? 0,
  );
  rawWaypoints.push(dest3D);
  rawCumulativeCosts.push(rawCumulativeCosts[rawCumulativeCosts.length - 1]! + finalSegCost);

  const smoothed = smoothDijkstraWaypoints(rawWaypoints, rawCumulativeCosts, field, internal);
  if (smoothed.costMeters > field.reachBudgetMeters + BUDGET_EPS) {
    return invalidSample(field);
  }

  return {
    valid: true,
    waypoints: smoothed.waypoints,
    costMeters: smoothed.costMeters,
    ...settleScootCost(field, smoothed.costMeters),
    clearsScootLock: clearsLock,
  };
}

/**
 * Checks whether a Unit is Pinned (no traversable neighbor cell on <= 32° terrain free of obstacles).
 */
export function isUnitPinnedInState(state: InternalMatchState, unit: InternalUnit): boolean {
  if (unit.hp <= 0) return false;
  const obstacles = filterTraversalObstacles(
    { x: unit.x, z: unit.z },
    collectAuthoritativeObstacles(state, unit),
  );
  const startIx = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(unit.x)));
  const startIz = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(unit.z)));
  const originY = sampleHeight(state.heights, unit.x, unit.z);

  for (let d = 0; d < 8; d += 1) {
    const dx = DX_8[d]!;
    const dz = DZ_8[d]!;
    const isDiag = IS_DIAG_8[d] === 1;
    const nix = startIx + dx;
    const niz = startIz + dz;
    if (
      nix < PLAYABLE_MIN_CELL ||
      nix > PLAYABLE_MAX_CELL ||
      niz < PLAYABLE_MIN_CELL ||
      niz > PLAYABLE_MAX_CELL
    ) {
      continue;
    }
    const ncx = cellCenterCoord(nix);
    const ncz = cellCenterCoord(niz);
    if (isCellSteep(state.heights, nix, niz) || collidesWithObstacles(ncx, ncz, obstacles)) {
      continue;
    }
    if (isDiag) {
      const o1x = cellCenterCoord(nix);
      const o1z = cellCenterCoord(startIz);
      const o2x = cellCenterCoord(startIx);
      const o2z = cellCenterCoord(niz);
      if (
        isCellSteep(state.heights, nix, startIz) ||
        collidesWithObstacles(o1x, o1z, obstacles) ||
        isCellSteep(state.heights, startIx, niz) ||
        collidesWithObstacles(o2x, o2z, obstacles)
      ) {
        continue;
      }
    }
    const ncy = cellCenterHeight(state.heights, nix, niz);
    if (!isStepSlopeSteep(unit.x, originY, unit.z, ncx, ncy, ncz)) {
      return false;
    }
  }
  return true;
}

/**
 * Recomputes `isPinned` for every living Unit after terrain deformation, movement, or match init/restore.
 */
export function refreshPinnedStates(state: InternalMatchState): void {
  for (const unit of state.units) {
    unit.isPinned = unit.hp > 0 ? isUnitPinnedInState(state, unit) : false;
  }
}

/**
 * Unbounded traversability check used ONLY when a move fails within remaining budget
 * to accurately distinguish `insufficient_budget` vs `unreachable_destination`.
 */
function hasUnboundedTraversablePath(
  heights: Float32Array,
  origin: Vec2,
  destination: Vec2,
  obstacles: readonly Vec2[],
): boolean {
  const destIx = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(destination.x)));
  const destIz = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(destination.z)));
  if (isCellSteep(heights, destIx, destIz) || collidesWithObstacles(destination.x, destination.z, obstacles)) {
    return false;
  }

  const startIx = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(origin.x)));
  const startIz = Math.min(PLAYABLE_MAX_CELL, Math.max(PLAYABLE_MIN_CELL, worldToCellCoord(origin.z)));
  const startIdx = startIz * GRID_CELLS + startIx;
  const destIdx = destIz * GRID_CELLS + destIx;
  if (startIdx === destIdx) {
    const originY = sampleHeight(heights, origin.x, origin.z);
    const destY = sampleHeight(heights, destination.x, destination.z);
    return !isStepSlopeSteep(origin.x, originY, origin.z, destination.x, destY, destination.z);
  }

  const traversalObstacles = filterTraversalObstacles(origin, obstacles);
  for (let iz = PLAYABLE_MIN_CELL; iz <= PLAYABLE_MAX_CELL; iz += 1) {
    const row = iz * GRID_CELLS;
    const cz = cellCenterCoord(iz);
    for (let ix = PLAYABLE_MIN_CELL; ix <= PLAYABLE_MAX_CELL; ix += 1) {
      const idx = row + ix;
      scratchVisited[idx] = 0;
      scratchSteep[idx] = isCellSteep(heights, ix, iz) ? 1 : 0;
      const cx = cellCenterCoord(ix);
      scratchBlocked[idx] =
        idx !== startIdx && collidesWithObstacles(cx, cz, traversalObstacles) ? 1 : 0;
    }
  }

  const originY = sampleHeight(heights, origin.x, origin.z);
  let head = 0;
  let tail = 0;
  scratchVisited[startIdx] = 1;
  scratchQueue[tail++] = startIdx;

  while (head < tail) {
    const curIdx = scratchQueue[head++]!;
    const cix = curIdx % GRID_CELLS;
    const ciz = (curIdx - cix) / GRID_CELLS;
    const cx = curIdx === startIdx ? origin.x : cellCenterCoord(cix);
    const cz = curIdx === startIdx ? origin.z : cellCenterCoord(ciz);
    const cy = curIdx === startIdx ? originY : cellCenterHeight(heights, cix, ciz);

    for (let d = 0; d < 8; d += 1) {
      const dx = DX_8[d]!;
      const dz = DZ_8[d]!;
      const isDiag = IS_DIAG_8[d] === 1;
      const nix = cix + dx;
      const niz = ciz + dz;
      if (
        nix < PLAYABLE_MIN_CELL ||
        nix > PLAYABLE_MAX_CELL ||
        niz < PLAYABLE_MIN_CELL ||
        niz > PLAYABLE_MAX_CELL
      ) {
        continue;
      }
      const nIdx = niz * GRID_CELLS + nix;
      if (scratchVisited[nIdx] === 1 || scratchSteep[nIdx] === 1 || scratchBlocked[nIdx] === 1) {
        continue;
      }
      if (isDiag) {
        const o1 = ciz * GRID_CELLS + nix;
        const o2 = niz * GRID_CELLS + cix;
        if (
          scratchSteep[o1] === 1 ||
          scratchBlocked[o1] === 1 ||
          scratchSteep[o2] === 1 ||
          scratchBlocked[o2] === 1
        ) {
          continue;
        }
      }
      const ncx = cellCenterCoord(nix);
      const ncz = cellCenterCoord(niz);
      const ncy = cellCenterHeight(heights, nix, niz);
      if (isStepSlopeSteep(cx, cy, cz, ncx, ncy, ncz)) continue;
      if (nIdx === destIdx) return true;
      scratchVisited[nIdx] = 1;
      scratchQueue[tail++] = nIdx;
    }
  }

  return false;
}

export type ResolveScootResult =
  | { readonly ok: true; readonly timeline: ResolutionTimeline }
  | { readonly ok: false; readonly code: CommandRejectionCode; readonly message: string };

/**
 * Authoritatively resolves a `move` command against full match state, updating Unit coordinates,
 * Movement Budget, Command Pips and Pinned state, and emitting a `UnitMovedEvent` timeline.
 *
 * Auto-top-up (ADR-0006): a path inside the Movement Budget already bought is free. A longer one
 * spends one Command Pip, which adds a full Movement Budget before the cost comes off. One `move`
 * never spends more than one Pip.
 */
export function resolveScootMove(
  state: InternalMatchState,
  unit: InternalUnit,
  destination: Vec2,
  viewerSide: FactionSide,
): ResolveScootResult {
  if (!isInsidePlayableCoords(destination.x, destination.z)) {
    return {
      ok: false,
      code: 'out_of_bounds',
      message: 'Destination lies outside playable battlefield bounds.',
    };
  }

  const obstacles = collectAuthoritativeObstacles(state, unit);
  const profile = UNIT_PROFILES[unit.unitClass];
  const hasPip = state.remainingCommandPips >= 1;
  const buildField = (topUpBudgetMeters: number): ScootField =>
    buildScootFieldCore({
      unitId: unit.id,
      origin: { x: unit.x, z: unit.z },
      remainingBudgetMeters: unit.remainingBudgetMeters,
      topUpBudgetMeters,
      lastFiredPosition: unit.lastFiredPosition,
      scootClearanceRadiusMeters: profile.scootClearanceDistanceMeters,
      initialHeights: state.initialHeights,
      heights: state.heights,
      obstacles,
    });
  const field = buildField(hasPip ? profile.movementBudgetMeters : 0);

  unit.isPinned = field.isPinned;
  if (field.isPinned) {
    return {
      ok: false,
      code: 'unit_pinned',
      message: 'Unit is pinned by impassable >32° slopes and cannot move.',
    };
  }

  const sample = sampleScootPathImpl(field, destination);
  if (!sample.valid) {
    // Out of Pips, but one top-up would have reached it: the Pip is what is missing.
    if (
      !hasPip &&
      sampleScootPathImpl(buildField(profile.movementBudgetMeters), destination).valid
    ) {
      return {
        ok: false,
        code: 'insufficient_command_pips',
        message: 'This Scoot needs a Command Pip and none is left this turn.',
      };
    }
    const reachableIfUnlimited = hasUnboundedTraversablePath(
      state.heights,
      { x: unit.x, z: unit.z },
      destination,
      obstacles,
    );
    if (reachableIfUnlimited) {
      return {
        ok: false,
        code: 'insufficient_budget',
        message: 'Destination is farther than one Movement Budget top-up reaches.',
      };
    }
    return {
      ok: false,
      code: 'unreachable_destination',
      message: 'Destination is blocked by steep >32° slopes or another unit/wreck.',
    };
  }

  // Commit authoritative movement state
  unit.x = destination.x;
  unit.z = destination.z;
  unit.remainingBudgetMeters = sample.remainingBudgetMeters;
  state.remainingCommandPips -= sample.commandPipCost;
  refreshPinnedStates(state);

  let pathLength3D = 0;
  for (let i = 1; i < sample.waypoints.length; i += 1) {
    const a = sample.waypoints[i - 1]!;
    const b = sample.waypoints[i]!;
    pathLength3D += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  const speed = MOVE_SPEED_METERS_PER_SEC[unit.unitClass];
  const durationSec =
    pathLength3D < 1e-4 ? 0 : Math.max(0.2, Math.min(2.2, pathLength3D / speed));

  const lockResetCleared =
    unit.lastFiredPosition === null ||
    Math.hypot(unit.x - unit.lastFiredPosition.x, unit.z - unit.lastFiredPosition.z) >=
      profile.scootClearanceDistanceMeters - 1e-5;

  recordScoot(state, unit, sample.waypoints, sample.costMeters, sample.commandPipCost);
  recordTurnUnits(state);

  const moveEvent: UnitMovedEvent = {
    type: 'unit_moved',
    timeSec: 0,
    durationSec,
    side: unit.side,
    unitId: unit.id,
    waypoints: sample.waypoints,
    costMeters: sample.costMeters,
    remainingBudgetMeters: unit.remainingBudgetMeters,
    commandPipCost: sample.commandPipCost,
    lockResetCleared,
  };

  return {
    ok: true,
    timeline: {
      viewerSide,
      durationSec,
      events: [moveEvent],
    },
  };
}
