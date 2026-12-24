import * as THREE from 'three';
import type { InteractionState } from '../contracts/client';
import {
  BATTLEFIELD_CONFIG,
  type FactionView,
  type FriendlyUnitView,
  type ScootField,
  type RadarMaskingReadout,
  type ScootPathSample,
  type SteepEdge,
  type TerrainView,
  type UnitMovedEvent,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import { OVERLAY_RENDER_ORDER } from './origin-zone-overlay';
import { sampleRenderTerrainHeight } from './unit-mesh';
import { writeDynamicPositions } from './dynamic-geometry';

export interface FriendlyClearanceRingState {
  readonly visible: boolean;
  readonly colorHex: string;
  readonly opacity: number;
  readonly isMintCleared: boolean;
  readonly showLockResetLabel: boolean;
}

export interface ScootOverlayHandle {
  readonly group: THREE.Group;
  readonly footprintGroup: THREE.Group;
  readonly clearanceRingGroup: THREE.Group;
  readonly clearanceRingLine: THREE.LineSegments;
  readonly clearanceLabelSprite: THREE.Sprite;
  readonly pinnedGroup: THREE.Group;
  readonly footprintFillMesh: THREE.Mesh;
  readonly perimeterLine: THREE.LineSegments;
  readonly roughHatchLine: THREE.LineSegments;
  readonly steepBlockerLine: THREE.LineSegments;
  readonly hoverPathLine: THREE.Line;
  readonly destinationRing: THREE.Mesh;
  readonly budgetReadoutSprite: THREE.Sprite;
  sync(view: FactionView, interactionState: InteractionState | null): void;
  setActiveScootVisible(visible: boolean): void;
  dispose(): void;
}

const HALF_WORLD = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
const CELL_SIZE = BATTLEFIELD_CONFIG.cellSizeMeters;
const GRID_CELLS = BATTLEFIELD_CONFIG.gridCells;
const PLAYABLE_MIN_CELL = Math.round((BATTLEFIELD_CONFIG.playableMinCoord + HALF_WORLD) / CELL_SIZE);
const PLAYABLE_MAX_CELL = Math.round((BATTLEFIELD_CONFIG.playableMaxCoord + HALF_WORLD) / CELL_SIZE) - 1;
const BUDGET_EPS = 1e-4;

const FOOTPRINT_CYAN = '#22d3ee';
const PERIMETER_CYAN = '#5eead4';
const ROUGH_HATCH_AMBER = '#f59e0b';
const STEEP_RED = '#f87171';
const PATH_CYAN = '#38bdf8';
const PATH_MINT_CLEAR = '#34d399';
const PINNED_RED = '#ef4444';
const PLAYABLE_MIN_COORD = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX_COORD = BATTLEFIELD_CONFIG.playableMaxCoord;

/**
 * Resolves visual state for the active shooter's zero-fill friendly scoot-clearance ring
 * centered on `unit.lastFiredPosition` (ADR-0002, #39 AC4):
 * - Cyan (`#22d3ee`) while `Exposed` (`!unit.lockResetCleared`).
 * - Shifts to Mint Green (`#34d399`) with `Lock Reset ✓` label when a hovered Scoot clears lock.
 * - Fades subtly in Scoot mode and hides in Aim mode once the Unit has already cleared lock.
 */
export function resolveFriendlyClearanceRingState(
  unit: FriendlyUnitView | null,
  interactionState: InteractionState | null,
  matchEnded: boolean,
): FriendlyClearanceRingState {
  if (
    !unit ||
    unit.destroyed ||
    unit.lastFiredPosition === null ||
    matchEnded ||
    (interactionState !== null && interactionState.playbackPhase !== 'idle')
  ) {
    return {
      visible: false,
      colorHex: FOOTPRINT_CYAN,
      opacity: 0,
      isMintCleared: false,
      showLockResetLabel: false,
    };
  }

  const isScootMode = interactionState?.mode === 'scoot';
  const hoveredClears =
    isScootMode &&
    interactionState?.hoveredScootPath?.valid === true &&
    interactionState.hoveredScootPath.clearsScootLock;

  if (unit.lockResetCleared) {
    // Fades softly once cleared (kept faint in Scoot mode for spatial reference, hidden in Aim mode)
    return {
      visible: isScootMode,
      colorHex: PATH_MINT_CLEAR,
      opacity: isScootMode ? 0.22 : 0,
      isMintCleared: true,
      showLockResetLabel: false,
    };
  }

  if (hoveredClears) {
    return {
      visible: true,
      colorHex: PATH_MINT_CLEAR,
      opacity: 0.96,
      isMintCleared: true,
      showLockResetLabel: true,
    };
  }

  return {
    visible: true,
    colorHex: FOOTPRINT_CYAN,
    opacity: 0.86,
    isMintCleared: false,
    showLockResetLabel: false,
  };
}

/**
 * Generates terrain-draped dashed perimeter segments for the friendly scoot-clearance ring
 * (strictly zero-fill, centered on the friendly Unit's own `lastFiredPosition`, clipped inside playable bounds).
 */
export function buildFriendlyClearanceRingPositions(
  center: Vec2,
  radiusMeters: number,
  terrain: TerrainView,
  yOffset = 0.32,
): Float32Array {
  const coords: number[] = [];
  const dashCount = Math.max(24, Math.round((2 * Math.PI * radiusMeters) / 3.4));
  const step = (Math.PI * 2) / dashCount;
  const dashFrac = 0.56;
  const subSteps = 2;

  for (let i = 0; i < dashCount; i += 1) {
    const aStart = i * step;
    const aEnd = aStart + step * dashFrac;
    for (let s = 0; s < subSteps; s += 1) {
      const a0 = aStart + ((aEnd - aStart) * s) / subSteps;
      const a1 = aStart + ((aEnd - aStart) * (s + 1)) / subSteps;
      const x0 = center.x + Math.cos(a0) * radiusMeters;
      const z0 = center.z + Math.sin(a0) * radiusMeters;
      const x1 = center.x + Math.cos(a1) * radiusMeters;
      const z1 = center.z + Math.sin(a1) * radiusMeters;
      if (
        x0 < PLAYABLE_MIN_COORD ||
        x0 > PLAYABLE_MAX_COORD ||
        z0 < PLAYABLE_MIN_COORD ||
        z0 > PLAYABLE_MAX_COORD ||
        x1 < PLAYABLE_MIN_COORD ||
        x1 > PLAYABLE_MAX_COORD ||
        z1 < PLAYABLE_MIN_COORD ||
        z1 > PLAYABLE_MAX_COORD
      ) {
        continue;
      }
      const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
      const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
      coords.push(x0, y0, z0, x1, y1, z1);
    }
  }

  return new Float32Array(coords);
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')
  );
}

