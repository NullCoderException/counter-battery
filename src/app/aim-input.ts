import {
  ARC_PRESET_ELEVATION_DEG,
  type ArcPreset,
  type PointerModifiers,
} from '../contracts/client';
import {
  BALLISTICS_CONFIG,
  BATTLEFIELD_CONFIG,
  hasRadar,
  isArmed,
  type AimSolution,
  type FactionView,
  type TerrainView,
  type UnitId,
  type Vec3,
} from '../contracts/sim';
import { solveAimForTarget } from '../sim';
import { DEFAULT_WALKING_SKELETON_AIM, normalizeDraftAim } from './session-state';

const RAD_TO_DEG = 180 / Math.PI;
const NORMAL_STEP = 1;
const FINE_STEP = 0.2;

function roundTenths(value: number): number {
  return Math.round(value * 10) / 10;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function matchArcPreset(elevationDeg: number): ArcPreset | null {
  if (Math.abs(elevationDeg - ARC_PRESET_ELEVATION_DEG.low) < 0.05) return 'low';
  if (Math.abs(elevationDeg - ARC_PRESET_ELEVATION_DEG.standard) < 0.05) return 'standard';
  if (Math.abs(elevationDeg - ARC_PRESET_ELEVATION_DEG.high) < 0.05) return 'high';
  return null;
}

/**
 * Samples terrain height from a public `TerrainView` using the canonical
 * `u + v <= 1` triangulation parity (`BATTLEFIELD_CONFIG.triangulationSplit`).
 */
export function sampleTerrainViewHeight(terrain: TerrainView, x: number, z: number): number {
  const half = terrain.worldSizeMeters / 2;
  const clampedX = clamp(x, -half, half);
  const clampedZ = clamp(z, -half, half);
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

export interface TerrainAimUpdate {
  readonly draftAim: AimSolution;
  readonly arcPreset: ArcPreset | null;
  readonly groundTarget: Vec3;
  readonly reachable: boolean;
}

/**
 * Resolves a 3D terrain LMB click/drag or `Shift+LMB` vertical elevation bend into
 * a normalized `AimSolution` using `solveAimForTarget`.
 */
export function resolveTerrainAimInteraction(
  view: FactionView,
  unitId: UnitId,
  currentAim: AimSolution,
  worldPos: Vec3,
  modifiers: PointerModifiers,
): TerrainAimUpdate | null {
  const unit = view.friendlyUnits.find((u) => u.id === unitId && !u.destroyed);
  if (!unit) return null;

  const groundY = sampleTerrainViewHeight(view.terrain, worldPos.x, worldPos.z);
  const groundTarget: Vec3 = { x: worldPos.x, y: groundY, z: worldPos.z };

  if (modifiers.shiftKey) {
    // Invert exact zero-wind parabola midpoint height:
    // y_mid = originY + 0.25 * (targetY - originY) + 0.25 * horizDist * tan(el)
    const originY = sampleTerrainViewHeight(view.terrain, unit.position.x, unit.position.z);
    const horizDist = Math.max(10, Math.hypot(groundTarget.x - unit.position.x, groundTarget.z - unit.position.z));
    const deltaY = groundY - originY;
    const tanEl = (worldPos.y - originY - 0.25 * deltaY) / (0.25 * horizDist);
    const rawElDeg = Math.atan(tanEl) * RAD_TO_DEG;
    const elevationDeg = roundTenths(
      clamp(rawElDeg, BALLISTICS_CONFIG.minElevationDeg, BALLISTICS_CONFIG.maxElevationDeg),
    );
    const solved = solveAimForTarget(view, unitId, groundTarget, elevationDeg);
    const draftAim = normalizeDraftAim(currentAim, {
      azimuthDeg: solved.azimuthDeg,
      elevationDeg,
      powerPct: solved.powerPct,
    });
    return {
      draftAim,
      arcPreset: matchArcPreset(draftAim.elevationDeg),
      groundTarget,
      reachable: solved.reachable,
    };
  }

  const solved = solveAimForTarget(view, unitId, groundTarget, currentAim.elevationDeg);
  const draftAim = normalizeDraftAim(currentAim, {
    azimuthDeg: solved.azimuthDeg,
    powerPct: solved.powerPct,
  });
  return {
    draftAim,
    arcPreset: matchArcPreset(draftAim.elevationDeg),
    groundTarget,
    reachable: solved.reachable,
  };
}

export function resolveArcPresetAim(
  view: FactionView,
  unitId: UnitId | null,
  currentAim: AimSolution,
  preset: ArcPreset,
  pinnedGroundTarget: Vec3 | null,
): AimSolution {
  const elevationDeg = ARC_PRESET_ELEVATION_DEG[preset];
  if (unitId && pinnedGroundTarget) {
    const solved = solveAimForTarget(view, unitId, pinnedGroundTarget, elevationDeg);
    if (solved.reachable) {
      return normalizeDraftAim(currentAim, {
        azimuthDeg: solved.azimuthDeg,
        elevationDeg,
        powerPct: solved.powerPct,
      });
    }
  }
  return normalizeDraftAim(currentAim, { elevationDeg });
}

const DEFAULT_CHAFF_FALLBACK_OFFSET_METERS = 15;
const DEFAULT_CHAFF_ELEVATION_CANDIDATES = [
  ARC_PRESET_ELEVATION_DEG.high,
  75,
  BALLISTICS_CONFIG.maxElevationDeg,
  ARC_PRESET_ELEVATION_DEG.standard,
] as const;

/**
 * Computes a safe default Chaff aim over the friendly Battery (centroid of living friendly
 * armed and radar Units) so toggling to Chaff never stays aimed at the enemy half.
 */
export function computeDefaultChaffAim(view: FactionView, unitId: UnitId | null): AimSolution {
  if (!unitId) return DEFAULT_WALKING_SKELETON_AIM;
  const shooter = view.friendlyUnits.find((u) => u.id === unitId && !u.destroyed);
  if (!shooter) return DEFAULT_WALKING_SKELETON_AIM;

  const battery = view.friendlyUnits.filter(
    (u) => !u.destroyed && (isArmed(u.unitClass) || hasRadar(u.unitClass)),
  );
  if (battery.length === 0) return DEFAULT_WALKING_SKELETON_AIM;

  let targetX = battery.reduce((sum, u) => sum + u.position.x, 0) / battery.length;
  let targetZ = battery.reduce((sum, u) => sum + u.position.z, 0) / battery.length;

  // If the centroid collapses onto the shooter (e.g. only the Howitzer stands), offset slightly
  // toward the centre of the Valley so the burst lands cleanly nearby while still covering it.
  if (Math.hypot(targetX - shooter.position.x, targetZ - shooter.position.z) < 1) {
    const toCenterDist = Math.hypot(-shooter.position.x, -shooter.position.z);
    const dirX = toCenterDist > 1e-4 ? -shooter.position.x / toCenterDist : 0;
    const dirZ =
      toCenterDist > 1e-4
        ? -shooter.position.z / toCenterDist
        : view.viewerSide === 'north'
          ? 1
          : -1;
    targetX = clamp(
      shooter.position.x + dirX * DEFAULT_CHAFF_FALLBACK_OFFSET_METERS,
      BATTLEFIELD_CONFIG.playableMinCoord,
      BATTLEFIELD_CONFIG.playableMaxCoord,
    );
    targetZ = clamp(
      shooter.position.z + dirZ * DEFAULT_CHAFF_FALLBACK_OFFSET_METERS,
      BATTLEFIELD_CONFIG.playableMinCoord,
      BATTLEFIELD_CONFIG.playableMaxCoord,
    );
  }

  const target: Vec3 = {
    x: targetX,
    y: sampleTerrainViewHeight(view.terrain, targetX, targetZ),
    z: targetZ,
  };

  for (const elevationDeg of DEFAULT_CHAFF_ELEVATION_CANDIDATES) {
    const solved = solveAimForTarget(view, unitId, target, elevationDeg);
    if (solved.reachable) {
      return normalizeDraftAim(DEFAULT_WALKING_SKELETON_AIM, {
        azimuthDeg: roundTenths(solved.azimuthDeg),
        elevationDeg,
        powerPct: roundTenths(solved.powerPct),
      });
    }
  }

  const fallbackElevation = BALLISTICS_CONFIG.maxElevationDeg;
  const fallback = solveAimForTarget(view, unitId, target, fallbackElevation);
  return normalizeDraftAim(DEFAULT_WALKING_SKELETON_AIM, {
    azimuthDeg: roundTenths(fallback.azimuthDeg),
    elevationDeg: fallbackElevation,
    powerPct: roundTenths(fallback.powerPct),
  });
}

function isEditableElement(node: EventTarget | null): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function isHudInputFocused(eventTarget?: EventTarget | null): boolean {
  if (isEditableElement(eventTarget ?? null)) return true;
  if (typeof document !== 'undefined' && isEditableElement(document.activeElement)) {
    return true;
  }
  return false;
}

export interface AimKeyboardCallbacks {
  readonly isAimNudgeAllowed: () => boolean;
  readonly getDraftAim: () => AimSolution;
  readonly onNudgeAim: (patch: Partial<AimSolution>) => void;
  readonly onFire: () => void;
  readonly onLoadLastShot: () => void;
  readonly onToggleGhostArc: () => void;
}

export function attachAimKeyboardController(
  callbacks: AimKeyboardCallbacks,
): { dispose(): void } {
  if (typeof window === 'undefined') {
    return { dispose() {} };
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isHudInputFocused(event.target)) return;
    if (!callbacks.isAimNudgeAllowed()) return;

    const lower = event.key.toLowerCase();
    const step = event.shiftKey ? FINE_STEP : NORMAL_STEP;
    const current = callbacks.getDraftAim();

    if (lower === 'a') {
      event.preventDefault();
      callbacks.onNudgeAim({ azimuthDeg: roundTenths(current.azimuthDeg - step) });
    } else if (lower === 'd') {
      event.preventDefault();
      callbacks.onNudgeAim({ azimuthDeg: roundTenths(current.azimuthDeg + step) });
    } else if (lower === 'w') {
      event.preventDefault();
      callbacks.onNudgeAim({ elevationDeg: roundTenths(current.elevationDeg + step) });
    } else if (lower === 's') {
      event.preventDefault();
      callbacks.onNudgeAim({ elevationDeg: roundTenths(current.elevationDeg - step) });
    } else if (lower === 'q') {
      event.preventDefault();
      callbacks.onNudgeAim({ powerPct: roundTenths(current.powerPct - step) });
    } else if (lower === 'e') {
      event.preventDefault();
      callbacks.onNudgeAim({ powerPct: roundTenths(current.powerPct + step) });
    } else if (lower === 'g') {
      event.preventDefault();
      callbacks.onToggleGhostArc();
    } else if (lower === 'l') {
      event.preventDefault();
      callbacks.onLoadLastShot();
    } else if (event.key === ' ') {
      const activeTag =
        typeof document !== 'undefined' ? document.activeElement?.tagName.toUpperCase() : '';
      if (activeTag === 'BUTTON') return;
      event.preventDefault();
      callbacks.onFire();
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return {
    dispose(): void {
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}
