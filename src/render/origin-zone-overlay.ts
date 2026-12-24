import * as THREE from 'three';
import {
  BATTLEFIELD_CONFIG,
  hasRadar,
  unitTag,
  type ImpactContactIntel,
  type IntelFreshness,
  type IntelId,
  type OriginZoneIntel,
  type TerrainView,
  type Vec2,
} from '../contracts/sim';
import { coalesceImpactContactBadges } from './impact-contact-overlay';
import { EM_SIGNATURE_COLOR, sampleRenderTerrainHeight } from './unit-mesh';

/**
 * Strict 5-tier diorama overlay render-order hierarchy (#20 Section 7, #39 AC3):
 * 1 (highest): Aiming arc & reticle / Salvo ring
 * 2: Impact Contact pins & coalesced badges
 * 3: Friendly Scoot footprint & zero-fill Cyan->Mint scoot-clearance ring
 * 4: Opposing Origin Zones (MLRS over Howitzer over EM, fresher over staler)
 * 5 (lowest): Deployment Zone & terrain base
 */
export const OVERLAY_RENDER_ORDER = {
  // Tier 5 (lowest)
  deploymentPerimeter: 3,
  deploymentBadge: 10,
  // Tier 4
  originZoneRadar: 4,
  originZoneHowitzer: 5,
  originZoneMlrs: 6,
  originZoneRadarBadge: 11,
  originZoneHowitzerBadge: 12,
  originZoneMlrsBadge: 13,
  // Tier 3
  scootFootprintFill: 7,
  scootPerimeter: 8,
  scootClearanceRing: 9,
  scootHoverPath: 10,
  scootBudgetBadge: 15,
  pinnedBadge: 16,
  // Tier 2
  impactContactRing: 11,
  impactContactBadge: 17,
  // Player chalk map pins (above Origin Zones, below Aiming)
  mapPinMark: 14,
  mapPinBadge: 18,
  // Tier 1 (highest)
  ghostArc: 19,
  salvoRing: 20,
  aimArc: 21,
  aimReticle: 22,
  clipRiskMarker: 23,
} as const;

export interface OriginZoneFreshnessStyle {
  readonly perimeterOpacity: number;
  readonly fillAlpha: number;
}

/**
 * Exact Fresh -> Aging -> Stale visual decay curve (#39 AC3, #20 Section 7):
 * - Fresh (0): 100% perimeter / 14% terrain fill tint
 * - Aging (1-2): 55% perimeter / 5% terrain fill tint
 * - Stale (3+): 25% perimeter / 0% terrain fill tint
 */
export const ORIGIN_ZONE_FRESHNESS_STYLE: Readonly<
  Record<IntelFreshness, OriginZoneFreshnessStyle>
> = {
  fresh: { perimeterOpacity: 1.0, fillAlpha: 0.14 },
  aging: { perimeterOpacity: 0.55, fillAlpha: 0.05 },
  stale: { perimeterOpacity: 0.25, fillAlpha: 0.0 },
};

export const ORIGIN_ZONE_COLORS = {
  howitzer: {
    hex: '#f59e0b',
    border: 'rgba(245, 158, 11, 0.92)',
    text: '#fde68a',
  },
  mlrs: {
    hex: '#f43f5e',
    border: 'rgba(244, 63, 94, 0.94)',
    text: '#fecdd3',
  },
  /** EM Origin Zone of an enemy High-Gain Overclock (issue #112). */
  radar: {
    hex: EM_SIGNATURE_COLOR,
    border: 'rgba(240, 86, 232, 0.94)',
    text: '#fbcffa',
  },
} as const;

/** Per-class place in the Tier-4 order, highest priority first, and the render orders that follow. */
const CLASS_ORDER: Readonly<
  Record<
    OriginZoneIntel['unitClass'],
    { readonly priority: number; readonly line: number; readonly badge: number }
  >
> = {
  mlrs: {
    priority: 0,
    line: OVERLAY_RENDER_ORDER.originZoneMlrs,
    badge: OVERLAY_RENDER_ORDER.originZoneMlrsBadge,
  },
  howitzer: {
    priority: 1,
    line: OVERLAY_RENDER_ORDER.originZoneHowitzer,
    badge: OVERLAY_RENDER_ORDER.originZoneHowitzerBadge,
  },
  radar: {
    priority: 2,
    line: OVERLAY_RENDER_ORDER.originZoneRadar,
    badge: OVERLAY_RENDER_ORDER.originZoneRadarBadge,
  },
};

