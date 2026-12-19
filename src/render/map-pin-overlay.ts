import * as THREE from 'three';
import { MAX_MAP_PINS, type MapPin } from '../contracts/client';
import type { TerrainView } from '../contracts/sim';
import { OVERLAY_RENDER_ORDER } from './origin-zone-overlay';
import { sampleRenderTerrainHeight } from './unit-mesh';

export interface MapPinOverlayHandle {
  readonly group: THREE.Group;
  readonly chalkMesh: THREE.Mesh;
  readonly badgeSprites: readonly THREE.Sprite[];
  sync(pins: readonly MapPin[], terrain: TerrainView): void;
  drapeOnTerrain(terrain: TerrainView): void;
  getVisibleBadgeCount(): number;
  dispose(): void;
}

const CHALK_COLOR = '#f6f1e2';
const CHALK_Y_OFFSET = 0.36;
const BADGE_Y_OFFSET = 4.2;

// Chalk geometry layout per pin:
// - 2 diagonal X strokes, each subdivided into 4 terrain-following quad segments (8 quads)
// - 8 hand-drawn dashed ring arcs around the X, each 1 quad segment (8 quads)
// Total = 16 quads = 32 triangles = 96 vertices per pin.
const X_SUBSEGMENTS = 4;
const X_HALF_LEN = 2.55;
const X_HALF_WIDTH = 0.28;
const RING_DASH_COUNT = 8;
const RING_RADIUS = 3.2;
const RING_HALF_WIDTH = 0.19;
const RING_DASH_FRAC = 0.62;
const QUADS_PER_PIN = X_SUBSEGMENTS * 2 + RING_DASH_COUNT;
const VERTS_PER_PIN = QUADS_PER_PIN * 6;
const MAX_VERTS = MAX_MAP_PINS * VERTS_PER_PIN;

interface BadgeSlot {
  readonly sprite: THREE.Sprite;
  readonly material: THREE.SpriteMaterial;
  readonly canvas: HTMLCanvasElement | null;
  readonly texture: THREE.CanvasTexture | null;
  lastTurn: number | null;
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')
  );
}

function drawPinBadgeCanvas(canvas: HTMLCanvasElement, label: string): void {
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

  ctx.fillStyle = 'rgba(15, 20, 28, 0.88)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(246, 241, 226, 0.92)';
  ctx.stroke();

  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#faf6eb';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);
}

function createBadgeSlot(index: number): BadgeSlot {
  let canvas: HTMLCanvasElement | null = null;
  let texture: THREE.CanvasTexture | null = null;
  if (typeof document !== 'undefined' && !isJsdomEnvironment()) {
    canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
  }

  const material = new THREE.SpriteMaterial({
    map: texture,
    color: texture ? '#ffffff' : CHALK_COLOR,
    transparent: true,
    opacity: 0.96,
    depthTest: false,
    depthWrite: false,
  });

  const sprite = new THREE.Sprite(material);
  sprite.name = `map-pin-badge-${index}`;
  sprite.visible = false;
  sprite.scale.set(6.4, 3.2, 1);
  sprite.renderOrder = OVERLAY_RENDER_ORDER.mapPinBadge;

  return { sprite, material, canvas, texture, lastTurn: null };
}

