import * as THREE from 'three';
import {
  BATTLEFIELD_CONFIG,
  type ImpactContactIntel,
  type IntelFreshness,
  type IntelId,
  type MaskedProjectileLaunchedEvent,
  type ProjectileImpactedEvent,
  type QualitativeHitBand,
  type ResolutionTimeline,
  type TerrainView,
  type Vec3,
} from '../contracts/sim';
import type { CameraSphericalPose } from './shot-camera';
import { OVERLAY_RENDER_ORDER } from './origin-zone-overlay';

/** Strict horizontal coalescing threshold for overlapping MLRS Impact Contact floating badges (Issue #38). */
export const IMPACT_CONTACT_COALESCE_RADIUS_METERS = 10;

export interface CoalescedImpactContactBadge {
  readonly anchorId: IntelId;
  readonly contactIds: readonly IntelId[];
  readonly count: number;
  readonly highestBand: QualitativeHitBand;
  readonly freshness: IntelFreshness;
  readonly ageTurns: number;
  readonly position: Vec3;
  readonly label: string;
}

export interface ImpactContactOverlayHandle {
  readonly group: THREE.Group;
  sync(contacts: readonly ImpactContactIntel[], terrain: TerrainView): void;
  addLiveContact(contact: ImpactContactIntel, terrain: TerrainView): void;
  clearContactsByIds(ids: readonly IntelId[], terrain: TerrainView): void;
  getRingCount(): number;
  getBadgeCount(): number;
  getCoalescedBadges(): readonly CoalescedImpactContactBadge[];
  dispose(): void;
}

const HALF_WORLD = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
const CELL_SIZE = BATTLEFIELD_CONFIG.cellSizeMeters;
const GRID_CELLS = BATTLEFIELD_CONFIG.gridCells;
const GRID_VERTICES = BATTLEFIELD_CONFIG.gridVertices;

const BAND_RANK: Readonly<Record<QualitativeHitBand, number>> = {
  light: 1,
  heavy: 2,
  direct: 3,
};

const BAND_COLORS: Readonly<Record<QualitativeHitBand, { ring: string; border: string; text: string }>> = {
  direct: {
    ring: '#fb7185',
    border: 'rgba(244, 63, 94, 0.92)',
    text: '#fecdd3',
  },
  heavy: {
    ring: '#fb923c',
    border: 'rgba(249, 115, 22, 0.9)',
    text: '#fed7aa',
  },
  light: {
    ring: '#fbbf24',
    border: 'rgba(245, 158, 11, 0.85)',
    text: '#fde68a',
  },
};

const FRESHNESS_OPACITY: Readonly<Record<IntelFreshness, number>> = {
  fresh: 1.0,
  aging: 0.55,
  stale: 0.25,
};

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

/**
 * Pure deterministic `< 10 m` MLRS Impact Contact badge coalescer.
 *
 * Groups contacts strictly within `radiusMeters` (default `< 10 m` horizontal distance)
 * of the highest-band crater anchor into a single summary floating badge
 * (e.g., `×3 · HEAVY` or `×2 · DIRECT`), while every individual contact still retains
 * its own ground blast ring.
 */
export function coalesceImpactContactBadges(
  contacts: readonly ImpactContactIntel[],
  radiusMeters = IMPACT_CONTACT_COALESCE_RADIUS_METERS,
): CoalescedImpactContactBadge[] {
  if (contacts.length === 0) return [];

  const sorted = [...contacts].sort((a, b) => {
    const rankDiff = BAND_RANK[b.hitBand] - BAND_RANK[a.hitBand];
    if (rankDiff !== 0) return rankDiff;
    const ageDiff = a.ageTurns - b.ageTurns;
    if (ageDiff !== 0) return ageDiff;
    return a.id.localeCompare(b.id);
  });

  const assigned = new Set<IntelId>();
  const badges: CoalescedImpactContactBadge[] = [];

  for (const anchor of sorted) {
    if (assigned.has(anchor.id)) continue;
    assigned.add(anchor.id);

    const members: ImpactContactIntel[] = [anchor];
    for (const candidate of sorted) {
      if (assigned.has(candidate.id)) continue;
      const dist2d = Math.hypot(
        candidate.position.x - anchor.position.x,
        candidate.position.z - anchor.position.z,
      );
      if (dist2d < radiusMeters) {
        assigned.add(candidate.id);
        members.push(candidate);
      }
    }

    const count = members.length;
    const bandUpper = anchor.hitBand.toUpperCase();
    const label = count > 1 ? `×${count} · ${bandUpper}` : bandUpper;

    let minAge = anchor.ageTurns;
    let freshest: IntelFreshness = anchor.freshness;
    for (const m of members) {
      if (m.ageTurns < minAge) {
        minAge = m.ageTurns;
        freshest = m.freshness;
      }
    }

    badges.push({
      anchorId: anchor.id,
      contactIds: members.map((m) => m.id),
      count,
      highestBand: anchor.hitBand,
      freshness: freshest,
      ageTurns: minAge,
      position: { ...anchor.position },
      label,
    });
  }

  return badges;
}

