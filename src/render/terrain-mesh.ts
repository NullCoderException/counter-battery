import * as THREE from 'three';
import { BATTLEFIELD_CONFIG, type CraterPatch, type TerrainView } from '../contracts/sim';

export interface TerrainMeshHandle {
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  applyCraterPatch(patch: CraterPatch): void;
  syncFromTerrainView(terrain: TerrainView): void;
  dispose(): void;
}

const BASE_LIGHT = new THREE.Color('#6f8564');
const BASE_DARK = new THREE.Color('#657a5b');
const PLAYABLE_BORDER = new THREE.Color('#4a5548');
const RIM_DIRT = new THREE.Color('#8f7a5b');
const CRATER_SCORCH = new THREE.Color('#2b2623');
const SCRATCH_COLOR = new THREE.Color();

function computeVertexColor(
  ix: number,
  iz: number,
  height: number,
  initialHeight: number,
  out: THREE.Color,
): void {
  const half = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
  const cell = BATTLEFIELD_CONFIG.cellSizeMeters;
  const wx = -half + ix * cell;
  const wz = -half + iz * cell;
  const inPlayable =
    wx >= BATTLEFIELD_CONFIG.playableMinCoord &&
    wx <= BATTLEFIELD_CONFIG.playableMaxCoord &&
    wz >= BATTLEFIELD_CONFIG.playableMinCoord &&
    wz <= BATTLEFIELD_CONFIG.playableMaxCoord;

  if (!inPlayable) {
    out.copy(PLAYABLE_BORDER);
  } else {
    const checker = (Math.floor(ix / 8) + Math.floor(iz / 8)) % 2 === 0;
    out.copy(checker ? BASE_LIGHT : BASE_DARK);
  }

  const delta = height - initialHeight;
  if (delta < -0.05) {
    const scorchT = Math.min(1, Math.abs(delta) / 1.6);
    out.lerp(CRATER_SCORCH, scorchT * 0.88);
  } else if (delta > 0.05) {
    const rimT = Math.min(1, delta / 0.35);
    out.lerp(RIM_DIRT, rimT * 0.65);
  }
}

export function createTerrainMesh(initialTerrain: TerrainView): TerrainMeshHandle {
  const group = new THREE.Group();
  group.name = 'terrain-group';

  const geometry = new THREE.PlaneGeometry(
    initialTerrain.worldSizeMeters,
    initialTerrain.worldSizeMeters,
    initialTerrain.gridCells,
    initialTerrain.gridCells,
  );
  geometry.rotateX(-Math.PI / 2);

  const vertexCount = initialTerrain.gridVertices * initialTerrain.gridVertices;
  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  posAttr.setUsage(THREE.DynamicDrawUsage);

  const normalAttr = geometry.attributes.normal as THREE.BufferAttribute;
  normalAttr.setUsage(THREE.DynamicDrawUsage);

  const colorArray = new Float32Array(vertexCount * 3);
  const colorAttr = new THREE.BufferAttribute(colorArray, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('color', colorAttr);

  const material = new THREE.MeshStandardMaterial({
    flatShading: true,
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.04,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'battlefield-terrain';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  group.add(mesh);

  // Subtle dark tabletop plinth underneath the 256m x 256m diorama slab
  const plinthGeo = new THREE.BoxGeometry(
    initialTerrain.worldSizeMeters + 2,
    14,
    initialTerrain.worldSizeMeters + 2,
  );
  const plinthMat = new THREE.MeshStandardMaterial({
    color: '#1b222c',
    roughness: 0.95,
    metalness: 0.05,
  });
  const plinth = new THREE.Mesh(plinthGeo, plinthMat);
  plinth.position.y = -19.1;
  plinth.receiveShadow = true;
  group.add(plinth);

  // Playable boundary outline at [-120, 120]
  const pMin = initialTerrain.playableMinCoord;
  const pMax = initialTerrain.playableMaxCoord;
  const borderPoints = [
    new THREE.Vector3(pMin, 0.08, pMin),
    new THREE.Vector3(pMax, 0.08, pMin),
    new THREE.Vector3(pMax, 0.08, pMax),
    new THREE.Vector3(pMin, 0.08, pMax),
    new THREE.Vector3(pMin, 0.08, pMin),
  ];
  const borderGeo = new THREE.BufferGeometry().setFromPoints(borderPoints);
  const borderMat = new THREE.LineBasicMaterial({
    color: '#94a3b8',
    transparent: true,
    opacity: 0.35,
  });
  const borderLine = new THREE.Line(borderGeo, borderMat);
  group.add(borderLine);

  let baselineHeights = new Float32Array(initialTerrain.initialHeights);
  const cols = initialTerrain.gridVertices;

  const syncFromTerrainView = (terrain: TerrainView): void => {
    baselineHeights = new Float32Array(terrain.initialHeights);
    for (let iz = 0; iz < cols; iz += 1) {
      const rowOffset = iz * cols;
      for (let ix = 0; ix < cols; ix += 1) {
        const idx = rowOffset + ix;
        const h = terrain.heights[idx] ?? 0;
        const initH = baselineHeights[idx] ?? 0;
        posAttr.setY(idx, h);
        computeVertexColor(ix, iz, h, initH, SCRATCH_COLOR);
        colorAttr.setXYZ(idx, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b);
      }
    }
    posAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  };

  const applyCraterPatch = (patch: CraterPatch): void => {
    const { minIx, maxIx, minIz, maxIz } = patch.dirtyRect;
    const patchCols = maxIx - minIx + 1;

    for (let iz = minIz; iz <= maxIz; iz += 1) {
      const gridRow = iz * cols;
      const patchRow = (iz - minIz) * patchCols;
      for (let ix = minIx; ix <= maxIx; ix += 1) {
        const gridIdx = gridRow + ix;
        const h = patch.heights[patchRow + (ix - minIx)] ?? 0;
        const initH = baselineHeights[gridIdx] ?? 0;
        posAttr.setY(gridIdx, h);
        computeVertexColor(ix, iz, h, initH, SCRATCH_COLOR);
        colorAttr.setXYZ(gridIdx, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b);
      }
    }

    const startFloat = minIz * cols * 3;
    const countFloats = (maxIz - minIz + 1) * cols * 3;
    posAttr.clearUpdateRanges();
    posAttr.addUpdateRange(startFloat, countFloats);
    posAttr.needsUpdate = true;

    colorAttr.clearUpdateRanges();
    colorAttr.addUpdateRange(startFloat, countFloats);
    colorAttr.needsUpdate = true;

    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  };

  syncFromTerrainView(initialTerrain);

  return {
    group,
    mesh,
    applyCraterPatch,
    syncFromTerrainView,
    dispose(): void {
      geometry.dispose();
      material.dispose();
      plinthGeo.dispose();
      plinthMat.dispose();
      borderGeo.dispose();
      borderMat.dispose();
    },
  };
}
