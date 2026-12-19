import * as THREE from 'three';
import type { EffectsQuality } from '../contracts/client';
import type { OrdnanceType, Vec3 } from '../contracts/sim';

/**
 * Pooled particle system (issue #77): one preallocated `THREE.Points` shared by every effect.
 *
 * - Fixed capacity; all CPU state and GPU attributes are allocated once in the constructor.
 * - `emit` never allocates. When the pool is full the oldest particle is recycled (ring buffer).
 * - Size and colour are interpolated over each particle's life; particles can drift with wind.
 *
 * Effects may only be triggered from playback cues / timeline hooks derived from the
 * player-projected timeline (ADR-0001), never from hidden enemy state.
 */

export interface ParticleSpawn {
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly lifetimeSec: number;
  /** World-space diameter in metres at birth and at death. */
  readonly sizeStart: number;
  readonly sizeEnd: number;
  /** RGB in [0, 1] at birth and at death. */
  readonly colorStart: readonly [number, number, number];
  readonly colorEnd: readonly [number, number, number];
  readonly alphaStart?: number;
  readonly alphaEnd?: number;
  /** Multiplier on downward gravity (0 = floats, negative = rises). Default 0. */
  readonly gravityScale?: number;
  /** How strongly the particle is pushed by wind acceleration (0 = none). Default 0. */
  readonly windDrift?: number;
  /** Linear velocity damping per second. Default 0. */
  readonly drag?: number;
}

export interface ParticlePoolHandle {
  readonly object: THREE.Points;
  readonly capacity: number;
  emit(spawn: ParticleSpawn): void;
  /** Advances the simulation. `wind` is the current view's wind acceleration (m/s²). */
  tick(dtSec: number, wind?: { readonly x: number; readonly z: number }): void;
  /** Keeps point sprites the right size on screen; call on resize / FOV change. */
  setViewport(drawingBufferHeightPx: number, verticalFovDeg: number): void;
  activeCount(): number;
  clear(): void;
  dispose(): void;
}

export const DEFAULT_PARTICLE_CAPACITY = 768;

const GRAVITY = 9.81;

const VERTEX_SHADER = /* glsl */ `
  attribute vec4 aColor;
  attribute float aSize;
  uniform float uPixelsPerUnit;
  varying vec4 vColor;
  void main() {
    vColor = aColor;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = aSize * uPixelsPerUnit / max(0.001, -mvPosition.z);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  varying vec4 vColor;
  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float falloff = 1.0 - smoothstep(0.28, 0.5, length(uv));
    float alpha = vColor.a * falloff;
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(vColor.rgb, alpha);
  }
`;

