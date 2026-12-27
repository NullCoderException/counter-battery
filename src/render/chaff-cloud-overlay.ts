import * as THREE from 'three';
import {
  BATTLEFIELD_CONFIG,
  type ChaffCloudView,
  type FactionSide,
  type TerrainView,
} from '../contracts/sim';
import { sampleRenderTerrainHeight } from './unit-mesh';

/**
 * Chaff Clouds (issue #107): a light, wispy metallic-foil canopy and tumbling foil strips over
 * each cloud, a draped terrain perimeter ring, and a compact floating turn-duration badge
 * (`CHAFF · 2t` / `CHAFF · 1t`). Both sides' clouds are public, so the renderer draws every
 * cloud of the `FactionView`.
 *
 * All GPU buffers are allocated once: one `InstancedMesh` for every veil/foil instance of every
 * cloud, one line geometry for every ring, and a fixed pool of `MAX_CHAFF_CLOUDS` badge sprites.
 * Clouds coming or going only rewrite those preallocated buffers in place.
 */
export interface ChaffCloudOverlayHandle {
  readonly group: THREE.Group;
  readonly badgeSprites: readonly THREE.Sprite[];
  /** Shows exactly these clouds, at full size unless one is still opening from `addLive`. */
  sync(
    clouds: readonly ChaffCloudView[],
    terrain: TerrainView,
    turnNumber: number,
    viewerSide: FactionSide,
  ): void;
  /** Opens a cloud during playback, when its round bursts. */
  addLive(cloud: ChaffCloudView, terrain: TerrainView): void;
  /** Reduced motion: clouds hang still and open at once. */
  setMotion(enabled: boolean): void;
  tick(dtSec: number): void;
  dispose(): void;
}

/** Both sides' whole stock in the air at once fits with room to spare. */
export const MAX_CHAFF_CLOUDS = 12;
const PUFFS_PER_CLOUD = 22;
const GLITTER_PER_CLOUD = 48;
const INSTANCES_PER_CLOUD = PUFFS_PER_CLOUD + GLITTER_PER_CLOUD;
const RING_SEGMENTS = 96;
const RING_LIFT_METERS = 0.4;
const BADGE_LIFT_METERS = 22.5;
const OPEN_SEC = 1.4;
/** In its last turn a cloud has thinned out, and its ring is dashed. */
const LAST_TURN_PUFF_SCALE = 0.62;
const DRIFT_RAD_PER_SEC = 0.018;
const FOIL_TUMBLE_RAD_PER_SEC = 0.85;
const GOLDEN_ANGLE_RAD = Math.PI * (3 - Math.sqrt(5));

const FRIENDLY_COLOR = new THREE.Color('#a5f3fc');
const ENEMY_COLOR = new THREE.Color('#fda4af');
const FRIENDLY_PUFF_COLOR = new THREE.Color('#dff6ff');
const ENEMY_PUFF_COLOR = new THREE.Color('#fce7f0');
const FRIENDLY_GLITTER_COLOR = new THREE.Color('#ffffff');
const ENEMY_GLITTER_COLOR = new THREE.Color('#fff1f2');

interface LiveCloud {
  readonly cloud: ChaffCloudView;
  readonly thinning: boolean;
  readonly remainingTurns: number;
  openSec: number;
}

interface BadgeSlot {
  readonly sprite: THREE.Sprite;
  readonly material: THREE.SpriteMaterial;
  readonly canvas: HTMLCanvasElement | null;
  readonly texture: THREE.CanvasTexture | null;
  lastKey: string | null;
}

interface InstanceSpec {
  readonly isPuff: boolean;
  readonly r: number;
  readonly angle: number;
  readonly lift: number;
  readonly size: number;
  readonly aspect: number;
  readonly yaw: number;
  readonly phase: number;
}

/** Remaining active turns for `cloud` at `turnNumber` (1 on its final thinning turn). */
export function computeChaffCloudRemainingTurns(cloud: ChaffCloudView, turnNumber: number): number {
  return Math.max(1, cloud.lastTurn - turnNumber + 1);
}

/** Compact floating pill label for a Chaff Cloud (e.g. `CHAFF · 2t` / `CHAFF · 1t`). */
export function formatChaffCloudBadgeLabel(remainingTurns: number): string {
  return `CHAFF · ${Math.max(1, remainingTurns)}t`;
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')
  );
}

