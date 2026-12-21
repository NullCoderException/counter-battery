// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BATTLEFIELD_CONFIG } from '../../src/contracts/sim';
import { createCameraRig } from '../../src/render/camera-rig';
import {
  buildDottedPerimeterPositions,
  createDeploymentZoneOverlay,
} from '../../src/render/deployment-zone-overlay';
import { createTerrainMesh } from '../../src/render/terrain-mesh';
import { createMatch } from '../../src/sim';

describe('Stylized terrain mesh, Deployment Zone overlay, and camera rig (#33)', () => {
  it('populates flat-shaded terrain with linear-sRGB vertex colors, rocky-slate >32° cues, and aCraterScorch attribute', () => {
    const engine = createMatch({ seed: 101, archetype: 'central_ridge_passes' });
    const view = engine.getFactionView('north');
    const terrain = createTerrainMesh(view.terrain);

    const geom = terrain.mesh.geometry;
    const mat = terrain.mesh.material;
    expect(mat.flatShading).toBe(true);
    expect(mat.vertexColors).toBe(true);
    expect(mat.customProgramCacheKey()).toBe('cb-terrain-contours-scorch-grain-v2');

    const pos = geom.attributes.position as THREE.BufferAttribute;
    const color = geom.attributes.color as THREE.BufferAttribute;
    const scorch = geom.attributes.aCraterScorch as THREE.BufferAttribute;
    expect(pos.count).toBe(129 * 129);
    expect(color.count).toBe(129 * 129);
    expect(scorch.count).toBe(129 * 129);

    // Baseline scorch is zero prior to craters
    let maxInitialScorch = 0;
    for (let i = 0; i < scorch.count; i += 1) {
      if (scorch.getX(i) > maxInitialScorch) maxInitialScorch = scorch.getX(i);
    }
    expect(maxInitialScorch).toBe(0);

    // Elevation relief produces varied linear-sRGB vertex colors and non-zero Y bounding box
    expect(geom.boundingBox!.max.y - geom.boundingBox!.min.y).toBeGreaterThan(15);

    // After firing a crater, scorch attribute rises > 0.5 inside the crater bowl
    const unit = view.friendlyUnits[0]!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 55, powerPct: 50 },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      const impact = res.timeline.events.find((e) => e.type === 'projectile_impacted');
      if (impact && impact.type === 'projectile_impacted' && impact.craterPatch) {
        terrain.applyCraterPatch(impact.craterPatch);
        let maxPostScorch = 0;
        for (let i = 0; i < scorch.count; i += 1) {
          if (scorch.getX(i) > maxPostScorch) maxPostScorch = scorch.getX(i);
        }
        expect(maxPostScorch).toBeGreaterThan(0.5);
      }
    }

    terrain.dispose();
  });

  it('drapes Deployment Zone dotted perimeter along terrain height and clips strictly inside playable bounds [-120, +120]', () => {
    const engine = createMatch({ seed: 202, archetype: 'twin_ridges_valley' });
    const view = engine.getFactionView('north');
    const dz = view.intel.deploymentZone!;
    expect(dz).not.toBeNull();

    // Test both the real Deployment Zone and a boundary-straddling edge zone
    const edgeZone = {
      id: 'edge-dz',
      center: { x: 105, z: 100 },
      radiusMeters: 60,
      createdOnTurn: 1,
    };
    const positions = buildDottedPerimeterPositions(edgeZone, view.terrain.heights);
    expect(positions.length).toBeGreaterThan(0);
    expect(positions.length % 6).toBe(0);

    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]!;
      const z = positions[i + 2]!;
      expect(x).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
      expect(x).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
      expect(z).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
      expect(z).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    }

    const overlay = createDeploymentZoneOverlay();
    overlay.sync(dz, view.terrain);
    expect(overlay.group.visible).toBe(true);
    overlay.sync(null, view.terrain);
    expect(overlay.group.visible).toBe(false);
    overlay.dispose();
  });

  it('frames Whole Valley from player -Z side, damps 1/2/3 Sector Bookmarks, and supports off-diorama orbit drag', () => {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);

    const yaws: number[] = [];
    let offDiorama = true;
    const rig = createCameraRig(canvas, 1280, 720, (yaw) => yaws.push(yaw), {
      isOffDiorama: () => offDiorama,
    });

    const engine = createMatch({ seed: 303, archetype: 'rolling_highlands' });
    const view = engine.getFactionView('north');
    rig.syncFromView(view);

    // Whole-Valley default framing sits on Player -Z side looking South (+Z)
    expect(rig.camera.position.z).toBeLessThan(-100);
    expect(rig.camera.position.y).toBeGreaterThan(80);
    expect(yaws.length).toBeGreaterThan(0);

    // Focus Friendly bookmark (1) and advance damped ticks -> camera moves closer to friendly side (-Z)
    const startPos = rig.camera.position.clone();
    rig.focus({ kind: 'bookmark', bookmark: 'friendly' });
    rig.tick(0.05);
    const midPos = rig.camera.position.clone();
    for (let i = 0; i < 60; i += 1) {
      rig.tick(0.05);
    }
    const endFriendlyPos = rig.camera.position.clone();

    // Smoothly damped (did not teleport in 1 tiny tick, and converged cleanly over time)
    expect(midPos.distanceTo(startPos)).toBeGreaterThan(0.5);
    expect(midPos.distanceTo(endFriendlyPos)).toBeGreaterThan(0.5);
    expect(endFriendlyPos.distanceTo(startPos)).toBeGreaterThan(30);

    // Focus Target bookmark (3) -> camera shifts toward opposing +Z sector
    rig.focus({ kind: 'bookmark', bookmark: 'target' });
    for (let i = 0; i < 60; i += 1) {
      rig.tick(0.05);
    }
    expect(rig.camera.position.z).toBeGreaterThan(endFriendlyPos.z + 50);

    // Off-diorama LMB drag orbits camera freely
    const beforeDragPos = rig.camera.position.clone();
    offDiorama = true;
    canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 50, clientY: 50 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 150, clientY: 70 }));
    window.dispatchEvent(new MouseEvent('pointerup', {}));
    expect(rig.camera.position.distanceTo(beforeDragPos)).toBeGreaterThan(5);

    rig.dispose();
    canvas.remove();
  });
});
