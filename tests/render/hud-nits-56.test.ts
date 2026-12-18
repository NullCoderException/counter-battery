// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BATTLEFIELD_CONFIG, type AimPreviewResult, type TerrainView } from '../../src/contracts/sim';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import { sampleRenderTerrainHeight } from '../../src/render/unit-mesh';
import { formatAimFieldValue } from '../../src/ui/aim-controls';

function slopedTerrain(): TerrainView {
  const verts = BATTLEFIELD_CONFIG.gridVertices;
  const heights = new Float32Array(verts * verts);
  for (let iz = 0; iz < verts; iz += 1) {
    for (let ix = 0; ix < verts; ix += 1) {
      // Steep 0.6 m/m slope rising toward +X: a flat ring here would be half-buried.
      heights[iz * verts + ix] = (ix - 64) * 2 * 0.6;
    }
  }
  return {
    worldSizeMeters: BATTLEFIELD_CONFIG.worldSizeMeters,
    gridCells: BATTLEFIELD_CONFIG.gridCells,
    gridVertices: verts,
    cellSizeMeters: BATTLEFIELD_CONFIG.cellSizeMeters,
    playableMinCoord: BATTLEFIELD_CONFIG.playableMinCoord,
    playableMaxCoord: BATTLEFIELD_CONFIG.playableMaxCoord,
    initialHeights: heights,
    heights,
  };
}

describe('#56 HUD/overlay nits', () => {
  it('5. formats aim inputs to one fixed decimal (215.3 never truncates to "215.:")', () => {
    expect(formatAimFieldValue(215.3)).toBe('215.3');
    expect(formatAimFieldValue(215.34999)).toBe('215.3');
    expect(formatAimFieldValue(359.96)).toBe('360.0');
    expect(formatAimFieldValue(45)).toBe('45.0');
    expect(formatAimFieldValue(-0.01)).toBe('0.0');
  });

  it('8. drapes the MLRS Salvo dispersion ring on the terrain instead of a flat, half-buried disc', () => {
    const terrain = slopedTerrain();
    const landing = { x: 10, y: sampleRenderTerrainHeight(terrain, 10, 60), z: 60 };
    const preview: AimPreviewResult = {
      points: [
        { x: 0, y: 0, z: -60 },
        { x: 5, y: 40, z: 0 },
        landing,
      ],
      landingPoint: landing,
      outOfBounds: false,
      clipRisk: { hasRisk: false, reason: 'none', terrainClip: false, friendlySplash: false, clipPoint: null },
      salvoDispersionRadiusMeters: 14,
    };
    const overlay = createTrajectoryOverlay();
    overlay.update({ preview, showPreview: true, showGhostArc: false, ghostArcPoints: null, terrain });

    expect(overlay.salvoRingGroup.visible).toBe(true);
    expect(overlay.salvoRingGroup.scale.x).toBeCloseTo(14, 3);
    overlay.group.updateMatrixWorld(true);

    let checked = 0;
    for (const child of overlay.salvoRingGroup.children) {
      const mesh = child as THREE.Mesh;
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i += 1) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const ground = sampleRenderTerrainHeight(terrain, v.x, v.z);
        // Every vertex sits just above the ground under it (never buried, never floating).
        expect(v.y - ground).toBeGreaterThan(0.2);
        expect(v.y - ground).toBeLessThan(0.5);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(100);
    overlay.dispose();
  });
});