function drawChaffBadgeCanvas(
  canvas: HTMLCanvasElement,
  label: string,
  isFriendly: boolean,
  thinning: boolean,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const pad = 6;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;
  const r = 14;

  ctx.beginPath();
  ctx.moveTo(pad + r, pad);
  ctx.lineTo(pad + w - r, pad);
  ctx.quadraticCurveTo(pad + w, pad, pad + w, pad + r);
  ctx.lineTo(pad + w, pad + h - r);
  ctx.quadraticCurveTo(pad + w, pad + h, pad + w - r, pad + h);
  ctx.lineTo(pad + r, pad + h);
  ctx.quadraticCurveTo(pad, pad + h, pad, pad + h - r);
  ctx.lineTo(pad, pad + r);
  ctx.quadraticCurveTo(pad, pad, pad + r, pad);
  ctx.closePath();

  ctx.fillStyle = 'rgba(14, 19, 27, 0.88)';
  ctx.fill();
  ctx.lineWidth = 3;
  if (thinning) ctx.setLineDash([8, 6]);
  else ctx.setLineDash([]);
  ctx.strokeStyle = isFriendly ? 'rgba(165, 243, 252, 0.92)' : 'rgba(253, 164, 175, 0.92)';
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = '800 26px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = isFriendly ? '#cffafe' : '#ffe4e6';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);
}

