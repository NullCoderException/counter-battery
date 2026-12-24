import * as THREE from 'three';
import type { EffectsQuality } from '../contracts/client';
import { UNIT_PROFILES, isChaff, type OrdnanceType, type Vec3 } from '../contracts/sim';
import type { ParticlePoolHandle } from './particle-pool';

/**
 * Layered impact effects (issue #78), built on the pooled particles of #77:
 * a brief bright flash core, an expanding shockwave ring, a rising dirt and smoke plume
 * that drifts with the wind, and a few ballistic soil chunks.
 *
 * Leak rule (ADR-0001, ADR-0004): every input here is the impact position and the ordnance
 * type, both of which the player already sees. Nothing takes a hit/miss or damage input, so
 * an impact looks identical whether or not it hit a hidden enemy Unit.
 */

interface ImpactLayerCounts {
  readonly flash: number;
  readonly dirt: number;
  readonly smoke: number;
  readonly chunks: number;
}

interface ImpactEffectProfile {
  /** Linear size multiplier for every layer. */
  readonly scale: number;
  readonly counts: Readonly<Record<EffectsQuality, ImpactLayerCounts>>;
}

export const IMPACT_EFFECT_PROFILES: Readonly<Record<OrdnanceType, ImpactEffectProfile>> = {
  howitzer_shell_155mm: {
    scale: 1,
    counts: {
      high: { flash: 5, dirt: 16, smoke: 18, chunks: 9 },
      low: { flash: 2, dirt: 6, smoke: 6, chunks: 3 },
    },
  },
  mlrs_rocket: {
    scale: 0.62,
    counts: {
      high: { flash: 3, dirt: 8, smoke: 9, chunks: 4 },
      low: { flash: 1, dirt: 3, smoke: 3, chunks: 2 },
    },
  },
  howitzer_chaff_155mm: {
    scale: 0.8,
    counts: {
      high: { flash: 2, dirt: 0, smoke: 22, chunks: 16 },
      low: { flash: 1, dirt: 0, smoke: 8, chunks: 5 },
    },
  },
};

/** Longest particle lifetime any layer can spawn; used to size the pool. */
const MAX_PARTICLE_LIFETIME_SEC = 3.2;

/** Particles one impact of this ordnance emits at this quality. */
export function impactParticleCount(ordnanceType: OrdnanceType, quality: EffectsQuality): number {
  const c = IMPACT_EFFECT_PROFILES[ordnanceType].counts[quality];
  return c.flash + c.dirt + c.smoke + c.chunks;
}

/**
 * Largest number of particles one Unit's fire can put in the air at once at `high` quality:
 * every projectile of its Salvo, as if they all landed in the same frame (which is what
 * happens when playback is fast-forwarded).
 */
export function maxSalvoParticleCount(): number {
  let max = 0;
  for (const profile of Object.values(UNIT_PROFILES)) {
    if (profile.ordnanceType === null) continue;
    max = Math.max(max, profile.salvoCount * impactParticleCount(profile.ordnanceType, 'high'));
  }
  return max;
}

/**
 * Pool capacity for the renderer: a full Salvo landing at once, twice over, so the previous
 * turn's lingering smoke (lifetimes up to {@link MAX_PARTICLE_LIFETIME_SEC}) is not recycled
 * by the next volley.
 */
export const IMPACT_PARTICLE_POOL_CAPACITY = maxSalvoParticleCount() * 2;

/** Shockwave ring slots: one per projectile of the largest Salvo, plus headroom. */
export const SHOCKWAVE_RING_SLOTS =
  Math.max(...Object.values(UNIT_PROFILES).map((p) => p.salvoCount)) + 2;

type Rgb = readonly [number, number, number];

const FLASH_CORE_START: Rgb = [1.0, 0.97, 0.82];
const FLASH_CORE_END: Rgb = [1.0, 0.62, 0.2];
const FLASH_EMBER_START: Rgb = [1.0, 0.78, 0.36];
const FLASH_EMBER_END: Rgb = [0.75, 0.28, 0.08];
const DIRT_START: Rgb = [0.46, 0.36, 0.25];
const DIRT_END: Rgb = [0.4, 0.35, 0.29];
const SMOKE_START: Rgb = [0.3, 0.28, 0.26];
const SMOKE_END: Rgb = [0.56, 0.55, 0.53];
const CHUNK_START: Rgb = [0.24, 0.18, 0.12];
const CHUNK_END: Rgb = [0.2, 0.16, 0.12];

const FOIL_START: Rgb = [1, 1, 1];
const FOIL_END: Rgb = [0.78, 0.86, 0.95];
const CHAFF_SMOKE_START: Rgb = [0.94, 0.96, 0.99];
const CHAFF_SMOKE_END: Rgb = [0.8, 0.84, 0.9];
/** The canister opens this high over the ground, inside the canopy that `chaff-cloud-overlay` draws. */
const CHAFF_BURST_HEIGHT_METERS = 17;

