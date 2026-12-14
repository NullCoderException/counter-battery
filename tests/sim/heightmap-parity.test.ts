import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BATTLEFIELD_CONFIG, type FactionView } from '../../src/contracts/sim';
import { createMatch, previewAim } from '../../src/sim';

function createThreeTerrainRaycaster(heights: Float32Array): {
  sampleY: (x: number, z: number) => number;
  dispose: () => void;
} {
  const geom = new THREE.PlaneGeometry(
    BATTLEFIELD_CONFIG.worldSizeMeters,
    BATTLEFIELD_CONFIG.worldSizeMeters,
    BATTLEFIELD_CONFIG.gridCells,
    BATTLEFIELD_CONFIG.gridCells,
  );
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < heights.length; i += 1) {
    pos.setY(i, heights[i] ?? 0);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingBox();
  geom.computeBoundingSphere();

  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geom, material);
  const raycaster = new THREE.Raycaster();
  const origin = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, 0);

  return {
    sampleY(x: number, z: number): number {
      origin.set(x, 200, z);
      raycaster.set(origin, down);
      const hits = raycaster.intersectObject(mesh, false);
      expect(hits.length).toBeGreaterThan(0);
      return hits[0]!.point.y;
    },
    dispose(): void {
      geom.dispose();
      material.dispose();
    },
  };
}

function sampleBilinear(heights: Float32Array, x: number, z: number): number {
  const gx = (x + 128) / 2;
  const gz = (z + 128) / 2;
  const ix = Math.min(127, Math.max(0, Math.floor(gx)));
  const iz = Math.min(127, Math.max(0, Math.floor(gz)));
  const u = gx - ix;
  const v = gz - iz;
  const row0 = iz * 129;
  const row1 = (iz + 1) * 129;
  const ha = heights[row0 + ix] ?? 0;
  const hd = heights[row0 + ix + 1] ?? 0;
  const hb = heights[row1 + ix] ?? 0;
  const hc = heights[row1 + ix + 1] ?? 0;
  return (1 - u) * (1 - v) * ha + u * (1 - v) * hd + (1 - u) * v * hb + u * v * hc;
}

describe('Heightmap u + v <= 1 triangulation parity with Three.js PlaneGeometry', () => {
  it('matches rotated 128x128 PlaneGeometry triangles on both sides of the u + v = 1 diagonal (never bilinear)', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const baseView = engine.getFactionView('player');
    const unit = baseView.friendlyUnits[0]!;

    // Checkerboard 4 m saddle: steep enough to diverge strongly from bilinear interpolation
    // while letting high-angle shots (78°) land on both u + v < 1 and u + v > 1 faces.
    const heights = new Float32Array(129 * 129);
    for (let iz = 0; iz < 129; iz += 1) {
      const wz = -128 + iz * 2;
      for (let ix = 0; ix < 129; ix += 1) {
        const wx = -128 + ix * 2;
        if (Math.hypot(wx - unit.position.x, wz - unit.position.z) < 6) {
          heights[iz * 129 + ix] = 0;
        } else {
          heights[iz * 129 + ix] = (ix + iz) % 2 === 1 ? 4 : 0;
        }
      }
    }

    const saddleView: FactionView = {
      ...baseView,
      terrain: {
        ...baseView.terrain,
        initialHeights: new Float32Array(heights),
        heights,
      },
    };

    const threeTerrain = createThreeTerrainRaycaster(heights);
    let testedLowerHalf = 0;
    let testedUpperHalf = 0;

    try {
      for (const azimuthDeg of [165, 173.4, 178.2, 181.9, 186.5, 194]) {
        for (const powerPct of [26, 29, 32, 35, 38, 41]) {
          const preview = previewAim(saddleView, unit.id, {
            azimuthDeg,
            elevationDeg: 78,
            powerPct,
          });
          expect(preview.outOfBounds).toBe(false);
          expect(preview.landingPoint).not.toBeNull();
          const pt = preview.landingPoint!;

          const gx = (pt.x + 128) / 2;
          const gz = (pt.z + 128) / 2;
          const u = gx - Math.floor(gx);
          const v = gz - Math.floor(gz);
          const sum = u + v;

          const threeY = threeTerrain.sampleY(pt.x, pt.z);
          expect(pt.y).toBeCloseTo(threeY, 3);

          // Away from cell edges, barycentric u + v <= 1 must diverge sharply from bilinear
          if (u > 0.15 && u < 0.85 && v > 0.15 && v < 0.85) {
            const bilinearY = sampleBilinear(heights, pt.x, pt.z);
            expect(Math.abs(pt.y - bilinearY)).toBeGreaterThan(0.15);
            if (sum < 0.95) testedLowerHalf += 1;
            if (sum > 1.05) testedUpperHalf += 1;
          }
        }
      }
    } finally {
      threeTerrain.dispose();
    }

    expect(testedLowerHalf).toBeGreaterThan(0);
    expect(testedUpperHalf).toBeGreaterThan(0);
  });
});
