import * as THREE from 'three';
import type { AimPreviewResult, Vec3 } from '../contracts/sim';

export interface HowitzerShellHandle {
  readonly group: THREE.Group;
  setPose(position: Vec3, velocity: Vec3): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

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

  return {
    group,

    setPose(position: Vec3, velocity: Vec3): void {
      group.position.set(position.x, position.y, position.z);
      VELOCITY_DIR.set(velocity.x, velocity.y, velocity.z);
      if (VELOCITY_DIR.lengthSq() > 1e-8) {
        VELOCITY_DIR.normalize();
        group.quaternion.setFromUnitVectors(UP_AXIS, VELOCITY_DIR);
      }
    },

    setVisible(visible: boolean): void {
      group.visible = visible;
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
    },
  };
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
      lineGeo.setAttribute('position', new THREE.BufferAttribute(coords, 3));
      lineGeo.computeBoundingSphere();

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

export function createImpactFlashVisual(): ImpactFlashHandle {
  const group = new THREE.Group();
  group.name = 'impact-flash-group';
  group.visible = false;

  const coreGeo = new THREE.SphereGeometry(1.8, 10, 8);
  const coreMat = new THREE.MeshBasicMaterial({
    color: '#fb923c',
    transparent: true,
    opacity: 0.9,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  group.add(core);

  const ringGeo = new THREE.RingGeometry(1.5, 2.4, 24);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#fde047',
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.18;
  group.add(ring);

  let remainingSec = 0;
  const durationSec = 0.55;

  return {
    group,

    trigger(position: Vec3): void {
      group.position.set(position.x, position.y + 0.35, position.z);
      group.visible = true;
      remainingSec = durationSec;
      core.scale.setScalar(0.8);
      ring.scale.setScalar(0.8);
      coreMat.opacity = 0.95;
      ringMat.opacity = 0.9;
    },

    tick(dtSec: number): void {
      if (remainingSec <= 0) return;
      remainingSec = Math.max(0, remainingSec - dtSec);
      const t = 1 - remainingSec / durationSec;
      core.scale.setScalar(0.8 + t * 2.4);
      ring.scale.setScalar(0.8 + t * 3.8);
      coreMat.opacity = (1 - t) * 0.95;
      ringMat.opacity = (1 - t) * 0.9;
      if (remainingSec === 0) {
        group.visible = false;
      }
    },

    dispose(): void {
      coreGeo.dispose();
      coreMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
    },
  };
}
