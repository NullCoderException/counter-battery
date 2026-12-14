import * as THREE from 'three';
import type { AimSolution, FriendlyUnitView } from '../contracts/sim';

export interface HowitzerMeshHandle {
  readonly group: THREE.Group;
  update(unit: FriendlyUnitView, draftAim: AimSolution | null, isSelected: boolean): void;
  dispose(): void;
}

const DEG_TO_RAD = Math.PI / 180;

export function createHowitzerMesh(unitId: string): HowitzerMeshHandle {
  const group = new THREE.Group();
  group.name = `unit-${unitId}`;
  group.userData.unitId = unitId;

  const hullMat = new THREE.MeshStandardMaterial({
    color: '#4e6752',
    flatShading: true,
    roughness: 0.78,
    metalness: 0.15,
  });
  const trackMat = new THREE.MeshStandardMaterial({
    color: '#252b31',
    flatShading: true,
    roughness: 0.9,
    metalness: 0.1,
  });
  const barrelMat = new THREE.MeshStandardMaterial({
    color: '#38463c',
    flatShading: true,
    roughness: 0.65,
    metalness: 0.35,
  });

  // Tracked chassis hull
  const hullGeo = new THREE.BoxGeometry(3.2, 1.15, 4.8);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 0.95;
  hull.castShadow = true;
  hull.receiveShadow = true;
  group.add(hull);

  const trackGeo = new THREE.BoxGeometry(0.7, 0.75, 5.0);
  const leftTrack = new THREE.Mesh(trackGeo, trackMat);
  leftTrack.position.set(-1.55, 0.4, 0);
  leftTrack.castShadow = true;
  const rightTrack = new THREE.Mesh(trackGeo, trackMat);
  rightTrack.position.set(1.55, 0.4, 0);
  rightTrack.castShadow = true;
  group.add(leftTrack, rightTrack);

  // Rotating turret oriented along -Z at yaw = 0 (compass North)
  const turretPivot = new THREE.Group();
  turretPivot.position.set(0, 1.55, 0);

  const turretGeo = new THREE.BoxGeometry(2.4, 1.1, 2.9);
  const turret = new THREE.Mesh(turretGeo, hullMat);
  turret.position.set(0, 0.55, 0.25);
  turret.castShadow = true;
  turretPivot.add(turret);

  // Elevating 155mm barrel pivot (+X pitch lifts -Z barrel upward)
  const barrelPivot = new THREE.Group();
  barrelPivot.position.set(0, 0.65, -0.8);

  const barrelGeo = new THREE.CylinderGeometry(0.18, 0.24, 5.2, 8);
  barrelGeo.rotateX(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, barrelMat);
  barrel.position.set(0, 0, -2.5);
  barrel.castShadow = true;
  barrelPivot.add(barrel);

  const muzzleGeo = new THREE.CylinderGeometry(0.28, 0.26, 0.55, 8);
  muzzleGeo.rotateX(Math.PI / 2);
  const muzzle = new THREE.Mesh(muzzleGeo, trackMat);
  muzzle.position.set(0, 0, -5.1);
  barrelPivot.add(muzzle);

  turretPivot.add(barrelPivot);
  group.add(turretPivot);

  // Friendly cyan base selection ring
  const ringGeo = new THREE.RingGeometry(2.7, 3.15, 32);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.75,
    side: THREE.DoubleSide,
  });
  const selectionRing = new THREE.Mesh(ringGeo, ringMat);
  selectionRing.position.y = 0.08;
  group.add(selectionRing);

  return {
    group,

    update(unit: FriendlyUnitView, draftAim: AimSolution | null, isSelected: boolean): void {
      group.position.set(unit.position.x, unit.position.y, unit.position.z);
      group.visible = !unit.destroyed;
      selectionRing.visible = isSelected;

      if (draftAim) {
        // Canonical compass azimuth: 0° = -Z, 90° = +X -> rotation.y = -azRad
        turretPivot.rotation.y = -draftAim.azimuthDeg * DEG_TO_RAD;
        // Positive X rotation pitches -Z barrel upward by elevationDeg
        barrelPivot.rotation.x = draftAim.elevationDeg * DEG_TO_RAD;
      }
    },

    dispose(): void {
      hullGeo.dispose();
      trackGeo.dispose();
      turretGeo.dispose();
      barrelGeo.dispose();
      muzzleGeo.dispose();
      ringGeo.dispose();
      hullMat.dispose();
      trackMat.dispose();
      barrelMat.dispose();
      ringMat.dispose();
    },
  };
}
