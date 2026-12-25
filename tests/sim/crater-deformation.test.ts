import { describe, expect, it } from 'vitest';
import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
} from '../../src/contracts/sim';
import { createMatch, restoreMatch } from '../../src/sim';
import { ONE_EXACT_SHELL, useRules } from '../support/rules';

useRules(ONE_EXACT_SHELL);

function triangleSlopeDeg(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
): number {
  const e1x = x1 - x0;
  const e1y = y1 - y0;
  const e1z = z1 - z0;
  const e2x = x2 - x0;
  const e2y = y2 - y0;
  const e2z = z2 - z0;

  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len === 0) return 0;
  const cosAngle = Math.min(1, Math.max(0, Math.abs(ny) / len));
  return (Math.acos(cosAngle) * 180) / Math.PI;
}

function maxTriangleSlopeInRectDeg(
  heights: Float32Array,
  minIx: number,
  maxIx: number,
  minIz: number,
  maxIz: number,
): number {
  const cols = BATTLEFIELD_CONFIG.gridVertices;
  const cell = BATTLEFIELD_CONFIG.cellSizeMeters;
  const half = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
  let maxSlope = 0;

  const startIx = Math.max(0, minIx);
  const endIx = Math.min(BATTLEFIELD_CONFIG.gridCells - 1, maxIx);
  const startIz = Math.max(0, minIz);
  const endIz = Math.min(BATTLEFIELD_CONFIG.gridCells - 1, maxIz);

  for (let iz = startIz; iz <= endIz; iz += 1) {
    const z0 = -half + iz * cell;
    const z1 = z0 + cell;
    for (let ix = startIx; ix <= endIx; ix += 1) {
      const x0 = -half + ix * cell;
      const x1 = x0 + cell;
      const ha = heights[iz * cols + ix] ?? 0;
      const hd = heights[iz * cols + (ix + 1)] ?? 0;
      const hb = heights[(iz + 1) * cols + ix] ?? 0;
      const hc = heights[(iz + 1) * cols + (ix + 1)] ?? 0;

      // Exact Three.js PlaneGeometry triangles: (a, b, d) and (b, c, d)
      const s1 = triangleSlopeDeg(x0, ha, z0, x0, hb, z1, x1, hd, z0);
      const s2 = triangleSlopeDeg(x0, hb, z1, x1, hc, z1, x1, hd, z0);
      if (s1 > maxSlope) maxSlope = s1;
      if (s2 > maxSlope) maxSlope = s2;
    }
  }
  return maxSlope;
}

