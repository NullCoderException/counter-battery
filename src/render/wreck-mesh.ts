import * as THREE from 'three';
import type { DestroyedWreckView, TerrainView } from '../contracts/sim';
import { sampleRenderTerrainSurface } from './unit-mesh';

export interface WreckMeshHandle {
  readonly wreckId: string;
  readonly group: THREE.Group;
  readonly hullGroup: THREE.Group;
  readonly smokeGroup: THREE.Group;
  update(wreck: DestroyedWreckView, terrain: TerrainView | null): void;
  settleOnTerrain(terrain: TerrainView): void;
  tick(dtSec: number): void;
  dispose(): void;
}

interface SmokePuff {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshBasicMaterial;
  readonly phaseOffset: number;
  readonly driftX: number;
  readonly driftZ: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const TILT_QUAT = new THREE.Quaternion();
const TILT_EULER = new THREE.Euler();

function hashUnitId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Permanent tilted charred Destroyed wreck settled into terrain/Craters with subtle rising smoke wisps.
 */
export function createWreckMesh(
  initialWreck: DestroyedWreckView,
  initialTerrain: TerrainView | null = null,
): WreckMeshHandle {
  const group = new THREE.Group();
  group.name = `wreck-${initialWreck.id}`;
  group.userData.wreckId = initialWreck.id;

  const hullGroup = new THREE.Group();
  hullGroup.name = `wreck-hull-${initialWreck.id}`;
  group.add(hullGroup);

  const smokeGroup = new THREE.Group();
  smokeGroup.name = `wreck-smoke-${initialWreck.id}`;
  group.add(smokeGroup);

  const disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
    geometries: [],
    materials: [],
  };

  const charredHullMat = new THREE.MeshStandardMaterial({
    color: '#262321',
    flatShading: true,
    roughness: 0.96,
    metalness: 0.08,
  });
  const scorchDarkMat = new THREE.MeshStandardMaterial({
    color: '#181615',
    flatShading: true,
    roughness: 0.98,
    metalness: 0.05,
  });
  const emberRustMat = new THREE.MeshStandardMaterial({
    color: '#4a2b20',
    emissive: '#3b1408',
    emissiveIntensity: 0.35,
    flatShading: true,
    roughness: 0.9,
    metalness: 0.12,
  });
  disposables.materials.push(charredHullMat, scorchDarkMat, emberRustMat);