/** Chaff canister: a small pop in the air, pale smoke rolling outward and foil raining from it. */
function emitChaffBurst(
  pool: ParticlePoolHandle,
  ground: Vec3,
  quality: EffectsQuality,
  random: () => number,
): void {
  const { flash, smoke, chunks } = IMPACT_EFFECT_PROFILES.howitzer_chaff_155mm.counts[quality];
  const at = { x: ground.x, y: ground.y + CHAFF_BURST_HEIGHT_METERS, z: ground.z };
  for (let i = 0; i < flash; i += 1) {
    pool.emit({
      position: at,
      velocity: { x: 0, y: 1, z: 0 },
      lifetimeSec: 0.14 + i * 0.08,
      sizeStart: 6 - i * 2,
      sizeEnd: 2,
      colorStart: FOIL_START,
      colorEnd: FOIL_END,
      alphaStart: 0.9,
      alphaEnd: 0,
    });
  }
  for (let i = 0; i < smoke; i += 1) {
    const angle = (i / smoke) * Math.PI * 2 + random() * 0.3;
    const outward = 14 + random() * 26;
    pool.emit({
      position: at,
      velocity: {
        x: Math.cos(angle) * outward,
        y: (random() - 0.4) * 5,
        z: Math.sin(angle) * outward,
      },
      lifetimeSec: 1.5 + random() * 1.3,
      sizeStart: 2.5,
      sizeEnd: 9 + random() * 4,
      colorStart: CHAFF_SMOKE_START,
      colorEnd: CHAFF_SMOKE_END,
      alphaStart: 0.5,
      alphaEnd: 0,
      windDrift: 1,
      drag: 1.5,
    });
  }
  for (let i = 0; i < chunks; i += 1) {
    const angle = random() * Math.PI * 2;
    const outward = 6 + random() * 24;
    pool.emit({
      position: at,
      velocity: { x: Math.cos(angle) * outward, y: 2 + random() * 6, z: Math.sin(angle) * outward },
      lifetimeSec: 1.6 + random() * 1.4,
      sizeStart: 0.9,
      sizeEnd: 0.5,
      colorStart: FOIL_START,
      colorEnd: FOIL_END,
      alphaStart: 1,
      alphaEnd: 0.2,
      gravityScale: 0.25,
      windDrift: 1.5,
      drag: 1.2,
    });
  }
}

/**
 * Emits the particle layers of one impact into the shared pool. Never allocates GPU
 * resources; `random` is injectable for tests.
 */
export function emitImpactParticles(
  pool: ParticlePoolHandle,
  position: Vec3,
  ordnanceType: OrdnanceType,
  quality: EffectsQuality,
  random: () => number = Math.random,
): void {
  if (isChaff(ordnanceType)) {
    emitChaffBurst(pool, position, quality, random);
    return;
  }
  const profile = IMPACT_EFFECT_PROFILES[ordnanceType];
  const counts = profile.counts[quality];
  const s = profile.scale;

  // 1. Flash core: one large white-hot sprite, then short-lived embers around it.
  for (let i = 0; i < counts.flash; i += 1) {
    const isCore = i === 0;
    const angle = random() * Math.PI * 2;
    const spread = isCore ? 0 : (0.6 + random() * 1.6) * s;
    pool.emit({
      position: {
        x: position.x + Math.cos(angle) * spread,
        y: position.y + (isCore ? 1.2 : 0.8 + random() * 1.6) * s,
        z: position.z + Math.sin(angle) * spread,
      },
      velocity: isCore
        ? { x: 0, y: 2 * s, z: 0 }
        : { x: Math.cos(angle) * 5 * s, y: (3 + random() * 5) * s, z: Math.sin(angle) * 5 * s },
      lifetimeSec: isCore ? 0.16 : 0.22 + random() * 0.16,
      sizeStart: (isCore ? 13 : 4.5) * s,
      sizeEnd: (isCore ? 5 : 1.2) * s,
      colorStart: isCore ? FLASH_CORE_START : FLASH_EMBER_START,
      colorEnd: isCore ? FLASH_CORE_END : FLASH_EMBER_END,
      alphaStart: 1,
      alphaEnd: 0,
      drag: 3,
    });
  }

  // 2. Dirt burst: a fast, low skirt of soil thrown outward that settles quickly.
  for (let i = 0; i < counts.dirt; i += 1) {
    const angle = random() * Math.PI * 2;
    const outward = (4 + random() * 9) * s;
    pool.emit({
      position: {
        x: position.x + Math.cos(angle) * 0.8 * s,
        y: position.y + 0.4,
        z: position.z + Math.sin(angle) * 0.8 * s,
      },
      velocity: {
        x: Math.cos(angle) * outward,
        y: (5 + random() * 9) * s,
        z: Math.sin(angle) * outward,
      },
      lifetimeSec: 0.7 + random() * 0.7,
      sizeStart: 1.6 * s,
      sizeEnd: (4.5 + random() * 3) * s,
      colorStart: DIRT_START,
      colorEnd: DIRT_END,
      alphaStart: 0.8,
      alphaEnd: 0,
      gravityScale: 0.9,
      windDrift: 1.2,
      drag: 1.8,
    });
  }

  // 3. Smoke plume: a slower column that keeps rising and leans downwind as it thins.
  for (let i = 0; i < counts.smoke; i += 1) {
    const angle = random() * Math.PI * 2;
    const outward = random() * 1.8 * s;
    pool.emit({
      position: {
        x: position.x + Math.cos(angle) * 1.1 * s,
        y: position.y + (0.6 + random() * 2.4) * s,
        z: position.z + Math.sin(angle) * 1.1 * s,
      },
      velocity: {
        x: Math.cos(angle) * outward,
        y: (5 + random() * 8) * s,
        z: Math.sin(angle) * outward,
      },
      lifetimeSec: 1.7 + random() * (MAX_PARTICLE_LIFETIME_SEC - 1.7),
      sizeStart: (2.2 + random() * 1.2) * s,
      sizeEnd: (8 + random() * 5) * s,
      colorStart: SMOKE_START,
      colorEnd: SMOKE_END,
      alphaStart: 0.62,
      alphaEnd: 0,
      gravityScale: -0.12,
      windDrift: 2.6,
      drag: 1.1,
    });
  }

  // 4. Soil chunks: small dark clods on plain ballistic arcs.
  for (let i = 0; i < counts.chunks; i += 1) {
    const angle = random() * Math.PI * 2;
    const outward = (3 + random() * 8) * Math.sqrt(s);
    pool.emit({
      position: { x: position.x, y: position.y + 0.5, z: position.z },
      velocity: {
        x: Math.cos(angle) * outward,
        y: (9 + random() * 9) * Math.sqrt(s),
        z: Math.sin(angle) * outward,
      },
      lifetimeSec: 1.3 + random() * 1.1,
      sizeStart: (0.9 + random() * 0.7) * s,
      sizeEnd: 0.6 * s,
      colorStart: CHUNK_START,
      colorEnd: CHUNK_END,
      alphaStart: 1,
      alphaEnd: 0.6,
      gravityScale: 1,
    });
  }
}