function createBadgeSlot(index: number): BadgeSlot {
  let canvas: HTMLCanvasElement | null = null;
  let texture: THREE.CanvasTexture | null = null;
  if (typeof document !== 'undefined' && !isJsdomEnvironment()) {
    canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
  }

  const material = new THREE.SpriteMaterial({
    map: texture,
    color: texture ? '#ffffff' : FRIENDLY_COLOR,
    transparent: true,
    opacity: 0.94,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const sprite = new THREE.Sprite(material);
  sprite.name = `chaff-cloud-badge-${index}`;
  sprite.visible = false;
  sprite.scale.set(13.5, 3.4, 1);
  sprite.renderOrder = 18;

  return { sprite, material, canvas, texture, lastKey: null };
}

/** Same layout for every cloud, so no randomness and nothing to store: a sunflower disc. */
function puffLayout(index: number): InstanceSpec {
  const isPuff = index < PUFFS_PER_CLOUD;
  const i = isPuff ? index : index - PUFFS_PER_CLOUD;
  const n = isPuff ? PUFFS_PER_CLOUD : GLITTER_PER_CLOUD;
  const wobble = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
  const wobble2 = Math.abs(Math.sin((i + 17) * 78.233) * 19341.137) % 1;
  return {
    isPuff,
    r: Math.sqrt((i + 0.5) / n) * (isPuff ? 0.84 : 0.96),
    angle: i * GOLDEN_ANGLE_RAD + (isPuff ? 0 : 1.1),
    // High enough to look under: the guns below stay in plain view.
    lift: isPuff ? 14.5 + wobble * 5.5 : 8 + wobble * 13,
    size: isPuff ? 9.5 + wobble * 5.5 : 0.42 + wobble * 0.34,
    // Elliptical stretch breaks up any "clustered spheres" look from the high Valley camera.
    aspect: isPuff ? 1.18 + wobble2 * 0.42 : 1.85,
    yaw: wobble2 * Math.PI * 2,
    phase: wobble * Math.PI * 2,
  };
}
const LAYOUT = Array.from({ length: INSTANCES_PER_CLOUD }, (_, i) => puffLayout(i));

export function createChaffCloudOverlay(): ChaffCloudOverlayHandle {
  const group = new THREE.Group();
  group.name = 'chaff-cloud-overlay';

  const puffGeometry = new THREE.IcosahedronGeometry(1, 2);
  const puffMaterial = new THREE.MeshLambertMaterial({
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    emissive: new THREE.Color('#c8e6f5'),
    emissiveIntensity: 0.36,
  });
  // Soft wispy silhouette falloff + subtle metallic-foil sheen so the canopy reads light and
  // airy from the high Valley camera instead of clustered opaque grey spheres.
  puffMaterial.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `float chaffFacing = abs(dot(normalize(normal), normalize(vViewPosition)));
      float chaffWispy = chaffFacing * chaffFacing * chaffFacing;
      float chaffGlint = 0.88 + 0.24 * sin(vViewPosition.x * 1.7 + vViewPosition.z * 1.3);
      outgoingLight *= chaffGlint;
      diffuseColor.a *= chaffWispy;
      #include <opaque_fragment>`,
    );
  };
  const puffs = new THREE.InstancedMesh(
    puffGeometry,
    puffMaterial,
    MAX_CHAFF_CLOUDS * INSTANCES_PER_CLOUD,
  );
  puffs.name = 'chaff-cloud-puffs';
  puffs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Always "visible", also with no cloud up: the buffers then exist from the first frame and their
  // number never changes. The bounds of a moving instance set are not worth keeping.
  puffs.frustumCulled = false;
  puffs.renderOrder = 17;
  for (let i = 0; i < puffs.count; i += 1) {
    puffs.setColorAt(
      i,
      i % INSTANCES_PER_CLOUD < PUFFS_PER_CLOUD ? FRIENDLY_PUFF_COLOR : FRIENDLY_GLITTER_COLOR,
    );
  }
  puffs.count = 0;

  const ringVertices = MAX_CHAFF_CLOUDS * RING_SEGMENTS * 2;
  const ringPositions = new THREE.BufferAttribute(new Float32Array(ringVertices * 3), 3);
  const ringColors = new THREE.BufferAttribute(new Float32Array(ringVertices * 3), 3);
  ringPositions.setUsage(THREE.DynamicDrawUsage);
  ringColors.setUsage(THREE.DynamicDrawUsage);
  const ringGeometry = new THREE.BufferGeometry();
  ringGeometry.setAttribute('position', ringPositions);
  ringGeometry.setAttribute('color', ringColors);
  ringGeometry.setDrawRange(0, 0);
  const ringMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    toneMapped: false,
  });
  const rings = new THREE.LineSegments(ringGeometry, ringMaterial);
  rings.name = 'chaff-cloud-rings';
  rings.frustumCulled = false;
  rings.renderOrder = 4;

  const badgeGroup = new THREE.Group();
  badgeGroup.name = 'chaff-cloud-badges';
  const badgeSlots: BadgeSlot[] = [];
  for (let i = 0; i < MAX_CHAFF_CLOUDS; i += 1) {
    const slot = createBadgeSlot(i);
    badgeSlots.push(slot);
    badgeGroup.add(slot.sprite);
  }

  group.add(puffs, rings, badgeGroup);

  let live: LiveCloud[] = [];
  let viewer: FactionSide = 'north';
  let currentTurn = 1;
  let motion = true;
  let driftRad = 0;
  let shimmerClockSec = 0;

  // Reusable scratch transforms (zero per-frame heap allocation).
  const matrix = new THREE.Matrix4();
  const posVec = new THREE.Vector3();
  const scaleVec = new THREE.Vector3();
  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();

  const writePuffs = (): void => {
    live.forEach(({ cloud, thinning, openSec }, slot) => {
      const t = Math.min(1, openSec / OPEN_SEC);
      const open = 1 - (1 - t) * (1 - t);
      const { center, radiusMeters } = cloud;
      const isFriendly = cloud.side === viewer;
      const puffColor = isFriendly ? FRIENDLY_PUFF_COLOR : ENEMY_PUFF_COLOR;
      const glitterColor = isFriendly ? FRIENDLY_GLITTER_COLOR : ENEMY_GLITTER_COLOR;

      LAYOUT.forEach(({ isPuff, r, angle, lift, size, aspect, yaw, phase }, i) => {
        const a = angle + driftRad * (isPuff ? 1 : 1.4);
        const reach = r * radiusMeters * open;
        const scale = size * (0.25 + 0.75 * open) * (thinning ? LAST_TURN_PUFF_SCALE : 1);
        posVec.set(
          center.x + Math.cos(a) * reach,
          center.y + lift,
          center.z + Math.sin(a) * reach,
        );
        if (isPuff) {
          // Thin, stretched horizontal veils blend into a single wispy canopy from above.
          euler.set(0, yaw + driftRad * 0.5, 0);
          quat.setFromEuler(euler);
          scaleVec.set(scale * aspect, scale * 0.17, scale / aspect);
        } else {
          // Tumbling flat metallic-foil strips glint lightly across the cloud volume.
          const tumble = phase + shimmerClockSec * FOIL_TUMBLE_RAD_PER_SEC;
          euler.set(tumble * 0.7, yaw + tumble, tumble * 0.45);
          quat.setFromEuler(euler);
          scaleVec.set(scale * aspect, scale * 0.14, scale * 0.65);
        }
        matrix.compose(posVec, quat, scaleVec);
        const idx = slot * INSTANCES_PER_CLOUD + i;
        puffs.setMatrixAt(idx, matrix);
        puffs.setColorAt(idx, isPuff ? puffColor : glitterColor);
      });
    });
    puffs.count = live.length * INSTANCES_PER_CLOUD;
    puffs.instanceMatrix.needsUpdate = true;
    if (puffs.instanceColor) puffs.instanceColor.needsUpdate = true;
  };

  const writeRings = (terrain: TerrainView): void => {
    const { playableMinCoord: lo, playableMaxCoord: hi } = BATTLEFIELD_CONFIG;
    const inPlay = (v: number): boolean => v >= lo && v <= hi;
    let vertex = 0;
    for (const { cloud, thinning } of live) {
      const color = cloud.side === viewer ? FRIENDLY_COLOR : ENEMY_COLOR;
      const at = (i: number) => {
        const angle = (i / RING_SEGMENTS) * Math.PI * 2;
        const x = cloud.center.x + Math.cos(angle) * cloud.radiusMeters;
        const z = cloud.center.z + Math.sin(angle) * cloud.radiusMeters;
        return { x, z };
      };
      for (let i = 0; i < RING_SEGMENTS; i += 1) {
        if (thinning && i % 4 >= 2) continue;
        const ends = [at(i), at(i + 1)];
        if (!ends.every((p) => inPlay(p.x) && inPlay(p.z))) continue;
        for (const { x, z } of ends) {
          ringPositions.setXYZ(
            vertex,
            x,
            sampleRenderTerrainHeight(terrain, x, z) + RING_LIFT_METERS,
            z,
          );
          ringColors.setXYZ(vertex, color.r, color.g, color.b);
          vertex += 1;
        }
      }
    }
    ringGeometry.setDrawRange(0, vertex);
    ringPositions.needsUpdate = true;
    ringColors.needsUpdate = true;
  };

  const writeBadges = (terrain: TerrainView): void => {
    for (let i = 0; i < MAX_CHAFF_CLOUDS; i += 1) {
      const slot = badgeSlots[i]!;
      const entry = live[i];
      if (!entry) {
        slot.sprite.visible = false;
        continue;
      }
      const { cloud, thinning, remainingTurns } = entry;
      const isFriendly = cloud.side === viewer;
      const label = formatChaffCloudBadgeLabel(remainingTurns);
      const cacheKey = `${label}|${isFriendly ? 'f' : 'e'}|${thinning ? '1' : '0'}`;
      if (slot.canvas && slot.texture && slot.lastKey !== cacheKey) {
        drawChaffBadgeCanvas(slot.canvas, label, isFriendly, thinning);
        slot.texture.needsUpdate = true;
        slot.lastKey = cacheKey;
      }
      if (!slot.texture) {
        slot.material.color.copy(isFriendly ? FRIENDLY_COLOR : ENEMY_COLOR);
      }
      slot.material.opacity = thinning ? 0.78 : 0.94;
      const groundY = sampleRenderTerrainHeight(terrain, cloud.center.x, cloud.center.z);
      slot.sprite.position.set(
        cloud.center.x,
        Math.max(groundY, cloud.center.y) + BADGE_LIFT_METERS,
        cloud.center.z,
      );
      slot.sprite.userData = {
        cloudId: cloud.id,
        side: cloud.side,
        remainingTurns,
        thinning,
        label,
      };
      slot.sprite.visible = true;
    }
  };

  return {
    group,
    badgeSprites: badgeSlots.map((s) => s.sprite),

    sync(clouds, terrain, turnNumber, viewerSide): void {
      const before = new Map(live.map((c) => [c.cloud.id, c]));
      viewer = viewerSide;
      currentTurn = turnNumber;
      live = clouds.slice(-MAX_CHAFF_CLOUDS).map((cloud) => ({
        cloud,
        thinning: turnNumber >= cloud.lastTurn,
        remainingTurns: computeChaffCloudRemainingTurns(cloud, turnNumber),
        openSec: before.get(cloud.id)?.openSec ?? OPEN_SEC,
      }));
      writePuffs();
      writeRings(terrain);
      writeBadges(terrain);
    },

    addLive(cloud, terrain): void {
      const turn = Math.max(currentTurn, cloud.createdOnTurn);
      live = [
        ...live.filter((c) => c.cloud.id !== cloud.id),
        {
          cloud,
          thinning: turn >= cloud.lastTurn,
          remainingTurns: computeChaffCloudRemainingTurns(cloud, turn),
          openSec: motion ? 0 : OPEN_SEC,
        },
      ].slice(-MAX_CHAFF_CLOUDS);
      writePuffs();
      writeRings(terrain);
      writeBadges(terrain);
    },

    setMotion(enabled): void {
      motion = enabled;
    },

    tick(dtSec): void {
      if (live.length === 0 || !motion) return;
      const dt = Math.max(0, dtSec);
      driftRad += dt * DRIFT_RAD_PER_SEC;
      shimmerClockSec += dt;
      for (const c of live) c.openSec = Math.min(OPEN_SEC, c.openSec + dt);
      writePuffs();
    },

    dispose(): void {
      puffs.dispose();
      puffGeometry.dispose();
      puffMaterial.dispose();
      ringGeometry.dispose();
      ringMaterial.dispose();
      for (const slot of badgeSlots) {
        slot.texture?.dispose();
        slot.material.dispose();
      }
      group.clear();
      live = [];
    },
  };
}
