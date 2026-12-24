import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { PlaybackCue } from '../../src/contracts/client';
import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type DestroyedWreckView,
  type FriendlyUnitView,
  type TerrainView,
  type UnitDestroyedEvent,
} from '../../src/contracts/sim';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createUnitMesh } from '../../src/render/unit-mesh';
import { createWreckMesh } from '../../src/render/wreck-mesh';
import { createMatch } from '../../src/sim';

function makeSlopedTerrain(slopeRisePerMeterX: number): TerrainView {
  const cols = BATTLEFIELD_CONFIG.gridVertices;
  const heights = new Float32Array(cols * cols);
  for (let iz = 0; iz < cols; iz += 1) {
    for (let ix = 0; ix < cols; ix += 1) {
      const wx = -BATTLEFIELD_CONFIG.halfWorldSizeMeters + ix * BATTLEFIELD_CONFIG.cellSizeMeters;
      heights[iz * cols + ix] = wx * slopeRisePerMeterX;
    }
  }
  return {
    worldSizeMeters: BATTLEFIELD_CONFIG.worldSizeMeters,
    gridCells: BATTLEFIELD_CONFIG.gridCells,
    gridVertices: cols,
    cellSizeMeters: BATTLEFIELD_CONFIG.cellSizeMeters,
    playableMinCoord: BATTLEFIELD_CONFIG.playableMinCoord,
    playableMaxCoord: BATTLEFIELD_CONFIG.playableMaxCoord,
    initialHeights: new Float32Array(heights),
    heights,
  };
}

