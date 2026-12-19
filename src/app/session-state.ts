import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSessionState,
  type ClientSettings,
  type HudState,
  type InteractionState,
  type PlaybackPhase,
  type RevealOverlayModel,
} from '../contracts/client';
import {
  BALLISTICS_CONFIG,
  type AimPreviewResult,
  type AimSolution,
  type FactionView,
} from '../contracts/sim';

export const DEFAULT_WALKING_SKELETON_AIM: AimSolution = {
  azimuthDeg: 180,
  elevationDeg: 45,
  powerPct: 45,
};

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
  initialAim: AimSolution = DEFAULT_WALKING_SKELETON_AIM,
  matchStartOpen = false,
): ClientSessionState {
  const firstUnit = initialView.friendlyUnits.find((u) => !u.destroyed) ?? null;
  return {
    selectedUnitId: firstUnit ? firstUnit.id : null,
    mode: 'aim',
    draftAim: { ...initialAim },
    arcPreset: 'standard',
    lastShotByUnit: {},
    showGhostArc: false,
    cachedScootField: null,
    hoveredScootPath: null,
    hoveredTerrainPoint: null,
    playbackPhase: 'idle',
    confirmingHoldFire: false,
    inspectingBattlefield: false,
    revealActive: false,
    hotkeyOverlayOpen: false,
    matchStartOpen,
    cameraYawRad: 0,
    activeBookmark: 'valley',
  };
}

export function projectInteractionState(
  session: ClientSessionState,
  aimPreview: AimPreviewResult | null,
  revealModel: RevealOverlayModel | null = null,
): InteractionState {
  const lastShot = session.selectedUnitId
    ? session.lastShotByUnit[session.selectedUnitId] ?? null
    : null;
  return {
    selectedUnitId: session.selectedUnitId,
    mode: session.mode,
    draftAim: session.draftAim,
    arcPreset: session.arcPreset,
    aimPreview,
    showGhostArc: session.showGhostArc,
    ghostArcPoints: lastShot ? lastShot.previewPoints : null,
    scootField: session.cachedScootField,
    hoveredScootPath: session.hoveredScootPath,
    hoveredTerrainPoint: session.hoveredTerrainPoint,
    playbackPhase: session.playbackPhase,
    inspectingBattlefield: session.inspectingBattlefield,
    // Reveal layers belong to Inspect Battlefield; the summary modal covers the diorama.
    reveal: session.revealActive && session.inspectingBattlefield ? revealModel : null,
  };
}

function getStatusPillText(phase: PlaybackPhase): string | null {
  switch (phase) {
    case 'player_flight':
      return 'Drag or [Esc] to free camera';
    case 'ai_turn':
      return 'Enemy Turn';
    case 'ai_incoming':
      return 'Incoming Fire!';
    case 'ai_held_fire':
      return 'Enemy Battery Held Fire';
    case 'idle':
      return null;
  }
}

export function projectHudState(
  view: FactionView,
  session: ClientSessionState,
  aimPreview: AimPreviewResult | null,
  settings: ClientSettings = DEFAULT_CLIENT_SETTINGS,
  revealModel: RevealOverlayModel | null = null,
): HudState {
  const selectedUnit =
    view.friendlyUnits.find((u) => u.id === session.selectedUnitId && !u.destroyed) ?? null;
  const canFire =
    view.activeSide === 'player' &&
    view.matchOutcome === null &&
    session.playbackPhase === 'idle' &&
    selectedUnit !== null &&
    !selectedUnit.fireActionSpent &&
    selectedUnit.reloadCooldownTurns === 0 &&
    (view.activatedUnitId === null || view.activatedUnitId === selectedUnit.id);

  const canScoot =
    view.activeSide === 'player' &&
    view.matchOutcome === null &&
    session.playbackPhase === 'idle' &&
    selectedUnit !== null &&
    !selectedUnit.isPinned &&
    selectedUnit.remainingBudgetMeters > 1e-3 &&
    (view.activatedUnitId === null || view.activatedUnitId === selectedUnit.id);

  const hasUnusedFireAction =
    view.activeSide === 'player' &&
    view.matchOutcome === null &&
    view.friendlyUnits.some(
      (u) =>
        !u.destroyed &&
        !u.fireActionSpent &&
        u.reloadCooldownTurns === 0 &&
        (view.activatedUnitId === null || view.activatedUnitId === u.id),
    );

  const lastShot = session.selectedUnitId
    ? session.lastShotByUnit[session.selectedUnitId]?.aim ?? null
    : null;

  return {
    turnNumber: view.turnNumber,
    activeSide: view.activeSide,
    playbackPhase: session.playbackPhase,
    difficulty: view.difficulty,
    wind: view.wind,
    previousWind: view.previousWind,
    cameraYawRad: session.cameraYawRad,
    activeBookmark: session.activeBookmark,
    friendlyUnits: view.friendlyUnits,
    opposingUnits: view.opposingUnits,
    intel: view.intel,
    selectedUnitId: session.selectedUnitId,
    activatedUnitId: view.activatedUnitId,
    mode: session.mode,
    draftAim: session.draftAim,
    arcPreset: session.arcPreset,
    clipRisk: aimPreview ? aimPreview.clipRisk : null,
    canFire,
    canScoot,
    hasUnusedFireAction,
    confirmingHoldFire: session.confirmingHoldFire,
    lastShotAim: lastShot,
    showGhostArc: session.showGhostArc,
    hoveredScootPath: session.hoveredScootPath,
    hotkeyOverlayOpen: session.hotkeyOverlayOpen,
    matchStartOpen: session.matchStartOpen,
    matchOutcome: view.matchOutcome,
    inspectingBattlefield: session.inspectingBattlefield,
    statusPillText: getStatusPillText(session.playbackPhase),
    reveal:
      view.matchOutcome !== null && revealModel !== null
        ? { active: session.revealActive, model: revealModel }
        : null,
    settings,
  };
}