/**
 * Triangulates reachable Movement Budget cells (`costGrid[idx] <= reachBudgetMeters`, one Command Pip top-up included)
 * into terrain-draped triangles (`u + v <= 1` parity) elevated slightly above the surface.
 */
export function buildScootFootprintFillPositions(
  field: ScootField,
  terrain: TerrainView,
  yOffset = 0.14,
): Float32Array {
  const limit = field.reachBudgetMeters + BUDGET_EPS;
  const coords: number[] = [];

  for (let iz = PLAYABLE_MIN_CELL; iz <= PLAYABLE_MAX_CELL; iz += 1) {
    const row = iz * GRID_CELLS;
    const z0 = -HALF_WORLD + iz * CELL_SIZE;
    const z1 = z0 + CELL_SIZE;
    for (let ix = PLAYABLE_MIN_CELL; ix <= PLAYABLE_MAX_CELL; ix += 1) {
      const cost = field.costGrid[row + ix] ?? Number.POSITIVE_INFINITY;
      if (cost > limit) continue;

      const x0 = -HALF_WORLD + ix * CELL_SIZE;
      const x1 = x0 + CELL_SIZE;
      const ha = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
      const hd = sampleRenderTerrainHeight(terrain, x1, z0) + yOffset;
      const hb = sampleRenderTerrainHeight(terrain, x0, z1) + yOffset;
      const hc = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;

      // Exact u + v <= 1 split matching terrain triangulation: (a, b, d) and (b, c, d)
      coords.push(x0, ha, z0, x0, hb, z1, x1, hd, z0);
      coords.push(x0, hb, z1, x1, hc, z1, x1, hd, z0);
    }
  }

  return new Float32Array(coords);
}

