import * as THREE from 'three';
import {
  hasRadar,
  type AimSolution,
  type FriendlyUnitView,
  type TerrainView,
  type UnitClass,
  type Vec3,
} from '../contracts/sim';

export interface TerrainSurfaceSample {
  readonly y: number;
  readonly normal: THREE.Vector3;
}

export interface UnitMeshHandle {
  readonly unitId: string;
  readonly unitClass: UnitClass;
  readonly group: THREE.Group;
  readonly chassisGroup: THREE.Group;
  readonly turretPivot: THREE.Group;
  readonly weaponPivot: THREE.Group;
  readonly reloadCueSprite: THREE.Sprite | null;
  update(
    unit: FriendlyUnitView,
    draftAim: AimSolution | null,
    isSelected: boolean,
    terrain?: TerrainView | null,
  ): void;
  /**
   * Cosmetic turret slew (issue #84). With a positive duration, turret yaw and weapon elevation
   * ease to the drafted aim and arrive within that time of the last aim change; `0` (the default)
   * snaps immediately. The preview arc and the fired shot never read these rotations.
   */
  setTurretSlewSec(seconds: number): void;
  /** Stops the radar dish and holds its Overclock glow steady, for reduced motion. On by default. */
  setDishMotion(enabled: boolean): void;
  /** Advances the turret slew, any barrel recoil and the radar dish. No-op when all are at rest. */
  tick(dtSec: number): void;
  settleOnTerrain(terrain: TerrainView): void;
  setWorldPose(position: Vec3, terrain: TerrainView | null, headingRad?: number): void;
  /**
   * World-space muzzle position and unit fire direction of the weapon as currently posed
   * (written into the caller's vectors; no allocation). Ignores any recoil in progress.
   */
  getMuzzlePose(outPosition: THREE.Vector3, outDirection: THREE.Vector3): void;
  /**
   * Starts the cosmetic Howitzer barrel recoil (#83). It slides the barrel back along its own
   * axis and returns it to exactly zero offset; the aim rotations are never touched. No-op for
   * Units without a barrel.
   */
  triggerRecoil(): void;
  /** Current recoil slide in metres (0 at rest). */
  recoilOffsetMeters(): number;
  dispose(): void;
}

/** Peak rearward barrel travel and total duration of the cosmetic Howitzer recoil. */
export const HOWITZER_RECOIL_TRAVEL_METERS = 0.55;
export const HOWITZER_RECOIL_DURATION_SEC = 0.5;
/** Fraction of the recoil spent snapping back before the slower return to battery. */
const RECOIL_KICK_FRACTION = 0.14;

/** Recoil slide in metres at `elapsedSec` since the shot; exactly 0 outside the recoil window. */
export function sampleHowitzerRecoilOffset(elapsedSec: number): number {
  if (!(elapsedSec > 0) || elapsedSec >= HOWITZER_RECOIL_DURATION_SEC) return 0;
  const k = elapsedSec / HOWITZER_RECOIL_DURATION_SEC;
  if (k < RECOIL_KICK_FRACTION) {
    return HOWITZER_RECOIL_TRAVEL_METERS * (k / RECOIL_KICK_FRACTION);
  }
  const u = (k - RECOIL_KICK_FRACTION) / (1 - RECOIL_KICK_FRACTION);
  const eased = 1 - u * u * (3 - 2 * u);
  return HOWITZER_RECOIL_TRAVEL_METERS * eased;
}

/** Turn rate of the radar dish, listening and in a High-Gain Overclock (issue #112). */
export const DISH_SPIN_RAD_PER_SEC = 0.7;
export const DISH_OVERCLOCK_SPIN_RAD_PER_SEC = 3.2;
/** Seconds per pulse of the Overclock glow. */
const OVERCLOCK_PULSE_SEC = 1.1;

/** The Radar Truck's moving parts. */
interface RadarParts {
  readonly dishMat: THREE.MeshStandardMaterial;
  /** Ground ring that pulses during an Overclock. */
  readonly pulseRing: THREE.Mesh;
  readonly pulseMat: THREE.MeshBasicMaterial;
}

interface WeaponParts {
  readonly mountOffset: THREE.Vector3;
  /** Muzzle point in `weaponPivot` local space (the weapon fires along local -Z). */
  readonly muzzleLocal: THREE.Vector3;
  /** Group that slides along the barrel axis for recoil, or null when the weapon has none. */
  readonly recoilGroup: THREE.Group | null;
  readonly radar?: RadarParts;
}