function writeDrapedQuad(
  out: Float32Array,
  floatOffset: number,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  halfWidth: number,
  terrain: TerrainView,
): number {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return floatOffset;
  const nx = (-dz / len) * halfWidth;
  const nz = (dx / len) * halfWidth;

  const ax = x0 + nx;
  const az = z0 + nz;
  const ay = sampleRenderTerrainHeight(terrain, ax, az) + CHALK_Y_OFFSET;

  const bx = x0 - nx;
  const bz = z0 - nz;
  const by = sampleRenderTerrainHeight(terrain, bx, bz) + CHALK_Y_OFFSET;

  const cx = x1 + nx;
  const cz = z1 + nz;
  const cy = sampleRenderTerrainHeight(terrain, cx, cz) + CHALK_Y_OFFSET;

  const dxp = x1 - nx;
  const dzp = z1 - nz;
  const dyp = sampleRenderTerrainHeight(terrain, dxp, dzp) + CHALK_Y_OFFSET;

  // Triangle 1: A, B, C
  out[floatOffset] = ax;
  out[floatOffset + 1] = ay;
  out[floatOffset + 2] = az;
  out[floatOffset + 3] = bx;
  out[floatOffset + 4] = by;
  out[floatOffset + 5] = bz;
  out[floatOffset + 6] = cx;
  out[floatOffset + 7] = cy;
  out[floatOffset + 8] = cz;

  // Triangle 2: B, D, C
  out[floatOffset + 9] = bx;
  out[floatOffset + 10] = by;
  out[floatOffset + 11] = bz;
  out[floatOffset + 12] = dxp;
  out[floatOffset + 13] = dyp;
  out[floatOffset + 14] = dzp;
  out[floatOffset + 15] = cx;
  out[floatOffset + 16] = cy;
  out[floatOffset + 17] = cz;

  return floatOffset + 18;
}

function writeChalkPinQuads(
  out: Float32Array,
  floatOffset: number,
  centerX: number,
  centerZ: number,
  terrain: TerrainView,
): number {
  let cursor = floatOffset;

  // 1. Two terrain-draped diagonal chalk strokes forming an X.
  const diagonals: ReadonlyArray<readonly [number, number]> = [
    [1, 1],
    [1, -1],
  ];
  const diagReach = X_HALF_LEN * Math.SQRT1_2;
  for (const [sx, sz] of diagonals) {
    const startX = centerX - sx * diagReach;
    const startZ = centerZ - sz * diagReach;
    const endX = centerX + sx * diagReach;
    const endZ = centerZ + sz * diagReach;
    for (let s = 0; s < X_SUBSEGMENTS; s += 1) {
      const t0 = s / X_SUBSEGMENTS;
      const t1 = (s + 1) / X_SUBSEGMENTS;
      cursor = writeDrapedQuad(
        out,
        cursor,
        startX + (endX - startX) * t0,
        startZ + (endZ - startZ) * t0,
        startX + (endX - startX) * t1,
        startZ + (endZ - startZ) * t1,
        X_HALF_WIDTH,
        terrain,
      );
    }
  }

  // 2. Broken chalk circle framing the X.
  const step = (Math.PI * 2) / RING_DASH_COUNT;
  for (let i = 0; i < RING_DASH_COUNT; i += 1) {
    const a0 = i * step + 0.14;
    const a1 = a0 + step * RING_DASH_FRAC;
    const x0 = centerX + Math.cos(a0) * RING_RADIUS;
    const z0 = centerZ + Math.sin(a0) * RING_RADIUS;
    const x1 = centerX + Math.cos(a1) * RING_RADIUS;
    const z1 = centerZ + Math.sin(a1) * RING_RADIUS;
    cursor = writeDrapedQuad(out, cursor, x0, z0, x1, z1, RING_HALF_WIDTH, terrain);
  }

  return cursor;
}

/**
 * Renders player-placed client-only chalk map pins draped onto the terrain (#80).
 *
 * Preallocates one fixed-capacity `BufferGeometry` + `BufferAttribute` (up to `MAX_MAP_PINS`)
 * and one fixed pool of `MAX_MAP_PINS` badge sprites so placing, removing, clearing, and
 * re-draping pins across craters keeps the WebGL buffer count strictly flat.
 */
