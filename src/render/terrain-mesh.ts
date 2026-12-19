import * as THREE from 'three';
import {
  BATTLEFIELD_CONFIG,
  type CraterPatch,
  type DeploymentZoneIntel,
  type OriginZoneIntel,
  type TerrainView,
} from '../contracts/sim';
import { createStylizedTerrainMaterial, type TerrainMaterialHandle } from './terrain-shader';

export interface TerrainMeshHandle {
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  applyCraterPatch(patch: CraterPatch): void;
  /**
   * Re-applies an authoritative TerrainView. A no-op (returns `false`, no GPU
   * upload) when its heights and baseline match what the mesh already shows;
   * returns `true` when the geometry was rewritten.
   */
  syncFromTerrainView(terrain: TerrainView): boolean;
  setDeploymentZone(zone: DeploymentZoneIntel | null): void;
  setOriginZones(zones: readonly OriginZoneIntel[]): void;
  dispose(): void;
}

// Neutral Earth & Charcoal tabletop palette (converted to linear-sRGB by THREE.Color)
const ELEV_VALLEY = new THREE.Color('#5a7052');
const ELEV_MID = new THREE.Color('#74835f');
const ELEV_HIGH = new THREE.Color('#978c6d');
const ELEV_CREST = new THREE.Color('#afa68d');
const ROCKY_SLATE = new THREE.Color('#505b66');
const BORDER_TINT = new THREE.Color('#3d4642');
const RIM_DIRT = new THREE.Color('#9c8868');
const SCRATCH_COLOR = new THREE.Color();

const RAD_TO_DEG = 180 / Math.PI;
const CELL_SIZE = BATTLEFIELD_CONFIG.cellSizeMeters;
const HALF_WORLD = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord;
const MAX_ELEV = BATTLEFIELD_CONFIG.maxElevationMeters;
const SKIRT_BOTTOM_Y = -12.5;

function computeVertexMaxSlopeDeg(
  heights: Float32Array,
  cols: number,
  ix: number,
  iz: number,
): number {
  const cells = cols - 1;
  let maxGrad = 0;
  const checkCell = (cx: number, cz: number): void => {
    if (cx < 0 || cx >= cells || cz < 0 || cz >= cells) return;
    const r0 = cz * cols;
    const r1 = (cz + 1) * cols;
    const ha = heights[r0 + cx] ?? 0;
    const hd = heights[r0 + cx + 1] ?? 0;
    const hb = heights[r1 + cx] ?? 0;
    const hc = heights[r1 + cx + 1] ?? 0;
    const g1 = Math.hypot(hd - ha, hb - ha) / CELL_SIZE;
    const g2 = Math.hypot(hc - hb, hc - hd) / CELL_SIZE;
    if (g1 > maxGrad) maxGrad = g1;
    if (g2 > maxGrad) maxGrad = g2;
  };
  checkCell(ix - 1, iz - 1);
  checkCell(ix, iz - 1);
  checkCell(ix - 1, iz);
  checkCell(ix, iz);
  return Math.atan(maxGrad) * RAD_TO_DEG;
}

/** Ring distance (in vertices) of the cavity kernel; the crater recolour margin must cover it. */
const CAVITY_KERNEL_RADIUS = 2;

/**
 * Cheap baked ambient-occlusion cue (#62): how far a vertex sits below (positive) or above
 * (negative) the mean of its four neighbours two cells away, in metres. Crevices, valley floors
 * and crater bowls come out positive; ridgelines and crater rims negative.
 */
function computeVertexCavityMeters(
  heights: Float32Array,
  cols: number,
  ix: number,
  iz: number,
): number {
  const k = CAVITY_KERNEL_RADIUS;
  const x0 = Math.max(0, ix - k);
  const x1 = Math.min(cols - 1, ix + k);
  const z0 = Math.max(0, iz - k);
  const z1 = Math.min(cols - 1, iz + k);
  const mean =
    ((heights[iz * cols + x0] ?? 0) +
      (heights[iz * cols + x1] ?? 0) +
      (heights[z0 * cols + ix] ?? 0) +
      (heights[z1 * cols + ix] ?? 0)) /
    4;
  return mean - (heights[iz * cols + ix] ?? 0);
}