/** Backwards-compatible alias for walking skeleton imports. */
export type HowitzerMeshHandle = UnitMeshHandle;

/** Magenta of everything electromagnetic: the Overclock glow and the EM Origin Zone it causes (issue #112). */
export const EM_SIGNATURE_COLOR = '#f056e8';
const DISH_TILT_RAD = 0.5;

const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

/** Upper bound for the cosmetic turret slew (issue #84); shorten it if aiming ever feels laggy. */
export const TURRET_SLEW_SEC = 0.15;

/** Signed shortest rotation from `from` to `to`, in (-PI, PI]. */
function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % TWO_PI;
  if (delta > Math.PI) delta -= TWO_PI;
  if (delta <= -Math.PI) delta += TWO_PI;
  return delta;
}
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const SCRATCH_OFFSET = new THREE.Vector3();

/**
 * Pure barycentric height sampler matching Three.js `PlaneGeometry` rotated `-Math.PI / 2`
 * (`u + v <= 1` split), zero imports from `src/sim/` (ADR-0003).
 */
export function sampleRenderTerrainHeight(terrain: TerrainView, x: number, z: number): number {
  const half = terrain.worldSizeMeters / 2;
  const clampedX = Math.max(-half, Math.min(half, x));
  const clampedZ = Math.max(-half, Math.min(half, z));
  const gx = (clampedX + half) / terrain.cellSizeMeters;
  const gz = (clampedZ + half) / terrain.cellSizeMeters;

  const ix = Math.min(terrain.gridCells - 1, Math.max(0, Math.floor(gx)));
  const iz = Math.min(terrain.gridCells - 1, Math.max(0, Math.floor(gz)));
  const u = gx - ix;
  const v = gz - iz;

  const cols = terrain.gridVertices;
  const row0 = iz * cols;
  const row1 = (iz + 1) * cols;
  const ha = terrain.heights[row0 + ix] ?? 0;
  const hd = terrain.heights[row0 + ix + 1] ?? 0;
  const hb = terrain.heights[row1 + ix] ?? 0;
  const hc = terrain.heights[row1 + ix + 1] ?? 0;

  if (u + v <= 1) {
    return ha + u * (hd - ha) + v * (hb - ha);
  }
  return hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
}

export function sampleRenderTerrainSurface(
  terrain: TerrainView,
  x: number,
  z: number,
): TerrainSurfaceSample {
  const y = sampleRenderTerrainHeight(terrain, x, z);
  const span = 1.5;
  const hx0 = sampleRenderTerrainHeight(terrain, x - span, z);
  const hx1 = sampleRenderTerrainHeight(terrain, x + span, z);
  const hz0 = sampleRenderTerrainHeight(terrain, x, z - span);
  const hz1 = sampleRenderTerrainHeight(terrain, x, z + span);
  const dhdx = (hx1 - hx0) / (2 * span);
  const dhdz = (hz1 - hz0) / (2 * span);
  const normal = new THREE.Vector3(-dhdx, 1, -dhdz).normalize();
  return { y, normal };
}

function tagUnitId(root: THREE.Object3D, unitId: string): void {
  root.traverse((obj) => {
    obj.userData.unitId = unitId;
  });
}

