import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { CraterPatch, ProjectileImpactedEvent, Vec3 } from '../../src/contracts/sim';
import { createHowitzerShellMesh } from '../../src/render/projectile-mesh';
import { createTerrainMesh } from '../../src/render/terrain-mesh';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createMatch } from '../../src/sim';
import { ONE_EXACT_SHELL, useRules } from '../support/rules';

useRules(ONE_EXACT_SHELL);

describe('Presentation dirty-rect CraterPatch & timeline visual timing (pure geometry, zero WebGL)', () => {
  it('applies CraterPatch dirty rect to 128x128 PlaneGeometry and recomputes normals and bounds', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const preView = engine.getFactionView('north');
    const unit = preView.friendlyUnits[0]!;

    const terrain = createTerrainMesh(preView.terrain);
    const geom = terrain.mesh.geometry;
    expect(geom.boundingBox!.min.y).toBe(0);
    expect(geom.boundingBox!.max.y).toBe(0);

    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    expect(impact.craterPatch).not.toBeNull();

    terrain.applyCraterPatch(impact.craterPatch!);

    // Position Y matches authoritative post-shot heights bit-for-bit across all 129x129 vertices
    const pos = geom.attributes.position as THREE.BufferAttribute;
    const norm = geom.attributes.normal as THREE.BufferAttribute;
    let tiltedNormals = 0;
    for (let i = 0; i < res.view.terrain.heights.length; i += 1) {
      expect(pos.getY(i)).toBe(res.view.terrain.heights[i]!);
      if (norm.getY(i) < 0.99) tiltedNormals += 1;
    }

    expect(tiltedNormals).toBeGreaterThan(10);
    expect(geom.boundingBox!.min.y).toBeLessThan(-1.7);
    expect(geom.boundingBox!.max.y).toBeGreaterThan(0.15);
    expect(geom.boundingSphere).not.toBeNull();
    terrain.dispose();
  });

  it('aligns shell visual to flight velocity vector and applies CraterPatch only at exact impact timestamp', async () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const unit = engine.getFactionView('north').friendlyUnits[0]!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    const shell = createHowitzerShellMesh();
    const appliedPatches: CraterPatch[] = [];
    const velocities: Vec3[] = [];
    let shellVisible = false;

    const player = createTimelinePlayer({
      onShellPose: (pos, vel) => {
        shell.setPose(pos, vel);
        velocities.push(vel);
      },
      onShellVisibility: (vis) => {
        shell.setVisible(vis);
        shellVisible = vis;
      },
      onApplyCraterPatch: (patch) => {
        appliedPatches.push(patch);
      },
      onImpactEffect: () => {},
    });

    let resolved = false;
    const donePromise = player.play(res.timeline, () => {}).then(() => {
      resolved = true;
    });

    // Mid-flight: shell visible, nose aligned to +Y -> velocity, crater NOT yet applied
    player.tick(0.05);
    expect(shellVisible).toBe(true);
    expect(appliedPatches).toHaveLength(0);
    expect(velocities.length).toBeGreaterThan(0);

    const lastVel = velocities[velocities.length - 1]!;
    const expectedDir = new THREE.Vector3(lastVel.x, lastVel.y, lastVel.z).normalize();
    const noseWorldDir = new THREE.Vector3(0, 1, 0).applyQuaternion(shell.group.quaternion);
    expect(noseWorldDir.distanceTo(expectedDir)).toBeLessThan(1e-5);

    // Advance just before impact
    let elapsed = 0.05;
    while (elapsed + 0.05 < impact.timeSec - 0.02) {
      player.tick(0.05);
      elapsed += 0.05;
    }
    expect(appliedPatches).toHaveLength(0);
    expect(resolved).toBe(false);

    // Step across impact timestamp -> CraterPatch applies immediately and playback resolves
    player.tick(0.08);
    await donePromise;

    expect(resolved).toBe(true);
    expect(shellVisible).toBe(false);
    expect(appliedPatches).toHaveLength(1);
    expect(appliedPatches[0]).toEqual(impact.craterPatch);
    shell.dispose();
  });
});
