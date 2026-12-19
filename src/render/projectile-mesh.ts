import * as THREE from 'three';
import { writeDynamicPositions } from './dynamic-geometry';
import { createFadingTrail, type FadingTrailHandle } from './thick-line';
import {
  ORDNANCE_SPECS,
  type AimPreviewResult,
  type OrdnanceType,
  type Vec3,
} from '../contracts/sim';

export interface ProjectileVisualHandle {
  readonly ordnanceType: OrdnanceType;
  readonly group: THREE.Group;
  readonly trailObject: THREE.Object3D | null;
  setPose(position: Vec3, velocity: Vec3): void;
  setVisible(visible: boolean): void;
  resetTrail(): void;
  fadeTrail(dtSec: number): void;
  dispose(): void;
}

/** Backwards-compatible alias for Howitzer shell visuals. */
export type HowitzerShellHandle = ProjectileVisualHandle;

export interface AimPreviewVisualHandle {
  readonly group: THREE.Group;
  update(preview: AimPreviewResult | null, visible: boolean): void;
  dispose(): void;
}

export interface ImpactFlashHandle {
  readonly group: THREE.Group;
  trigger(position: Vec3): void;
  tick(dtSec: number): void;
  dispose(): void;
}

const MLRS_TRAIL_MAX_POINTS = 96;
const HOWITZER_TRACER_MAX_POINTS = 24;
/** Tracer length behind the shell, independent of frame rate. */
const HOWITZER_TRACER_LENGTH_METERS = 14;
const TRAIL_MIN_SPACING_METERS = 0.75;

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const VELOCITY_DIR = new THREE.Vector3();

/**
 * Distinct low-poly 155mm Howitzer artillery shell model oriented along local `+Y`
 * so `quaternion.setFromUnitVectors(UP_AXIS, velocityDir)` aligns the ogive nose
 * strictly along its instantaneous flight velocity vector.
 */
export function createHowitzerShellMesh(): HowitzerShellHandle {
  const group = new THREE.Group();
  group.name = 'howitzer-shell-155mm';
  group.visible = false;

  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#d4a74a',
    flatShading: true,
    roughness: 0.42,
    metalness: 0.55,
  });
  const noseMat = new THREE.MeshStandardMaterial({
    color: '#f59e0b',
    emissive: '#92400e',
    emissiveIntensity: 0.45,
    flatShading: true,
    roughness: 0.35,
    metalness: 0.4,
  });
  const bandMat = new THREE.MeshStandardMaterial({
    color: '#b45309',
    flatShading: true,
    roughness: 0.5,
    metalness: 0.65,
  });
  const tracerMat = new THREE.MeshBasicMaterial({
    color: '#fef08a',
  });

  // Cylindrical projectile body (oriented along +Y)
  const bodyGeo = new THREE.CylinderGeometry(0.32, 0.34, 1.35, 8);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = 0;
  body.castShadow = true;
  group.add(body);

  // Tapered ogive nose cone pointing along +Y
  const noseGeo = new THREE.ConeGeometry(0.32, 0.95, 8);
  const nose = new THREE.Mesh(noseGeo, noseMat);
  nose.position.y = 1.15;
  group.add(nose);

  // Copper driving band near base
  const bandGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.18, 8);
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.y = -0.45;
  group.add(band);

  // Glowing base tracer cap for clear visual readability in flight
  const tracerGeo = new THREE.ConeGeometry(0.24, 0.8, 6);
  tracerGeo.rotateX(Math.PI);
  const tracer = new THREE.Mesh(tracerGeo, tracerMat);
  tracer.position.y = -1.05;
  group.add(tracer);

  // Short bright tracer so the shell reads against terrain at diorama zoom (#61).
  const trail = createFadingTrail({
    name: 'howitzer-shell-tracer-trail',
    maxPoints: HOWITZER_TRACER_MAX_POINTS,
    maxLengthMeters: HOWITZER_TRACER_LENGTH_METERS,
    minSpacingMeters: TRAIL_MIN_SPACING_METERS,
    widthPx: 2.5,
    headColor: [1.0, 0.95, 0.62],
    tailColor: [0.98, 0.57, 0.24],
    tailIntensity: 0.3,
    baseOpacity: 0.9,
    fadeRatePerSec: 2.4,
    renderOrder: 9,
  });

  return {
    ordnanceType: 'howitzer_shell_155mm',
    group,
    trailObject: trail.object,

    setPose(position: Vec3, velocity: Vec3): void {
      group.position.set(position.x, position.y, position.z);
      VELOCITY_DIR.set(velocity.x, velocity.y, velocity.z);
      if (VELOCITY_DIR.lengthSq() > 1e-8) {
        VELOCITY_DIR.normalize();
        group.quaternion.setFromUnitVectors(UP_AXIS, VELOCITY_DIR);
      }
      trail.push(position);
    },

    setVisible(visible: boolean): void {
      group.visible = visible;
    },

    resetTrail(): void {
      trail.reset();
    },

    fadeTrail(dtSec: number): void {
      trail.fade(dtSec);
    },

    dispose(): void {
      bodyGeo.dispose();
      noseGeo.dispose();
      bandGeo.dispose();
      tracerGeo.dispose();
      bodyMat.dispose();
      noseMat.dispose();
      bandMat.dispose();
      tracerMat.dispose();
      trail.dispose();
    },
  };
}


