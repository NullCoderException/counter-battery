import * as THREE from 'three';
import type { WindVector } from '../contracts/sim';

export interface WindStreaksHandle {
  readonly group: THREE.Group;
  readonly lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  updateWind(wind: WindVector): void;
  tick(dtSec: number): void;
  dispose(): void;
}

interface StreakParticle {
  x: number;
  y: number;
  z: number;
  readonly speedScale: number;
  readonly lengthScale: number;
}

const STREAK_COUNT = 32;
const VOLUME_HALF_EXTENT = 122;
const VOLUME_SPAN = VOLUME_HALF_EXTENT * 2;
const CALM_SPEED_THRESHOLD = 0.05;

function wrapCoord(value: number): number {
  let v = value;
  while (v > VOLUME_HALF_EXTENT) v -= VOLUME_SPAN;
  while (v < -VOLUME_HALF_EXTENT) v += VOLUME_SPAN;
  return v;
}

function createInitialParticles(): StreakParticle[] {
  const particles: StreakParticle[] = [];
  // Deterministic Halton-like distribution across the 256m x 256m diorama volume
  for (let i = 0; i < STREAK_COUNT; i += 1) {
    const fx = ((i * 0.61803398875) % 1) * 2 - 1;
    const fz = (((i * 0.38196601125 + 0.17) % 1) * 2) - 1;
    const fy = (i * 0.7548776662) % 1;
    particles.push({
      x: fx * VOLUME_HALF_EXTENT,
      y: 9 + fy * 24,
      z: fz * VOLUME_HALF_EXTENT,
      speedScale: 0.78 + ((i * 7) % 5) * 0.11,
      lengthScale: 0.8 + ((i * 3) % 4) * 0.14,
    });
  }
  return particles;
}

export function createWindStreaks(): WindStreaksHandle {
  const group = new THREE.Group();
  group.name = 'diegetic-wind-streaks';
  group.visible = false;

  const particles = createInitialParticles();
  const positions = new Float32Array(STREAK_COUNT * 2 * 3);
  const colors = new Float32Array(STREAK_COUNT * 2 * 3);

  // Subtle fading tail -> crisp pale-cyan head
  const tailColor = new THREE.Color('#1e293b');
  const headColor = new THREE.Color('#bae6fd');
  for (let i = 0; i < STREAK_COUNT; i += 1) {
    const tailOffset = i * 6;
    colors[tailOffset] = tailColor.r;
    colors[tailOffset + 1] = tailColor.g;
    colors[tailOffset + 2] = tailColor.b;
    colors[tailOffset + 3] = headColor.r;
    colors[tailOffset + 4] = headColor.g;
    colors[tailOffset + 5] = headColor.b;
  }

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });

  const lines = new THREE.LineSegments(geometry, material);
  lines.name = 'wind-streak-segments';
  lines.frustumCulled = false;
  lines.renderOrder = 6;
  group.add(lines);

  let windSpeed = 0;
  let dirX = 0;
  let dirZ = -1;

  const syncGeometry = (): void => {
    const baseLength = 5.0 + windSpeed * 6.5;
    for (let i = 0; i < STREAK_COUNT; i += 1) {
      const p = particles[i]!;
      const len = baseLength * p.lengthScale;
      const offset = i * 6;
      // Tail behind particle, head at particle along world wind direction (dirX, dirZ)
      positions[offset] = p.x - dirX * len;
      positions[offset + 1] = p.y;
      positions[offset + 2] = p.z - dirZ * len;
      positions[offset + 3] = p.x;
      positions[offset + 4] = p.y;
      positions[offset + 5] = p.z;
    }
    posAttr.needsUpdate = true;
  };

  return {
    group,
    lines,

    updateWind(wind: WindVector): void {
      windSpeed = Math.max(0, wind.speed);
      if (windSpeed < CALM_SPEED_THRESHOLD) {
        group.visible = false;
        return;
      }
      const mag = Math.hypot(wind.x, wind.z);
      if (mag > 1e-6) {
        dirX = wind.x / mag;
        dirZ = wind.z / mag;
      } else {
        const rad = (wind.headingDeg * Math.PI) / 180;
        dirX = Math.sin(rad);
        dirZ = -Math.cos(rad);
      }
      group.visible = true;
      material.opacity = Math.min(0.75, 0.28 + windSpeed * 0.19);
      syncGeometry();
    },

    tick(dtSec: number): void {
      if (!group.visible || windSpeed < CALM_SPEED_THRESHOLD) return;
      const clampedDt = Math.max(0, Math.min(dtSec, 0.1));
      const baseDriftSpeed = 7.0 + windSpeed * 15.0;

      for (let i = 0; i < STREAK_COUNT; i += 1) {
        const p = particles[i]!;
        const step = baseDriftSpeed * p.speedScale * clampedDt;
        p.x = wrapCoord(p.x + dirX * step);
        p.z = wrapCoord(p.z + dirZ * step);
      }
      syncGeometry();
    },

    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}