export function createParticlePool(capacity: number = DEFAULT_PARTICLE_CAPACITY): ParticlePoolHandle {
  const cap = Math.max(1, Math.floor(capacity));

  // GPU attributes (uploaded in place every tick; never reallocated).
  const positions = new Float32Array(cap * 3);
  const colors = new Float32Array(cap * 4);
  const sizes = new Float32Array(cap);

  // CPU-only simulation state.
  const velocities = new Float32Array(cap * 3);
  const ages = new Float32Array(cap);
  const lifetimes = new Float32Array(cap); // 0 = dead slot
  const sizeStart = new Float32Array(cap);
  const sizeEnd = new Float32Array(cap);
  const colorStart = new Float32Array(cap * 4);
  const colorEnd = new Float32Array(cap * 4);
  const gravityScale = new Float32Array(cap);
  const windDrift = new Float32Array(cap);
  const drag = new Float32Array(cap);

  const geometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(positions, 3);
  const colorAttr = new THREE.BufferAttribute(colors, 4);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  positionAttr.setUsage(THREE.DynamicDrawUsage);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('aColor', colorAttr);
  geometry.setAttribute('aSize', sizeAttr);
  // Particles move every frame; a fixed generous bound avoids per-frame bounds recomputation.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e4);

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: { uPixelsPerUnit: { value: 800 } },
    transparent: true,
    depthWrite: false,
  });

  const object = new THREE.Points(geometry, material);
  object.name = 'particle-pool';
  object.frustumCulled = false;
  object.renderOrder = 20;

  let cursor = 0;
  let active = 0;
  let dirty = false;

  const markDirty = (): void => {
    positionAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    dirty = false;
  };

  return {
    object,
    capacity: cap,

    emit(spawn: ParticleSpawn): void {
      if (!(spawn.lifetimeSec > 0)) return;
      const i = cursor;
      cursor = (cursor + 1) % cap;
      if (lifetimes[i]! <= 0) active += 1;

      const i3 = i * 3;
      const i4 = i * 4;
      positions[i3] = spawn.position.x;
      positions[i3 + 1] = spawn.position.y;
      positions[i3 + 2] = spawn.position.z;
      velocities[i3] = spawn.velocity.x;
      velocities[i3 + 1] = spawn.velocity.y;
      velocities[i3 + 2] = spawn.velocity.z;
      ages[i] = 0;
      lifetimes[i] = spawn.lifetimeSec;
      sizeStart[i] = spawn.sizeStart;
      sizeEnd[i] = spawn.sizeEnd;
      colorStart[i4] = spawn.colorStart[0];
      colorStart[i4 + 1] = spawn.colorStart[1];
      colorStart[i4 + 2] = spawn.colorStart[2];
      colorStart[i4 + 3] = spawn.alphaStart ?? 1;
      colorEnd[i4] = spawn.colorEnd[0];
      colorEnd[i4 + 1] = spawn.colorEnd[1];
      colorEnd[i4 + 2] = spawn.colorEnd[2];
      colorEnd[i4 + 3] = spawn.alphaEnd ?? 0;
      gravityScale[i] = spawn.gravityScale ?? 0;
      windDrift[i] = spawn.windDrift ?? 0;
      drag[i] = spawn.drag ?? 0;

      colors[i4] = colorStart[i4]!;
      colors[i4 + 1] = colorStart[i4 + 1]!;
      colors[i4 + 2] = colorStart[i4 + 2]!;
      colors[i4 + 3] = colorStart[i4 + 3]!;
      sizes[i] = spawn.sizeStart;
      dirty = true;
    },

    tick(dtSec: number, wind?: { readonly x: number; readonly z: number }): void {
      if (active === 0) {
        if (dirty) markDirty();
        return;
      }
      const dt = Math.max(0, dtSec);
      const windX = wind?.x ?? 0;
      const windZ = wind?.z ?? 0;

      for (let i = 0; i < cap; i += 1) {
        const life = lifetimes[i]!;
        if (life <= 0) continue;
        const age = ages[i]! + dt;
        if (age >= life) {
          lifetimes[i] = 0;
          sizes[i] = 0;
          colors[i * 4 + 3] = 0;
          active -= 1;
          continue;
        }
        ages[i] = age;
        const i3 = i * 3;
        const i4 = i * 4;
        const damp = Math.max(0, 1 - drag[i]! * dt);
        let vx = velocities[i3]! * damp + windX * windDrift[i]! * dt;
        let vy = velocities[i3 + 1]! * damp - GRAVITY * gravityScale[i]! * dt;
        let vz = velocities[i3 + 2]! * damp + windZ * windDrift[i]! * dt;
        velocities[i3] = vx;
        velocities[i3 + 1] = vy;
        velocities[i3 + 2] = vz;
        positions[i3] = positions[i3]! + vx * dt;
        positions[i3 + 1] = positions[i3 + 1]! + vy * dt;
        positions[i3 + 2] = positions[i3 + 2]! + vz * dt;

        const k = age / life;
        sizes[i] = sizeStart[i]! + (sizeEnd[i]! - sizeStart[i]!) * k;
        colors[i4] = colorStart[i4]! + (colorEnd[i4]! - colorStart[i4]!) * k;
        colors[i4 + 1] = colorStart[i4 + 1]! + (colorEnd[i4 + 1]! - colorStart[i4 + 1]!) * k;
        colors[i4 + 2] = colorStart[i4 + 2]! + (colorEnd[i4 + 2]! - colorStart[i4 + 2]!) * k;
        colors[i4 + 3] = colorStart[i4 + 3]! + (colorEnd[i4 + 3]! - colorStart[i4 + 3]!) * k;
      }
      markDirty();
    },

    setViewport(drawingBufferHeightPx: number, verticalFovDeg: number): void {
      const halfFovRad = (Math.max(1, Math.min(179, verticalFovDeg)) * Math.PI) / 360;
      material.uniforms.uPixelsPerUnit!.value =
        Math.max(1, drawingBufferHeightPx) / (2 * Math.tan(halfFovRad));
    },

    activeCount(): number {
      return active;
    },

    clear(): void {
      lifetimes.fill(0);
      sizes.fill(0);
      for (let i = 0; i < cap; i += 1) colors[i * 4 + 3] = 0;
      active = 0;
      markDirty();
    },

    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}

const DUST_COUNT: Readonly<Record<EffectsQuality, Readonly<Record<OrdnanceType, number>>>> = {
  high: { howitzer_shell_155mm: 26, mlrs_rocket: 12 },
  low: { howitzer_shell_155mm: 10, mlrs_rocket: 5 },
};

const DUST_COLOR_START: readonly [number, number, number] = [0.62, 0.55, 0.44];
const DUST_COLOR_END: readonly [number, number, number] = [0.4, 0.38, 0.34];

/**
 * First user of the pool: a small wind-drifting dust puff at an impact point. The layered
 * impact effects of #78 build on the same pool. `random` is injectable for tests.
 */
export function emitImpactDust(
  pool: ParticlePoolHandle,
  position: Vec3,
  ordnanceType: OrdnanceType,
  quality: EffectsQuality,
  random: () => number = Math.random,
): void {
  const count = DUST_COUNT[quality][ordnanceType];
  const scale = ordnanceType === 'howitzer_shell_155mm' ? 1 : 0.7;
  for (let i = 0; i < count; i += 1) {
    const angle = random() * Math.PI * 2;
    const outward = (1.5 + random() * 4.5) * scale;
    pool.emit({
      position: {
        x: position.x + Math.cos(angle) * 0.6,
        y: position.y + 0.4,
        z: position.z + Math.sin(angle) * 0.6,
      },
      velocity: {
        x: Math.cos(angle) * outward,
        y: (2.5 + random() * 5.5) * scale,
        z: Math.sin(angle) * outward,
      },
      lifetimeSec: 0.9 + random() * 0.9,
      sizeStart: 1.2 * scale,
      sizeEnd: (4.5 + random() * 2.5) * scale,
      colorStart: DUST_COLOR_START,
      colorEnd: DUST_COLOR_END,
      alphaStart: 0.55,
      alphaEnd: 0,
      gravityScale: 0.25,
      windDrift: 2.2,
      drag: 1.6,
    });
  }
}