/** Brightness multiplier for a cavity value: mild darkening in hollows, a faint lift on crests. */
export function cavityShade(cavityMeters: number): number {
  if (cavityMeters >= 0) {
    return 1 - Math.min(1, cavityMeters / 1.1) * 0.26;
  }
  return 1 + Math.min(1, -cavityMeters / 1.1) * 0.07;
}

function computeScorchFactor(height: number, initialHeight: number): number {
  const depression = initialHeight - height;
  if (depression <= 0.05) return 0;
  return Math.min(1, (depression - 0.05) / 1.55);
}

function computeVertexColor(
  ix: number,
  iz: number,
  height: number,
  initialHeight: number,
  slopeDeg: number,
  out: THREE.Color,
): void {
  const wx = -HALF_WORLD + ix * CELL_SIZE;
  const wz = -HALF_WORLD + iz * CELL_SIZE;
  const inPlayable =
    wx >= PLAYABLE_MIN && wx <= PLAYABLE_MAX && wz >= PLAYABLE_MIN && wz <= PLAYABLE_MAX;

  // Elevation ramp across [0, 40] m in linear-sRGB
  const t = Math.max(0, Math.min(1, height / MAX_ELEV));
  if (t < 0.35) {
    out.copy(ELEV_VALLEY).lerp(ELEV_MID, t / 0.35);
  } else if (t < 0.72) {
    out.copy(ELEV_MID).lerp(ELEV_HIGH, (t - 0.35) / 0.37);
  } else {
    out.copy(ELEV_HIGH).lerp(ELEV_CREST, (t - 0.72) / 0.28);
  }

  // Diegetic rocky-slate shift on steep > 32° slopes (smooth shoulder starting at 26°)
  if (slopeDeg > 26) {
    const steepT = Math.min(1, (slopeDeg - 26) / 7);
    out.lerp(ROCKY_SLATE, steepT * 0.86);
  }

  // Natural continuation across 8 m non-playable border with subtle edge desaturation
  if (!inPlayable) {
    out.lerp(BORDER_TINT, 0.38);
  }

  // Churned-earth raised crater rim tint (dark bowl scorch is composited post-tint in shader)
  const delta = height - initialHeight;
  if (delta > 0.05) {
    const rimT = Math.min(1, delta / 0.35);
    out.lerp(RIM_DIRT, rimT * 0.65);
  }
}