/**
 * Distinct low-poly finned MLRS rocket model oriented along local `+Y` with
 * 4 radial stabilizer fins, dual-cone hot exhaust plume, and a world-space
 * glowing exhaust trail (`ORDNANCE_SPECS.mlrs_rocket.hasRocketTrail`).
 */
export function createMlrsRocketMesh(): ProjectileVisualHandle {
  const group = new THREE.Group();
  group.name = 'mlrs-rocket';
  group.visible = false;

  const fuselageMat = new THREE.MeshStandardMaterial({
    color: '#64748b',
    flatShading: true,
    roughness: 0.48,
    metalness: 0.42,
  });
  const warheadBandMat = new THREE.MeshStandardMaterial({
    color: '#ef4444',
    emissive: '#7f1d1d',
    emissiveIntensity: 0.35,
    flatShading: true,
    roughness: 0.4,
    metalness: 0.3,
  });
  const noseMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    flatShading: true,
    roughness: 0.35,
    metalness: 0.25,
  });
  const finMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    flatShading: true,
    roughness: 0.55,
    metalness: 0.5,
  });
  const outerPlumeMat = new THREE.MeshBasicMaterial({
    color: '#fb923c',
    transparent: true,
    opacity: 0.85,
  });
  const innerPlumeMat = new THREE.MeshBasicMaterial({
    color: '#fef08a',
  });

  // Sleek elongated rocket fuselage (distinctly longer and slimmer than 155mm Howitzer shell)
  const bodyGeo = new THREE.CylinderGeometry(0.18, 0.2, 2.2, 8);
  const body = new THREE.Mesh(bodyGeo, fuselageMat);
  body.position.y = 0;
  body.castShadow = true;
  group.add(body);

  // Coral-red tactical warhead collar
  const collarGeo = new THREE.CylinderGeometry(0.205, 0.205, 0.32, 8);
  const collar = new THREE.Mesh(collarGeo, warheadBandMat);
  collar.position.y = 0.78;
  group.add(collar);

  // Sharp aerodynamic nose cone
  const noseGeo = new THREE.ConeGeometry(0.18, 0.85, 8);
  const nose = new THREE.Mesh(noseGeo, noseMat);
  nose.position.y = 1.52;
  group.add(nose);

  // 4 radial tail stabilizer fins around aft section
  const finGeo = new THREE.BoxGeometry(0.06, 0.68, 0.54);
  for (let i = 0; i < 4; i += 1) {
    const angle = (i * Math.PI) / 2;
    const fin = new THREE.Mesh(finGeo, finMat);
    fin.name = `rocket-fin-${i}`;
    fin.position.set(Math.sin(angle) * 0.3, -0.78, Math.cos(angle) * 0.3);
    fin.rotation.y = angle;
    group.add(fin);
  }

  // Dual-cone glowing rocket exhaust plume extending behind -Y
  const outerPlumeGeo = new THREE.ConeGeometry(0.28, 1.85, 7);
  outerPlumeGeo.rotateX(Math.PI);
  const outerPlume = new THREE.Mesh(outerPlumeGeo, outerPlumeMat);
  outerPlume.name = 'rocket-exhaust-plume';
  outerPlume.position.y = -2.0;
  group.add(outerPlume);

  const innerPlumeGeo = new THREE.ConeGeometry(0.14, 1.05, 6);
  innerPlumeGeo.rotateX(Math.PI);
  const innerPlume = new THREE.Mesh(innerPlumeGeo, innerPlumeMat);
  innerPlume.position.y = -1.58;
  group.add(innerPlume);

  // World-space glowing exhaust trail driven by ORDNANCE_SPECS.mlrs_rocket.hasRocketTrail.
  // Bright incandescent exhaust near the rocket, softer amber smoke further back.
  const trail: FadingTrailHandle | null = ORDNANCE_SPECS.mlrs_rocket.hasRocketTrail
    ? createFadingTrail({
        name: 'mlrs-rocket-exhaust-trail',
        maxPoints: MLRS_TRAIL_MAX_POINTS,
        minSpacingMeters: TRAIL_MIN_SPACING_METERS,
        widthPx: 3,
        headColor: [1.0, 0.92, 0.56],
        tailColor: [0.72, 0.44, 0.22],
        tailIntensity: 0.35,
        baseOpacity: 0.88,
        fadeRatePerSec: 0.72,
        renderOrder: 9,
      })
    : null;

  return {
    ordnanceType: 'mlrs_rocket',
    group,
    trailObject: trail?.object ?? null,

    setPose(position: Vec3, velocity: Vec3): void {
      group.position.set(position.x, position.y, position.z);
      VELOCITY_DIR.set(velocity.x, velocity.y, velocity.z);
      if (VELOCITY_DIR.lengthSq() > 1e-8) {
        VELOCITY_DIR.normalize();
        group.quaternion.setFromUnitVectors(UP_AXIS, VELOCITY_DIR);
      }

      trail?.push(position);
    },

    setVisible(visible: boolean): void {
      group.visible = visible;
    },

    resetTrail(): void {
      trail?.reset();
    },

    fadeTrail(dtSec: number): void {
      trail?.fade(dtSec);
    },

    dispose(): void {
      bodyGeo.dispose();
      collarGeo.dispose();
      noseGeo.dispose();
      finGeo.dispose();
      outerPlumeGeo.dispose();
      innerPlumeGeo.dispose();
      fuselageMat.dispose();
      warheadBandMat.dispose();
      noseMat.dispose();
      finMat.dispose();
      outerPlumeMat.dispose();
      innerPlumeMat.dispose();
      trail?.dispose();
    },
  };
}