export interface PlacedOriginZoneBadge {
  readonly zoneId: IntelId;
  readonly unitClass: OriginZoneIntel['unitClass'];
  readonly lockLevel: OriginZoneIntel['lockLevel'];
  readonly freshness: IntelFreshness;
  readonly label: string;
  readonly position: Vec2;
  readonly staggered: boolean;
}

export interface OriginZoneOverlayHandle {
  readonly group: THREE.Group;
  sync(
    zones: readonly OriginZoneIntel[],
    impactContacts: readonly ImpactContactIntel[],
    terrain: TerrainView,
  ): void;
  addLiveOriginZone(
    zone: OriginZoneIntel,
    replacedOriginZoneId: IntelId | null,
    terrain: TerrainView,
  ): void;
  clearOriginZoneById(zoneId: IntelId, terrain: TerrainView): void;
  getZoneCount(): number;
  getPlacedBadges(): readonly PlacedOriginZoneBadge[];
  dispose(): void;
}

const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord;
const BADGE_COLLISION_DISTANCE_METERS = 16;
/** Radius of an EM Origin Zone's inner ring, as a share of the zone. Only the outer ring is the zone's edge. */
const EM_INNER_RING_FRACTION = 0.9;

function isInsidePlayable(x: number, z: number): boolean {
  return x >= PLAYABLE_MIN && x <= PLAYABLE_MAX && z >= PLAYABLE_MIN && z <= PLAYABLE_MAX;
}

function clampPlayable(value: number, inset = 4): number {
  return Math.max(PLAYABLE_MIN + inset, Math.min(PLAYABLE_MAX - inset, value));
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')
  );
}

/**
 * Sorts opposing Origin Zones in strict Tier-4 priority order (highest priority first):
 * 1. MLRS over Howitzer over Radar Truck (EM Origin Zone)
 * 2. Fresher (smaller `ageTurns`) over staler
 * 3. Higher Counter-Battery Lock level first
 * 4. Deterministic ID tiebreaker
 */