/**
 * Builds terrain-draped `LineSegments` along every closed perimeter loop in `field.perimeterPolylines`.
 */
export function buildScootPerimeterPositions(
  field: ScootField,
  terrain: TerrainView,
  yOffset = 0.26,
): Float32Array {
  const coords: number[] = [];
  for (const poly of field.perimeterPolylines) {
    for (let i = 1; i < poly.length; i += 1) {
      const a = poly[i - 1]!;
      const b = poly[i]!;
      const horiz = Math.hypot(b.x - a.x, b.z - a.z);
      const subSegs = Math.max(1, Math.round(horiz / CELL_SIZE));
      for (let s = 0; s < subSegs; s += 1) {
        const t0 = s / subSegs;
        const t1 = (s + 1) / subSegs;
        const x0 = a.x + (b.x - a.x) * t0;
        const z0 = a.z + (b.z - a.z) * t0;
        const x1 = a.x + (b.x - a.x) * t1;
        const z1 = a.z + (b.z - a.z) * t1;
        const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
        const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
        coords.push(x0, y0, z0, x1, y1, z1);
      }
    }
  }
  return new Float32Array(coords);
}

/**
 * Generates crisp diagonal hatching lines across reachable rough cratered cells (`roughMask[idx] === 1`)
 * signaling `1.75×` rough-ground Movement Budget cost.
 */
export function buildRoughHatchPositions(
  field: ScootField,
  terrain: TerrainView,
  yOffset = 0.22,
): Float32Array {
  const limit = field.reachBudgetMeters + BUDGET_EPS;
  const coords: number[] = [];
  const inset = 0.28;

  for (let iz = PLAYABLE_MIN_CELL; iz <= PLAYABLE_MAX_CELL; iz += 1) {
    const row = iz * GRID_CELLS;
    const z0 = -HALF_WORLD + iz * CELL_SIZE;
    const z1 = z0 + CELL_SIZE;
    for (let ix = PLAYABLE_MIN_CELL; ix <= PLAYABLE_MAX_CELL; ix += 1) {
      const idx = row + ix;
      if (field.roughMask[idx] !== 1) continue;
      if ((field.costGrid[idx] ?? Number.POSITIVE_INFINITY) > limit) continue;

      const x0 = -HALF_WORLD + ix * CELL_SIZE;
      const x1 = x0 + CELL_SIZE;
      // Primary diagonal slash across the rough cell
      const ax = x0 + inset;
      const az = z0 + inset;
      const bx = x1 - inset;
      const bz = z1 - inset;
      const ay = sampleRenderTerrainHeight(terrain, ax, az) + yOffset;
      const by = sampleRenderTerrainHeight(terrain, bx, bz) + yOffset;
      coords.push(ax, ay, az, bx, by, bz);

      // Shorter perpendicular cross-tick for dense readability on slopes
      const cx = x0 + inset;
      const cz = z1 - inset;
      const dx = x1 - inset;
      const dz = z0 + inset;
      const cy = sampleRenderTerrainHeight(terrain, cx, cz) + yOffset;
      const dy = sampleRenderTerrainHeight(terrain, dx, dz) + yOffset;
      coords.push(cx, cy, cz, dx, dy, dz);
    }
  }

  return new Float32Array(coords);
}

/**
 * Generates steep `> 32°` blocker edge bars + outward hash ticks along every `SteepEdge`.
 */
export function buildSteepBlockerTickPositions(
  steepEdges: readonly SteepEdge[],
  terrain: TerrainView,
  yOffset = 0.3,
): Float32Array {
  const coords: number[] = [];
  const tickLen = 0.65;

  for (const edge of steepEdges) {
    const ax = edge.a.x;
    const az = edge.a.z;
    const bx = edge.b.x;
    const bz = edge.b.z;
    const ay = sampleRenderTerrainHeight(terrain, ax, az) + yOffset;
    const by = sampleRenderTerrainHeight(terrain, bx, bz) + yOffset;

    // Edge bar along steep boundary
    coords.push(ax, ay, az, bx, by, bz);

    // Outward normal (to the left of clockwise edge a->b points outward into the steep cell)
    const edx = bx - ax;
    const edz = bz - az;
    const len = Math.hypot(edx, edz);
    if (len > 1e-4) {
      const nx = edz / len;
      const nz = -edx / len;
      const mx = 0.5 * (ax + bx);
      const mz = 0.5 * (az + bz);
      const my = sampleRenderTerrainHeight(terrain, mx, mz) + yOffset;
      const tx = mx + nx * tickLen;
      const tz = mz + nz * tickLen;
      const ty = sampleRenderTerrainHeight(terrain, tx, tz) + yOffset + 0.08;
      coords.push(mx, my, mz, tx, ty, tz);
    }
  }

  return new Float32Array(coords);
}

