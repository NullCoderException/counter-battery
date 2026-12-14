import {
  BATTLEFIELD_CONFIG,
  type CraterPatch,
  type CraterSpec,
  type Vec3,
} from '../contracts/sim';
import { CELL_SIZE, GRID_VERTICES, HALF_WORLD } from './terrain';

const RIM_PEAK_RADIUS_FACTOR = 1.08;
const BOWL_BLEND_SHOULDER = 0.25;

function smoothstep01(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * (3 - 2 * clamped);
}

/**
 * C¹ smooth rounded-shoulder ease on [0, 1] with zero derivative at endpoints
 * and lower peak gradient (`1 / (1 - a) = 1.333`) than cubic smoothstep (`1.5`),
 * keeping single flat-ground crater wall triangles strictly < 28° across all sub-cell offsets.
 */
function smoothBowlEase(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const a = BOWL_BLEND_SHOULDER;
  const maxSlope = 1 / (1 - a);
  if (clamped < a) {
    return (0.5 * maxSlope * clamped * clamped) / a;
  }
  if (clamped <= 1 - a) {
    return 0.5 * maxSlope * a + maxSlope * (clamped - a);
  }
  const rem = 1 - clamped;
  return 1 - (0.5 * maxSlope * rem * rem) / a;
}

/**
 * Smooth C¹ bowl-and-rim crater profile clamped at `outerRadius = bowlRadiusMeters * outerRadiusFactor`.
 * Max wall slope on flat ground stays strictly < 28° across all sub-cell center offsets.
 */
export function evaluateCraterDelta(distMeters: number, spec: CraterSpec): number {
  const rimPeakRadius = spec.bowlRadiusMeters * RIM_PEAK_RADIUS_FACTOR;
  const outerRadius = spec.bowlRadiusMeters * spec.outerRadiusFactor;
  if (distMeters >= outerRadius) {
    return 0;
  }
  if (distMeters <= rimPeakRadius) {
    const s = smoothBowlEase(distMeters / rimPeakRadius);
    return -spec.depthMeters + (spec.depthMeters + spec.rimHeightMeters) * s;
  }
  const outerSpan = outerRadius - rimPeakRadius;
  const s = outerSpan > 0 ? smoothstep01((distMeters - rimPeakRadius) / outerSpan) : 1;
  return spec.rimHeightMeters * (1 - s);
}

/**
 * Mutates `heights` in-place with a smooth bowl-and-rim crater clamped to `-12 m` bedrock
 * and returns a compact row-major `CraterPatch` over the affected vertex `DirtyRect`.
 */
export function carveCrater(
  heights: Float32Array,
  center: Vec3,
  spec: CraterSpec,
): CraterPatch {
  const outerRadius = spec.bowlRadiusMeters * spec.outerRadiusFactor;
  const minIx = Math.max(0, Math.floor((center.x - outerRadius + HALF_WORLD) / CELL_SIZE));
  const maxIx = Math.min(
    GRID_VERTICES - 1,
    Math.ceil((center.x + outerRadius + HALF_WORLD) / CELL_SIZE),
  );
  const minIz = Math.max(0, Math.floor((center.z - outerRadius + HALF_WORLD) / CELL_SIZE));
  const maxIz = Math.min(
    GRID_VERTICES - 1,
    Math.ceil((center.z + outerRadius + HALF_WORLD) / CELL_SIZE),
  );

  const patchCols = maxIx - minIx + 1;
  const patchRows = maxIz - minIz + 1;
  const patchHeights = new Float32Array(patchCols * patchRows);

  for (let iz = minIz; iz <= maxIz; iz += 1) {
    const wz = -HALF_WORLD + iz * CELL_SIZE;
    const dz = wz - center.z;
    for (let ix = minIx; ix <= maxIx; ix += 1) {
      const wx = -HALF_WORLD + ix * CELL_SIZE;
      const dx = wx - center.x;
      const dist = Math.hypot(dx, dz);
      const gridIdx = iz * GRID_VERTICES + ix;
      const prevH = heights[gridIdx] ?? 0;
      const delta = evaluateCraterDelta(dist, spec);
      const nextH =
        delta !== 0
          ? Math.max(BATTLEFIELD_CONFIG.bedrockFloorMeters, prevH + delta)
          : prevH;
      heights[gridIdx] = nextH;
      patchHeights[(iz - minIz) * patchCols + (ix - minIx)] = heights[gridIdx]!;
    }
  }

  return {
    dirtyRect: { minIx, maxIx, minIz, maxIz },
    heights: patchHeights,
    center: { ...center },
    bowlRadiusMeters: spec.bowlRadiusMeters,
  };
}