function createTabletopSkirt(cols: number): {
  mesh: THREE.Mesh;
  update: (heights: Float32Array) => void;
  dispose: () => void;
} {
  const segs = cols - 1;
  // 4 sides, each side has `cols` top vertices + `cols` bottom vertices
  const vertCount = 4 * cols * 2;
  const positions = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  for (let side = 0; side < 4; side += 1) {
    const base = side * cols * 2;
    for (let i = 0; i < segs; i += 1) {
      const topA = base + i * 2;
      const botA = topA + 1;
      const topB = base + (i + 1) * 2;
      const botB = topB + 1;
      indices.push(topA, botA, topB, topB, botA, botB);
    }
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setIndex(indices);

  const mat = new THREE.MeshStandardMaterial({
    color: '#252d36',
    flatShading: true,
    roughness: 0.94,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'tabletop-skirt';
  mesh.receiveShadow = true;

  const update = (heights: Float32Array): void => {
    let cursor = 0;
    const writePair = (x: number, y: number, z: number): void => {
      positions[cursor] = x;
      positions[cursor + 1] = y;
      positions[cursor + 2] = z;
      cursor += 3;
      positions[cursor] = x;
      positions[cursor + 1] = SKIRT_BOTTOM_Y;
      positions[cursor + 2] = z;
      cursor += 3;
    };

    // North edge (iz = 0, ix = 0..cols-1)
    for (let ix = 0; ix < cols; ix += 1) {
      writePair(-HALF_WORLD + ix * CELL_SIZE, heights[ix] ?? 0, -HALF_WORLD);
    }
    // East edge (ix = cols-1, iz = 0..cols-1)
    for (let iz = 0; iz < cols; iz += 1) {
      writePair(HALF_WORLD, heights[iz * cols + (cols - 1)] ?? 0, -HALF_WORLD + iz * CELL_SIZE);
    }
    // South edge (iz = cols-1, ix = cols-1..0)
    for (let ix = cols - 1; ix >= 0; ix -= 1) {
      writePair(-HALF_WORLD + ix * CELL_SIZE, heights[(cols - 1) * cols + ix] ?? 0, HALF_WORLD);
    }
    // West edge (ix = 0, iz = cols-1..0)
    for (let iz = cols - 1; iz >= 0; iz -= 1) {
      writePair(-HALF_WORLD, heights[iz * cols] ?? 0, -HALF_WORLD + iz * CELL_SIZE);
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  };

  return {
    mesh,
    update,
    dispose(): void {
      geo.dispose();
      mat.dispose();
    },
  };
}

function createPlayableBorderLine(cols: number): {
  line: THREE.Line;
  update: (heights: Float32Array) => void;
  dispose: () => void;
} {
  const minIdx = Math.round((PLAYABLE_MIN + HALF_WORLD) / CELL_SIZE); // 4
  const maxIdx = Math.round((PLAYABLE_MAX + HALF_WORLD) / CELL_SIZE); // 124
  const span = maxIdx - minIdx; // 120
  const pointCount = span * 4 + 1;
  const positions = new Float32Array(pointCount * 3);

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);

  const mat = new THREE.LineBasicMaterial({
    color: '#9fb3c8',
    transparent: true,
    opacity: 0.32,
  });
  const line = new THREE.Line(geo, mat);
  line.name = 'playable-boundary-outline';

  const update = (heights: Float32Array): void => {
    let p = 0;
    const pushVertex = (ix: number, iz: number): void => {
      positions[p] = -HALF_WORLD + ix * CELL_SIZE;
      positions[p + 1] = (heights[iz * cols + ix] ?? 0) + 0.16;
      positions[p + 2] = -HALF_WORLD + iz * CELL_SIZE;
      p += 3;
    };
    for (let ix = minIdx; ix < maxIdx; ix += 1) pushVertex(ix, minIdx);
    for (let iz = minIdx; iz < maxIdx; iz += 1) pushVertex(maxIdx, iz);
    for (let ix = maxIdx; ix > minIdx; ix -= 1) pushVertex(ix, maxIdx);
    for (let iz = maxIdx; iz >= minIdx; iz -= 1) pushVertex(minIdx, iz);

    posAttr.needsUpdate = true;
    geo.computeBoundingSphere();
  };

  return {
    line,
    update,
    dispose(): void {
      geo.dispose();
      mat.dispose();
    },
  };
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

  const scorchArray = new Float32Array(vertexCount);
  const scorchAttr = new THREE.BufferAttribute(scorchArray, 1);
  scorchAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aCraterScorch', scorchAttr);

  const shaderMaterial: TerrainMaterialHandle = createStylizedTerrainMaterial();
  const material = shaderMaterial.material;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'battlefield-terrain';
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  group.add(mesh);

  const cols = initialTerrain.gridVertices;
  const skirt = createTabletopSkirt(cols);
  group.add(skirt.mesh);

  // Dark tabletop plinth slab beneath the bedrock skirt
  const plinthGeo = new THREE.BoxGeometry(
    initialTerrain.worldSizeMeters + 3,
    8,
    initialTerrain.worldSizeMeters + 3,
  );
  const plinthMat = new THREE.MeshStandardMaterial({
    color: '#181f28',
    roughness: 0.95,
    metalness: 0.05,
  });
  const plinth = new THREE.Mesh(plinthGeo, plinthMat);
  plinth.position.y = SKIRT_BOTTOM_Y - 4;
  plinth.receiveShadow = true;
  group.add(plinth);

  const borderLine = createPlayableBorderLine(cols);
  group.add(borderLine.line);

  let baselineHeights = new Float32Array(initialTerrain.initialHeights);
  const currentHeights = new Float32Array(initialTerrain.heights);

  const refreshVertexColorsInRect = (
    minIx: number,
    maxIx: number,
    minIz: number,
    maxIz: number,
  ): void => {
    for (let iz = minIz; iz <= maxIz; iz += 1) {
      const rowOffset = iz * cols;
      for (let ix = minIx; ix <= maxIx; ix += 1) {
        const idx = rowOffset + ix;
        const h = currentHeights[idx] ?? 0;
        const initH = baselineHeights[idx] ?? 0;
        const slopeDeg = computeVertexMaxSlopeDeg(currentHeights, cols, ix, iz);
        computeVertexColor(ix, iz, h, initH, slopeDeg, SCRATCH_COLOR);
        SCRATCH_COLOR.multiplyScalar(
          cavityShade(computeVertexCavityMeters(currentHeights, cols, ix, iz)),
        );
        colorAttr.setXYZ(idx, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b);
        scorchAttr.setX(idx, computeScorchFactor(h, initH));
      }
    }
  };

  const heightsEqual = (a: Float32Array, b: Float32Array): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  };

  const writeTerrain = (terrain: TerrainView): void => {
    baselineHeights = new Float32Array(terrain.initialHeights);
    currentHeights.set(terrain.heights);
    for (let idx = 0; idx < vertexCount; idx += 1) {
      posAttr.setY(idx, currentHeights[idx] ?? 0);
    }
    refreshVertexColorsInRect(0, cols - 1, 0, cols - 1);

    posAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    scorchAttr.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    skirt.update(currentHeights);
    borderLine.update(currentHeights);
  };

  // Only rewrite/re-upload the 129x129 grid when heights actually changed (crater, new
  // match, …). Comparing ~17k floats is far cheaper than recolouring + renormalling + upload.
  const syncFromTerrainView = (terrain: TerrainView): boolean => {
    if (
      heightsEqual(currentHeights, terrain.heights) &&
      heightsEqual(baselineHeights, terrain.initialHeights)
    ) {
      return false;
    }
    writeTerrain(terrain);
    return true;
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
        currentHeights[gridIdx] = h;
        posAttr.setY(gridIdx, h);
      }
    }

    // Recompute colors over the dirty rect plus a border wide enough for the slope cue (1 vertex)
    // and the cavity shade kernel, so both stay exact around a fresh crater.
    const margin = CAVITY_KERNEL_RADIUS;
    const colorMinIx = Math.max(0, minIx - margin);
    const colorMaxIx = Math.min(cols - 1, maxIx + margin);
    const colorMinIz = Math.max(0, minIz - margin);
    const colorMaxIz = Math.min(cols - 1, maxIz + margin);
    refreshVertexColorsInRect(colorMinIx, colorMaxIx, colorMinIz, colorMaxIz);

    const startPosFloat = minIz * cols * 3;
    const countPosFloats = (maxIz - minIz + 1) * cols * 3;
    posAttr.clearUpdateRanges();
    posAttr.addUpdateRange(startPosFloat, countPosFloats);
    posAttr.needsUpdate = true;

    const startColorFloat = colorMinIz * cols * 3;
    const countColorFloats = (colorMaxIz - colorMinIz + 1) * cols * 3;
    colorAttr.clearUpdateRanges();
    colorAttr.addUpdateRange(startColorFloat, countColorFloats);
    colorAttr.needsUpdate = true;

    const startScorchFloat = colorMinIz * cols;
    const countScorchFloats = (colorMaxIz - colorMinIz + 1) * cols;
    scorchAttr.clearUpdateRanges();
    scorchAttr.addUpdateRange(startScorchFloat, countScorchFloats);
    scorchAttr.needsUpdate = true;

    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    if (minIx === 0 || maxIx === cols - 1 || minIz === 0 || maxIz === cols - 1) {
      skirt.update(currentHeights);
    }
    borderLine.update(currentHeights);
  };

  writeTerrain(initialTerrain);

  return {
    group,
    mesh,
    applyCraterPatch,
    syncFromTerrainView,
    setDeploymentZone(zone: DeploymentZoneIntel | null): void {
      shaderMaterial.setDeploymentZone(zone);
    },
    setOriginZones(zones: readonly OriginZoneIntel[]): void {
      shaderMaterial.setOriginZones(zones);
    },
    dispose(): void {
      geometry.dispose();
      shaderMaterial.dispose();
      skirt.dispose();
      plinthGeo.dispose();
      plinthMat.dispose();
      borderLine.dispose();
    },
  };
}