/**
 * Drapes live hover Scoot path waypoints slightly above terrain for crisp readability.
 */
export function buildScootPathPositions(
  sample: ScootPathSample | null,
  terrain: TerrainView,
  yOffset = 0.36,
): Float32Array {
  if (!sample || !sample.valid || sample.waypoints.length < 2) {
    return new Float32Array(0);
  }
  const out = new Float32Array(sample.waypoints.length * 3);
  for (let i = 0; i < sample.waypoints.length; i += 1) {
    const wp = sample.waypoints[i]!;
    out[i * 3] = wp.x;
    out[i * 3 + 1] = sampleRenderTerrainHeight(terrain, wp.x, wp.z) + yOffset;
    out[i * 3 + 2] = wp.z;
  }
  return out;
}

/**
 * What the hovered Scoot costs in Command Pips, the Movement Budget it leaves, and the Radar Masking
 * where it ends, if there is any that the enemy radar does not see past this turn (issues #106 and #107).
 */
export function formatRemainingBudgetLabel(
  sample: ScootPathSample,
  masking: RadarMaskingReadout | null = null,
): string {
  const left = Math.max(0, Math.round(sample.remainingBudgetMeters));
  const text = `${sample.commandPipCost} ◆ · ${left}m left`;
  const label = sample.clearsScootLock ? `${text} · ✓` : text;
  if (!masking) return label;
  const cover = [];
  if (masking.inChaff) cover.push('Chaff');
  if (masking.cover !== 'exposed' && !masking.defeatedByOverclock) {
    cover.push(masking.cover === 'masked' ? 'Masked' : 'Partial cover');
  }
  return [label, ...cover].join(' · ');
}

/**
 * Samples smoothly interpolated world position and travel heading along a `UnitMovedEvent`'s waypoints.
 */
export function sampleMoveEventPose(
  event: UnitMovedEvent,
  elapsedSec: number,
): { readonly position: Vec3; readonly headingRad: number } {
  const waypoints = event.waypoints;
  if (waypoints.length === 0) {
    return { position: { x: 0, y: 0, z: 0 }, headingRad: 0 };
  }
  if (waypoints.length === 1) {
    return { position: waypoints[0]!, headingRad: 0 };
  }

  const rawT =
    event.durationSec > 1e-5 ? Math.max(0, Math.min(1, (elapsedSec - event.timeSec) / event.durationSec)) : 1;
  // Gentle ease-in-out cubic blend on short tabletop scoots
  const u = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;

  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 1; i < waypoints.length; i += 1) {
    const a = waypoints[i - 1]!;
    const b = waypoints[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    segLengths.push(len);
    totalLen += len;
  }

  if (totalLen <= 1e-5) {
    return { position: waypoints[waypoints.length - 1]!, headingRad: 0 };
  }

  const targetDist = u * totalLen;
  let accum = 0;
  for (let i = 0; i < segLengths.length; i += 1) {
    const segLen = segLengths[i]!;
    const a = waypoints[i]!;
    const b = waypoints[i + 1]!;
    if (accum + segLen >= targetDist || i === segLengths.length - 1) {
      const localT = segLen > 1e-6 ? Math.max(0, Math.min(1, (targetDist - accum) / segLen)) : 1;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const headingRad = Math.hypot(dx, dz) > 1e-5 ? Math.atan2(dx, -dz) : 0;
      return {
        position: {
          x: a.x + dx * localT,
          y: a.y + (b.y - a.y) * localT,
          z: a.z + dz * localT,
        },
        headingRad,
      };
    }
    accum += segLen;
  }

  const last = waypoints[waypoints.length - 1]!;
  return { position: last, headingRad: 0 };
}

