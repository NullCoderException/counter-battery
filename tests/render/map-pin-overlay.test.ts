// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { MapPin } from '../../src/contracts/client';
import { createMapPinOverlay } from '../../src/render/map-pin-overlay';
import { sampleRenderTerrainHeight } from '../../src/render/unit-mesh';
import { createMatch } from '../../src/sim';

describe('Terrain-draped chalk map pin overlay (#80)', () => {
  it('drapes chalk strokes on terrain height, shows turn badges per pin, and hides everything when cleared', () => {
    const view = createMatch({ seed: 39, archetype: 'central_ridge_passes' }).getFactionView('north');
    const overlay = createMapPinOverlay();

    // Initially empty: zero vertices drawn, zero visible badges.
    expect(overlay.chalkMesh.geometry.drawRange.count).toBe(0);
    expect(overlay.getVisibleBadgeCount()).toBe(0);

    const pins: MapPin[] = [
      { id: 'pin-1', position: { x: -14, z: 48 }, turnPlaced: 1 },
      { id: 'pin-2', position: { x: 22, z: 62 }, turnPlaced: 4 },
    ];
    overlay.sync(pins, view.terrain);

    // Every drawn chalk vertex sits strictly on the sampled terrain surface (+ small lift).
    const posAttr = overlay.chalkMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const drawCount = overlay.chalkMesh.geometry.drawRange.count;
    expect(drawCount).toBeGreaterThan(0);
    expect(drawCount % 3).toBe(0);

    for (let i = 0; i < drawCount; i += 1) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const groundY = sampleRenderTerrainHeight(view.terrain, vx, vz);
      expect(vy - groundY).toBeGreaterThan(0.15);
      expect(vy - groundY).toBeLessThan(0.8);
    }

    // Visible turn badges match each pin's turn number and hover above its terrain point.
    expect(overlay.getVisibleBadgeCount()).toBe(2);
    const activeBadges = overlay.badgeSprites.filter((s) => s.visible);
    expect(activeBadges.map((s) => s.userData.label)).toEqual(['T1', 'T4']);
    const pin1GroundY = sampleRenderTerrainHeight(view.terrain, -14, 48);
    expect(activeBadges[0]!.position.x).toBeCloseTo(-14, 4);
    expect(activeBadges[0]!.position.z).toBeCloseTo(48, 4);
    expect(activeBadges[0]!.position.y).toBeGreaterThan(pin1GroundY + 2);

    // Clearing all pins zeroes draw range and hides all sprites.
    overlay.sync([], view.terrain);
    expect(overlay.chalkMesh.geometry.drawRange.count).toBe(0);
    expect(overlay.getVisibleBadgeCount()).toBe(0);

    overlay.dispose();
  });

  it('re-drapes chalk vertices and turn badge onto crater deformation', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const preView = engine.getFactionView('north');
    const fireRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 48 },
    });
    expect(fireRes.ok).toBe(true);
    if (!fireRes.ok) return;

    const impactEvt = fireRes.timeline.events.find((e) => e.type === 'projectile_impacted');
    expect(impactEvt).toBeDefined();
    if (!impactEvt || impactEvt.type !== 'projectile_impacted') return;

    const craterX = impactEvt.position.x;
    const craterZ = impactEvt.position.z;
    const preGroundY = sampleRenderTerrainHeight(preView.terrain, craterX, craterZ);
    const postGroundY = sampleRenderTerrainHeight(fireRes.view.terrain, craterX, craterZ);
    expect(postGroundY).toBeLessThan(preGroundY - 0.5);

    const overlay = createMapPinOverlay();
    overlay.sync([{ id: 'pin-crater', position: { x: craterX, z: craterZ }, turnPlaced: 1 }], preView.terrain);

    const badgeBeforeY = overlay.badgeSprites[0]!.position.y;
    const posAttr = overlay.chalkMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const drawCount = overlay.chalkMesh.geometry.drawRange.count;
    let minYBefore = Infinity;
    for (let i = 0; i < drawCount; i += 1) {
      minYBefore = Math.min(minYBefore, posAttr.getY(i));
    }

    // Deform terrain with the crater and re-drape the pin.
    overlay.drapeOnTerrain(fireRes.view.terrain);

    const badgeAfterY = overlay.badgeSprites[0]!.position.y;
    expect(badgeAfterY).toBeCloseTo(badgeBeforeY - (preGroundY - postGroundY), 3);

    let minYAfter = Infinity;
    for (let i = 0; i < drawCount; i += 1) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      minYAfter = Math.min(minYAfter, vy);
      const groundY = sampleRenderTerrainHeight(fireRes.view.terrain, vx, vz);
      expect(vy - groundY).toBeGreaterThan(0.15);
      expect(vy - groundY).toBeLessThan(0.8);
    }
    expect(minYAfter).toBeLessThan(minYBefore - 0.5);

    overlay.dispose();
  });

  it('keeps WebGL geometry and attribute buffer count flat across placing and clearing 12 pins', () => {
    const view = createMatch({ seed: 34 }).getFactionView('north');
    const overlay = createMapPinOverlay();

    const initialGeo = overlay.chalkMesh.geometry;
    const initialPosAttr = initialGeo.getAttribute('position');
    const initialSprites = [...overlay.badgeSprites];
    let geoDisposals = 0;
    initialGeo.addEventListener('dispose', () => {
      geoDisposals += 1;
    });

    const twelvePins: MapPin[] = Array.from({ length: 12 }, (_, i) => ({
      id: `pin-${i + 1}`,
      position: { x: -70 + i * 12, z: 20 + (i % 3) * 15 },
      turnPlaced: (i % 4) + 1,
    }));

    // Place pins one by one up to 12, clear, then repeat a full cycle.
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (let n = 1; n <= 12; n += 1) {
        overlay.sync(twelvePins.slice(0, n), view.terrain);
        expect(overlay.chalkMesh.geometry).toBe(initialGeo);
        expect(overlay.chalkMesh.geometry.getAttribute('position')).toBe(initialPosAttr);
        expect(overlay.badgeSprites).toEqual(initialSprites);
        expect(overlay.getVisibleBadgeCount()).toBe(n);
      }
      overlay.sync([], view.terrain);
      expect(overlay.chalkMesh.geometry).toBe(initialGeo);
      expect(overlay.chalkMesh.geometry.getAttribute('position')).toBe(initialPosAttr);
      expect(overlay.chalkMesh.geometry.drawRange.count).toBe(0);
      expect(overlay.getVisibleBadgeCount()).toBe(0);
    }

    expect(geoDisposals).toBe(0);
    overlay.dispose();
    expect(geoDisposals).toBe(1);
  });
});
