import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CHAFF_CONFIG, type AimPreviewResult, type WindVector } from '../../src/contracts/sim';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import { createWindStreaks } from '../../src/render/wind-streaks';
import { createMatch } from '../../src/sim';

describe('3D Trajectory Overlay & Diegetic Wind Streaks (pure Three.js geometry, zero WebGL)', () => {
  it('renders live parabola arc, tight landing reticle, red Clip Risk state + clip marker, and dashed ghost arc', () => {
    const overlay = createTrajectoryOverlay();

    const safePreview: AimPreviewResult = {
      points: [
        { x: 0, y: 0, z: -80 },
        { x: 0, y: 20, z: -30 },
        { x: 0, y: 0, z: 20 },
      ],
      landingPoint: { x: 0, y: 0, z: 20 },
      outOfBounds: false,
      clipRisk: {
        hasRisk: false,
        reason: 'none',
        terrainClip: false,
        friendlySplash: false,
        clipPoint: null,
      },
      salvoDispersionRadiusMeters: null,
    };

    const ghostPoints = [
      { x: 0, y: 0, z: -80 },
      { x: 10, y: 18, z: -25 },
      { x: 20, y: 0, z: 30 },
    ];

    overlay.update({
      preview: safePreview,
      showPreview: true,
      showGhostArc: true,
      ghostArcPoints: ghostPoints,
    });

    expect(overlay.group.visible).toBe(true);
    expect(overlay.arcLine.visible).toBe(true);
    expect(overlay.reticleGroup.visible).toBe(true);
    expect(overlay.reticleGroup.position.x).toBeCloseTo(0, 4);
    expect(overlay.reticleGroup.position.z).toBeCloseTo(20, 4);
    expect(overlay.clipMarker.visible).toBe(false);

    // Ghost arc is visible and uses LineDashedMaterial with lineDistance attribute computed
    expect(overlay.ghostLine.visible).toBe(true);
    expect(overlay.ghostLine.material).toBeInstanceOf(THREE.LineDashedMaterial);
    expect(overlay.ghostLine.geometry.attributes.lineDistance).toBeDefined();

    // Safe color is warm white/gold (not red)
    const safeColor = overlay.arcLine.material.color;
    expect(safeColor.g).toBeGreaterThan(0.6);

    // Clip Risk preview switches arc & reticle to red and shows clip marker at clipPoint
    const riskPreview: AimPreviewResult = {
      ...safePreview,
      clipRisk: {
        hasRisk: true,
        reason: 'terrain_clip',
        terrainClip: true,
        friendlySplash: false,
        clipPoint: { x: 0, y: 12, z: -30 },
      },
    };

    overlay.update({
      preview: riskPreview,
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: ghostPoints,
    });

    const riskColor = overlay.arcLine.material.color;
    expect(riskColor.r).toBeGreaterThan(0.85);
    expect(riskColor.g).toBeLessThan(0.5);
    expect(overlay.clipMarker.visible).toBe(true);
    expect(overlay.clipMarker.position.x).toBeCloseTo(0, 4);
    expect(overlay.clipMarker.position.y).toBeGreaterThan(12);
    expect(overlay.clipMarker.position.z).toBeCloseTo(-30, 4);
    expect(overlay.ghostLine.visible).toBe(false);

    overlay.dispose();
  });

  it('tints arc and reticle cyan and drapes a 38 m preview ring when aiming Chaff', () => {
    const terrain = createMatch({ seed: 107 }).getFactionView('north').terrain;
    const overlay = createTrajectoryOverlay();

    const safePreview: AimPreviewResult = {
      points: [
        { x: -20, y: 4, z: -70 },
        { x: -10, y: 26, z: -70 },
        { x: 0, y: 4, z: -70 },
      ],
      landingPoint: { x: 0, y: 4, z: -70 },
      outOfBounds: false,
      clipRisk: {
        hasRisk: false,
        reason: 'none',
        terrainClip: false,
        friendlySplash: false,
        clipPoint: null,
      },
      salvoDispersionRadiusMeters: null,
    };

    // HE: yellow arc, no Chaff ring.
    overlay.update({
      preview: safePreview,
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: null,
      terrain,
      ordnance: 'he',
    });
    const heColor = overlay.arcLine.material.color.clone();
    expect(heColor.r).toBeGreaterThan(heColor.b);
    expect(overlay.chaffRingGroup.visible).toBe(false);

    // Chaff: cyan arc, 38 m draped preview ring visible, salvo ring stays hidden.
    overlay.update({
      preview: safePreview,
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: null,
      terrain,
      ordnance: 'chaff',
    });
    const chaffColor = overlay.arcLine.material.color.clone();
    expect(chaffColor.b).toBeGreaterThan(chaffColor.r);
    expect(chaffColor.g).toBeGreaterThan(chaffColor.r);
    expect(overlay.chaffRingGroup.visible).toBe(true);
    expect(overlay.salvoRingGroup.visible).toBe(false);
    expect(overlay.chaffRingGroup.scale.x).toBeCloseTo(CHAFF_CONFIG.cloudRadiusMeters, 4);
    expect(overlay.chaffRingGroup.scale.z).toBeCloseTo(CHAFF_CONFIG.cloudRadiusMeters, 4);
    expect(overlay.chaffRingGroup.scale.y).toBe(1);

    // Draped vertices follow the terrain (non-flat Y variation on generated terrain).
    const rimMesh = overlay.chaffRingGroup.children[1] as THREE.Mesh;
    const rimPos = rimMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < rimPos.count; i += 1) {
      const y = rimPos.getY(i);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    expect(maxY - minY).toBeGreaterThan(0.05);

    // Ridge clip risk on a Chaff shot still highlights red.
    overlay.update({
      preview: {
        ...safePreview,
        clipRisk: {
          hasRisk: true,
          reason: 'terrain_clip',
          terrainClip: true,
          friendlySplash: false,
          clipPoint: { x: -10, y: 18, z: -70 },
        },
      },
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: null,
      terrain,
      ordnance: 'chaff',
    });
    expect(overlay.arcLine.material.color.r).toBeGreaterThan(0.85);
    expect(overlay.arcLine.material.color.b).toBeLessThan(0.5);
    expect(overlay.clipMarker.visible).toBe(true);

    // Switching back to HE hides the Chaff ring.
    overlay.update({
      preview: safePreview,
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: null,
      terrain,
      ordnance: 'he',
    });
    expect(overlay.chaffRingGroup.visible).toBe(false);

    overlay.dispose();
  });

  it('orients and animates diegetic wind streaks strictly along the canonical world wind vector', () => {
    const streaks = createWindStreaks();

    // Pure East wind (+X, heading 90°)
    const eastWind: WindVector = { x: 1.8, z: 0, speed: 1.8, headingDeg: 90 };
    streaks.updateWind(eastWind);
    expect(streaks.group.visible).toBe(true);

    const posAttr = streaks.lines.geometry.attributes.position as THREE.BufferAttribute;
    expect(posAttr.count).toBeGreaterThanOrEqual(40); // at least 20 streaks * 2 vertices

    // Each streak segment (tail -> head) must point along +X (dx > 0, dz ≈ 0)
    const tail0X = posAttr.getX(0);
    const tail0Z = posAttr.getZ(0);
    const head0X = posAttr.getX(1);
    const head0Z = posAttr.getZ(1);
    expect(head0X - tail0X).toBeGreaterThan(3);
    expect(Math.abs(head0Z - tail0Z)).toBeLessThan(1e-4);

    // Ticking forward drifts streaks in +X direction
    streaks.tick(0.25);
    const movedHead0X = posAttr.getX(1);
    expect(movedHead0X - head0X).toBeGreaterThan(0);

    // Calm wind (0 m/s²) hides wind streaks gracefully
    streaks.updateWind({ x: 0, z: 0, speed: 0, headingDeg: 0 });
    expect(streaks.group.visible).toBe(false);

    streaks.dispose();
  });
});
