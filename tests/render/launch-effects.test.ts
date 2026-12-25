import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { EffectsQuality } from '../../src/contracts/client';
import type {
  FriendlyUnitView,
  MatchEngine,
  ResolutionTimeline,
  UnitClass,
} from '../../src/contracts/sim';
import { createLaunchEffects } from '../../src/render/launch-effects';
import type { ParticleSpawn } from '../../src/render/particle-pool';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import {
  createUnitMesh,
  HOWITZER_RECOIL_DURATION_SEC,
  HOWITZER_RECOIL_TRAVEL_METERS,
  sampleHowitzerRecoilOffset,
  type UnitMeshHandle,
} from '../../src/render/unit-mesh';
import { createAiCommander, createMatch, solveAimForTarget } from '../../src/sim';

interface Rig {
  readonly spawns: ParticleSpawn[];
  readonly recoils: string[];
  readonly meshes: Map<string, UnitMeshHandle>;
  play(timeline: ResolutionTimeline): void;
}

/**
 * Wires launch effects to a real timeline player the way the renderer does: every playback cue
 * goes to `handleCue`. `meshFor` decides which Unit ids have a mesh.
 */
function createRig(
  meshFor: (unitId: string) => UnitMeshHandle | undefined,
  quality: EffectsQuality = 'high',
): Rig {
  const spawns: ParticleSpawn[] = [];
  const recoils: string[] = [];
  const meshes = new Map<string, UnitMeshHandle>();
  const effects = createLaunchEffects({
    pool: { emit: (spawn) => spawns.push(spawn) },
    getUnit: (unitId) => {
      const mesh = meshFor(unitId);
      if (!mesh) return undefined;
      meshes.set(unitId, mesh);
      return {
        unitClass: mesh.unitClass,
        group: mesh.group,
        getMuzzlePose: (p, d) => mesh.getMuzzlePose(p, d),
        triggerRecoil: () => {
          recoils.push(unitId);
          mesh.triggerRecoil();
        },
      };
    },
    getQuality: () => quality,
    random: () => 0.5,
  });
  return {
    spawns,
    recoils,
    meshes,
    play(timeline: ResolutionTimeline): void {
      const player = createTimelinePlayer({
        onShellPose: () => {},
        onShellVisibility: () => {},
        onApplyCraterPatch: () => {},
        onImpactEffect: () => {},
      });
      void player.play(timeline, (cue) => effects.handleCue(cue));
      for (let i = 0; i < 5000 && player.isPlaying(); i += 1) player.tick(0.02);
      expect(player.isPlaying()).toBe(false);
    },
  };
}

function posedMesh(unit: FriendlyUnitView, aim: { azimuthDeg: number; elevationDeg: number; powerPct: number }): UnitMeshHandle {
  const mesh = createUnitMesh(unit.id, unit.unitClass);
  mesh.update(unit, aim, true, null);
  return mesh;
}

function friendly(engine: MatchEngine, unitClass: UnitClass): FriendlyUnitView {
  return engine.getFactionView('north').friendlyUnits.find((u) => u.unitClass === unitClass)!;
}

const AIM = { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 };