/**
 * Computes an ADR-0001-safe tabletop pull-back framing pose for terminal-masked incoming fire.
 * Pulls back to a broad valley/friendly-sector overview without ever panning toward the
 * hidden enemy launch origin.
 */
export function buildIncomingPullbackPose(
  timeline: ResolutionTimeline,
  preFirePose: CameraSphericalPose,
): CameraSphericalPose | null {
  const maskedLaunches = timeline.events.filter(
    (e): e is MaskedProjectileLaunchedEvent =>
      e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
  );
  if (maskedLaunches.length === 0) return null;

  const impacts = timeline.events.filter(
    (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted' && !e.outOfBounds,
  );

  const samplePoints: Vec3[] =
    impacts.length > 0 ? impacts.map((i) => i.position) : maskedLaunches.map((l) => l.entryPosition);

  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const pt of samplePoints) {
    sx += pt.x;
    sy += pt.y;
    sz += pt.z;
  }
  const centroid: Vec3 = {
    x: sx / samplePoints.length,
    y: sy / samplePoints.length,
    z: sz / samplePoints.length,
  };

  // Blend centroid gently toward the tabletop center so the entire incoming sector stays framed
  // without snapping tightly or revealing any hidden launch bearing.
  const target: Vec3 = {
    x: centroid.x * 0.45,
    y: Math.max(4, centroid.y + 4),
    z: centroid.z * 0.55,
  };

  return {
    target,
    radius: Math.max(245, Math.min(305, preFirePose.radius + 90)),
    theta: preFirePose.theta,
    phi: 0.84,
  };
}

function buildGroundRingPositions(
  centerX: number,
  centerZ: number,
  radius: number,
  heights: Float32Array,
  segments = 32,
): Float32Array {
  const coords = new Float32Array(segments * 3);
  const yOffset = 0.36;
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    const x = centerX + Math.cos(a) * radius;
    const z = centerZ + Math.sin(a) * radius;
    const y = sampleTerrainHeight(heights, x, z) + yOffset;
    coords[i * 3] = x;
    coords[i * 3 + 1] = y;
    coords[i * 3 + 2] = z;
  }
  return coords;
}