function createPillTexture(
  text: string,
  borderColor: string,
  textColor: string,
  width = 256,
  height = 68,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined' || isJsdomEnvironment()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, width, height);
  const pad = 6;
  const w = width - pad * 2;
  const h = height - pad * 2;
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

  ctx.fillStyle = 'rgba(12, 18, 28, 0.90)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

interface PinnedMarkerEntry {
  readonly group: THREE.Group;
  readonly ring: THREE.Mesh;
  readonly badge: THREE.Sprite;
  dispose(): void;
}

function createPinnedMarker(unitId: string, sharedTexture: THREE.CanvasTexture | null): PinnedMarkerEntry {
  const group = new THREE.Group();
  group.name = `pinned-marker-${unitId}`;

  const ringGeo = new THREE.RingGeometry(3.35, 3.95, 32);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: PINNED_RED,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.name = `pinned-ring-${unitId}`;
  ring.position.y = 0.24;
  ring.renderOrder = 6;
  group.add(ring);

  const spriteMat = new THREE.SpriteMaterial({
    map: sharedTexture,
    color: sharedTexture ? '#ffffff' : PINNED_RED,
    transparent: true,
    opacity: 0.96,
    depthTest: false,
    depthWrite: false,
  });
  const badge = new THREE.Sprite(spriteMat);
  badge.name = `pinned-badge-${unitId}`;
  badge.userData.label = 'PINNED';
  badge.position.set(0, 5.2, 0);
  badge.scale.set(6.2, 1.85, 1);
  badge.renderOrder = OVERLAY_RENDER_ORDER.pinnedBadge;
  group.add(badge);

  return {
    group,
    ring,
    badge,
    dispose(): void {
      ringGeo.dispose();
      ringMat.dispose();
      spriteMat.dispose();
    },
  };
}

/**
 * Renders contextual Scoot-mode overlays (reachable Movement Budget footprint,
 * rough-terrain `1.75×` hatching, steep `> 32°` blocker ticks, live hover path,
 * and remaining-budget readout) alongside persistent `PINNED` diorama rings/badges.
 */
export function createScootOverlay(): ScootOverlayHandle {
  const group = new THREE.Group();
  group.name = 'scoot-overlay-root';

  const footprintGroup = new THREE.Group();
  footprintGroup.name = 'scoot-footprint-group';
  footprintGroup.visible = false;
  group.add(footprintGroup);

  // Zero-fill Cyan->Mint friendly scoot-clearance ring centered strictly on own lastFiredPosition (ADR-0002)
  const clearanceRingGroup = new THREE.Group();
  clearanceRingGroup.name = 'friendly-scoot-clearance-group';
  clearanceRingGroup.visible = false;
  group.add(clearanceRingGroup);

  const clearanceRingGeo = new THREE.BufferGeometry();
  writeDynamicPositions(clearanceRingGeo, new Float32Array(0));
  const clearanceRingMat = new THREE.LineBasicMaterial({
    color: FOOTPRINT_CYAN,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
  });
  const clearanceRingLine = new THREE.LineSegments(clearanceRingGeo, clearanceRingMat);
  clearanceRingLine.name = 'friendly-scoot-clearance-ring';
  clearanceRingLine.renderOrder = OVERLAY_RENDER_ORDER.scootClearanceRing;
  clearanceRingGroup.add(clearanceRingLine);

  const clearanceTexture = createPillTexture(
    'Lock Reset ✓',
    'rgba(52, 211, 153, 0.94)',
    '#a7f3d0',
    264,
    68,
  );
  const clearanceLabelMat = new THREE.SpriteMaterial({
    map: clearanceTexture,
    color: clearanceTexture ? '#ffffff' : PATH_MINT_CLEAR,
    transparent: true,
    opacity: 0.96,
    depthTest: false,
    depthWrite: false,
  });
  const clearanceLabelSprite = new THREE.Sprite(clearanceLabelMat);
  clearanceLabelSprite.name = 'friendly-lock-reset-badge';
  clearanceLabelSprite.userData.label = 'Lock Reset ✓';
  clearanceLabelSprite.scale.set(9.2, 2.35, 1);
  clearanceLabelSprite.renderOrder = OVERLAY_RENDER_ORDER.scootBudgetBadge;
  clearanceLabelSprite.visible = false;
  clearanceRingGroup.add(clearanceLabelSprite);

  const pinnedGroup = new THREE.Group();
  pinnedGroup.name = 'scoot-pinned-group';
  group.add(pinnedGroup);

  // 1. Soft translucent Cyan reachable footprint fill (<= 15% alpha so contours stay crisp)
  const fillGeo = new THREE.BufferGeometry();
  writeDynamicPositions(fillGeo, new Float32Array(0));
  const fillMat = new THREE.MeshBasicMaterial({
    color: FOOTPRINT_CYAN,
    transparent: true,
    opacity: 0.14,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const footprintFillMesh = new THREE.Mesh(fillGeo, fillMat);
  footprintFillMesh.name = 'scoot-footprint-fill';
  footprintFillMesh.renderOrder = OVERLAY_RENDER_ORDER.scootFootprintFill;
  footprintGroup.add(footprintFillMesh);

  // 2. Crisp draped Cyan-Mint reachable perimeter ribbon
  const perimeterGeo = new THREE.BufferGeometry();
  writeDynamicPositions(perimeterGeo, new Float32Array(0));
  const perimeterMat = new THREE.LineBasicMaterial({
    color: PERIMETER_CYAN,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const perimeterLine = new THREE.LineSegments(perimeterGeo, perimeterMat);
  perimeterLine.name = 'scoot-footprint-perimeter';
  perimeterLine.renderOrder = OVERLAY_RENDER_ORDER.scootPerimeter;
  footprintGroup.add(perimeterLine);

  // 3. Rough Crater terrain diagonal hatching (1.75x cost)
  const roughGeo = new THREE.BufferGeometry();
  writeDynamicPositions(roughGeo, new Float32Array(0));
  const roughMat = new THREE.LineBasicMaterial({
    color: ROUGH_HATCH_AMBER,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
  });
  const roughHatchLine = new THREE.LineSegments(roughGeo, roughMat);
  roughHatchLine.name = 'scoot-rough-hatching';
  roughHatchLine.renderOrder = OVERLAY_RENDER_ORDER.scootPerimeter;
  footprintGroup.add(roughHatchLine);

  // 4. Steep > 32° blocker ticks
  const steepGeo = new THREE.BufferGeometry();
  writeDynamicPositions(steepGeo, new Float32Array(0));
  const steepMat = new THREE.LineBasicMaterial({
    color: STEEP_RED,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });
  const steepBlockerLine = new THREE.LineSegments(steepGeo, steepMat);
  steepBlockerLine.name = 'scoot-steep-blockers';
  steepBlockerLine.renderOrder = OVERLAY_RENDER_ORDER.scootPerimeter;
  footprintGroup.add(steepBlockerLine);

  // 5. Live hovered path line + destination ring + remaining-budget sprite readout
  const pathGeo = new THREE.BufferGeometry();
  writeDynamicPositions(pathGeo, new Float32Array(0));
  const pathMat = new THREE.LineBasicMaterial({
    color: PATH_CYAN,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });
  const hoverPathLine = new THREE.Line(pathGeo, pathMat);
  hoverPathLine.name = 'scoot-hover-path';
  hoverPathLine.renderOrder = OVERLAY_RENDER_ORDER.scootHoverPath;
  hoverPathLine.visible = false;
  footprintGroup.add(hoverPathLine);

  const destRingGeo = new THREE.RingGeometry(1.1, 1.65, 24);
  destRingGeo.rotateX(-Math.PI / 2);
  const destRingMat = new THREE.MeshBasicMaterial({
    color: PATH_CYAN,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const destinationRing = new THREE.Mesh(destRingGeo, destRingMat);
  destinationRing.name = 'scoot-hover-destination';
  destinationRing.renderOrder = OVERLAY_RENDER_ORDER.scootHoverPath;
  destinationRing.visible = false;
  footprintGroup.add(destinationRing);

  const budgetSpriteMat = new THREE.SpriteMaterial({
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
  });
  const budgetReadoutSprite = new THREE.Sprite(budgetSpriteMat);
  budgetReadoutSprite.name = 'scoot-budget-readout';
  budgetReadoutSprite.scale.set(8.6, 2.3, 1);
  budgetReadoutSprite.renderOrder = OVERLAY_RENDER_ORDER.scootBudgetBadge;
  budgetReadoutSprite.visible = false;
  footprintGroup.add(budgetReadoutSprite);

  const pinnedTexture = createPillTexture('PINNED', 'rgba(248, 113, 113, 0.95)', '#fecaca', 224, 68);
  const pinnedMarkers = new Map<string, PinnedMarkerEntry>();

  let lastFieldRef: ScootField | null = null;
  let lastClearanceRingKey: string | null = null;
  let lastClearanceRingHeights: Float32Array | null = null;
  let lastBudgetLabel: string | null = null;
  let budgetTexture: THREE.CanvasTexture | null = null;

  // Reuses each geometry's preallocated position attribute (no per-update GL buffer leak).
  const updateBuffer = (geo: THREE.BufferGeometry, data: Float32Array): void => {
    writeDynamicPositions(geo, data);
  };

  const syncPinnedMarkers = (units: readonly FriendlyUnitView[], terrain: TerrainView): void => {
    const activePinnedIds = new Set<string>();
    for (const unit of units) {
      if (unit.destroyed || !unit.isPinned) continue;
      activePinnedIds.add(unit.id);
      let entry = pinnedMarkers.get(unit.id);
      if (!entry) {
        entry = createPinnedMarker(unit.id, pinnedTexture);
        pinnedMarkers.set(unit.id, entry);
        pinnedGroup.add(entry.group);
      }
      const y = sampleRenderTerrainHeight(terrain, unit.position.x, unit.position.z);
      entry.group.position.set(unit.position.x, y, unit.position.z);
      entry.group.visible = true;
    }

    for (const [id, entry] of pinnedMarkers.entries()) {
      if (!activePinnedIds.has(id)) {
        pinnedGroup.remove(entry.group);
        entry.dispose();
        pinnedMarkers.delete(id);
      }
    }
  };

  return {
    group,
    footprintGroup,
    clearanceRingGroup,
    clearanceRingLine,
    clearanceLabelSprite,
    pinnedGroup,
    footprintFillMesh,
    perimeterLine,
    roughHatchLine,
    steepBlockerLine,
    hoverPathLine,
    destinationRing,
    budgetReadoutSprite,

    sync(view: FactionView, interactionState: InteractionState | null): void {
      syncPinnedMarkers(view.friendlyUnits, view.terrain);

      // Zero-fill friendly scoot-clearance ring centered strictly on the active/selected friendly Unit's own lastFiredPosition
      const selectedId =
        interactionState?.selectedUnitId ??
        view.friendlyUnits.find((u) => !u.destroyed)?.id ??
        null;
      const selectedUnit =
        view.friendlyUnits.find((u) => u.id === selectedId && !u.destroyed) ?? null;
      const ringState = resolveFriendlyClearanceRingState(
        selectedUnit,
        interactionState,
        view.matchOutcome !== null,
      );
      if (ringState.visible && selectedUnit && selectedUnit.lastFiredPosition) {
        clearanceRingGroup.visible = true;
        clearanceRingMat.color.set(ringState.colorHex);
        clearanceRingMat.opacity = ringState.opacity;
        const ringKey = `${selectedUnit.lastFiredPosition.x},${selectedUnit.lastFiredPosition.z},${selectedUnit.scootClearanceRadiusMeters}`;
        if (ringKey !== lastClearanceRingKey || view.terrain.heights !== lastClearanceRingHeights) {
          lastClearanceRingKey = ringKey;
          lastClearanceRingHeights = view.terrain.heights;
          updateBuffer(
            clearanceRingGeo,
            buildFriendlyClearanceRingPositions(
              selectedUnit.lastFiredPosition,
              selectedUnit.scootClearanceRadiusMeters,
              view.terrain,
            ),
          );
        }
        if (ringState.showLockResetLabel) {
          const rimX = selectedUnit.lastFiredPosition.x;
          const rimZ = Math.max(
            PLAYABLE_MIN_COORD + 4,
            Math.min(
              PLAYABLE_MAX_COORD - 4,
              selectedUnit.lastFiredPosition.z - selectedUnit.scootClearanceRadiusMeters,
            ),
          );
          const rimY = sampleRenderTerrainHeight(view.terrain, rimX, rimZ);
          clearanceLabelSprite.position.set(rimX, rimY + 3.4, rimZ);
          clearanceLabelSprite.visible = true;
        } else {
          clearanceLabelSprite.visible = false;
        }
      } else {
        clearanceRingGroup.visible = false;
        clearanceLabelSprite.visible = false;
      }

      const showScoot =
        interactionState !== null &&
        interactionState.mode === 'scoot' &&
        interactionState.playbackPhase === 'idle' &&
        view.matchOutcome === null &&
        interactionState.scootField !== null;

      if (!showScoot || !interactionState.scootField) {
        footprintGroup.visible = false;
        hoverPathLine.visible = false;
        destinationRing.visible = false;
        budgetReadoutSprite.visible = false;
        lastFieldRef = null;
        return;
      }

      const field = interactionState.scootField;
      footprintGroup.visible = true;

      if (field !== lastFieldRef) {
        lastFieldRef = field;
        const hasReachableFootprint = !field.isPinned && field.reachBudgetMeters > 0;
        updateBuffer(
          fillGeo,
          hasReachableFootprint ? buildScootFootprintFillPositions(field, view.terrain) : new Float32Array(0),
        );
        updateBuffer(
          perimeterGeo,
          hasReachableFootprint ? buildScootPerimeterPositions(field, view.terrain) : new Float32Array(0),
        );
        updateBuffer(
          roughGeo,
          hasReachableFootprint ? buildRoughHatchPositions(field, view.terrain) : new Float32Array(0),
        );
        updateBuffer(steepGeo, buildSteepBlockerTickPositions(field.steepEdges, view.terrain));
      }

      const sample = interactionState.hoveredScootPath;
      if (sample && sample.valid && sample.waypoints.length >= 2 && !field.isPinned) {
        const pathPositions = buildScootPathPositions(sample, view.terrain);
        updateBuffer(pathGeo, pathPositions);
        const accent = sample.clearsScootLock ? PATH_MINT_CLEAR : PATH_CYAN;
        pathMat.color.set(accent);
        destRingMat.color.set(accent);
        hoverPathLine.visible = true;

        const dest = sample.waypoints[sample.waypoints.length - 1]!;
        const destY = sampleRenderTerrainHeight(view.terrain, dest.x, dest.z);
        destinationRing.position.set(dest.x, destY + 0.34, dest.z);
        destinationRing.visible = true;

        const label = formatRemainingBudgetLabel(sample, interactionState.hoveredRadarMasking ?? null);
        // The plain readout is at most 21 characters; cover needs a longer pill.
        const pillWidth = label.length > 21 ? 430 : 280;
        if (label !== lastBudgetLabel) {
          lastBudgetLabel = label;
          budgetTexture?.dispose();
          budgetTexture = createPillTexture(
            label,
            sample.clearsScootLock ? 'rgba(52, 211, 153, 0.92)' : 'rgba(56, 189, 248, 0.92)',
            sample.clearsScootLock ? '#a7f3d0' : '#bae6fd',
            pillWidth,
            68,
          );
          budgetSpriteMat.map = budgetTexture;
          budgetSpriteMat.needsUpdate = true;
        }
        budgetReadoutSprite.scale.set((8.6 * pillWidth) / 280, 2.3, 1);
        budgetReadoutSprite.userData.label = label;
        budgetReadoutSprite.position.set(dest.x, destY + 3.4, dest.z);
        budgetReadoutSprite.visible = true;
      } else {
        hoverPathLine.visible = false;
        destinationRing.visible = false;
        budgetReadoutSprite.visible = false;
      }
    },

    setActiveScootVisible(visible: boolean): void {
      footprintGroup.visible = visible;
      if (!visible) {
        clearanceRingGroup.visible = false;
      }
    },

    dispose(): void {
      clearanceRingGeo.dispose();
      clearanceRingMat.dispose();
      clearanceTexture?.dispose();
      clearanceLabelMat.dispose();
      fillGeo.dispose();
      fillMat.dispose();
      perimeterGeo.dispose();
      perimeterMat.dispose();
      roughGeo.dispose();
      roughMat.dispose();
      steepGeo.dispose();
      steepMat.dispose();
      pathGeo.dispose();
      pathMat.dispose();
      destRingGeo.dispose();
      destRingMat.dispose();
      budgetTexture?.dispose();
      budgetSpriteMat.dispose();
      pinnedTexture?.dispose();
      for (const entry of pinnedMarkers.values()) {
        entry.dispose();
      }
      pinnedMarkers.clear();
    },
  };
}