describe('Launch effects (issue #83)', () => {
  it("LEAK RULE: an AI turn's timeline produces no launch effect emissions", () => {
    let checkedTimelines = 0;
    for (const seed of [4001, 4002, 4003]) {
      const engine = createMatch({ seed });
      const southAi = createAiCommander({ side: 'south', seed, difficulty: 'standard' });
      const pView = engine.getFactionView('north');
      const dz = pView.intel.deploymentZone!;
      const howitzer = pView.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
      const solved = solveAimForTarget(pView, howitzer.id, { x: dz.center.x, y: 12, z: dz.center.z }, 45);
      engine.dispatch('north', {
        type: 'fire',
        unitId: howitzer.id,
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      engine.dispatch('north', { type: 'end_turn' });
      southAi.playTurn(engine);
      const timeline = engine.getIncomingTimeline('north')!;
      if (!timeline.events.some((e) => e.type === 'projectile_launched')) continue;
      checkedTimelines += 1;

      // Worst case: pretend a mesh exists for any Unit id at all, so only the absence of a
      // launch cue can keep the effect silent.
      const anyMesh = createUnitMesh('any', 'howitzer');
      const rig = createRig(() => anyMesh);
      rig.play(timeline);
      expect(rig.spawns).toHaveLength(0);
      expect(rig.recoils).toHaveLength(0);
      expect(anyMesh.recoilOffsetMeters()).toBe(0);
      anyMesh.dispose();
    }
    expect(checkedTimelines).toBeGreaterThan(0);
  });

  it('emits a muzzle flash and smoke ring at the muzzle and kicks the barrel for a friendly Howitzer shot', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const howitzer = friendly(engine, 'howitzer');
    const mesh = posedMesh(howitzer, AIM);
    const res = engine.dispatch('north', { type: 'fire', unitId: howitzer.id, aim: AIM });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const rig = createRig((id) => (id === howitzer.id ? mesh : undefined));
    rig.play(res.timeline);

    // One flash and one kick per shell of the Fire Action.
    expect(rig.recoils).toEqual([howitzer.id, howitzer.id]);
    expect(rig.spawns.length).toBeGreaterThan(10);

    const muzzle = new THREE.Vector3();
    const dir = new THREE.Vector3();
    mesh.getMuzzlePose(muzzle, dir);
    // Azimuth 180° fires toward +Z, 45° up.
    expect(dir.z).toBeCloseTo(Math.SQRT1_2, 4);
    expect(dir.y).toBeCloseTo(Math.SQRT1_2, 4);
    for (const spawn of rig.spawns) {
      const d = muzzle.distanceTo(new THREE.Vector3(spawn.position.x, spawn.position.y, spawn.position.z));
      expect(d).toBeLessThan(1);
    }
    // The flash is brief; the smoke lingers.
    const lifetimes = rig.spawns.map((s) => s.lifetimeSec);
    expect(Math.min(...lifetimes)).toBeLessThan(0.2);
    expect(Math.max(...lifetimes)).toBeGreaterThan(0.7);
    // The smoke ring expands perpendicular to the barrel in every direction.
    const radial = rig.spawns
      .map((s) => new THREE.Vector3(s.velocity.x, s.velocity.y, s.velocity.z))
      .map((v) => v.clone().addScaledVector(dir, -v.dot(dir)))
      .filter((v) => v.length() > 5);
    expect(radial.length).toBeGreaterThanOrEqual(16);
    const sum = radial.reduce((acc, v) => acc.add(v), new THREE.Vector3());
    expect(sum.length()).toBeLessThan(1e-3);
    mesh.dispose();
  });

  it('recoil is cosmetic: the barrel slides back and returns exactly to the drafted aim', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const howitzer = friendly(engine, 'howitzer');
    const aim = { azimuthDeg: 137, elevationDeg: 52, powerPct: 60 };
    const mesh = posedMesh(howitzer, aim);
    const yaw = mesh.turretPivot.rotation.y;
    const pitch = mesh.weaponPivot.rotation.x;
    const muzzleBefore = new THREE.Vector3();
    const dirBefore = new THREE.Vector3();
    mesh.getMuzzlePose(muzzleBefore, dirBefore);
    const recoilGroup = mesh.weaponPivot.getObjectByName('howitzer-recoil-group')!;
    const restPosition = recoilGroup.position.clone();

    mesh.triggerRecoil();
    let peak = 0;
    for (let t = 0; t < HOWITZER_RECOIL_DURATION_SEC + 0.1; t += 1 / 60) {
      mesh.tick(1 / 60);
      peak = Math.max(peak, mesh.recoilOffsetMeters());
      // The aim itself never moves, only the barrel along its own axis.
      expect(mesh.turretPivot.rotation.y).toBe(yaw);
      expect(mesh.weaponPivot.rotation.x).toBe(pitch);
      expect(recoilGroup.position.x).toBe(0);
      expect(recoilGroup.position.y).toBe(0);
      expect(mesh.recoilOffsetMeters()).toBeGreaterThanOrEqual(0);
    }
    expect(peak).toBeGreaterThan(HOWITZER_RECOIL_TRAVEL_METERS * 0.6);
    expect(peak).toBeLessThanOrEqual(HOWITZER_RECOIL_TRAVEL_METERS);

    // Exactly back in battery: no residual offset, aim and muzzle identical to before the shot.
    expect(mesh.recoilOffsetMeters()).toBe(0);
    expect(recoilGroup.position.equals(restPosition)).toBe(true);
    const muzzleAfter = new THREE.Vector3();
    const dirAfter = new THREE.Vector3();
    mesh.getMuzzlePose(muzzleAfter, dirAfter);
    expect(muzzleAfter.equals(muzzleBefore)).toBe(true);
    expect(dirAfter.equals(dirBefore)).toBe(true);

    // A re-aim mid-recoil is honoured, and the recoil still ends at zero.
    mesh.triggerRecoil();
    mesh.tick(0.05);
    mesh.update(howitzer, { ...aim, elevationDeg: 30 }, true, null);
    expect(mesh.weaponPivot.rotation.x).toBeCloseTo((30 * Math.PI) / 180, 6);
    mesh.tick(HOWITZER_RECOIL_DURATION_SEC);
    expect(mesh.recoilOffsetMeters()).toBe(0);

    expect(sampleHowitzerRecoilOffset(0)).toBe(0);
    expect(sampleHowitzerRecoilOffset(HOWITZER_RECOIL_DURATION_SEC)).toBe(0);
    mesh.dispose();
  });

  it('emits one backblast dust pulse per rocket behind and under the MLRS, with no recoil', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const mlrs = friendly(engine, 'mlrs');
    const mesh = posedMesh(mlrs, AIM);
    const res = engine.dispatch('north', { type: 'fire', unitId: mlrs.id, aim: AIM });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const rockets = res.timeline.events.filter(
      (e) => e.type === 'projectile_launched' && e.visibility === 'visible',
    ).length;
    expect(rockets).toBeGreaterThan(1);

    const high = createRig((id) => (id === mlrs.id ? mesh : undefined), 'high');
    high.play(res.timeline);
    const low = createRig((id) => (id === mlrs.id ? mesh : undefined), 'low');
    low.play(res.timeline);

    expect(high.recoils).toHaveLength(0);
    expect(mesh.recoilOffsetMeters()).toBe(0);
    expect(high.spawns.length % rockets).toBe(0);
    expect(high.spawns.length / rockets).toBeGreaterThanOrEqual(8);
    expect(low.spawns.length % rockets).toBe(0);
    expect(low.spawns.length).toBeLessThan(high.spawns.length);

    // Fired toward +Z, so the plume sits behind the launcher (-Z), near the ground, blowing back.
    for (const spawn of high.spawns) {
      expect(spawn.position.z).toBeLessThan(mesh.turretPivot.getWorldPosition(new THREE.Vector3()).z);
      expect(spawn.position.y - mesh.group.position.y).toBeLessThan(1);
      expect(spawn.velocity.z).toBeLessThan(0);
      expect(spawn.velocity.y).toBeGreaterThan(0);
    }
    mesh.dispose();
  });

  it('stays silent for a launch cue whose Unit has no friendly mesh', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const howitzer = friendly(engine, 'howitzer');
    const res = engine.dispatch('north', { type: 'fire', unitId: howitzer.id, aim: AIM });
    if (!res.ok) throw new Error(res.message);
    const rig = createRig(() => undefined);
    rig.play(res.timeline);
    expect(rig.spawns).toHaveLength(0);
  });
});
