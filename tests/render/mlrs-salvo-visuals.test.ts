import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ORDNANCE_SPECS,
  UNIT_PROFILES,
  type AimPreviewResult,
  type FriendlyUnitView,
  type OrdnanceType,
} from '../../src/contracts/sim';
import { createProjectileVisual } from '../../src/render/projectile-mesh';
import {
  createTimelinePlayer,
  type ActiveProjectileFrame,
} from '../../src/render/timeline-player';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import { createUnitMesh } from '../../src/render/unit-mesh';
import { createMatch } from '../../src/sim';

describe('MLRS rocket ordnance visuals, Salvo dispersion ring, and stowed Reload pod (#36)', () => {
  it('dispatches distinct Howitzer shell vs. velocity-aligned finned MLRS rocket + glowing exhaust trail by OrdnanceType', () => {
    const shell = createProjectileVisual('howitzer_shell_155mm');
    const rocket = createProjectileVisual('mlrs_rocket');

    expect(shell.ordnanceType).toBe('howitzer_shell_155mm');
    expect(rocket.ordnanceType).toBe('mlrs_rocket');
    expect(shell.group.name).not.toBe(rocket.group.name);

    // OrdnanceSpec drives the rocket exhaust trail; since #61 the 155mm shell has its own short tracer.
    expect(ORDNANCE_SPECS.howitzer_shell_155mm.hasRocketTrail).toBe(false);
    expect(ORDNANCE_SPECS.mlrs_rocket.hasRocketTrail).toBe(true);
    expect(shell.trailObject!.name).toBe('howitzer-shell-tracer-trail');
    expect(rocket.trailObject!.name).toBe('mlrs-rocket-exhaust-trail');

    // MLRS rocket has distinct finned geometry (4 tail fins + fuselage + nose + glowing plume)
    let rocketMeshCount = 0;
    let finCount = 0;
    rocket.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        rocketMeshCount += 1;
        if (obj.name.startsWith('rocket-fin')) {
          finCount += 1;
        }
      }
    });
    expect(finCount).toBe(4);
    expect(rocketMeshCount).toBeGreaterThanOrEqual(7);

    // Rocket aligns local +Y nose strictly along flight velocity vector and populates its world-space exhaust trail
    const vel = { x: 12, y: 24, z: 30 };
    rocket.setVisible(true);
    rocket.setPose({ x: 0, y: 5, z: -40 }, vel);
    rocket.setPose({ x: 2, y: 10, z: -34 }, vel);
    rocket.setPose({ x: 4, y: 14, z: -28 }, vel);

    const expectedDir = new THREE.Vector3(vel.x, vel.y, vel.z).normalize();
    const noseDir = new THREE.Vector3(0, 1, 0).applyQuaternion(rocket.group.quaternion);
    expect(noseDir.distanceTo(expectedDir)).toBeLessThan(1e-5);
    expect(rocket.trailObject!.visible).toBe(true);

    shell.dispose();
    rocket.dispose();
  });

  it('tracks all 6 simultaneous MLRS rockets in flight with per-ordnance frames and applies all 6 Craters chronologically', async () => {
    const engine = createMatch({ seed: 36, flatTerrain: true });
    const mlrs = engine.getFactionView('north').friendlyUnits.find((u) => u.unitClass === 'mlrs')!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: mlrs.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    let maxSimultaneous = 0;
    const seenOrdnances = new Set<OrdnanceType>();
    let cratersApplied = 0;
    let impactsTriggered = 0;

    const player = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onProjectilesFrame: (active: readonly ActiveProjectileFrame[]) => {
        if (active.length > maxSimultaneous) maxSimultaneous = active.length;
        for (const p of active) seenOrdnances.add(p.ordnanceType);
      },
      onApplyCraterPatch: () => {
        cratersApplied += 1;
      },
      onImpactEffect: () => {
        impactsTriggered += 1;
      },
    });

    const done = player.play(res.timeline, () => {});
    for (let i = 0; i < 200; i += 1) {
      player.tick(0.05);
    }
    await done;

    // All 6 rockets overlapped in the air simultaneously and carved 6 Craters
    expect(maxSimultaneous).toBe(6);
    expect(Array.from(seenOrdnances)).toEqual(['mlrs_rocket']);
    expect(cratersApplied).toBe(6);
    expect(impactsTriggered).toBe(6);
  });

  it('displays translucent Salvo dispersion ring scaled to predicted spread footprint for MLRS and hides it for Howitzer', () => {
    const overlay = createTrajectoryOverlay();
    const mlrsPreview: AimPreviewResult = {
      points: [
        { x: 0, y: 0, z: -60 },
        { x: 0, y: 25, z: 0 },
        { x: 0, y: 0, z: 60 },
      ],
      landingPoint: { x: 0, y: 0, z: 60 },
      outOfBounds: false,
      clipRisk: {
        hasRisk: false,
        reason: 'none',
        terrainClip: false,
        friendlySplash: false,
        clipPoint: null,
      },
      salvoDispersionRadiusMeters: 12.4,
    };

    overlay.update({
      preview: mlrsPreview,
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: null,
    });

    expect(overlay.salvoRingGroup.visible).toBe(true);
    expect(overlay.salvoRingGroup.scale.x).toBeCloseTo(12.4, 3);
    expect(overlay.salvoRingGroup.children.length).toBeGreaterThanOrEqual(2); // translucent fill disc + crisp rim ring

    overlay.update({
      preview: { ...mlrsPreview, salvoDispersionRadiusMeters: null },
      showPreview: true,
      showGhostArc: false,
      ghostArcPoints: null,
    });
    expect(overlay.salvoRingGroup.visible).toBe(false);

    overlay.dispose();
  });

  it('stows the MLRS rocket pod horizontal and shows subtle RLD diorama cue while its rack is empty', () => {
    const mlrsMesh = createUnitMesh('north-mlrs', 'mlrs');
    const profile = UNIT_PROFILES.mlrs;
    const baseUnit: FriendlyUnitView = {
      id: 'north-mlrs',
      side: 'north',
      unitClass: 'mlrs',
      position: { x: 20, y: 0, z: -60 },
      hp: profile.maxHp,
      maxHp: profile.maxHp,
      destroyed: false,
      movementBudgetMeters: profile.movementBudgetMeters,
      remainingBudgetMeters: profile.movementBudgetMeters,
      needsReload: false,
      overclocked: false,
      isPinned: false,
      fireActionSpent: false,
      remainingChaffRounds: 0,
      counterBatteryLockLevel: 1,
      lastFiredPosition: null,
      scootClearanceRadiusMeters: profile.scootClearanceDistanceMeters,
      lockResetCleared: true,
    };

    const aim = { azimuthDeg: 180, elevationDeg: 55, powerPct: 60 };

    // Ready state: pod elevated to firing elevation, RLD cue hidden
    mlrsMesh.update(baseUnit, aim, true, null);
    expect(mlrsMesh.weaponPivot.rotation.x).toBeCloseTo((55 * Math.PI) / 180, 4);
    expect(mlrsMesh.reloadCueSprite?.visible).toBe(false);

    // Reloading state: pod stowed flat (0 rad) and subtle RLD cue visible
    mlrsMesh.update({ ...baseUnit, needsReload: true }, aim, true, null);
    expect(mlrsMesh.weaponPivot.rotation.x).toBeCloseTo(0, 4);
    expect(mlrsMesh.reloadCueSprite?.visible).toBe(true);
    expect(mlrsMesh.reloadCueSprite?.userData.label).toBe('RLD');

    // Destroyed unit hides RLD cue
    mlrsMesh.update({ ...baseUnit, destroyed: true, hp: 0, needsReload: true }, aim, false, null);
    expect(mlrsMesh.reloadCueSprite?.visible).toBe(false);

    mlrsMesh.dispose();
  });
});
