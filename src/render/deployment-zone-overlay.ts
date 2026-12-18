import * as THREE from 'three';
import { writeDynamicPositions } from './dynamic-geometry';
import {
  BATTLEFIELD_CONFIG,
  type DeploymentZoneIntel,
  type TerrainView,
} from '../contracts/sim';

export interface DeploymentZoneOverlayHandle {
  readonly group: THREE.Group;
  readonly perimeterLine: THREE.LineSegments;
  readonly badgeSprite: THREE.Sprite;
  sync(zone: DeploymentZoneIntel | null, terrain: TerrainView): void;
  dispose(): void;
}

const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord;
const HALF_WORLD = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
const CELL_SIZE = BATTLEFIELD_CONFIG.cellSizeMeters;
const GRID_CELLS = BATTLEFIELD_CONFIG.gridCells;
const GRID_VERTICES = BATTLEFIELD_CONFIG.gridVertices;
const DEPLOY_GOLD = '#d8b36a';

function sampleTerrainHeight(heights: Float32Array, x: number, z: number): number {
  const cx = Math.max(-HALF_WORLD, Math.min(HALF_WORLD, x));
  const cz = Math.max(-HALF_WORLD, Math.min(HALF_WORLD, z));
  const gx = (cx + HALF_WORLD) / CELL_SIZE;
  const gz = (cz + HALF_WORLD) / CELL_SIZE;
  const ix = Math.min(GRID_CELLS - 1, Math.max(0, Math.floor(gx)));
  const iz = Math.min(GRID_CELLS - 1, Math.max(0, Math.floor(gz)));
  const u = gx - ix;
  const v = gz - iz;
  const r0 = iz * GRID_VERTICES;
  const r1 = (iz + 1) * GRID_VERTICES;
  const ha = heights[r0 + ix] ?? 0;
  const hd = heights[r0 + ix + 1] ?? 0;
  const hb = heights[r1 + ix] ?? 0;
  const hc = heights[r1 + ix + 1] ?? 0;
  if (u + v <= 1) {
    return ha + u * (hd - ha) + v * (hb - ha);
  }
  return hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
}

function isInsidePlayable(x: number, z: number): boolean {
  return x >= PLAYABLE_MIN && x <= PLAYABLE_MAX && z >= PLAYABLE_MIN && z <= PLAYABLE_MAX;
}

/**
 * Generates wide-spaced dotted perimeter segments draped along terrain height
 * and clipped strictly inside playable bounds `[-120, +120]`.
 */
export function buildDottedPerimeterPositions(
  zone: DeploymentZoneIntel,
  heights: Float32Array,
  dotCount = 72,
): Float32Array {
  const coords: number[] = [];
  const stepAngle = (Math.PI * 2) / dotCount;
  const dotArcFraction = 0.34;
  const yOffset = 0.32;

  for (let i = 0; i < dotCount; i += 1) {
    const a0 = i * stepAngle;
    const a1 = a0 + stepAngle * dotArcFraction;
    const x0 = zone.center.x + Math.cos(a0) * zone.radiusMeters;
    const z0 = zone.center.z + Math.sin(a0) * zone.radiusMeters;
    const x1 = zone.center.x + Math.cos(a1) * zone.radiusMeters;
    const z1 = zone.center.z + Math.sin(a1) * zone.radiusMeters;

    if (!isInsidePlayable(x0, z0) || !isInsidePlayable(x1, z1)) {
      continue;
    }

    const y0 = sampleTerrainHeight(heights, x0, z0) + yOffset;
    const y1 = sampleTerrainHeight(heights, x1, z1) + yOffset;
    coords.push(x0, y0, z0, x1, y1, z1);
  }

  return new Float32Array(coords);
}

function createDeployBadgeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  if (typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 80;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Dark glass rounded pill with soft muted-gold border
  const pad = 8;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;
  const r = 16;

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

  ctx.fillStyle = 'rgba(15, 20, 28, 0.84)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(216, 179, 106, 0.82)';
  ctx.stroke();

  // Small dotted ring glyph + "DEPLOY" text
  ctx.save();
  ctx.strokeStyle = DEPLOY_GOLD;
  ctx.lineWidth = 3;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.arc(46, canvas.height / 2, 13, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = DEPLOY_GOLD;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('DEPLOY', 74, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Renders the Turn 1 opposing Deployment Zone's terrain-draped dotted muted-gold
 * perimeter and low-key `DEPLOY` billboard micro-badge (paired with the terrain shader's
 * ~8% muted-gold terrain wash).
 */
export function createDeploymentZoneOverlay(): DeploymentZoneOverlayHandle {
  const group = new THREE.Group();
  group.name = 'deployment-zone-overlay';
  group.visible = false;

  const lineGeo = new THREE.BufferGeometry();
  writeDynamicPositions(lineGeo, new Float32Array(0));
  let lastZone: DeploymentZoneIntel | null = null;
  let lastHeights: Float32Array | null = null;
  const lineMat = new THREE.LineBasicMaterial({
    color: DEPLOY_GOLD,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });
  const perimeterLine = new THREE.LineSegments(lineGeo, lineMat);
  perimeterLine.name = 'deployment-zone-perimeter';
  perimeterLine.renderOrder = 3;
  group.add(perimeterLine);

  const badgeTexture = createDeployBadgeTexture();
  const spriteMat = new THREE.SpriteMaterial({
    map: badgeTexture,
    transparent: true,
    opacity: 0.92,
    depthTest: false,
    depthWrite: false,
  });
  const badgeSprite = new THREE.Sprite(spriteMat);
  badgeSprite.name = 'deployment-zone-badge';
  badgeSprite.scale.set(22, 6.8, 1);
  badgeSprite.renderOrder = 10;
  group.add(badgeSprite);

  return {
    group,
    perimeterLine,
    badgeSprite,

    sync(zone: DeploymentZoneIntel | null, terrain: TerrainView): void {
      if (!zone) {
        group.visible = false;
        return;
      }

      group.visible = true;
      if (zone === lastZone && terrain.heights === lastHeights) return;
      lastZone = zone;
      lastHeights = terrain.heights;
      // Reuse the preallocated attribute: replacing it per sync leaked a GL buffer each time.
      writeDynamicPositions(lineGeo, buildDottedPerimeterPositions(zone, terrain.heights));

      const centerY = sampleTerrainHeight(terrain.heights, zone.center.x, zone.center.z);
      badgeSprite.position.set(zone.center.x, centerY + 9.5, zone.center.z);
    },

    dispose(): void {
      lineGeo.dispose();
      lineMat.dispose();
      badgeTexture?.dispose();
      spriteMat.dispose();
    },
  };
}