function makeFriendlyUnit(
  unitClass: 'howitzer' | 'mlrs',
  x: number,
  y: number,
  z: number,
): FriendlyUnitView {
  const profile = UNIT_PROFILES[unitClass];
  return {
    id: `player-${unitClass}`,
    side: 'north',
    unitClass,
    position: { x, y, z },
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
}

describe('Unit meshes (Howitzer & MLRS), slope conformance, world-horizontal firing elevation, and wrecks', () => {
  it('builds distinct Howitzer and MLRS low-poly models with hull userData.unitId for 3D raycast clicking', () => {
    const howitzer = createUnitMesh('north-howitzer', 'howitzer');
    const mlrs = createUnitMesh('north-mlrs', 'mlrs');

    expect(howitzer.unitClass).toBe('howitzer');
    expect(mlrs.unitClass).toBe('mlrs');

    let howitzerMeshes = 0;
    howitzer.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        howitzerMeshes += 1;
        expect(obj.userData.unitId).toBe('north-howitzer');
      }
    });

    let mlrsMeshes = 0;
    mlrs.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        mlrsMeshes += 1;
        expect(obj.userData.unitId).toBe('north-mlrs');
      }
    });

    expect(howitzerMeshes).toBeGreaterThanOrEqual(5);
    expect(mlrsMeshes).toBeGreaterThanOrEqual(8);
    expect(mlrs.group.name).toBe('unit-north-mlrs');

    howitzer.dispose();
    mlrs.dispose();
  });

  it('conforms chassis to local terrain slope while keeping barrel/pod firing elevation strictly world-horizontal (15°–80°)', () => {
    // 20° slope rising toward +X: dy/dx = tan(20°) ≈ 0.36397
    const slopeAngleRad = (20 * Math.PI) / 180;
    const terrain = makeSlopedTerrain(Math.tan(slopeAngleRad));
    const expectedNormal = new THREE.Vector3(-Math.sin(slopeAngleRad), Math.cos(slopeAngleRad), 0);

    for (const unitClass of ['howitzer', 'mlrs'] as const) {
      const handle = createUnitMesh(`player-${unitClass}`, unitClass);
      const unit = makeFriendlyUnit(unitClass, 0, 0, 0);
      const aim = { azimuthDeg: 90, elevationDeg: 45, powerPct: 50 };

      handle.update(unit, aim, true, terrain);
      handle.group.updateMatrixWorld(true);

      // Chassis local +Y must align with sloped terrain normal (~20° tilt)
      const chassisUp = new THREE.Vector3(0, 1, 0)
        .applyQuaternion(handle.chassisGroup.getWorldQuaternion(new THREE.Quaternion()))
        .normalize();
      expect(chassisUp.distanceTo(expectedNormal)).toBeLessThan(0.02);

      // Barrel/pod local -Z firing axis must remain strictly world-horizontal 45° elevation at 90° azimuth (+X)
      const weaponDir = new THREE.Vector3(0, 0, -1)
        .applyQuaternion(handle.weaponPivot.getWorldQuaternion(new THREE.Quaternion()))
        .normalize();
      const expectedDir = new THREE.Vector3(
        Math.sin(Math.PI / 2) * Math.cos(Math.PI / 4),
        Math.sin(Math.PI / 4),
        -Math.cos(Math.PI / 2) * Math.cos(Math.PI / 4),
      );
      expect(weaponDir.distanceTo(expectedDir)).toBeLessThan(1e-4);

      handle.dispose();
    }
  });

  it('settles living Units and permanent tilted charred Destroyed wrecks immediately into newly carved Craters and animates subtle smoke wisps', () => {
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const preView = engine.getFactionView('north');
    const unit = preView.friendlyUnits[0]!;

    // Carve a crater right under a test location
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const craterTerrain = res.view.terrain;
    const minIdx = craterTerrain.heights.reduce(
      (best, h, idx, arr) => (h < arr[best]! ? idx : best),
      0,
    );
    const ix = minIdx % craterTerrain.gridVertices;
    const iz = Math.floor(minIdx / craterTerrain.gridVertices);
    const cx = -BATTLEFIELD_CONFIG.halfWorldSizeMeters + ix * BATTLEFIELD_CONFIG.cellSizeMeters;
    const cz = -BATTLEFIELD_CONFIG.halfWorldSizeMeters + iz * BATTLEFIELD_CONFIG.cellSizeMeters;
    const craterY = craterTerrain.heights[minIdx]!;
    expect(craterY).toBeLessThan(-1.5);

    const howitzerMesh = createUnitMesh('north-howitzer', 'howitzer');
    howitzerMesh.update(makeFriendlyUnit('howitzer', cx, craterY, cz), null, false, craterTerrain);
    expect(howitzerMesh.group.position.y).toBeCloseTo(craterY, 4);
    howitzerMesh.dispose();

    const wreckView: DestroyedWreckView = {
      id: 'south-mlrs',
      side: 'south',
      unitClass: 'mlrs',
      position: { x: cx, y: craterY, z: cz },
      destroyedOnTurn: 2,
    };
    const wreck = createWreckMesh(wreckView, craterTerrain);
    wreck.group.updateMatrixWorld(true);
    expect(wreck.group.position.y).toBeCloseTo(craterY, 4);

    // Wreck hull is visibly tilted relative to vertical
    const wreckUp = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(wreck.hullGroup.getWorldQuaternion(new THREE.Quaternion()))
      .normalize();
    expect(wreckUp.y).toBeLessThan(0.99);

    // Smoke wisps exist and rise over time on tick(dtSec)
    expect(wreck.smokeGroup.children.length).toBeGreaterThanOrEqual(3);
    const beforeYs = wreck.smokeGroup.children.map((c) => c.position.y);
    wreck.tick(0.5);
    const afterYs = wreck.smokeGroup.children.map((c) => c.position.y);
    expect(afterYs.some((y, idx) => Math.abs(y - beforeYs[idx]!) > 0.05)).toBe(true);

    wreck.dispose();
  });

  it('emits unit_destroyed playback cue and invokes onUnitDestroyed at the exact impact timestamp', async () => {
    const destroyedWrecks: DestroyedWreckView[] = [];
    const cues: PlaybackCue[] = [];

    const player = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onApplyCraterPatch: () => {},
      onImpactEffect: () => {},
      onUnitDestroyed: (wreck) => {
        destroyedWrecks.push(wreck);
      },
    });

    const wreck: DestroyedWreckView = {
      id: 'south-howitzer',
      side: 'south',
      unitClass: 'howitzer',
      position: { x: 0, y: -1.8, z: 50 },
      destroyedOnTurn: 1,
    };
    const destroyedEvt: UnitDestroyedEvent = {
      type: 'unit_destroyed',
      timeSec: 0.4,
      wreck,
      clearedImpactContactIds: [],
      clearedOriginZoneId: null,
    };

    const done = player.play(
      {
        viewerSide: 'north',
        durationSec: 0.4,
        events: [destroyedEvt],
      },
      (cue) => cues.push(cue),
    );

    // Before impact timestamp: wreck not yet spawned (timelinePlayer clamps each tick to <= 0.1 s)
    player.tick(0.1);
    player.tick(0.1);
    expect(destroyedWrecks).toHaveLength(0);
    expect(cues).toHaveLength(0);

    // Cross impact timestamp (0.4 s) -> wreck spawns and cue fires immediately
    player.tick(0.1);
    player.tick(0.1);
    await done;

    expect(destroyedWrecks).toEqual([wreck]);
    expect(cues).toEqual([{ type: 'unit_destroyed', timeSec: 0.4, wreck }]);
  });
});
