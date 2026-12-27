import {
  ARC_PRESET_ELEVATION_DEG,
  DEFAULT_CLIENT_SETTINGS,
  MAX_MAP_PINS,
  type ClientSessionState,
  type ClientSettings,
  type HudState,
  type OrdnanceChoice,
  type InteractionState,
  type MapPin,
  type HudRevealScrubberState,
  type PlaybackPhase,
  type RadarStatus,
  type RevealOverlayModel,
} from '../contracts/client';
import {
  CHAFF_CONFIG,
  fireActionPipCost,
  BALLISTICS_CONFIG,
  DEFAULT_DIFFICULTY_PRESET,
  hasRadar,
  isArmed,
  type AimPreviewResult,
  type AimSolution,
  type DifficultyPreset,
  type FactionView,
  type FriendlyUnitView,
  type RadarMaskingReadout,
  type TerrainView,
  type UnitId,
  type Vec2,
} from '../contracts/sim';
import { readRadarMasking, solveAimForTarget } from '../sim';

export const MAP_PIN_HIT_RADIUS_METERS = 4.5;

export type ToggleMapPinResult =
  | { readonly kind: 'added'; readonly mapPins: readonly MapPin[] }
  | { readonly kind: 'removed'; readonly mapPins: readonly MapPin[] }
  | { readonly kind: 'limit_reached'; readonly mapPins: readonly MapPin[] };

/**
 * Pure client-only map pin toggle: clicking within `MAP_PIN_HIT_RADIUS_METERS` of an existing
 * pin removes the nearest one; otherwise places a new turn-tagged pin up to `MAX_MAP_PINS`.
 */
export function toggleMapPinAt(
  pins: readonly MapPin[],
  worldPos: Vec2,
  turnPlaced: number,
  createId: () => string,
): ToggleMapPinResult {
  let closestIndex = -1;
  let closestDist = MAP_PIN_HIT_RADIUS_METERS;
  for (let i = 0; i < pins.length; i += 1) {
    const pin = pins[i]!;
    const dist = Math.hypot(pin.position.x - worldPos.x, pin.position.z - worldPos.z);
    if (dist <= closestDist) {
      closestDist = dist;
      closestIndex = i;
    }
  }
  if (closestIndex >= 0) {
    return { kind: 'removed', mapPins: pins.filter((_, i) => i !== closestIndex) };
  }
  if (pins.length >= MAX_MAP_PINS) {
    return { kind: 'limit_reached', mapPins: pins };
  }
  const nextPin: MapPin = {
    id: createId(),
    position: { x: worldPos.x, z: worldPos.z },
    turnPlaced,
  };
  return { kind: 'added', mapPins: [...pins, nextPin] };
}

export const DEFAULT_WALKING_SKELETON_AIM: AimSolution = {
  azimuthDeg: 180,
  elevationDeg: 45,
  powerPct: 45,
};