export interface ShockwaveRingsHandle {
  readonly group: THREE.Group;
  readonly slotCount: number;
  trigger(position: Vec3, ordnanceType: OrdnanceType): void;
  tick(dtSec: number): void;
  activeCount(): number;
  dispose(): void;
}

const RING_DURATION_SEC = 0.5;
/** Outer radius the ring reaches at the end of its life, before the ordnance scale. */
const RING_END_RADIUS_METERS = 11;

/**
 * Pooled expanding shockwave rings. All meshes and materials are created once; `trigger`
 * recycles the oldest slot, so a full Salvo never allocates.
 */
export function createShockwaveRings(slotCount: number = SHOCKWAVE_RING_SLOTS): ShockwaveRingsHandle {
  const group = new THREE.Group();
  group.name = 'impact-shockwave-rings';

  // Unit ring (outer radius 1) scaled per frame; thin so it reads as a pressure front.
  const ringGeo = new THREE.RingGeometry(0.82, 1, 40);
  ringGeo.rotateX(-Math.PI / 2);

  const slots: Array<{
    mesh: THREE.Mesh;
    material: THREE.MeshBasicMaterial;
    remainingSec: number;
    endRadius: number;
  }> = [];

  for (let i = 0; i < Math.max(1, Math.floor(slotCount)); i += 1) {
    const material = new THREE.MeshBasicMaterial({
      color: '#fff1c2',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(ringGeo, material);
    mesh.visible = false;
    mesh.renderOrder = 19;
    group.add(mesh);
    slots.push({ mesh, material, remainingSec: 0, endRadius: RING_END_RADIUS_METERS });
  }

  let cursor = 0;

  return {
    group,
    slotCount: slots.length,

    trigger(position: Vec3, ordnanceType: OrdnanceType): void {
      const slot = slots[cursor]!;
      cursor = (cursor + 1) % slots.length;
      slot.endRadius = RING_END_RADIUS_METERS * IMPACT_EFFECT_PROFILES[ordnanceType].scale;
      slot.remainingSec = RING_DURATION_SEC;
      slot.mesh.position.set(position.x, position.y + 0.3, position.z);
      slot.mesh.scale.setScalar(slot.endRadius * 0.12);
      slot.material.opacity = 0.9;
      slot.mesh.visible = true;
    },

    tick(dtSec: number): void {
      for (const slot of slots) {
        if (slot.remainingSec <= 0) continue;
        slot.remainingSec = Math.max(0, slot.remainingSec - Math.max(0, dtSec));
        const t = 1 - slot.remainingSec / RING_DURATION_SEC;
        // Ease-out: the front decelerates as it spreads.
        const eased = 1 - (1 - t) * (1 - t);
        slot.mesh.scale.setScalar(slot.endRadius * (0.12 + 0.88 * eased));
        slot.material.opacity = 0.9 * (1 - t) * (1 - t);
        if (slot.remainingSec === 0) slot.mesh.visible = false;
      }
    },

    activeCount(): number {
      let n = 0;
      for (const slot of slots) if (slot.remainingSec > 0) n += 1;
      return n;
    },

    dispose(): void {
      ringGeo.dispose();
      for (const slot of slots) slot.material.dispose();
    },
  };
}