function createContactBadgeTexture(
  label: string,
  band: QualitativeHitBand,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  if (typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const palette = BAND_COLORS[band];
  ctx.clearRect(0, 0, canvas.width, canvas.height);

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

  ctx.fillStyle = 'rgba(15, 20, 28, 0.9)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  ctx.font = '800 26px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = palette.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Renders blast-anchored qualitative Impact Contacts (ADR-0001):
 * - Individual terrain-draped ground blast rings at every impact coordinate (never coalesced).
 * - Coalesced floating qualitative badges (`DIRECT` / `HEAVY` / `LIGHT` / `×3 · HEAVY`)
 *   merging overlapping `< 10 m` MLRS hits onto the highest-band crater.
 */
export function createImpactContactOverlay(): ImpactContactOverlayHandle {
  const group = new THREE.Group();
  group.name = 'impact-contact-overlay';

  const ringsGroup = new THREE.Group();
  ringsGroup.name = 'impact-contact-rings';
  const badgesGroup = new THREE.Group();
  badgesGroup.name = 'impact-contact-badges';
  group.add(ringsGroup, badgesGroup);

  let currentContacts: ImpactContactIntel[] = [];
  let currentBadges: CoalescedImpactContactBadge[] = [];
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const disposableTexs: THREE.Texture[] = [];

  const clearMeshes = (): void => {
    ringsGroup.clear();
    badgesGroup.clear();
    for (const g of disposableGeos) g.dispose();
    for (const m of disposableMats) m.dispose();
    for (const t of disposableTexs) t.dispose();
    disposableGeos.length = 0;
    disposableMats.length = 0;
    disposableTexs.length = 0;
  };

  const rebuild = (terrain: TerrainView): void => {
    clearMeshes();
    currentBadges = coalesceImpactContactBadges(currentContacts);

    // 1. Individual blast-anchored ground rings (1 per ImpactContactIntel)
    for (const contact of currentContacts) {
      const palette = BAND_COLORS[contact.hitBand];
      const opacity = FRESHNESS_OPACITY[contact.freshness];
      const ringRadius = contact.hitBand === 'direct' ? 3.2 : contact.hitBand === 'heavy' ? 4.4 : 3.8;

      const outerGeo = new THREE.BufferGeometry();
      outerGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(
          buildGroundRingPositions(contact.position.x, contact.position.z, ringRadius, terrain.heights),
          3,
        ),
      );
      const outerMat = new THREE.LineBasicMaterial({
        color: palette.ring,
        transparent: true,
        opacity: 0.92 * opacity,
        depthWrite: false,
      });
      const outerRing = new THREE.LineLoop(outerGeo, outerMat);
      outerRing.name = `impact-contact-ring-${contact.id}`;
      outerRing.renderOrder = OVERLAY_RENDER_ORDER.impactContactRing;
      ringsGroup.add(outerRing);
      disposableGeos.push(outerGeo);
      disposableMats.push(outerMat);

      // Subtle center impact pin disc anchored strictly to the blast point
      const pinGeo = new THREE.CircleGeometry(0.85, 14);
      pinGeo.rotateX(-Math.PI / 2);
      const pinMat = new THREE.MeshBasicMaterial({
        color: palette.ring,
        transparent: true,
        opacity: 0.72 * opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const pin = new THREE.Mesh(pinGeo, pinMat);
      const y = sampleTerrainHeight(terrain.heights, contact.position.x, contact.position.z) + 0.34;
      pin.position.set(contact.position.x, y, contact.position.z);
      pin.renderOrder = OVERLAY_RENDER_ORDER.impactContactRing;
      ringsGroup.add(pin);
      disposableGeos.push(pinGeo);
      disposableMats.push(pinMat);
    }

    // 2. Coalesced floating qualitative micro-badges (Tier 2 priority)
    for (const badge of currentBadges) {
      const opacity = FRESHNESS_OPACITY[badge.freshness];
      const tex = createContactBadgeTexture(badge.label, badge.highestBand);
      if (tex) disposableTexs.push(tex);
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 0.95 * opacity,
        depthTest: false,
        depthWrite: false,
      });
      disposableMats.push(mat);

      const sprite = new THREE.Sprite(mat);
      sprite.name = `impact-contact-badge-${badge.anchorId}`;
      sprite.userData = {
        intelId: badge.anchorId,
        label: badge.label,
        highestBand: badge.highestBand,
        count: badge.count,
      };
      const baseY = sampleTerrainHeight(terrain.heights, badge.position.x, badge.position.z);
      sprite.position.set(badge.position.x, baseY + 5.2, badge.position.z);
      sprite.scale.set(badge.count > 1 ? 15.5 : 12.0, 4.2, 1);
      sprite.renderOrder = OVERLAY_RENDER_ORDER.impactContactBadge;
      badgesGroup.add(sprite);
    }
  };

  return {
    group,

    sync(contacts: readonly ImpactContactIntel[], terrain: TerrainView): void {
      currentContacts = contacts.map((c) => ({ ...c, position: { ...c.position } }));
      rebuild(terrain);
    },

    addLiveContact(contact: ImpactContactIntel, terrain: TerrainView): void {
      if (currentContacts.some((c) => c.id === contact.id)) return;
      currentContacts = [...currentContacts, { ...contact, position: { ...contact.position } }];
      rebuild(terrain);
    },

    clearContactsByIds(ids: readonly IntelId[], terrain: TerrainView): void {
      if (ids.length === 0) return;
      const removeSet = new Set(ids);
      const next = currentContacts.filter((c) => !removeSet.has(c.id));
      if (next.length === currentContacts.length) return;
      currentContacts = next;
      rebuild(terrain);
    },

    getRingCount(): number {
      // Each contact adds 1 outer LineLoop + 1 center pin disc -> count LineLoop rings
      return currentContacts.length;
    },

    getBadgeCount(): number {
      return currentBadges.length;
    },

    getCoalescedBadges(): readonly CoalescedImpactContactBadge[] {
      return currentBadges;
    },

    dispose(): void {
      clearMeshes();
      currentContacts = [];
      currentBadges = [];
    },
  };
}
