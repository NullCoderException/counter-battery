import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createRimLight,
  createWarTableBackdropTexture,
  excludeFromToneMapping,
  LOOK_TONE_MAPPING,
} from '../../src/render/look';
import { createDeploymentZoneOverlay } from '../../src/render/deployment-zone-overlay';
import { createImpactContactOverlay } from '../../src/render/impact-contact-overlay';
import { createOriginZoneOverlay } from '../../src/render/origin-zone-overlay';
import { createScootOverlay } from '../../src/render/scoot-overlay';
import { cavityShade, createTerrainMesh } from '../../src/render/terrain-mesh';
import { createStylizedTerrainMaterial } from '../../src/render/terrain-shader';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import type { ProjectileImpactedEvent } from '../../src/contracts/sim';
import { createMatch } from '../../src/sim';

const collectMaterials = (root: THREE.Object3D): THREE.Material[] => {
  const out: THREE.Material[] = [];
  root.traverse((obj) => {
    const m = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (m) out.push(...(Array.isArray(m) ? m : [m]));
  });
  return out;
};

describe('Look pass (issue #62, pure geometry, zero WebGL)', () => {
  it('uses the ACES Filmic tone mapper, the measured closest match to the pre-#62 palette', () => {
    expect(LOOK_TONE_MAPPING).toBe(THREE.ACESFilmicToneMapping);
  });

  it('opts every intel and tactical overlay material out of tone mapping, including late ones', () => {
    const overlays = [
      createDeploymentZoneOverlay().group,
      createOriginZoneOverlay().group,
      createImpactContactOverlay().group,
      createScootOverlay().group,
      createTrajectoryOverlay().group,
    ];
    let total = 0;
    for (const group of overlays) {
      const materials = collectMaterials(group);
      total += materials.length;
      excludeFromToneMapping(group);
      for (const mat of materials) expect(mat.toneMapped).toBe(false);
      // Idempotent: a second pass has nothing left to change...
      expect(excludeFromToneMapping(group)).toBe(0);
      // ...until an overlay adds a material later (live contact, zone badge).
      const late = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
      group.add(late);
      expect(excludeFromToneMapping(group)).toBe(1);
      expect(late.material.toneMapped).toBe(false);
    }
    expect(total).toBeGreaterThan(10);
  });

  it('leaves the lit terrain tone mapped', () => {
    const { material, dispose } = createStylizedTerrainMaterial();
    expect(material.toneMapped).toBe(true);
    dispose();
  });

  it('builds a deterministic sRGB radial backdrop that is brighter at the centre than the edge', () => {
    const a = createWarTableBackdropTexture();
    const b = createWarTableBackdropTexture();
    expect(a.colorSpace).toBe(THREE.SRGBColorSpace);
    const data = a.image.data as Uint8Array;
    expect(Array.from(data)).toEqual(Array.from(b.image.data as Uint8Array));
    const size = a.image.width;
    const px = (x: number, y: number): number => {
      const i = (y * size + x) * 4;
      return data[i]! + data[i + 1]! + data[i + 2]!;
    };
    expect(px(size / 2, size / 2)).toBeGreaterThan(px(2, 2) + 40);
    // Stays a dark backdrop: nothing brighter than a muted slate.
    let brightest = 0;
    for (let i = 0; i < data.length; i += 1) {
      if (i % 4 !== 3 && data[i]! > brightest) brightest = data[i]!;
    }
    expect(brightest).toBeLessThan(80);
    a.dispose();
    b.dispose();
  });

  it('adds a shadowless rim light behind and below the sun', () => {
    const sun = new THREE.Vector3(110, 175, -80);
    const rim = createRimLight(sun);
    expect(rim.castShadow).toBe(false);
    expect(Math.sign(rim.position.x)).toBe(-Math.sign(sun.x));
    expect(Math.sign(rim.position.z)).toBe(-Math.sign(sun.z));
    expect(rim.position.y).toBeGreaterThan(0);
    expect(rim.position.y).toBeLessThan(sun.y);
    expect(rim.intensity).toBeLessThan(0.6);
  });

  it('darkens hollows mildly, lifts crests slightly, and leaves flat ground alone', () => {
    expect(cavityShade(0)).toBe(1);
    expect(cavityShade(0.5)).toBeLessThan(1);
    expect(cavityShade(5)).toBeCloseTo(0.74, 5);
    expect(cavityShade(-5)).toBeCloseTo(1.07, 5);
  });

  it('darkens a crater bowl when the crater is carved', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const view = engine.getFactionView('north');
    const terrain = createTerrainMesh(view.terrain);
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: view.friendlyUnits[0]!.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    const patch = impact.craterPatch!;
    const cols = view.terrain.gridVertices;
    const color = terrain.mesh.geometry.getAttribute('color');

    // Deepest vertex of the patch = the bowl centre.
    const patchCols = patch.dirtyRect.maxIx - patch.dirtyRect.minIx + 1;
    let deepest = 0;
    for (let i = 1; i < patch.heights.length; i += 1) {
      if (patch.heights[i]! < patch.heights[deepest]!) deepest = i;
    }
    const ix = patch.dirtyRect.minIx + (deepest % patchCols);
    const iz = patch.dirtyRect.minIz + Math.floor(deepest / patchCols);
    const idx = iz * cols + ix;
    // A vertex just outside the dirty rect, within the cavity kernel's reach.
    const outsideIdx = iz * cols + (patch.dirtyRect.minIx - 1);

    const before = color.getY(idx);
    const outsideBefore = color.getY(outsideIdx);
    terrain.applyCraterPatch(patch);
    expect(color.getY(idx)).toBeLessThan(before * 0.9);
    // The recolour margin covers the kernel: the neighbour outside the rect was refreshed too.
    expect(color.getY(outsideIdx)).not.toBe(outsideBefore);
    terrain.dispose();
  });
});
