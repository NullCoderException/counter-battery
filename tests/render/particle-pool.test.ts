import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { emitImpactParticles } from '../../src/render/impact-effects';
import { createParticlePool, type ParticleSpawn } from '../../src/render/particle-pool';

const spawnAt = (x: number, overrides: Partial<ParticleSpawn> = {}): ParticleSpawn => ({
  position: { x, y: 0, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  lifetimeSec: 1,
  sizeStart: 1,
  sizeEnd: 3,
  colorStart: [1, 0, 0],
  colorEnd: [0, 0, 1],
  ...overrides,
});

describe('Pooled particle system (issue #77, pure geometry, zero WebGL)', () => {
  it('preallocates fixed-capacity attributes and never reallocates them', () => {
    const pool = createParticlePool(64);
    const geom = pool.object.geometry;
    const arrays = ['position', 'aColor', 'aSize'].map(
      (name) => (geom.getAttribute(name) as THREE.BufferAttribute).array,
    );
    expect(pool.capacity).toBe(64);
    expect(arrays[0]!.length).toBe(64 * 3);
    expect(arrays[1]!.length).toBe(64 * 4);
    expect(arrays[2]!.length).toBe(64);

    for (let shot = 0; shot < 10; shot += 1) {
      emitImpactParticles(pool, { x: shot, y: 0, z: 0 }, 'howitzer_shell_155mm', 'high');
      for (let f = 0; f < 30; f += 1) pool.tick(1 / 30, { x: 1, z: 0 });
    }

    const after = ['position', 'aColor', 'aSize'].map(
      (name) => (geom.getAttribute(name) as THREE.BufferAttribute).array,
    );
    expect(after[0]).toBe(arrays[0]);
    expect(after[1]).toBe(arrays[1]);
    expect(after[2]).toBe(arrays[2]);
    expect(pool.activeCount()).toBeLessThanOrEqual(64);
    pool.dispose();
  });

  it('recycles the oldest particle when the pool is full', () => {
    const pool = createParticlePool(4);
    const pos = pool.object.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < 4; i += 1) pool.emit(spawnAt(10 + i));
    expect(pool.activeCount()).toBe(4);

    pool.emit(spawnAt(99));
    expect(pool.activeCount()).toBe(4);
    const xs = [0, 1, 2, 3].map((i) => pos.getX(i));
    // The oldest (x = 10) is gone; the three newer ones survive alongside the new particle.
    expect(xs.sort((a, b) => a - b)).toEqual([11, 12, 13, 99]);
    pool.dispose();
  });

  it('interpolates size and colour over life, then frees the slot', () => {
    const pool = createParticlePool(8);
    const geom = pool.object.geometry;
    const size = geom.getAttribute('aSize') as THREE.BufferAttribute;
    const color = geom.getAttribute('aColor') as THREE.BufferAttribute;
    pool.emit(spawnAt(0, { alphaStart: 1, alphaEnd: 0 }));

    pool.tick(0.5);
    expect(size.getX(0)).toBeCloseTo(2, 5);
    expect(color.getX(0)).toBeCloseTo(0.5, 5);
    expect(color.getZ(0)).toBeCloseTo(0.5, 5);
    expect(color.getW(0)).toBeCloseTo(0.5, 5);

    pool.tick(0.6);
    expect(pool.activeCount()).toBe(0);
    expect(size.getX(0)).toBe(0);
    expect(color.getW(0)).toBe(0);
    pool.dispose();
  });

  it('applies wind drift only to particles that opt in', () => {
    const pool = createParticlePool(8);
    const pos = pool.object.geometry.getAttribute('position') as THREE.BufferAttribute;
    pool.emit(spawnAt(0, { windDrift: 1, lifetimeSec: 5 }));
    pool.emit(spawnAt(0, { windDrift: 0, lifetimeSec: 5 }));
    for (let f = 0; f < 60; f += 1) pool.tick(1 / 60, { x: 2, z: -1 });
    expect(pos.getX(0)).toBeGreaterThan(0.5);
    expect(pos.getZ(0)).toBeLessThan(-0.25);
    expect(pos.getX(1)).toBe(0);
    expect(pos.getZ(1)).toBe(0);
    pool.dispose();
  });

  it('emits fewer impact particles on low effects quality', () => {
    const high = createParticlePool(256);
    const low = createParticlePool(256);
    emitImpactParticles(high, { x: 0, y: 0, z: 0 }, 'howitzer_shell_155mm', 'high');
    emitImpactParticles(low, { x: 0, y: 0, z: 0 }, 'howitzer_shell_155mm', 'low');
    expect(low.activeCount()).toBeGreaterThan(0);
    expect(low.activeCount()).toBeLessThan(high.activeCount());
    high.dispose();
    low.dispose();
  });
});