describe('Crater deformation, CraterPatch parity, sub-cell <28° slope, and bedrock clamp', () => {
  it('carves a smooth bowl-and-rim Crater matching CraterPatch dirtyRect bit-for-bit', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const unit = engine.getFactionView('north').friendlyUnits[0]!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    expect(impact).toBeDefined();
    expect(impact!.outOfBounds).toBe(false);
    expect(impact!.craterPatch).not.toBeNull();

    const patch = impact!.craterPatch!;
    const { minIx, maxIx, minIz, maxIz } = patch.dirtyRect;
    const patchCols = maxIx - minIx + 1;
    const patchRows = maxIz - minIz + 1;
    expect(patch.heights.length).toBe(patchCols * patchRows);
    expect(patch.bowlRadiusMeters).toBe(UNIT_PROFILES.howitzer.crater.bowlRadiusMeters);

    const postHeights = res.view.terrain.heights;
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;

    for (let iz = 0; iz < BATTLEFIELD_CONFIG.gridVertices; iz += 1) {
      for (let ix = 0; ix < BATTLEFIELD_CONFIG.gridVertices; ix += 1) {
        const worldH = postHeights[iz * BATTLEFIELD_CONFIG.gridVertices + ix]!;
        const inside = ix >= minIx && ix <= maxIx && iz >= minIz && iz <= maxIz;
        if (inside) {
          const patchH = patch.heights[(iz - minIz) * patchCols + (ix - minIx)]!;
          expect(worldH).toBe(patchH);
          if (worldH < minH) minH = worldH;
          if (worldH > maxH) maxH = worldH;
        } else {
          expect(worldH).toBe(0);
        }
      }
    }

    // Bowl depression near -2.0 m and smooth raised outer rim near +0.35 m
    expect(minH).toBeLessThan(-1.7);
    expect(minH).toBeGreaterThanOrEqual(-UNIT_PROFILES.howitzer.crater.depthMeters - 1e-5);
    expect(maxH).toBeGreaterThan(0.15);
    expect(maxH).toBeLessThanOrEqual(UNIT_PROFILES.howitzer.crater.rimHeightMeters + 1e-5);
  });

  it('keeps single flat-ground Crater max triangle wall slope strictly < 28° across sub-cell center offsets', () => {
    const quadrantsSeen = new Set<string>();
    let worstObservedSlopeDeg = 0;

    // Vary azimuth and power slightly to scatter crater centers across sub-cell (u, v) offsets
    for (let ai = 0; ai < 7; ai += 1) {
      for (let pi = 0; pi < 7; pi += 1) {
        const engine = createMatch({ seed: 100 + ai * 10 + pi, flatTerrain: true });
        const unit = engine.getFactionView('north').friendlyUnits[0]!;
        const azimuthDeg = 178.4 + ai * 0.45;
        const powerPct = 38.0 + pi * 0.28;

        const res = engine.dispatch('north', {
          type: 'fire',
          unitId: unit.id,
          aim: { azimuthDeg, elevationDeg: 45, powerPct },
        });
        expect(res.ok).toBe(true);
        if (!res.ok) continue;

        const impact = res.timeline.events.find(
          (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
        )!;
        expect(impact.craterPatch).not.toBeNull();
        const patch = impact.craterPatch!;

        const gx = (patch.center.x + 128) / 2;
        const gz = (patch.center.z + 128) / 2;
        const u = gx - Math.floor(gx);
        const v = gz - Math.floor(gz);
        quadrantsSeen.add(`${u < 0.5 ? 'L' : 'R'}-${v < 0.5 ? 'T' : 'B'}`);

        const maxSlope = maxTriangleSlopeInRectDeg(
          res.view.terrain.heights,
          patch.dirtyRect.minIx - 1,
          patch.dirtyRect.maxIx + 1,
          patch.dirtyRect.minIz - 1,
          patch.dirtyRect.maxIz + 1,
        );
        if (maxSlope > worstObservedSlopeDeg) {
          worstObservedSlopeDeg = maxSlope;
        }
        expect(maxSlope).toBeLessThan(BATTLEFIELD_CONFIG.singleCraterFlatGroundMaxSlopeDeg);
      }
    }

    // Confirm we actually sampled all 4 sub-cell quadrants
    expect(quadrantsSeen.size).toBe(4);
    expect(worstObservedSlopeDeg).toBeGreaterThan(15);
    expect(worstObservedSlopeDeg).toBeLessThan(28);
  });

  it('clamps crater deformation strictly to -12 m bedrock floor via restoreMatch', () => {
    const baseEngine = createMatch({ seed: 32, flatTerrain: true });
    const snapshot = baseEngine.exportSnapshot();

    // Lower the flat terrain in the snapshot to -11.0 m so a -2.0 m crater hits -12.0 m bedrock
    const loweredHeights = new Array<number>(129 * 129).fill(-11.0);
    const lowSnapshot: MatchSnapshot = {
      ...snapshot,
      state: {
        ...snapshot.state,
        initialHeights: loweredHeights,
        heights: loweredHeights,
      },
    };

    const lowEngine = restoreMatch(lowSnapshot);
    const unit = lowEngine.getFactionView('north').friendlyUnits[0]!;
    expect(unit.position.y).toBeCloseTo(-11.0, 4);

    const res = lowEngine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    let minHeight = Number.POSITIVE_INFINITY;
    for (const h of res.view.terrain.heights) {
      if (h < minHeight) minHeight = h;
    }
    expect(minHeight).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.bedrockFloorMeters);
    expect(minHeight).toBeCloseTo(BATTLEFIELD_CONFIG.bedrockFloorMeters, 5);
  });
});