const ORDNANCE_VISUAL_FACTORIES: Readonly<Record<OrdnanceType, () => ProjectileVisualHandle>> = {
  howitzer_shell_155mm: () => createHowitzerShellMesh(),
  mlrs_rocket: () => createMlrsRocketMesh(),
};

/** Dispatches projectile visual mesh + optional exhaust trail cleanly by `OrdnanceType`. */
export function createProjectileVisual(ordnanceType: OrdnanceType): ProjectileVisualHandle {
  return ORDNANCE_VISUAL_FACTORIES[ordnanceType]();
}

export function createAimPreviewVisual(): AimPreviewVisualHandle {
  const group = new THREE.Group();
  group.name = 'aim-preview-group';

  const lineGeo = new THREE.BufferGeometry();
  const lineMat = new THREE.LineBasicMaterial({
    color: '#fbbf24',
    transparent: true,
    opacity: 0.85,
  });
  const line = new THREE.Line(lineGeo, lineMat);
  line.frustumCulled = false;
  group.add(line);

  const reticleGeo = new THREE.RingGeometry(1.1, 1.75, 24);
  reticleGeo.rotateX(-Math.PI / 2);
  const reticleMat = new THREE.MeshBasicMaterial({
    color: '#fde68a',
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
  });
  const reticle = new THREE.Mesh(reticleGeo, reticleMat);
  reticle.visible = false;
  group.add(reticle);

  return {
    group,

    update(preview: AimPreviewResult | null, visible: boolean): void {
      if (!visible || !preview || preview.points.length < 2) {
        group.visible = false;
        return;
      }
      group.visible = true;
      const coords = new Float32Array(preview.points.length * 3);
      for (let i = 0; i < preview.points.length; i += 1) {
        const pt = preview.points[i]!;
        coords[i * 3] = pt.x;
        coords[i * 3 + 1] = pt.y + 0.12;
        coords[i * 3 + 2] = pt.z;
      }
      writeDynamicPositions(lineGeo, coords);

      const riskColor = preview.clipRisk.hasRisk ? '#f87171' : '#fbbf24';
      lineMat.color.set(riskColor);
      reticleMat.color.set(riskColor);

      if (preview.landingPoint) {
        reticle.visible = true;
        reticle.position.set(
          preview.landingPoint.x,
          preview.landingPoint.y + 0.14,
          preview.landingPoint.z,
        );
      } else {
        reticle.visible = false;
      }
    },

    dispose(): void {
      lineGeo.dispose();
      lineMat.dispose();
      reticleGeo.dispose();
      reticleMat.dispose();
    },
  };
}

