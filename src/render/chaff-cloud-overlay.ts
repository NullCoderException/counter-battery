import * as THREE from 'three';
import {
  BATTLEFIELD_CONFIG,
  type ChaffCloudView,
  type FactionSide,
  type TerrainView,
} from '../contracts/sim';
import { sampleRenderTerrainHeight } from './unit-mesh';

/**
 * Chaff Clouds (issue #107): a thin canopy of pale puffs and foil glitter over each cloud, and a ring
 * draped on the terrain where its cover ends. Both sides' clouds are public, so the renderer draws
 * every cloud of the `FactionView`.
 *
 * All GPU buffers are allocated once: one `InstancedMesh` for every puff of every cloud and one line
 * geometry for every ring. A cloud coming or going only rewrites them.
 */
export interface ChaffCloudOverlayHandle {
  readonly group: THREE.Group;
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
const PUFFS_PER_CLOUD = 26;
const GLITTER_PER_CLOUD = 34;
const INSTANCES_PER_CLOUD = PUFFS_PER_CLOUD + GLITTER_PER_CLOUD;
const RING_SEGMENTS = 96;
const RING_LIFT_METERS = 0.4;
const OPEN_SEC = 1.4;
/** In its last turn a cloud has thinned out, and its ring is dashed. */
const LAST_TURN_PUFF_SCALE = 0.62;
const DRIFT_RAD_PER_SEC = 0.018;
const GOLDEN_ANGLE_RAD = Math.PI * (3 - Math.sqrt(5));

const FRIENDLY_COLOR = new THREE.Color('#a5f3fc');
const ENEMY_COLOR = new THREE.Color('#fda4af');
const PUFF_COLOR = new THREE.Color('#e8eef5');
const GLITTER_COLOR = new THREE.Color('#ffffff');

interface LiveCloud {
  readonly cloud: ChaffCloudView;
  readonly thinning: boolean;
  openSec: number;
}

/** Same layout for every cloud, so no randomness and nothing to store: a sunflower disc. */
function puffLayout(index: number): { r: number; angle: number; lift: number; size: number } {
  const isPuff = index < PUFFS_PER_CLOUD;
  const i = isPuff ? index : index - PUFFS_PER_CLOUD;
  const n = isPuff ? PUFFS_PER_CLOUD : GLITTER_PER_CLOUD;
  const wobble = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
  return {
    r: Math.sqrt((i + 0.5) / n) * (isPuff ? 0.8 : 0.95),
    angle: i * GOLDEN_ANGLE_RAD + (isPuff ? 0 : 1.1),
    // High enough to look under: the guns below stay in plain view.
    lift: isPuff ? 15 + wobble * 7 : 7 + wobble * 15,
    size: isPuff ? 8.5 + wobble * 5 : 0.3 + wobble * 0.3,
  };
}
const LAYOUT = Array.from({ length: INSTANCES_PER_CLOUD }, (_, i) => puffLayout(i));

export function createChaffCloudOverlay(): ChaffCloudOverlayHandle {
  const group = new THREE.Group();
  group.name = 'chaff-cloud-overlay';

  const puffGeometry = new THREE.IcosahedronGeometry(1, 3);
  const puffMaterial = new THREE.MeshLambertMaterial({
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  // Fades each puff out towards its outline, or up close it looks like a floating stone.
  puffMaterial.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `float chaffFacing = abs(dot(normalize(normal), normalize(vViewPosition)));
      diffuseColor.a *= chaffFacing * chaffFacing;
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
  puffs.renderOrder = 18;
  for (let i = 0; i < puffs.count; i += 1) {
    puffs.setColorAt(i, i % INSTANCES_PER_CLOUD < PUFFS_PER_CLOUD ? PUFF_COLOR : GLITTER_COLOR);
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
  group.add(puffs, rings);

  let live: LiveCloud[] = [];
  let viewer: FactionSide = 'north';
  let motion = true;
  let driftRad = 0;
  const matrix = new THREE.Matrix4();

  const writePuffs = (): void => {
    live.forEach(({ cloud, thinning, openSec }, slot) => {
      const t = Math.min(1, openSec / OPEN_SEC);
      const open = 1 - (1 - t) * (1 - t);
      const { center, radiusMeters } = cloud;
      LAYOUT.forEach(({ r, angle, lift, size }, i) => {
        const a = angle + driftRad;
        const reach = r * radiusMeters * open;
        const scale = size * (0.25 + 0.75 * open) * (thinning ? LAST_TURN_PUFF_SCALE : 1);
        // Flattened, so that neighbours join up into a sheet and not a heap of balls.
        matrix.makeScale(scale, i < PUFFS_PER_CLOUD ? scale * 0.42 : scale, scale);
        matrix.setPosition(
          center.x + Math.cos(a) * reach,
          center.y + lift,
          center.z + Math.sin(a) * reach,
        );
        puffs.setMatrixAt(slot * INSTANCES_PER_CLOUD + i, matrix);
      });
    });
    puffs.count = live.length * INSTANCES_PER_CLOUD;
    puffs.instanceMatrix.needsUpdate = true;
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

  return {
    group,

    sync(clouds, terrain, turnNumber, viewerSide): void {
      const before = new Map(live.map((c) => [c.cloud.id, c]));
      viewer = viewerSide;
      live = clouds.slice(-MAX_CHAFF_CLOUDS).map((cloud) => ({
        cloud,
        thinning: turnNumber >= cloud.lastTurn,
        openSec: before.get(cloud.id)?.openSec ?? OPEN_SEC,
      }));
      writePuffs();
      writeRings(terrain);
    },

    addLive(cloud, terrain): void {
      live = [
        ...live.filter((c) => c.cloud.id !== cloud.id),
        { cloud, thinning: false, openSec: motion ? 0 : OPEN_SEC },
      ].slice(-MAX_CHAFF_CLOUDS);
      writePuffs();
      writeRings(terrain);
    },

    setMotion(enabled): void {
      motion = enabled;
    },

    tick(dtSec): void {
      if (live.length === 0 || !motion) return;
      const dt = Math.max(0, dtSec);
      driftRad += dt * DRIFT_RAD_PER_SEC;
      for (const c of live) c.openSec = Math.min(OPEN_SEC, c.openSec + dt);
      writePuffs();
    },

    dispose(): void {
      puffs.dispose();
      puffGeometry.dispose();
      puffMaterial.dispose();
      ringGeometry.dispose();
      ringMaterial.dispose();
    },
  };
}
