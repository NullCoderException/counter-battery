import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  UNIT_PROFILES,
  type OrdnanceType,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type TimelineEvent,
  type Vec3,
} from '../../src/contracts/sim';
import {
  computeImpactShakeAmplitude,
  createCameraShake,
  MAX_SHAKE_AMPLITUDE_RAD,
  SHAKE_DURATION_SEC,
} from '../../src/render/camera-shake';
import {
  createShockwaveRings,
  emitImpactParticles,
  IMPACT_PARTICLE_POOL_CAPACITY,
  impactParticleCount,
  SHOCKWAVE_RING_SLOTS,
} from '../../src/render/impact-effects';
import { createParticlePool } from '../../src/render/particle-pool';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createMatch } from '../../src/sim';
import { ONE_EXACT_SHELL, useRules } from '../support/rules';

const ORDNANCE: readonly OrdnanceType[] = ['howitzer_shell_155mm', 'mlrs_rocket'];
const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };

/** Deterministic stand-in for Math.random. */
function lcg(seed = 1): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('Camera micro-shake on impact (issue #78)', () => {
  it('takes exactly the ordnance type and the distance from the camera: no hit/miss input', () => {
    expect(computeImpactShakeAmplitude.length).toBe(2);
    expect(createCameraShake().addImpact.length).toBe(2);
  });

  it('gives a hit and a miss at the same position the same effect and shake inputs', () => {
    const position: Vec3 = { x: 12, y: 3, z: 40 };
    const baseImpact: ProjectileImpactedEvent = {
      type: 'projectile_impacted',
      timeSec: 0.1,
      projectileId: 'p1',
      shooterSide: 'south',
      ordnanceType: 'howitzer_shell_155mm',
      position,
      outOfBounds: false,
      craterPatch: null,
      friendlyDamage: [],
    };
    const miss: readonly TimelineEvent[] = [baseImpact];
    const hit: readonly TimelineEvent[] = [
      {
        ...baseImpact,
        friendlyDamage: [{ unitId: 'u1', damage: 100, remainingHp: 0, directHit: true }],
      },
      {
        type: 'unit_destroyed',
        timeSec: 0.1,
        wreck: { id: 'u1', side: 'north', unitClass: 'howitzer', position, destroyedOnTurn: 1 },
        clearedImpactContactIds: [],
        clearedOriginZoneId: null,
      } as TimelineEvent,
    ];

    const cameraPosition = new THREE.Vector3(-30, 220, -250);
    const amplitudesFor = (events: readonly TimelineEvent[]): number[] => {
      const amplitudes: number[] = [];
      const player = createTimelinePlayer({
        onShellPose: () => {},
        onShellVisibility: () => {},
        onApplyCraterPatch: () => {},
        // Mirrors the renderer: the only inputs available are position and ordnance type.
        onImpactEffect: (...args) => {
          expect(args).toHaveLength(2);
          const [pos, ordnanceType] = args;
          amplitudes.push(
            computeImpactShakeAmplitude(
              ordnanceType,
              cameraPosition.distanceTo(new THREE.Vector3(pos.x, pos.y, pos.z)),
            ),
          );
        },
      });
      const timeline: ResolutionTimeline = { viewerSide: 'north', durationSec: 0.2, events };
      void player.play(timeline, () => {});
      for (let i = 0; i < 20 && player.isPlaying(); i += 1) player.tick(0.05);
      return amplitudes;
    };

    const missAmplitudes = amplitudesFor(miss);
    const hitAmplitudes = amplitudesFor(hit);
    expect(missAmplitudes).toHaveLength(1);
    expect(missAmplitudes[0]).toBeGreaterThan(0);
    expect(hitAmplitudes).toEqual(missAmplitudes);
  });

  it('scales by ordnance type, falls off with distance and stays bounded', () => {
    for (const ordnance of ORDNANCE) {
      const near = computeImpactShakeAmplitude(ordnance, 60);
      const far = computeImpactShakeAmplitude(ordnance, 400);
      expect(near).toBeGreaterThan(far);
      expect(far).toBeGreaterThan(0);
      expect(near).toBeLessThanOrEqual(MAX_SHAKE_AMPLITUDE_RAD);
      expect(computeImpactShakeAmplitude(ordnance, 5000)).toBe(0);
      expect(computeImpactShakeAmplitude(ordnance, Number.NaN)).toBe(0);
      expect(computeImpactShakeAmplitude(ordnance, -10)).toBe(computeImpactShakeAmplitude(ordnance, 0));
    }
    expect(computeImpactShakeAmplitude('howitzer_shell_155mm', 150)).toBeGreaterThan(
      computeImpactShakeAmplitude('mlrs_rocket', 150),
    );
  });

  it('is short, and leaves the camera exactly where it was after each draw', () => {
    const shake = createCameraShake();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 1100);
    camera.position.set(0, 100, -200);
    camera.lookAt(0, 0, 0);
    const rest = camera.quaternion.clone();

    shake.addImpact('howitzer_shell_155mm', 120);
    expect(shake.isActive()).toBe(true);

    let moved = false;
    for (let f = 0; f < 60; f += 1) {
      shake.tick(1 / 60);
      shake.apply(camera);
      if (camera.quaternion.angleTo(rest) > 1e-5) moved = true;
      expect(camera.quaternion.angleTo(rest)).toBeLessThanOrEqual(MAX_SHAKE_AMPLITUDE_RAD * 1.5);
      shake.restore(camera);
      expect(camera.quaternion.equals(rest)).toBe(true);
    }
    expect(moved).toBe(true);
    expect(SHAKE_DURATION_SEC).toBeLessThan(0.6);
    expect(shake.isActive()).toBe(false);
    expect(shake.sample()).toEqual({ pitchRad: 0, yawRad: 0 });
  });

  it('does not compound across a full Salvo landing at once', () => {
    const shake = createCameraShake();
    let peak = 0;
    for (let i = 0; i < UNIT_PROFILES.mlrs.salvoCount; i += 1) shake.addImpact('mlrs_rocket', 100);
    for (let f = 0; f < 40; f += 1) {
      shake.tick(1 / 100);
      const o = shake.sample();
      peak = Math.max(peak, Math.abs(o.pitchRad), Math.abs(o.yawRad));
    }
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(computeImpactShakeAmplitude('mlrs_rocket', 100));
  });

  it('is off with reduced motion on, including a shake already in progress', () => {
    const shake = createCameraShake();
    const camera = new THREE.PerspectiveCamera();
    const rest = camera.quaternion.clone();

    shake.addImpact('howitzer_shell_155mm', 50);
    shake.tick(0.03);
    expect(shake.isActive()).toBe(true);

    shake.setEnabled(false); // what the renderer does for `reducedMotion: true`
    expect(shake.isActive()).toBe(false);
    shake.addImpact('howitzer_shell_155mm', 50);
    shake.tick(0.03);
    expect(shake.isActive()).toBe(false);
    expect(shake.sample()).toEqual({ pitchRad: 0, yawRad: 0 });
    shake.apply(camera);
    expect(camera.quaternion.equals(rest)).toBe(true);
    shake.restore(camera);

    shake.setEnabled(true);
    shake.addImpact('howitzer_shell_155mm', 50);
    expect(shake.isActive()).toBe(true);
  });
});

