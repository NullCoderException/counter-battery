// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { InteractionState } from '../../src/contracts/client';
import { createDeploymentZoneOverlay } from '../../src/render/deployment-zone-overlay';
import {
  writeDynamicLineDistances,
  writeDynamicPositions,
} from '../../src/render/dynamic-geometry';
import { createScootOverlay } from '../../src/render/scoot-overlay';
import { createTerrainMesh } from '../../src/render/terrain-mesh';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import { computeScootField, createMatch, previewAim, sampleScootPath } from '../../src/sim';

/**
 * #55: three.js frees an attribute's GL buffer only when its geometry is disposed, so
 * overlays must reuse attributes instead of `setAttribute(new …)` per update.
 */
describe('Overlay geometry reuse (no leaked GL buffers) and terrain resync gating (#55)', () => {
  it('writeDynamicPositions reuses one attribute, limits the draw range, and grows by disposing first', () => {
    const geo = new THREE.BufferGeometry();
    let disposeEvents = 0;
    geo.addEventListener('dispose', () => {
      disposeEvents += 1;
    });

    writeDynamicPositions(geo, new Float32Array([0, 0, 0, 10, 2, -4]));
    const first = geo.getAttribute('position');
    expect(geo.drawRange.count).toBe(2);
    expect(geo.boundingBox!.max.x).toBe(10);

    for (let n = 1; n <= 16; n += 1) {
      writeDynamicPositions(geo, new Float32Array(n * 3).fill(n));
      expect(geo.getAttribute('position')).toBe(first);
      expect(geo.drawRange.count).toBe(n);
    }
    // Bounds only cover the used range, not stale tail data.
    writeDynamicPositions(geo, new Float32Array([1, 1, 1]));
    expect(geo.boundingBox!.max.x).toBe(1);
    expect(disposeEvents).toBe(0);

    // Outgrowing capacity disposes (frees the old GL buffer) exactly once, then swaps.
    writeDynamicPositions(geo, new Float32Array(17 * 3));
    expect(disposeEvents).toBe(1);
    expect(geo.getAttribute('position')).not.toBe(first);
    expect(geo.drawRange.count).toBe(17);

    writeDynamicLineDistances(geo, new Float32Array([0, 0, 0, 3, 4, 0, 3, 4, 12]));
    const dist = geo.getAttribute('lineDistance');
    expect(Array.from(dist.array.slice(0, 3))).toEqual([0, 5, 17]);
    writeDynamicLineDistances(geo, new Float32Array([0, 0, 0, 1, 0, 0]));
    expect(geo.getAttribute('lineDistance')).toBe(dist);
  });

  it('trajectory overlay keeps the same arc/ghost attributes across 30 aim nudges', () => {
    const engine = createMatch({ seed: 34 });
    const view = engine.getFactionView('north');
    const overlay = createTrajectoryOverlay();
    const unitId = view.friendlyUnits[0]!.id;
    const seenArc = new Set<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>();
    const seenGhost = new Set<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>();
    const chaffAttrsBefore = overlay.chaffRingGroup.children.map(
      (child) => (child as THREE.Mesh).geometry.getAttribute('position'),
    );
    const ghost = previewAim(view, unitId, { azimuthDeg: 170, elevationDeg: 40, powerPct: 50 });

    for (let i = 0; i < 30; i += 1) {
      const ordnance = i % 2 === 0 ? 'he' : 'chaff';
      const preview = previewAim(
        view,
        unitId,
        {
          azimuthDeg: 180 + i,
          elevationDeg: 30 + i,
          powerPct: 40 + i,
        },
        ordnance === 'chaff' ? 'howitzer_chaff_155mm' : undefined,
      );
      overlay.update({
        preview,
        showPreview: true,
        showGhostArc: true,
        ghostArcPoints: ghost.points,
        terrain: view.terrain,
        ordnance,
      });
      seenArc.add(overlay.arcLine.geometry.getAttribute('instanceStart'));
      seenGhost.add(overlay.ghostLine.geometry.getAttribute('lineDistance'));
      // Line2 draws one instanced quad per segment (#61).
      expect(overlay.arcLine.geometry.instanceCount).toBe(preview.points.length - 1);
    }
    // At most a couple of geometric growth steps, never one attribute per update.
    expect(seenArc.size).toBeLessThanOrEqual(4);
    expect(seenGhost.size).toBe(1);
    // Draped Chaff preview ring reuses its exact preallocated position attributes.
    const chaffAttrsAfter = overlay.chaffRingGroup.children.map(
      (child) => (child as THREE.Mesh).geometry.getAttribute('position'),
    );
    expect(chaffAttrsAfter).toEqual(chaffAttrsBefore);
    overlay.dispose();
  });

  it('scoot overlay reuses its hover-path and footprint attributes across 300 hovers', () => {
    const engine = createMatch({ seed: 34 });
    const view = engine.getFactionView('north');
    const unit = view.friendlyUnits[0]!;
    const field = computeScootField(view, unit.id);
    const overlay = createScootOverlay();
    const base: InteractionState = {
      selectedUnitId: unit.id,
      mode: 'scoot',
      draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
      arcPreset: 'standard',
      aimPreview: null,
      showGhostArc: false,
      ghostArcPoints: null,
      scootField: field,
      hoveredScootPath: null,
      hoveredTerrainPoint: null,
      playbackPhase: 'idle',
      inspectingBattlefield: false,
    };
    overlay.sync(view, base);
    const fillAttr = overlay.footprintFillMesh.geometry.getAttribute('position');
    const seenPath = new Set<unknown>();

    for (let i = 0; i < 300; i += 1) {
      const angle = (i / 300) * Math.PI * 8;
      const r = 2 + (i % 25);
      const point = { x: unit.position.x + Math.cos(angle) * r, z: unit.position.z + Math.sin(angle) * r };
      overlay.sync(view, { ...base, hoveredScootPath: sampleScootPath(field, point) });
      seenPath.add(overlay.hoverPathLine.geometry.getAttribute('position'));
    }

    expect(overlay.footprintFillMesh.geometry.getAttribute('position')).toBe(fillAttr);
    expect(seenPath.size).toBeLessThanOrEqual(4);
    overlay.dispose();
  });

  it('deployment zone overlay does not rewrite its perimeter for an unchanged zone', () => {
    const view = createMatch({ seed: 34 }).getFactionView('north');
    expect(view.intel.deploymentZone).not.toBeNull();
    const overlay = createDeploymentZoneOverlay();
    overlay.sync(view.intel.deploymentZone, view.terrain);
    const attr = overlay.perimeterLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const version = attr.version;
    for (let i = 0; i < 20; i += 1) overlay.sync(view.intel.deploymentZone, view.terrain);
    expect(overlay.perimeterLine.geometry.getAttribute('position')).toBe(attr);
    expect(attr.version).toBe(version);
    overlay.dispose();
  });

  it('terrain mesh only re-uploads when heights actually change', () => {
    const engine = createMatch({ seed: 34 });
    const view = engine.getFactionView('north');
    const terrain = createTerrainMesh(view.terrain);
    const geo = terrain.mesh.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const color = geo.getAttribute('color') as THREE.BufferAttribute;
    const posVersion = pos.version;
    const colorVersion = color.version;

    // Same heights (even a fresh copy, as each FactionView carries) -> no-op.
    expect(terrain.syncFromTerrainView(view.terrain)).toBe(false);
    expect(terrain.syncFromTerrainView(engine.getFactionView('north').terrain)).toBe(false);
    expect(pos.version).toBe(posVersion);
    expect(color.version).toBe(colorVersion);

    // A real height change (e.g. crater) -> full rewrite.
    const cratered = new Float32Array(view.terrain.heights);
    cratered[64 * 129 + 64] = cratered[64 * 129 + 64]! - 1.5;
    expect(terrain.syncFromTerrainView({ ...view.terrain, heights: cratered })).toBe(true);
    expect(pos.version).toBeGreaterThan(posVersion);
    expect(pos.getY(64 * 129 + 64)).toBeCloseTo(cratered[64 * 129 + 64]!, 5);
    terrain.dispose();
  });
});