export function sortOriginZonesByPriority(
  zones: readonly OriginZoneIntel[],
): OriginZoneIntel[] {
  return [...zones].sort((a, b) => {
    if (a.unitClass !== b.unitClass) {
      return CLASS_ORDER[a.unitClass].priority - CLASS_ORDER[b.unitClass].priority;
    }
    if (a.ageTurns !== b.ageTurns) {
      return a.ageTurns - b.ageTurns;
    }
    if (a.lockLevel !== b.lockLevel) {
      return b.lockLevel - a.lockLevel;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Builds terrain-draped perimeter ribbon segments clipped strictly inside playable bounds:
 * - Howitzer: wide Amber long-dashed ribbon
 * - MLRS: tight Coral-Crimson segmented perimeter with outward radial ticks
 * - Radar Truck (EM Origin Zone): two dotted Magenta rings, like a radio wave spreading out
 */
export function buildOriginZonePerimeterPositions(
  zone: OriginZoneIntel,
  terrain: TerrainView,
  yOffset = 0.34,
): Float32Array {
  const coords: number[] = [];
  const r = zone.radiusMeters;

  if (hasRadar(zone.unitClass)) {
    for (const ringRadius of [r, r * EM_INNER_RING_FRACTION]) {
      const dotCount = Math.max(24, Math.round((2 * Math.PI * ringRadius) / 2.6));
      const step = (Math.PI * 2) / dotCount;
      for (let i = 0; i < dotCount; i += 1) {
        const a0 = i * step;
        const a1 = a0 + step * 0.42;
        const x0 = zone.center.x + Math.cos(a0) * ringRadius;
        const z0 = zone.center.z + Math.sin(a0) * ringRadius;
        const x1 = zone.center.x + Math.cos(a1) * ringRadius;
        const z1 = zone.center.z + Math.sin(a1) * ringRadius;
        if (!isInsidePlayable(x0, z0) || !isInsidePlayable(x1, z1)) continue;
        const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
        const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
        coords.push(x0, y0, z0, x1, y1, z1);
      }
    }
  } else if (zone.unitClass !== 'mlrs') {
    // Howitzer: crisp long-dashed circle
    const dashCount = Math.max(24, Math.round((2 * Math.PI * r) / 5.5));
    const step = (Math.PI * 2) / dashCount;
    const dashFrac = 0.62;
    const subSteps = 3;

    for (let i = 0; i < dashCount; i += 1) {
      const aStart = i * step;
      const aEnd = aStart + step * dashFrac;
      for (let s = 0; s < subSteps; s += 1) {
        const a0 = aStart + ((aEnd - aStart) * s) / subSteps;
        const a1 = aStart + ((aEnd - aStart) * (s + 1)) / subSteps;
        const x0 = zone.center.x + Math.cos(a0) * r;
        const z0 = zone.center.z + Math.sin(a0) * r;
        const x1 = zone.center.x + Math.cos(a1) * r;
        const z1 = zone.center.z + Math.sin(a1) * r;
        if (!isInsidePlayable(x0, z0) || !isInsidePlayable(x1, z1)) continue;
        const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
        const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
        coords.push(x0, y0, z0, x1, y1, z1);
      }
    }
  } else {
    // MLRS: continuous segmented Coral-Crimson ring + crisp outward radial ticks
    const segCount = Math.max(40, Math.round((2 * Math.PI * r) / 1.8));
    const step = (Math.PI * 2) / segCount;

    for (let i = 0; i < segCount; i += 1) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      const x0 = zone.center.x + Math.cos(a0) * r;
      const z0 = zone.center.z + Math.sin(a0) * r;
      const x1 = zone.center.x + Math.cos(a1) * r;
      const z1 = zone.center.z + Math.sin(a1) * r;
      if (!isInsidePlayable(x0, z0) || !isInsidePlayable(x1, z1)) continue;
      const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
      const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
      coords.push(x0, y0, z0, x1, y1, z1);
    }

    // Outward ticks around the MLRS perimeter
    const tickCount = Math.max(16, Math.round((2 * Math.PI * r) / 3.8));
    const tickLen = Math.max(1.2, Math.min(2.2, r * 0.14));
    for (let i = 0; i < tickCount; i += 1) {
      const a = (i / tickCount) * Math.PI * 2;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const x0 = zone.center.x + cosA * r;
      const z0 = zone.center.z + sinA * r;
      const x1 = zone.center.x + cosA * (r + tickLen);
      const z1 = zone.center.z + sinA * (r + tickLen);
      if (!isInsidePlayable(x0, z0) || !isInsidePlayable(x1, z1)) continue;
      const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
      const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
      coords.push(x0, y0, z0, x1, y1, z1);
    }
  }

  return new Float32Array(coords);
}

/**
 * Generates `1-3` inward Counter-Battery Lock chevrons at 4 cardinal bearings around the
 * Origin Zone perimeter (`L1` = 1 chevron per station, `L2` = 2 nested chevrons, `L3` = 3).
 * Each chevron consists of 2 line segments (4 vertices = 12 floats).
 */
export function buildOriginZoneChevronPositions(
  zone: OriginZoneIntel,
  terrain: TerrainView,
  yOffset = 0.38,
): Float32Array {
  const coords: number[] = [];
  const r = zone.radiusMeters;
  const stationAngles = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  const chevronDepth = Math.max(1.1, Math.min(2.6, r * 0.12));
  const chevronHalfWidth = chevronDepth * 0.85;
  const chevronSpacing = chevronDepth * 0.92;

  for (const angle of stationAngles) {
    const outX = Math.cos(angle);
    const outZ = Math.sin(angle);
    // Tangent perpendicular to radial direction
    const tanX = -outZ;
    const tanZ = outX;

    for (let k = 0; k < zone.lockLevel; k += 1) {
      const baseDist = Math.max(1.5, r - 0.8 - k * chevronSpacing);
      const tipDist = Math.max(0.6, baseDist - chevronDepth);

      const tipX = zone.center.x + outX * tipDist;
      const tipZ = zone.center.z + outZ * tipDist;
      const leftX = zone.center.x + outX * baseDist + tanX * chevronHalfWidth;
      const leftZ = zone.center.z + outZ * baseDist + tanZ * chevronHalfWidth;
      const rightX = zone.center.x + outX * baseDist - tanX * chevronHalfWidth;
      const rightZ = zone.center.z + outZ * baseDist - tanZ * chevronHalfWidth;

      if (
        !isInsidePlayable(tipX, tipZ) ||
        !isInsidePlayable(leftX, leftZ) ||
        !isInsidePlayable(rightX, rightZ)
      ) {
        continue;
      }

      const tipY = sampleRenderTerrainHeight(terrain, tipX, tipZ) + yOffset;
      const leftY = sampleRenderTerrainHeight(terrain, leftX, leftZ) + yOffset;
      const rightY = sampleRenderTerrainHeight(terrain, rightX, rightZ) + yOffset;

      coords.push(leftX, leftY, leftZ, tipX, tipY, tipZ);
      coords.push(rightX, rightY, rightZ, tipX, tipY, tipZ);
    }
  }

  return new Float32Array(coords);
}

/**
 * Generates the solid inner core ring exclusively for Counter-Battery Lock Level 3 (`L3`).
 * Returns an empty Float32Array for `L1` and `L2`.
 */
export function buildOriginZoneCoreRingPositions(
  zone: OriginZoneIntel,
  terrain: TerrainView,
  yOffset = 0.36,
): Float32Array {
  if (zone.lockLevel < 3) {
    return new Float32Array(0);
  }
  const coreRadius = Math.max(2.2, zone.radiusMeters * 0.38);
  const segCount = 36;
  const coords: number[] = [];
  for (let i = 0; i < segCount; i += 1) {
    const a0 = (i / segCount) * Math.PI * 2;
    const a1 = ((i + 1) / segCount) * Math.PI * 2;
    const x0 = zone.center.x + Math.cos(a0) * coreRadius;
    const z0 = zone.center.z + Math.sin(a0) * coreRadius;
    const x1 = zone.center.x + Math.cos(a1) * coreRadius;
    const z1 = zone.center.z + Math.sin(a1) * coreRadius;
    if (!isInsidePlayable(x0, z0) || !isInsidePlayable(x1, z1)) continue;
    const y0 = sampleRenderTerrainHeight(terrain, x0, z0) + yOffset;
    const y1 = sampleRenderTerrainHeight(terrain, x1, z1) + yOffset;
    coords.push(x0, y0, z0, x1, y1, z1);
  }
  return new Float32Array(coords);
}

function minDistanceToObstacles(pt: Vec2, obstacles: readonly Vec2[]): number {
  let minD = Number.POSITIVE_INFINITY;
  for (const obs of obstacles) {
    const d = Math.hypot(pt.x - obs.x, pt.z - obs.z);
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Computes the world-space 2D anchor for an Origin Zone micro-badge (`HOW · L1-3` / `MLRS · L1-3`).
 * Defaults to the zone center when unobstructed; if colliding with a Tier-2 Impact Contact badge
 * or a higher-priority Origin Zone badge (`< 16 m`), staggers cleanly to the most unobstructed
 * rim quadrant (`NE`, `NW`, `SE`, `SW`).
 */
export function computeOriginZoneBadgePosition(
  zone: OriginZoneIntel,
  obstaclePositions: readonly Vec2[],
  collisionThresholdMeters = BADGE_COLLISION_DISTANCE_METERS,
): { readonly position: Vec2; readonly staggered: boolean } {
  const centerCandidate: Vec2 = {
    x: clampPlayable(zone.center.x),
    z: clampPlayable(zone.center.z),
  };

  if (
    obstaclePositions.length === 0 ||
    minDistanceToObstacles(centerCandidate, obstaclePositions) >= collisionThresholdMeters
  ) {
    return { position: centerCandidate, staggered: false };
  }

  // Rim quadrant candidates (NE, NW, SE, SW + cardinal fallbacks)
  const rimRadius = Math.max(8, zone.radiusMeters * 0.92);
  const candidateAngles = [
    -Math.PI / 4, // NE
    (-3 * Math.PI) / 4, // NW
    Math.PI / 4, // SE
    (3 * Math.PI) / 4, // SW
    0,
    Math.PI / 2,
    Math.PI,
    -Math.PI / 2,
  ];

  let bestPos = centerCandidate;
  let bestMinDist = -1;

  for (const angle of candidateAngles) {
    const candidate: Vec2 = {
      x: clampPlayable(zone.center.x + Math.cos(angle) * rimRadius),
      z: clampPlayable(zone.center.z + Math.sin(angle) * rimRadius),
    };
    const d = minDistanceToObstacles(candidate, obstaclePositions);
    if (d > bestMinDist) {
      bestMinDist = d;
      bestPos = candidate;
    }
  }

  return { position: bestPos, staggered: true };
}

export function formatOriginZoneBadgeLabel(zone: OriginZoneIntel): string {
  return `${unitTag(zone.sourceUnitId, zone.unitClass)} · L${zone.lockLevel}`;
}

function createOriginZoneBadgeTexture(
  zone: OriginZoneIntel,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined' || isJsdomEnvironment()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const palette = ORIGIN_ZONE_COLORS[zone.unitClass];
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const pad = 7;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;
  const r = 15;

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

  ctx.fillStyle = 'rgba(14, 19, 27, 0.90)';
  ctx.fill();
  ctx.lineWidth = zone.lockLevel === 3 ? 4 : 3;
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = palette.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(formatOriginZoneBadgeLabel(zone), canvas.width / 2, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Renders opposing Counter-Battery Origin Zones (Tier 4 priority):
 * - Howitzer wide Amber long-dashed ribbon vs. MLRS tight Coral-Crimson outward-ticked ribbon
 *   vs. EM Origin Zone double dotted Magenta ring
 * - 1-3 inward Counter-Battery Lock chevrons + solid inner core ring at L3
 * - Fresh (100%) -> Aging (55%) -> Stale (25%) perimeter decay
 * - World-space `HOW · L<1-3>` / `MLRS · L<1-3>` micro-badges staggered to unobstructed rim quadrants
 *   when colliding with Tier-2 Impact Contacts or higher-priority Origin Zones.
 */
export function createOriginZoneOverlay(): OriginZoneOverlayHandle {
  const group = new THREE.Group();
  group.name = 'origin-zone-overlay';

  let currentZones: OriginZoneIntel[] = [];
  let currentContacts: ImpactContactIntel[] = [];
  let placedBadges: PlacedOriginZoneBadge[] = [];

  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const disposableTexs: THREE.Texture[] = [];

  const clearMeshes = (): void => {
    group.clear();
    for (const g of disposableGeos) g.dispose();
    for (const m of disposableMats) m.dispose();
    for (const t of disposableTexs) t.dispose();
    disposableGeos.length = 0;
    disposableMats.length = 0;
    disposableTexs.length = 0;
  };

  const rebuild = (terrain: TerrainView): void => {
    clearMeshes();
    placedBadges = [];

    const sortedZones = sortOriginZonesByPriority(currentZones);
    // Tier-2 Impact Contact badge positions take precedence over Tier-4 Origin Zone badges
    const contactBadges = coalesceImpactContactBadges(currentContacts);
    const obstaclePositions: Vec2[] = contactBadges.map((b) => ({
      x: b.position.x,
      z: b.position.z,
    }));

    // Render lower-priority zones first, higher-priority (MLRS / fresher) on top
    for (const zone of sortedZones) {
      const style = ORIGIN_ZONE_FRESHNESS_STYLE[zone.freshness];
      const palette = ORIGIN_ZONE_COLORS[zone.unitClass];
      const { line: baseRenderOrder, badge: badgeRenderOrder } = CLASS_ORDER[zone.unitClass];

      const zoneGroup = new THREE.Group();
      zoneGroup.name = `origin-zone-${zone.id}`;
      zoneGroup.userData = {
        intelId: zone.id,
        unitClass: zone.unitClass,
        lockLevel: zone.lockLevel,
        freshness: zone.freshness,
      };

      // 1. Draped perimeter ribbon
      const perimGeo = new THREE.BufferGeometry();
      perimGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(buildOriginZonePerimeterPositions(zone, terrain), 3),
      );
      const perimMat = new THREE.LineBasicMaterial({
        color: palette.hex,
        transparent: true,
        opacity: style.perimeterOpacity,
        depthWrite: false,
      });
      const perimLine = new THREE.LineSegments(perimGeo, perimMat);
      perimLine.name = `origin-zone-perimeter-${zone.id}`;
      perimLine.renderOrder = baseRenderOrder;
      zoneGroup.add(perimLine);
      disposableGeos.push(perimGeo);
      disposableMats.push(perimMat);

      // 2. 1-3 inward Counter-Battery Lock chevrons
      const chevGeo = new THREE.BufferGeometry();
      chevGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(buildOriginZoneChevronPositions(zone, terrain), 3),
      );
      const chevMat = new THREE.LineBasicMaterial({
        color: palette.hex,
        transparent: true,
        opacity: style.perimeterOpacity,
        depthWrite: false,
      });
      const chevLine = new THREE.LineSegments(chevGeo, chevMat);
      chevLine.name = `origin-zone-chevrons-${zone.id}`;
      chevLine.renderOrder = baseRenderOrder;
      zoneGroup.add(chevLine);
      disposableGeos.push(chevGeo);
      disposableMats.push(chevMat);

      // 3. L3 solid inner core ring
      if (zone.lockLevel === 3) {
        const coreGeo = new THREE.BufferGeometry();
        coreGeo.setAttribute(
          'position',
          new THREE.BufferAttribute(buildOriginZoneCoreRingPositions(zone, terrain), 3),
        );
        const coreMat = new THREE.LineBasicMaterial({
          color: palette.hex,
          transparent: true,
          opacity: Math.min(1, style.perimeterOpacity * 0.95),
          depthWrite: false,
        });
        const coreLine = new THREE.LineSegments(coreGeo, coreMat);
        coreLine.name = `origin-zone-core-${zone.id}`;
        coreLine.renderOrder = baseRenderOrder;
        zoneGroup.add(coreLine);
        disposableGeos.push(coreGeo);
        disposableMats.push(coreMat);
      }

      // 4. World-space micro-badge staggered away from Tier-2 Impact Contacts & higher-priority zones
      const badgeAnchor = computeOriginZoneBadgePosition(zone, obstaclePositions);
      obstaclePositions.push(badgeAnchor.position);

      const label = formatOriginZoneBadgeLabel(zone);
      placedBadges.push({
        zoneId: zone.id,
        unitClass: zone.unitClass,
        lockLevel: zone.lockLevel,
        freshness: zone.freshness,
        label,
        position: badgeAnchor.position,
        staggered: badgeAnchor.staggered,
      });

      const badgeTex = createOriginZoneBadgeTexture(zone);
      if (badgeTex) disposableTexs.push(badgeTex);
      const badgeMat = new THREE.SpriteMaterial({
        map: badgeTex,
        color: badgeTex ? '#ffffff' : palette.hex,
        transparent: true,
        opacity: Math.max(0.35, style.perimeterOpacity * 0.94),
        depthTest: false,
        depthWrite: false,
      });
      disposableMats.push(badgeMat);

      const badgeSprite = new THREE.Sprite(badgeMat);
      badgeSprite.name = `origin-zone-badge-${zone.id}`;
      badgeSprite.userData = {
        intelId: zone.id,
        label,
        staggered: badgeAnchor.staggered,
      };
      const baseY = sampleRenderTerrainHeight(
        terrain,
        badgeAnchor.position.x,
        badgeAnchor.position.z,
      );
      badgeSprite.position.set(badgeAnchor.position.x, baseY + 6.4, badgeAnchor.position.z);
      badgeSprite.scale.set(14.5, 4.1, 1);
      badgeSprite.renderOrder = badgeRenderOrder;
      zoneGroup.add(badgeSprite);

      group.add(zoneGroup);
    }
  };

  return {
    group,

    sync(
      zones: readonly OriginZoneIntel[],
      impactContacts: readonly ImpactContactIntel[],
      terrain: TerrainView,
    ): void {
      currentZones = zones.map((z) => ({ ...z, center: { ...z.center } }));
      currentContacts = impactContacts.map((c) => ({ ...c, position: { ...c.position } }));
      rebuild(terrain);
    },

    addLiveOriginZone(
      zone: OriginZoneIntel,
      replacedOriginZoneId: IntelId | null,
      terrain: TerrainView,
    ): void {
      const next = currentZones.filter(
        (z) =>
          z.id !== zone.id &&
          z.id !== replacedOriginZoneId &&
          z.sourceUnitId !== zone.sourceUnitId,
      );
      next.push({ ...zone, center: { ...zone.center } });
      currentZones = next;
      rebuild(terrain);
    },

    clearOriginZoneById(zoneId: IntelId, terrain: TerrainView): void {
      const next = currentZones.filter((z) => z.id !== zoneId);
      if (next.length === currentZones.length) return;
      currentZones = next;
      rebuild(terrain);
    },

    getZoneCount(): number {
      return currentZones.length;
    },

    getPlacedBadges(): readonly PlacedOriginZoneBadge[] {
      return placedBadges;
    },

    dispose(): void {
      clearMeshes();
      currentZones = [];
      currentContacts = [];
      placedBadges = [];
    },
  };
}
