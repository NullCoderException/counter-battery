import { BATTLEFIELD_CONFIG } from '../contracts/sim';

export const GRID_CELLS = BATTLEFIELD_CONFIG.gridCells;
export const GRID_VERTICES = BATTLEFIELD_CONFIG.gridVertices;
export const CELL_SIZE = BATTLEFIELD_CONFIG.cellSizeMeters;
export const HALF_WORLD = BATTLEFIELD_CONFIG.halfWorldSizeMeters;

export function createFlatHeightmap(): Float32Array {
  return new Float32Array(GRID_VERTICES * GRID_VERTICES);
}

export function isWithinWorldBounds(x: number, z: number): boolean {
  return x >= -HALF_WORLD && x <= HALF_WORLD && z >= -HALF_WORLD && z <= HALF_WORLD;
}

/**
 * Mean elevation of the playable area. High-Gain Overclock measures its high-ground bonus from it,
 * on the uncratered heightmap (`COUNTER_BATTERY_CONFIG.overclockHighGroundMeters`).
 */
export function computePlayableMeanElevation(initialHeights: Float32Array): number {
  const first = (BATTLEFIELD_CONFIG.playableMinCoord + HALF_WORLD) / CELL_SIZE;
  const last = (BATTLEFIELD_CONFIG.playableMaxCoord + HALF_WORLD) / CELL_SIZE;
  let sum = 0;
  for (let iz = first; iz <= last; iz += 1) {
    for (let ix = first; ix <= last; ix += 1) sum += initialHeights[iz * GRID_VERTICES + ix]!;
  }
  return sum / ((last - first + 1) * (last - first + 1));
}

/**
 * Exact barycentric height sampling matching Three.js `PlaneGeometry(256, 256, 128, 128)`
 * rotated `-Math.PI / 2` around X with quad diagonal `b(0,1)-d(1,0)` (`u + v <= 1`).
 */
export function sampleHeight(heights: Float32Array, x: number, z: number): number {
  const clampedX = Math.max(-HALF_WORLD, Math.min(HALF_WORLD, x));
  const clampedZ = Math.max(-HALF_WORLD, Math.min(HALF_WORLD, z));
  const gx = (clampedX + HALF_WORLD) / CELL_SIZE;
  const gz = (clampedZ + HALF_WORLD) / CELL_SIZE;

  const ix = Math.min(GRID_CELLS - 1, Math.max(0, Math.floor(gx)));
  const iz = Math.min(GRID_CELLS - 1, Math.max(0, Math.floor(gz)));
  const u = gx - ix;
  const v = gz - iz;

  const row0 = iz * GRID_VERTICES;
  const row1 = (iz + 1) * GRID_VERTICES;
  const ha = heights[row0 + ix] ?? 0; // (0, 0)
  const hd = heights[row0 + ix + 1] ?? 0; // (1, 0)
  const hb = heights[row1 + ix] ?? 0; // (0, 1)
  const hc = heights[row1 + ix + 1] ?? 0; // (1, 1)

  if (u + v <= 1) {
    return ha + u * (hd - ha) + v * (hb - ha);
  }
  return hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
}