const IMPACT_FLASH_POOL_SIZE = 8;

export function createImpactFlashVisual(): ImpactFlashHandle {
  const group = new THREE.Group();
  group.name = 'impact-flash-group';

  const coreGeo = new THREE.SphereGeometry(1.8, 10, 8);
  const ringGeo = new THREE.RingGeometry(1.5, 2.4, 24);
  ringGeo.rotateX(-Math.PI / 2);

  const durationSec = 0.55;
  const slots: Array<{
    holder: THREE.Group;
    core: THREE.Mesh;
    ring: THREE.Mesh;
    coreMat: THREE.MeshBasicMaterial;
    ringMat: THREE.MeshBasicMaterial;
    remainingSec: number;
  }> = [];

  for (let i = 0; i < IMPACT_FLASH_POOL_SIZE; i += 1) {
    const holder = new THREE.Group();
    holder.visible = false;
    const coreMat = new THREE.MeshBasicMaterial({
      color: '#fb923c',
      transparent: true,
      opacity: 0.9,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    holder.add(core);

    const ringMat = new THREE.MeshBasicMaterial({
      color: '#fde047',
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.18;
    holder.add(ring);

    group.add(holder);
    slots.push({ holder, core, ring, coreMat, ringMat, remainingSec: 0 });
  }

  let cursor = 0;

  return {
    group,

    trigger(position: Vec3): void {
      const slot = slots[cursor % slots.length]!;
      cursor += 1;
      slot.holder.position.set(position.x, position.y + 0.35, position.z);
      slot.holder.visible = true;
      slot.remainingSec = durationSec;
      slot.core.scale.setScalar(0.8);
      slot.ring.scale.setScalar(0.8);
      slot.coreMat.opacity = 0.95;
      slot.ringMat.opacity = 0.9;
    },

    tick(dtSec: number): void {
      for (const slot of slots) {
        if (slot.remainingSec <= 0) continue;
        slot.remainingSec = Math.max(0, slot.remainingSec - dtSec);
        const t = 1 - slot.remainingSec / durationSec;
        slot.core.scale.setScalar(0.8 + t * 2.4);
        slot.ring.scale.setScalar(0.8 + t * 3.8);
        slot.coreMat.opacity = (1 - t) * 0.95;
        slot.ringMat.opacity = (1 - t) * 0.9;
        if (slot.remainingSec === 0) {
          slot.holder.visible = false;
        }
      }
    },

    dispose(): void {
      coreGeo.dispose();
      ringGeo.dispose();
      for (const slot of slots) {
        slot.coreMat.dispose();
        slot.ringMat.dispose();
      }
    },
  };
}