function roundTenths(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Samples terrain height from a public `TerrainView` using the canonical
 * `u + v <= 1` triangulation parity (`BATTLEFIELD_CONFIG.triangulationSplit`).
 */
export function sampleTerrainViewHeight(terrain: TerrainView, x: number, z: number): number {
  const half = terrain.worldSizeMeters / 2;
  const clampedX = Math.max(-half, Math.min(half, x));
  const clampedZ = Math.max(-half, Math.min(half, z));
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

/**
 * Computes a sensible Turn-1 rough-in aim for the opening armed Unit toward public battlefield
 * intel (enemy Deployment Zone center when present, otherwise valley center) instead of a fixed
 * flank heading.
 */
export function computeDefaultInitialAim(initialView: FactionView): AimSolution {
  const unit = initialView.friendlyUnits.find((u) => !u.destroyed && isArmed(u.unitClass)) ?? null;
  if (!unit) return { ...DEFAULT_WALKING_SKELETON_AIM };

  const elevationDeg = ARC_PRESET_ELEVATION_DEG.standard;
  const candidates: readonly Vec2[] = initialView.intel.deploymentZone
    ? [initialView.intel.deploymentZone.center, { x: 0, z: 0 }]
    : [{ x: 0, z: 0 }];

  for (const target of candidates) {
    const y = sampleTerrainViewHeight(initialView.terrain, target.x, target.z);
    const solved = solveAimForTarget(initialView, unit.id, { x: target.x, y, z: target.z }, elevationDeg);
    if (solved.reachable) {
      return normalizeDraftAim(DEFAULT_WALKING_SKELETON_AIM, {
        azimuthDeg: roundTenths(solved.azimuthDeg),
        elevationDeg,
        powerPct: roundTenths(solved.powerPct),
      });
    }
  }
  return { ...DEFAULT_WALKING_SKELETON_AIM };
}

export function normalizeDraftAim(current: AimSolution, patch: Partial<AimSolution>): AimSolution {
  const rawAz = patch.azimuthDeg ?? current.azimuthDeg;
  const wrappedAz = ((rawAz % 360) + 360) % 360;
  const rawEl = patch.elevationDeg ?? current.elevationDeg;
  const clampedEl = Math.max(
    BALLISTICS_CONFIG.minElevationDeg,
    Math.min(BALLISTICS_CONFIG.maxElevationDeg, rawEl),
  );
  const rawPower = patch.powerPct ?? current.powerPct;
  const clampedPower = Math.max(
    BALLISTICS_CONFIG.minPowerPct,
    Math.min(BALLISTICS_CONFIG.maxPowerPct, rawPower),
  );

  return {
    azimuthDeg: Number.isFinite(wrappedAz) ? wrappedAz : current.azimuthDeg,
    elevationDeg: Number.isFinite(clampedEl) ? clampedEl : current.elevationDeg,
    powerPct: Number.isFinite(clampedPower) ? clampedPower : current.powerPct,
  };
}

export function createInitialSessionState(
  initialView: FactionView,
  initialAim?: AimSolution,
  matchStartOpen = false,
): ClientSessionState {
  const firstUnit = initialView.friendlyUnits.find((u) => !u.destroyed) ?? null;
  const resolvedAim = initialAim ? { ...initialAim } : computeDefaultInitialAim(initialView);
  return {
    selectedUnitId: firstUnit ? firstUnit.id : null,
    mode: 'aim',
    draftAim: resolvedAim,
    heDraftAim: { ...resolvedAim },
    chaffDraftAim: null,
    arcPreset: 'standard',
    ordnance: 'he',
    lastShotByUnit: {},
    showGhostArc: false,
    cachedScootField: null,
    hoveredScootPath: null,
    hoveredTerrainPoint: null,
    playbackPhase: 'idle',
    confirmingEndTurn: false,
    inspectingBattlefield: false,
    revealActive: false,
    revealStep: null,
    hotkeyOverlayOpen: false,
    matchStartOpen,
    cameraYawRad: 0,
    activeBookmark: 'valley',
    mapPins: [],
  };
}

/** What the Fire button fires: Chaff only while the selected Unit is picked for it and has some left. */
export function resolveOrdnance(view: FactionView, session: ClientSessionState): OrdnanceChoice {
  const unit = view.friendlyUnits.find((u) => u.id === session.selectedUnitId && !u.destroyed);
  return session.ordnance === 'chaff' && unit && unit.remainingChaffRounds > 0 ? 'chaff' : 'he';
}

/**
 * Living friendly Units that fall inside the previewed 38 m Chaff Cloud (horizontal distance
 * `<= CHAFF_CONFIG.cloudRadiusMeters`, matching `src/sim/chaff.ts`), or `null` when not
 * previewing a valid Chaff landing point.
 */
export function computeChaffPreviewCoveredUnitIds(
  view: FactionView,
  session: ClientSessionState,
  aimPreview: AimPreviewResult | null,
): readonly UnitId[] | null {
  if (
    session.mode !== 'aim' ||
    resolveOrdnance(view, session) !== 'chaff' ||
    !aimPreview?.landingPoint ||
    aimPreview.outOfBounds
  ) {
    return null;
  }
  const { x, z } = aimPreview.landingPoint;
  const radius = CHAFF_CONFIG.cloudRadiusMeters;
  const covered: UnitId[] = [];
  for (const unit of view.friendlyUnits) {
    if (unit.destroyed) continue;
    if (Math.hypot(unit.position.x - x, unit.position.z - z) <= radius) {
      covered.push(unit.id);
    }
  }
  return covered;
}

/** Radar Masking where the hovered Scoot would end (issue #106), from the player's own view. */
export function readHoveredRadarMasking(
  view: FactionView,
  session: ClientSessionState,
): RadarMaskingReadout | null {
  const path = session.hoveredScootPath;
  const destination = path?.valid ? path.waypoints.at(-1) : undefined;
  if (!destination || session.selectedUnitId === null) return null;
  return readRadarMasking(view, session.selectedUnitId, destination);
}

function readBatteryRadarMasking(view: FactionView): Partial<Record<UnitId, RadarMaskingReadout>> {
  const out: Partial<Record<UnitId, RadarMaskingReadout>> = {};
  for (const unit of view.friendlyUnits) {
    const readout = readRadarMasking(view, unit.id);
    if (readout) out[unit.id] = readout;
  }
  return out;
}

export function projectInteractionState(
  session: ClientSessionState,
  aimPreview: AimPreviewResult | null,
  revealModel: RevealOverlayModel | null = null,
  hoveredRadarMasking: RadarMaskingReadout | null = null,
  ordnance: OrdnanceChoice = session.ordnance,
): InteractionState {
  const lastShot = session.selectedUnitId
    ? session.lastShotByUnit[session.selectedUnitId] ?? null
    : null;
  return {
    selectedUnitId: session.selectedUnitId,
    mode: session.mode,
    draftAim: session.draftAim,
    arcPreset: session.arcPreset,
    ordnance,
    aimPreview,
    showGhostArc: session.showGhostArc,
    ghostArcPoints: lastShot ? lastShot.previewPoints : null,
    scootField: session.cachedScootField,
    hoveredScootPath: session.hoveredScootPath,
    hoveredRadarMasking,
    hoveredTerrainPoint: session.hoveredTerrainPoint,
    playbackPhase: session.playbackPhase,
    inspectingBattlefield: session.inspectingBattlefield,
    // Reveal layers belong to Inspect Battlefield; the summary modal covers the diorama.
    reveal: session.revealActive && session.inspectingBattlefield ? revealModel : null,
    mapPins: session.mapPins,
  };
}

function getStatusPillText(phase: PlaybackPhase): string | null {
  switch (phase) {
    case 'outgoing_flight':
      return 'Drag or [Esc] to free camera';
    case 'opposing_turn':
      return 'Enemy Turn';
    case 'incoming_fire':
      return 'Incoming Fire!';
    case 'turn_held_fire':
      return 'Enemy Battery Held Fire';
    case 'idle':
      return null;
  }
}

export function resolveRadarStatus(friendlyUnits: readonly FriendlyUnitView[]): RadarStatus | null {
  const trucks = friendlyUnits.filter((u) => hasRadar(u.unitClass));
  if (trucks.length === 0) return null;
  const living = trucks.filter((u) => !u.destroyed);
  if (living.length === 0) return 'fallback';
  return living.some((u) => u.overclocked) ? 'overclocked' : 'passive';
}

export function projectHudState(
  view: FactionView,
  session: ClientSessionState,
  aimPreview: AimPreviewResult | null,
  difficulty: DifficultyPreset = DEFAULT_DIFFICULTY_PRESET,
  settings: ClientSettings = DEFAULT_CLIENT_SETTINGS,
  revealModel: RevealOverlayModel | null = null,
  revealScrubber: HudRevealScrubberState | null = null,
): HudState {
  const isViewerTurn = view.activeSide === view.viewerSide;
  const selectedUnit =
    view.friendlyUnits.find((u) => u.id === session.selectedUnitId && !u.destroyed) ?? null;
  const firePipCost = selectedUnit
    ? fireActionPipCost(
        selectedUnit.unitClass,
        resolveOrdnance(view, session) === 'chaff' ? 'howitzer_chaff_155mm' : undefined,
      )
    : 1;
  // A Chaff round is no Fire Action, so the Howitzer may fire one after its shells too (issue #136).
  const firesFreeChaff =
    !CHAFF_CONFIG.spendsFireAction && resolveOrdnance(view, session) === 'chaff';
  const canFire =
    isViewerTurn &&
    view.matchOutcome === null &&
    session.playbackPhase === 'idle' &&
    selectedUnit !== null &&
    isArmed(selectedUnit.unitClass) &&
    (!selectedUnit.fireActionSpent || firesFreeChaff) &&
    !selectedUnit.needsReload &&
    view.remainingCommandPips >= firePipCost;

  const canReload =
    isViewerTurn &&
    view.matchOutcome === null &&
    session.playbackPhase === 'idle' &&
    selectedUnit !== null &&
    selectedUnit.needsReload &&
    view.remainingCommandPips >= 1;

  const canScoot =
    isViewerTurn &&
    view.matchOutcome === null &&
    session.playbackPhase === 'idle' &&
    selectedUnit !== null &&
    !selectedUnit.isPinned &&
    (selectedUnit.remainingBudgetMeters > 1e-3 || view.remainingCommandPips >= 1);

  const canOverclock =
    isViewerTurn &&
    view.matchOutcome === null &&
    session.playbackPhase === 'idle' &&
    view.remainingCommandPips >= 1 &&
    !view.friendlyUnits.some((u) => u.overclocked) &&
    view.friendlyUnits.some((u) => !u.destroyed && hasRadar(u.unitClass));

  const hasUnspentCommandPips =
    isViewerTurn &&
    view.matchOutcome === null &&
    view.remainingCommandPips >= 1 &&
    view.friendlyUnits.some(
      (u) =>
        !u.destroyed &&
        (!u.isPinned ||
          u.needsReload ||
          (hasRadar(u.unitClass)
            ? !u.overclocked
            : u.remainingChaffRounds > 0 ||
              (!u.fireActionSpent && view.remainingCommandPips >= fireActionPipCost(u.unitClass)))),
    );

  const hasUnspentFreeScoot =
    isViewerTurn &&
    view.matchOutcome === null &&
    view.friendlyUnits.some(
      (u) => !u.destroyed && !u.isPinned && u.remainingBudgetMeters > 1e-3 && !u.lockResetCleared,
    );

  const lastShot = session.selectedUnitId
    ? session.lastShotByUnit[session.selectedUnitId]?.aim ?? null
    : null;

  return {
    turnNumber: view.turnNumber,
    viewerSide: view.viewerSide,
    activeSide: view.activeSide,
    playbackPhase: session.playbackPhase,
    difficulty,
    wind: view.wind,
    previousWind: view.previousWind,
    cameraYawRad: session.cameraYawRad,
    activeBookmark: session.activeBookmark,
    friendlyUnits: view.friendlyUnits,
    opposingUnits: view.opposingUnits,
    intel: view.intel,
    selectedUnitId: session.selectedUnitId,
    commandPipsPerTurn: view.commandPipsPerTurn,
    remainingCommandPips: view.remainingCommandPips,
    firePipCost,
    mode: session.mode,
    draftAim: session.draftAim,
    arcPreset: session.arcPreset,
    clipRisk: aimPreview ? aimPreview.clipRisk : null,
    ordnance: resolveOrdnance(view, session),
    chaffPreviewCoveredUnitIds: computeChaffPreviewCoveredUnitIds(view, session, aimPreview),
    canFire,
    canScoot,
    canReload,
    canOverclock,
    radarStatus: resolveRadarStatus(view.friendlyUnits),
    hasUnspentCommandPips,
    hasUnspentFreeScoot,
    confirmingEndTurn: session.confirmingEndTurn,
    lastShotAim: lastShot,
    showGhostArc: session.showGhostArc,
    hoveredScootPath: session.hoveredScootPath,
    hoveredRadarMasking: readHoveredRadarMasking(view, session),
    radarMasking: readBatteryRadarMasking(view),
    hotkeyOverlayOpen: session.hotkeyOverlayOpen,
    matchStartOpen: session.matchStartOpen,
    matchOutcome: view.matchOutcome,
    inspectingBattlefield: session.inspectingBattlefield,
    statusPillText: getStatusPillText(session.playbackPhase),
    reveal:
      view.matchOutcome !== null && revealModel !== null
        ? { active: session.revealActive, model: revealModel, scrubber: revealScrubber }
        : null,
    mapPins: session.mapPins,
    settings,
  };
}