function createHowitzerParts(
  chassisGroup: THREE.Group,
  turretPivot: THREE.Group,
  weaponPivot: THREE.Group,
  disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] },
): WeaponParts {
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

  // Heavy tracked chassis hull
  const hullGeo = new THREE.BoxGeometry(3.2, 1.15, 4.8);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 0.95;
  hull.castShadow = true;
  hull.receiveShadow = true;
  chassisGroup.add(hull);

  const glacisGeo = new THREE.BoxGeometry(2.6, 0.45, 1.1);
  const glacis = new THREE.Mesh(glacisGeo, hullMat);
  glacis.position.set(0, 1.35, -1.7);
  glacis.rotation.x = 0.3;
  glacis.castShadow = true;
  chassisGroup.add(glacis);

  const trackGeo = new THREE.BoxGeometry(0.7, 0.75, 5.0);
  const leftTrack = new THREE.Mesh(trackGeo, trackMat);
  leftTrack.position.set(-1.55, 0.4, 0);
  leftTrack.castShadow = true;
  const rightTrack = new THREE.Mesh(trackGeo, trackMat);
  rightTrack.position.set(1.55, 0.4, 0);
  rightTrack.castShadow = true;
  chassisGroup.add(leftTrack, rightTrack);

  // Armored turret & elevating 155mm barrel (+X pitch lifts -Z barrel upward)
  const turretGeo = new THREE.BoxGeometry(2.4, 1.1, 2.9);
  const turret = new THREE.Mesh(turretGeo, hullMat);
  turret.position.set(0, 0.55, 0.25);
  turret.castShadow = true;
  turretPivot.add(turret);

  weaponPivot.position.set(0, 0.65, -0.8);

  const barrelGeo = new THREE.CylinderGeometry(0.18, 0.24, 5.2, 8);
  barrelGeo.rotateX(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, barrelMat);
  barrel.position.set(0, 0, -2.5);
  barrel.castShadow = true;

  // Barrel and muzzle brake slide together in their own group so recoil never touches the aim.
  const recoilGroup = new THREE.Group();
  recoilGroup.name = 'howitzer-recoil-group';
  recoilGroup.add(barrel);

  const muzzleGeo = new THREE.CylinderGeometry(0.28, 0.26, 0.55, 8);
  muzzleGeo.rotateX(Math.PI / 2);
  const muzzle = new THREE.Mesh(muzzleGeo, trackMat);
  muzzle.position.set(0, 0, -5.1);
  recoilGroup.add(muzzle);
  weaponPivot.add(recoilGroup);

  turretPivot.add(weaponPivot);

  disposables.geometries.push(hullGeo, glacisGeo, trackGeo, turretGeo, barrelGeo, muzzleGeo);
  disposables.materials.push(hullMat, trackMat, barrelMat);

  return {
    mountOffset: new THREE.Vector3(0, 1.55, 0),
    muzzleLocal: new THREE.Vector3(0, 0, -5.4),
    recoilGroup,
  };
}

function createMlrsParts(
  chassisGroup: THREE.Group,
  turretPivot: THREE.Group,
  weaponPivot: THREE.Group,
  disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] },
): WeaponParts {
  const hullMat = new THREE.MeshStandardMaterial({
    color: '#4f6d63',
    flatShading: true,
    roughness: 0.74,
    metalness: 0.18,
  });
  const podMat = new THREE.MeshStandardMaterial({
    color: '#5d7a6e',
    flatShading: true,
    roughness: 0.68,
    metalness: 0.24,
  });
  const wheelMat = new THREE.MeshStandardMaterial({
    color: '#20262c',
    flatShading: true,
    roughness: 0.92,
    metalness: 0.08,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: '#1b2b38',
    flatShading: true,
    roughness: 0.3,
    metalness: 0.55,
  });
  const tubeMat = new THREE.MeshStandardMaterial({
    color: '#161b20',
    flatShading: true,
    roughness: 0.85,
    metalness: 0.25,
  });

  // Wheeled mobile truck flatbed chassis
  const deckGeo = new THREE.BoxGeometry(2.7, 0.65, 5.4);
  const deck = new THREE.Mesh(deckGeo, hullMat);
  deck.position.set(0, 0.92, 0);
  deck.castShadow = true;
  deck.receiveShadow = true;
  chassisGroup.add(deck);

  // Armored forward cab
  const cabGeo = new THREE.BoxGeometry(2.55, 1.35, 1.9);
  const cab = new THREE.Mesh(cabGeo, hullMat);
  cab.position.set(0, 1.65, -1.75);
  cab.castShadow = true;
  chassisGroup.add(cab);

  const visorGeo = new THREE.BoxGeometry(2.2, 0.45, 0.18);
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 1.85, -2.72);
  chassisGroup.add(visor);

  // 6 heavy tactical wheels (3 axles)
  const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.48, 8);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheelZs = [-1.85, 0.35, 1.95];
  for (const wz of wheelZs) {
    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat);
      wheel.position.set(side * 1.42, 0.55, wz);
      wheel.castShadow = true;
      chassisGroup.add(wheel);
    }
  }

  // Rear rotating pedestal & 6-tube armored rocket pod (oriented along -Z at yaw=0)
  const pedestalGeo = new THREE.CylinderGeometry(0.75, 0.95, 0.55, 8);
  const pedestal = new THREE.Mesh(pedestalGeo, wheelMat);
  pedestal.position.set(0, 0.28, 0);
  turretPivot.add(pedestal);

  weaponPivot.position.set(0, 0.85, 0);

  const podGeo = new THREE.BoxGeometry(2.05, 1.2, 3.1);
  const pod = new THREE.Mesh(podGeo, podMat);
  pod.position.set(0, 0.2, -0.3);
  pod.castShadow = true;
  weaponPivot.add(pod);

  // 2x3 rocket launch tubes visible on front of pod
  const tubeGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.35, 8);
  tubeGeo.rotateX(Math.PI / 2);
  const tubeXs = [-0.58, 0, 0.58];
  const tubeYs = [0.46, -0.06];
  for (const tx of tubeXs) {
    for (const ty of tubeYs) {
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      tube.position.set(tx, ty, -1.86);
      weaponPivot.add(tube);
    }
  }

  turretPivot.add(weaponPivot);

  disposables.geometries.push(deckGeo, cabGeo, visorGeo, wheelGeo, pedestalGeo, podGeo, tubeGeo);
  disposables.materials.push(hullMat, podMat, wheelMat, visorMat, tubeMat);

  return {
    mountOffset: new THREE.Vector3(0, 1.25, 0.85),
    muzzleLocal: new THREE.Vector3(0, 0.2, -2.05),
    recoilGroup: null,
  };
}