  if (initialWreck.unitClass === 'mlrs') {
    const deckGeo = new THREE.BoxGeometry(2.7, 0.65, 5.2);
    const deck = new THREE.Mesh(deckGeo, charredHullMat);
    deck.position.set(0, 0.72, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    hullGroup.add(deck);

    const cabGeo = new THREE.BoxGeometry(2.45, 1.15, 1.85);
    const cab = new THREE.Mesh(cabGeo, scorchDarkMat);
    cab.position.set(0.1, 1.35, -1.7);
    cab.rotation.z = -0.14;
    cab.castShadow = true;
    hullGroup.add(cab);

    // Askew blown-open rocket pod
    const podGeo = new THREE.BoxGeometry(1.95, 1.1, 2.9);
    const pod = new THREE.Mesh(podGeo, emberRustMat);
    pod.position.set(-0.2, 1.55, 0.85);
    pod.rotation.set(0.28, 0.42, 0.24);
    pod.castShadow = true;
    hullGroup.add(pod);

    disposables.geometries.push(deckGeo, cabGeo, podGeo);
  } else if (initialWreck.unitClass === 'radar') {
    const deckGeo = new THREE.BoxGeometry(2.6, 0.55, 5.4);
    const deck = new THREE.Mesh(deckGeo, charredHullMat);
    deck.position.set(0, 0.68, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    hullGroup.add(deck);

    const cabGeo = new THREE.BoxGeometry(2.3, 1.1, 1.45);
    const cab = new THREE.Mesh(cabGeo, scorchDarkMat);
    cab.position.set(-0.1, 1.35, -1.95);
    cab.rotation.z = 0.16;
    cab.castShadow = true;
    hullGroup.add(cab);

    // Snapped mast, with the dish fallen edge-down against the deck
    const mastGeo = new THREE.CylinderGeometry(0.2, 0.4, 1.3, 8);
    const mast = new THREE.Mesh(mastGeo, scorchDarkMat);
    mast.position.set(0.1, 1.4, 1.4);
    mast.rotation.z = -0.5;
    hullGroup.add(mast);
    const dishGeo = new THREE.SphereGeometry(2.4, 10, 3, 0, Math.PI * 1.55, 0, Math.PI / 4.2);
    dishGeo.translate(0, -2.4, 0);
    const dish = new THREE.Mesh(dishGeo, emberRustMat);
    dish.position.set(1.7, 1.25, 1.1);
    dish.rotation.set(0.3, 0.2, -1.15);
    dish.castShadow = true;
    hullGroup.add(dish);
    // The bowl is a single sheet, and its hollow side shows.
    emberRustMat.side = THREE.DoubleSide;

    disposables.geometries.push(deckGeo, cabGeo, mastGeo, dishGeo);
  } else {
    const hullGeo = new THREE.BoxGeometry(3.2, 1.1, 4.7);
    const hull = new THREE.Mesh(hullGeo, charredHullMat);
    hull.position.set(0, 0.78, 0);
    hull.castShadow = true;
    hull.receiveShadow = true;
    hullGroup.add(hull);

    const trackGeo = new THREE.BoxGeometry(0.68, 0.65, 4.9);
    const leftTrack = new THREE.Mesh(trackGeo, scorchDarkMat);
    leftTrack.position.set(-1.55, 0.35, 0);
    const rightTrack = new THREE.Mesh(trackGeo, scorchDarkMat);
    rightTrack.position.set(1.55, 0.35, 0);
    hullGroup.add(leftTrack, rightTrack);

    // Knocked-askew turret with drooping broken barrel
    const turretGeo = new THREE.BoxGeometry(2.3, 1.0, 2.75);
    const turret = new THREE.Mesh(turretGeo, emberRustMat);
    turret.position.set(0.18, 1.55, 0.2);
    turret.rotation.set(0.16, 0.55, -0.2);
    turret.castShadow = true;
    hullGroup.add(turret);

    const barrelGeo = new THREE.CylinderGeometry(0.16, 0.22, 4.6, 8);
    barrelGeo.rotateX(Math.PI / 2);
    const barrel = new THREE.Mesh(barrelGeo, scorchDarkMat);
    barrel.position.set(0.95, 1.45, -1.8);
    barrel.rotation.set(-0.25, 0.55, 0);
    hullGroup.add(barrel);

    disposables.geometries.push(hullGeo, trackGeo, turretGeo, barrelGeo);
  }

  // Deterministic permanent tilt cant (13°–19° roll + slight pitch + yaw)
  const hash = hashUnitId(initialWreck.id);
  const rollSign = hash % 2 === 0 ? 1 : -1;
  const rollRad = rollSign * (0.24 + ((hash >> 3) % 100) * 0.001);
  const pitchRad = ((hash >> 8) % 2 === 0 ? 1 : -1) * (0.1 + ((hash >> 10) % 60) * 0.001);
  const yawRad = (((hash >> 16) % 360) * Math.PI) / 180;
  TILT_EULER.set(pitchRad, yawRad, rollRad, 'YXZ');
  const permanentTiltQuat = new THREE.Quaternion().setFromEuler(TILT_EULER);

  // Subtle dark smoke wisp puffs rising gently above the charred hull
  const puffGeo = new THREE.DodecahedronGeometry(0.42, 0);
  disposables.geometries.push(puffGeo);
  const puffs: SmokePuff[] = [];
  const puffCount = 5;
  for (let i = 0; i < puffCount; i += 1) {
    const material = new THREE.MeshBasicMaterial({
      color: '#475569',
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    disposables.materials.push(material);
    const mesh = new THREE.Mesh(puffGeo, material);
    smokeGroup.add(mesh);
    puffs.push({
      mesh,
      material,
      phaseOffset: i / puffCount,
      driftX: ((i % 2 === 0 ? 1 : -1) * 0.35 + (i - 2) * 0.08),
      driftZ: ((i % 3) - 1) * 0.25,
    });
  }

  let smokeClockSec = 0;
  const updateSmoke = (): void => {
    const cycleSec = 4.2;
    for (const puff of puffs) {
      const life = ((smokeClockSec / cycleSec) + puff.phaseOffset) % 1;
      puff.mesh.position.set(
        puff.driftX * life * 1.4,
        1.25 + life * 4.4,
        puff.driftZ * life * 1.4,
      );
      const scale = 0.65 + life * 1.65;
      puff.mesh.scale.setScalar(scale);
      const fadeIn = Math.min(1, life * 4);
      const fadeOut = 1 - life;
      puff.material.opacity = fadeIn * fadeOut * 0.34;
    }
  };

  let lastX = initialWreck.position.x;
  let lastZ = initialWreck.position.z;

  const applyPlacement = (x: number, fallbackY: number, z: number, terrain: TerrainView | null): void => {
    lastX = x;
    lastZ = z;
    if (terrain) {
      const surface = sampleRenderTerrainSurface(terrain, x, z);
      group.position.set(x, surface.y, z);
      TILT_QUAT.setFromUnitVectors(WORLD_UP, surface.normal);
      hullGroup.quaternion.copy(TILT_QUAT).multiply(permanentTiltQuat);
    } else {
      group.position.set(x, fallbackY, z);
      hullGroup.quaternion.copy(permanentTiltQuat);
    }
  };

  applyPlacement(
    initialWreck.position.x,
    initialWreck.position.y,
    initialWreck.position.z,
    initialTerrain,
  );
  updateSmoke();

  return {
    wreckId: initialWreck.id,
    group,
    hullGroup,
    smokeGroup,

    update(wreck: DestroyedWreckView, terrain: TerrainView | null): void {
      applyPlacement(wreck.position.x, wreck.position.y, wreck.position.z, terrain);
    },

    settleOnTerrain(terrain: TerrainView): void {
      applyPlacement(lastX, group.position.y, lastZ, terrain);
    },

    tick(dtSec: number): void {
      smokeClockSec += Math.max(0, dtSec);
      updateSmoke();
    },

    dispose(): void {
      for (const geo of disposables.geometries) {
        geo.dispose();
      }
      for (const mat of disposables.materials) {
        mat.dispose();
      }
    },
  };
}