describe('Layered impact effects (issue #78, pure geometry, zero WebGL)', () => {
  it('emits exactly the advertised particle count, fewer on low quality and for rockets', () => {
    for (const ordnance of ORDNANCE) {
      for (const quality of ['high', 'low'] as const) {
        const pool = createParticlePool(512);
        emitImpactParticles(pool, ORIGIN, ordnance, quality, lcg());
        expect(pool.activeCount()).toBe(impactParticleCount(ordnance, quality));
        pool.dispose();
      }
      expect(impactParticleCount(ordnance, 'low')).toBeLessThan(
        impactParticleCount(ordnance, 'high') / 2,
      );
    }
    expect(impactParticleCount('mlrs_rocket', 'high')).toBeLessThan(
      impactParticleCount('howitzer_shell_155mm', 'high'),
    );
  });

  it('sizes the pool so a full MLRS Salvo landing at once recycles nothing', () => {
    const salvo = UNIT_PROFILES.mlrs.salvoCount;
    const perRocket = impactParticleCount('mlrs_rocket', 'high');
    expect(IMPACT_PARTICLE_POOL_CAPACITY).toBeGreaterThanOrEqual(salvo * perRocket);
    expect(SHOCKWAVE_RING_SLOTS).toBeGreaterThanOrEqual(salvo);

    const pool = createParticlePool(IMPACT_PARTICLE_POOL_CAPACITY);
    const rings = createShockwaveRings();
    const random = lcg(7);
    for (let i = 0; i < salvo; i += 1) {
      const pos = { x: i * 6, y: 0, z: 0 };
      emitImpactParticles(pool, pos, 'mlrs_rocket', 'high', random);
      rings.trigger(pos, 'mlrs_rocket');
    }
    expect(pool.activeCount()).toBe(salvo * perRocket);
    expect(rings.activeCount()).toBe(salvo);
    pool.dispose();
    rings.dispose();
  });

  it('keeps GPU attributes and scene objects fixed across ten shots including a Salvo', () => {
    const pool = createParticlePool(IMPACT_PARTICLE_POOL_CAPACITY);
    const rings = createShockwaveRings();
    const geom = pool.object.geometry;
    const names = ['position', 'aColor', 'aSize'] as const;
    const before = names.map((n) => (geom.getAttribute(n) as THREE.BufferAttribute).array);
    const ringChildren = rings.group.children.length;
    const ringGeometries = new Set(rings.group.children.map((c) => (c as THREE.Mesh).geometry));
    expect(ringGeometries.size).toBe(1);

    const random = lcg(3);
    for (let shot = 0; shot < 10; shot += 1) {
      const isSalvo = shot === 4;
      const count = isSalvo ? UNIT_PROFILES.mlrs.salvoCount : 1;
      for (let i = 0; i < count; i += 1) {
        const pos = { x: shot * 10 + i, y: 0, z: 0 };
        const ordnance: OrdnanceType = isSalvo ? 'mlrs_rocket' : 'howitzer_shell_155mm';
        emitImpactParticles(pool, pos, ordnance, 'high', random);
        rings.trigger(pos, ordnance);
      }
      for (let f = 0; f < 45; f += 1) {
        pool.tick(1 / 30, { x: 1.5, z: -0.5 });
        rings.tick(1 / 30);
      }
    }

    const after = names.map((n) => (geom.getAttribute(n) as THREE.BufferAttribute).array);
    expect(after).toEqual(before);
    after.forEach((arr, i) => expect(arr).toBe(before[i]));
    expect(rings.group.children.length).toBe(ringChildren);
    expect(pool.activeCount()).toBeLessThanOrEqual(pool.capacity);
    pool.dispose();
    rings.dispose();
  });

  it('leans the smoke plume downwind while chunks fall back on ballistic arcs', () => {
    const meanX = (wind: { x: number; z: number }): number => {
      const pool = createParticlePool(256);
      emitImpactParticles(pool, ORIGIN, 'howitzer_shell_155mm', 'high', lcg(11));
      for (let f = 0; f < 45; f += 1) pool.tick(1 / 30, wind);
      const pos = pool.object.geometry.getAttribute('position') as THREE.BufferAttribute;
      const size = pool.object.geometry.getAttribute('aSize') as THREE.BufferAttribute;
      let sum = 0;
      let n = 0;
      for (let i = 0; i < pool.capacity; i += 1) {
        if (size.getX(i) <= 0) continue;
        sum += pos.getX(i);
        n += 1;
      }
      pool.dispose();
      expect(n).toBeGreaterThan(0);
      return sum / n;
    };
    expect(meanX({ x: 2.5, z: 0 })).toBeGreaterThan(meanX({ x: 0, z: 0 }) + 1);
    expect(meanX({ x: -2.5, z: 0 })).toBeLessThan(meanX({ x: 0, z: 0 }) - 1);
  });

  it('expands and fades each shockwave ring, scaled by ordnance, then hides it', () => {
    const rings = createShockwaveRings();
    rings.trigger({ x: 5, y: 2, z: -3 }, 'howitzer_shell_155mm');
    rings.trigger({ x: 9, y: 2, z: -3 }, 'mlrs_rocket');
    const [shell, rocket] = rings.group.children as THREE.Mesh[];
    expect(shell!.visible).toBe(true);
    expect(shell!.position.x).toBe(5);
    const startScale = shell!.scale.x;

    rings.tick(0.25);
    expect(shell!.scale.x).toBeGreaterThan(startScale);
    expect(shell!.scale.x).toBeGreaterThan(rocket!.scale.x);
    expect((shell!.material as THREE.MeshBasicMaterial).opacity).toBeLessThan(0.9);

    rings.tick(1);
    expect(shell!.visible).toBe(false);
    expect(rocket!.visible).toBe(false);
    expect(rings.activeCount()).toBe(0);
    rings.dispose();
  });
});

describe('Impact effect timing (issue #78)', () => {
  useRules(ONE_EXACT_SHELL);

  it('plays the impact effect in the same playback step that applies the CraterPatch', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const howitzer = engine
      .getFactionView('north')
      .friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const impact = res.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    expect(impact.craterPatch).not.toBeNull();

    let step = 0;
    let effectStep = -1;
    let craterStep = -1;
    const player = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onApplyCraterPatch: () => {
        craterStep = step;
      },
      onImpactEffect: () => {
        effectStep = step;
      },
    });
    void player.play(res.timeline, () => {});
    for (step = 1; step < 5000 && player.isPlaying(); step += 1) player.tick(0.02);

    expect(effectStep).toBeGreaterThan(0);
    expect(effectStep).toBe(craterStep);
    expect(effectStep * 0.02).toBeGreaterThanOrEqual(impact.timeSec - 1e-6);
    expect(effectStep * 0.02).toBeLessThan(impact.timeSec + 0.021);
  });
});