export function createMapPinOverlay(): MapPinOverlayHandle {
  const group = new THREE.Group();
  group.name = 'map-pin-overlay';

  const positionArray = new Float32Array(MAX_VERTS * 3);
  const positionAttr = new THREE.BufferAttribute(positionArray, 3);
  positionAttr.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', positionAttr);
  geometry.setDrawRange(0, 0);

  const material = new THREE.MeshBasicMaterial({
    color: CHALK_COLOR,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const chalkMesh = new THREE.Mesh(geometry, material);
  chalkMesh.name = 'map-pin-chalk-marks';
  chalkMesh.renderOrder = OVERLAY_RENDER_ORDER.mapPinMark;
  chalkMesh.frustumCulled = false;
  chalkMesh.visible = false;
  group.add(chalkMesh);

  const badgeGroup = new THREE.Group();
  badgeGroup.name = 'map-pin-badges';
  group.add(badgeGroup);

  const badgeSlots: BadgeSlot[] = [];
  for (let i = 0; i < MAX_MAP_PINS; i += 1) {
    const slot = createBadgeSlot(i);
    badgeSlots.push(slot);
    badgeGroup.add(slot.sprite);
  }

  let currentPins: MapPin[] = [];
  const boundingBox = new THREE.Box3();
  const boundingSphere = new THREE.Sphere();
  const scratchPoint = new THREE.Vector3();

  const rebuildFromTerrain = (terrain: TerrainView): void => {
    const count = Math.min(currentPins.length, MAX_MAP_PINS);
    let floatCursor = 0;

    for (let i = 0; i < count; i += 1) {
      const pin = currentPins[i]!;
      floatCursor = writeChalkPinQuads(
        positionArray,
        floatCursor,
        pin.position.x,
        pin.position.z,
        terrain,
      );

      const slot = badgeSlots[i]!;
      const label = `T${pin.turnPlaced}`;
      if (slot.canvas && slot.texture && slot.lastTurn !== pin.turnPlaced) {
        drawPinBadgeCanvas(slot.canvas, label);
        slot.texture.needsUpdate = true;
        slot.lastTurn = pin.turnPlaced;
      }
      const groundY = sampleRenderTerrainHeight(terrain, pin.position.x, pin.position.z);
      slot.sprite.position.set(pin.position.x, groundY + BADGE_Y_OFFSET, pin.position.z);
      slot.sprite.userData = {
        pinId: pin.id,
        turnPlaced: pin.turnPlaced,
        label,
      };
      slot.sprite.visible = true;
    }

    for (let i = count; i < MAX_MAP_PINS; i += 1) {
      badgeSlots[i]!.sprite.visible = false;
    }

    const vertCount = Math.floor(floatCursor / 3);
    geometry.setDrawRange(0, vertCount);
    chalkMesh.visible = vertCount > 0;

    positionAttr.clearUpdateRanges();
    if (floatCursor > 0) {
      positionAttr.addUpdateRange(0, floatCursor);
      positionAttr.needsUpdate = true;
    }

    boundingBox.makeEmpty();
    for (let v = 0; v < vertCount; v += 1) {
      scratchPoint.set(
        positionArray[v * 3]!,
        positionArray[v * 3 + 1]!,
        positionArray[v * 3 + 2]!,
      );
      boundingBox.expandByPoint(scratchPoint);
    }
    geometry.boundingBox = boundingBox;
    if (boundingBox.isEmpty()) {
      boundingSphere.makeEmpty();
    } else {
      boundingBox.getBoundingSphere(boundingSphere);
    }
    geometry.boundingSphere = boundingSphere;
  };

  return {
    group,
    chalkMesh,
    badgeSprites: badgeSlots.map((s) => s.sprite),

    sync(pins: readonly MapPin[], terrain: TerrainView): void {
      currentPins = pins.slice(0, MAX_MAP_PINS).map((p) => ({
        id: p.id,
        position: { x: p.position.x, z: p.position.z },
        turnPlaced: p.turnPlaced,
      }));
      rebuildFromTerrain(terrain);
    },

    drapeOnTerrain(terrain: TerrainView): void {
      if (currentPins.length === 0) return;
      rebuildFromTerrain(terrain);
    },

    getVisibleBadgeCount(): number {
      let n = 0;
      for (const slot of badgeSlots) {
        if (slot.sprite.visible) n += 1;
      }
      return n;
    },

    dispose(): void {
      geometry.dispose();
      material.dispose();
      for (const slot of badgeSlots) {
        slot.texture?.dispose();
        slot.material.dispose();
      }
      group.clear();
      currentPins = [];
    },
  };
}