/**
 * Radar Truck (issue #112): a flatbed with a cab, an equipment shelter and a mast that carries a
 * big tilted dish. `turretPivot` is the mast, so the dish turns with it, and `weaponPivot` holds
 * the dish at its fixed tilt.
 */
function createRadarParts(
  chassisGroup: THREE.Group,
  turretPivot: THREE.Group,
  weaponPivot: THREE.Group,
  disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] },
): WeaponParts {
  const standard = (
    color: string,
    roughness: number,
    metalness: number,
  ): THREE.MeshStandardMaterial => {
    const mat = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness, metalness });
    disposables.materials.push(mat);
    return mat;
  };
  const hullMat = standard('#5b6b55', 0.76, 0.16);
  const shelterMat = standard('#7a8468', 0.8, 0.1);
  const wheelMat = standard('#20262c', 0.92, 0.08);
  const visorMat = standard('#1b2b38', 0.3, 0.55);
  const dishMat = standard('#d5dccb', 0.55, 0.25);
  dishMat.side = THREE.DoubleSide;
  dishMat.emissive.set(EM_SIGNATURE_COLOR);
  dishMat.emissiveIntensity = 0;

  const addMesh = (
    parent: THREE.Group,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };

  const deckGeo = new THREE.BoxGeometry(2.6, 0.55, 5.6);
  addMesh(chassisGroup, deckGeo, hullMat, 0, 0.92, 0).receiveShadow = true;
  const cabGeo = new THREE.BoxGeometry(2.4, 1.3, 1.5);
  addMesh(chassisGroup, cabGeo, hullMat, 0, 1.75, -2.0);
  const visorGeo = new THREE.BoxGeometry(2.05, 0.45, 0.16);
  addMesh(chassisGroup, visorGeo, visorMat, 0, 1.95, -2.78);
  const shelterGeo = new THREE.BoxGeometry(2.35, 1.15, 1.7);
  addMesh(chassisGroup, shelterGeo, shelterMat, 0, 1.75, -0.2);

  const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.46, 8);
  wheelGeo.rotateZ(Math.PI / 2);
  for (const wz of [-1.95, 0.7, 2.0]) {
    for (const side of [-1, 1]) addMesh(chassisGroup, wheelGeo, wheelMat, side * 1.38, 0.55, wz);
  }

  // Outriggers mark it as a sensor at a glance: no gun truck has them.
  const outriggerGeo = new THREE.BoxGeometry(4.6, 0.18, 0.3);
  addMesh(chassisGroup, outriggerGeo, wheelMat, 0, 0.72, 1.35);

  const mastGeo = new THREE.CylinderGeometry(0.22, 0.42, 1.9, 8);
  addMesh(turretPivot, mastGeo, wheelMat, 0, 0.95, 0);

  // A shallow bowl facing -Z, tilted up. The feed horn sits at its focus.
  weaponPivot.position.set(0, 2.35, 0);
  weaponPivot.rotation.x = DISH_TILT_RAD;
  const dishGeo = new THREE.SphereGeometry(2.6, 12, 4, 0, Math.PI * 2, 0, Math.PI / 4.2);
  dishGeo.translate(0, -2.6, 0);
  dishGeo.rotateX(Math.PI / 2);
  addMesh(weaponPivot, dishGeo, dishMat, 0, 0, 0.35);
  const feedGeo = new THREE.CylinderGeometry(0.07, 0.07, 1.5, 6);
  feedGeo.rotateX(Math.PI / 2);
  addMesh(weaponPivot, feedGeo, wheelMat, 0, 0, -0.4);
  const hornGeo = new THREE.BoxGeometry(0.34, 0.34, 0.3);
  addMesh(weaponPivot, hornGeo, dishMat, 0, 0, -1.2);
  turretPivot.add(weaponPivot);

  // Built with the truck and only ever shown or hidden, so an Overclock allocates nothing.
  const pulseGeo = new THREE.RingGeometry(0.93, 1, 48);
  pulseGeo.rotateX(-Math.PI / 2);
  const pulseMat = new THREE.MeshBasicMaterial({
    color: EM_SIGNATURE_COLOR,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const pulseRing = new THREE.Mesh(pulseGeo, pulseMat);
  pulseRing.name = 'radar-overclock-pulse';
  pulseRing.position.y = 0.3;
  pulseRing.visible = false;
  chassisGroup.add(pulseRing);

  disposables.geometries.push(
    deckGeo,
    cabGeo,
    visorGeo,
    shelterGeo,
    wheelGeo,
    outriggerGeo,
    mastGeo,
    dishGeo,
    feedGeo,
    hornGeo,
    pulseGeo,
  );
  disposables.materials.push(pulseMat);

  return {
    mountOffset: new THREE.Vector3(0, 1.2, 1.55),
    muzzleLocal: new THREE.Vector3(0, 0, -1.4),
    recoilGroup: null,
    radar: { dishMat, pulseRing, pulseMat },
  };
}

function createReloadCueSprite(): {
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture | null;
  material: THREE.SpriteMaterial;
} {
  let texture: THREE.CanvasTexture | null = null;
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 56;
    const ctx = canvas.getContext?.('2d') ?? null;
    if (ctx) {
      ctx.fillStyle = 'rgba(15, 23, 36, 0.88)';
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.88)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect?.(4, 4, 120, 48, 12);
      if (!ctx.roundRect) {
        ctx.rect(4, 4, 120, 48);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('RLD', 64, 30);

      texture = new THREE.CanvasTexture(canvas);
      texture.needsUpdate = true;
    }
  }

  const material = new THREE.SpriteMaterial({
    map: texture,
    color: texture ? '#ffffff' : '#fbbf24',
    transparent: true,
    opacity: 0.92,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.name = 'reload-cue-sprite';
  sprite.userData.label = 'RLD';
  sprite.position.set(0, 4.1, 0);
  sprite.scale.set(3.2, 1.4, 1);
  sprite.renderOrder = 15;
  sprite.visible = false;
  return { sprite, texture, material };
}

export function createUnitMesh(unitId: string, unitClass: UnitClass): UnitMeshHandle {
  const group = new THREE.Group();
  group.name = `unit-${unitId}`;
  group.userData.unitId = unitId;

  // Chassis group conforms to local terrain slope normal
  const chassisGroup = new THREE.Group();
  chassisGroup.name = `chassis-${unitId}`;
  group.add(chassisGroup);

  // Turret mount stays sibling of chassisGroup under world-aligned `group` so azimuth & firing
  // elevation (15°–80°) remain strictly world-horizontal regardless of local ground slope!
  const turretPivot = new THREE.Group();
  turretPivot.name = `turret-${unitId}`;
  const weaponPivot = new THREE.Group();
  weaponPivot.name = `weapon-${unitId}`;
  group.add(turretPivot);

  const disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
    geometries: [],
    materials: [],
  };

  const createParts = hasRadar(unitClass)
    ? createRadarParts
    : unitClass === 'mlrs'
      ? createMlrsParts
      : createHowitzerParts;
  const { mountOffset, muzzleLocal, recoilGroup, radar } = createParts(
    chassisGroup,
    turretPivot,
    weaponPivot,
    disposables,
  );

  // Friendly cyan base selection ring (conforms to terrain slope with chassisGroup)
  const ringGeo = new THREE.RingGeometry(2.7, 3.18, 32);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
  });
  const selectionRing = new THREE.Mesh(ringGeo, ringMat);
  selectionRing.position.y = 0.08;
  chassisGroup.add(selectionRing);

  disposables.geometries.push(ringGeo);
  disposables.materials.push(ringMat);

  let reloadCueSprite: THREE.Sprite | null = null;
  let reloadCueTexture: THREE.CanvasTexture | null = null;
  if (unitClass === 'mlrs') {
    const cue = createReloadCueSprite();
    reloadCueSprite = cue.sprite;
    reloadCueTexture = cue.texture;
    disposables.materials.push(cue.material);
    group.add(reloadCueSprite);
  }

  tagUnitId(group, unitId);

  let lastX = 0;
  let lastZ = 0;
  let chassisHeadingRad = 0;
  let turretSlewSec = 0;
  let slewRemainingSec = 0;
  let targetYawRad = 0;
  let targetPitchRad = 0;
  let hasAimedOnce = false;
  let dishMotion = true;
  let overclocked = false;
  let pulseClockSec = 0;

  const tickRecoil = (dtSec: number): void => {
    if (!recoilGroup || recoilElapsedSec < 0) return;
    recoilElapsedSec += Math.max(0, dtSec);
    if (recoilElapsedSec >= HOWITZER_RECOIL_DURATION_SEC) {
      recoilElapsedSec = -1;
      recoilGroup.position.z = 0;
      return;
    }
    // The barrel points along local -Z, so recoil slides it toward +Z.
    recoilGroup.position.z = sampleHowitzerRecoilOffset(recoilElapsedSec);
  };

  /** The dish always turns; an Overclock spins it up and adds a glow that pulses out from the truck. */
  const tickRadar = (dtSec: number): void => {
    if (!radar) return;
    const dt = Math.max(0, dtSec);
    if (dishMotion) {
      const rate = overclocked ? DISH_OVERCLOCK_SPIN_RAD_PER_SEC : DISH_SPIN_RAD_PER_SEC;
      turretPivot.rotation.y = (turretPivot.rotation.y - rate * dt) % TWO_PI;
      pulseClockSec = (pulseClockSec + dt) % OVERCLOCK_PULSE_SEC;
    }
    radar.pulseRing.visible = overclocked;
    if (!overclocked) {
      radar.dishMat.emissiveIntensity = 0;
      return;
    }
    const k = dishMotion ? pulseClockSec / OVERCLOCK_PULSE_SEC : 0.4;
    radar.dishMat.emissiveIntensity = 0.55 + 0.45 * Math.cos(k * TWO_PI);
    const radius = 2.6 + 4.4 * k;
    radar.pulseRing.scale.set(radius, 1, radius);
    radar.pulseMat.opacity = 0.85 * (1 - k);
  };

  const snapTurret = (): void => {
    slewRemainingSec = 0;
    turretPivot.rotation.y = targetYawRad;
    weaponPivot.rotation.x = targetPitchRad;
  };

  const aimTurretAt = (yawRad: number, pitchRad: number): void => {
    const changed = yawRad !== targetYawRad || pitchRad !== targetPitchRad;
    targetYawRad = yawRad;
    targetPitchRad = pitchRad;
    // The first pose after creation has nothing to slew from, so it always snaps.
    if (turretSlewSec <= 0 || !hasAimedOnce) {
      hasAimedOnce = true;
      snapTurret();
    } else if (changed) {
      slewRemainingSec = turretSlewSec;
    }
  };

  const headingQuat = new THREE.Quaternion();
  const slopeQuat = new THREE.Quaternion();
  /** Seconds since the last shot, or -1 when the barrel is at rest. */
  let recoilElapsedSec = -1;

  const applySlopeAndSettle = (x: number, fallbackY: number, z: number, terrain?: TerrainView | null): void => {
    lastX = x;
    lastZ = z;
    headingQuat.setFromAxisAngle(WORLD_UP, -chassisHeadingRad);
    if (terrain) {
      const surface = sampleRenderTerrainSurface(terrain, x, z);
      group.position.set(x, surface.y, z);
      slopeQuat.setFromUnitVectors(WORLD_UP, surface.normal);
      chassisGroup.quaternion.copy(slopeQuat).multiply(headingQuat);
    } else {
      group.position.set(x, fallbackY, z);
      chassisGroup.quaternion.copy(headingQuat);
    }

    // Keep turret pivot physically anchored to the tilted chassis deck while world-aligned
    SCRATCH_OFFSET.copy(mountOffset).applyQuaternion(chassisGroup.quaternion);
    turretPivot.position.copy(SCRATCH_OFFSET);
  };

  return {
    unitId,
    unitClass,
    group,
    chassisGroup,
    turretPivot,
    weaponPivot,
    reloadCueSprite,

    update(
      unit: FriendlyUnitView,
      draftAim: AimSolution | null,
      isSelected: boolean,
      terrain: TerrainView | null = null,
    ): void {
      applySlopeAndSettle(unit.position.x, unit.position.y, unit.position.z, terrain);
      group.visible = !unit.destroyed;

      selectionRing.visible = isSelected;

      const isRackEmpty = !unit.destroyed && unit.needsReload;
      if (reloadCueSprite) {
        reloadCueSprite.visible = isRackEmpty;
      }

      if (radar) {
        // The dish follows its own rotation, never the drafted aim.
        overclocked = unit.overclocked && !unit.destroyed;
        tickRadar(0);
      } else if (isRackEmpty && unitClass === 'mlrs') {
        // Stow MLRS rocket pod flat along flatbed while its rack is empty
        aimTurretAt(0, 0);
      } else if (draftAim) {
        // Canonical compass azimuth: 0° = -Z, 90° = +X -> rotation.y = -azRad
        // Positive X rotation pitches -Z weapon axis upward by world-horizontal elevationDeg
        aimTurretAt(-draftAim.azimuthDeg * DEG_TO_RAD, draftAim.elevationDeg * DEG_TO_RAD);
      }
    },

    setTurretSlewSec(seconds: number): void {
      turretSlewSec = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
      if (turretSlewSec <= 0 && slewRemainingSec > 0) {
        snapTurret();
      } else {
        slewRemainingSec = Math.min(slewRemainingSec, turretSlewSec);
      }
    },

    setDishMotion(enabled: boolean): void {
      dishMotion = enabled;
      tickRadar(0);
    },

    tick(dtSec: number): void {
      tickRecoil(dtSec);
      tickRadar(dtSec);
      if (slewRemainingSec <= 0) return;
      const dt = Math.max(0, dtSec);
      if (dt >= slewRemainingSec) {
        snapTurret();
        return;
      }
      // Ease-out: cover most of the remaining error early so the turret feels responsive.
      const linear = dt / slewRemainingSec;
      const fraction = 1 - (1 - linear) * (1 - linear);
      slewRemainingSec -= dt;
      turretPivot.rotation.y += shortestAngleDelta(turretPivot.rotation.y, targetYawRad) * fraction;
      weaponPivot.rotation.x += (targetPitchRad - weaponPivot.rotation.x) * fraction;
    },

    settleOnTerrain(terrain: TerrainView): void {
      if (!group.visible) return;
      applySlopeAndSettle(lastX, group.position.y, lastZ, terrain);
    },

    setWorldPose(position: Vec3, terrain: TerrainView | null, headingRad?: number): void {
      if (!group.visible) return;
      if (headingRad !== undefined && Number.isFinite(headingRad)) {
        chassisHeadingRad = headingRad;
      }
      applySlopeAndSettle(position.x, position.y, position.z, terrain);
    },

    getMuzzlePose(outPosition: THREE.Vector3, outDirection: THREE.Vector3): void {
      weaponPivot.updateWorldMatrix(true, false);
      outPosition.copy(muzzleLocal).applyMatrix4(weaponPivot.matrixWorld);
      outDirection.set(0, 0, -1).transformDirection(weaponPivot.matrixWorld);
    },

    triggerRecoil(): void {
      if (!recoilGroup) return;
      recoilElapsedSec = 0;
    },

    recoilOffsetMeters(): number {
      return recoilGroup ? recoilGroup.position.z : 0;
    },

    dispose(): void {
      reloadCueTexture?.dispose();
      for (const geo of disposables.geometries) {
        geo.dispose();
      }
      for (const mat of disposables.materials) {
        mat.dispose();
      }
    },
  };
}

export function createHowitzerMesh(unitId: string): UnitMeshHandle {
  return createUnitMesh(unitId, 'howitzer');
}
