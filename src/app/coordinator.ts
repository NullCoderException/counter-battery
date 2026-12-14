import type {
  ClientSessionState,
  DioramaRenderer,
  HudController,
  HudHandlers,
  MountHudFn,
  PlaybackCue,
} from '../contracts/client';
import {
  DEFAULT_DIFFICULTY_PRESET,
  type AimPreviewResult,
  type FactionView,
  type MatchConfig,
  type MatchEngine,
} from '../contracts/sim';
import { createDioramaRenderer } from '../render';
import { createMatch, previewAim } from '../sim';
import { mountHud } from '../ui';
import { resolveFixture } from './fixture-harness';
import {
  createInitialSessionState,
  normalizeDraftAim,
  projectHudState,
  projectInteractionState,
} from './session-state';

export interface BootstrapAppOptions {
  readonly renderer?: DioramaRenderer;
  readonly mountHudFn?: MountHudFn;
  readonly matchConfig?: MatchConfig;
  readonly search?: string;
}

export interface AppShellHandle {
  readonly renderer: DioramaRenderer;
  readonly hud: HudController;
  readonly defaultDifficulty: typeof DEFAULT_DIFFICULTY_PRESET;
  readonly fixtureName: string | null;
  dispose(): void;
}

export function createAppCoordinator(
  dioramaRoot: HTMLElement,
  hudRoot: HTMLElement,
  options: BootstrapAppOptions = {},
): AppShellHandle {
  const search = options.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const fixture = resolveFixture(search, options.matchConfig);

  const engine: MatchEngine = createMatch(fixture.matchConfig);
  const renderer: DioramaRenderer = options.renderer ?? createDioramaRenderer();
  const mountHudImpl: MountHudFn = options.mountHudFn ?? mountHud;

  let currentView: FactionView = engine.getFactionView('player');
  let session: ClientSessionState = createInitialSessionState(currentView, fixture.initialAim);
  let disposed = false;

  const computeCurrentAimPreview = (): AimPreviewResult | null => {
    if (!session.selectedUnitId || session.mode !== 'aim') return null;
    return previewAim(currentView, session.selectedUnitId, session.draftAim);
  };

  let hud!: HudController;

  const updateHudOnly = (): void => {
    if (disposed) return;
    hud.update(projectHudState(currentView, session, computeCurrentAimPreview()));
  };

  const syncAll = (): void => {
    if (disposed) return;
    const preview = computeCurrentAimPreview();
    renderer.syncView(currentView, projectInteractionState(session, preview));
    hud.update(projectHudState(currentView, session, preview));
  };

  const handlePlaybackCue = (cue: PlaybackCue): void => {
    if (disposed) return;
    if (cue.type === 'ai_held_fire') {
      session = { ...session, playbackPhase: 'ai_held_fire' };
      updateHudOnly();
      hud.pushToast({
        message: 'Enemy battery held fire — no radar contact',
        tone: 'info',
        durationMs: 3000,
      });
    } else if (cue.type === 'incoming_visible') {
      session = { ...session, playbackPhase: 'ai_incoming' };
      updateHudOnly();
    }
  };

  const runFire = async (): Promise<void> => {
    if (disposed || session.playbackPhase !== 'idle' || !session.selectedUnitId) return;

    const unitId = session.selectedUnitId;
    const aim = session.draftAim;
    const result = engine.dispatch({ type: 'fire', unitId, aim });

    if (!result.ok) {
      hud.pushToast({ message: result.message, tone: 'warning', durationMs: 2500 });
      return;
    }

    const preview = computeCurrentAimPreview();
    session = {
      ...session,
      playbackPhase: 'player_flight',
      confirmingHoldFire: false,
      lastShotByUnit: preview
        ? {
            ...session.lastShotByUnit,
            [unitId]: { aim: { ...aim }, previewPoints: preview.points },
          }
        : session.lastShotByUnit,
    };

    // Lock HUD during playback; DEFER authoritative renderer.syncView until playTimeline resolves (ADR-0003).
    updateHudOnly();

    await renderer.playTimeline(result.timeline, handlePlaybackCue);
    if (disposed) return;

    currentView = result.view;
    session = { ...session, playbackPhase: 'idle' };
    syncAll();
  };

  const runEndTurn = async (): Promise<void> => {
    if (disposed || session.playbackPhase !== 'idle' || currentView.activeSide !== 'player') {
      return;
    }

    const hudSnapshot = projectHudState(currentView, session, computeCurrentAimPreview());
    if (hudSnapshot.hasUnusedFireAction && !session.confirmingHoldFire) {
      session = { ...session, confirmingHoldFire: true };
      updateHudOnly();
      return;
    }

    session = { ...session, confirmingHoldFire: false };
    const endRes = engine.dispatch({ type: 'end_turn' });
    if (!endRes.ok) {
      hud.pushToast({ message: endRes.message, tone: 'warning', durationMs: 2500 });
      return;
    }

    currentView = endRes.view;
    session = { ...session, playbackPhase: 'ai_turn' };
    updateHudOnly();

    if (endRes.timeline.durationSec > 0) {
      await renderer.playTimeline(endRes.timeline, handlePlaybackCue);
      if (disposed) return;
    }

    const aiRes = engine.stepAiTurn();
    await renderer.playTimeline(aiRes.timeline, handlePlaybackCue);
    if (disposed) return;

    currentView = aiRes.view;
    const firstAlive = currentView.friendlyUnits.find((u) => !u.destroyed) ?? null;
    session = {
      ...session,
      selectedUnitId: session.selectedUnitId ?? (firstAlive ? firstAlive.id : null),
      playbackPhase: 'idle',
      confirmingHoldFire: false,
    };
    syncAll();
  };

  const handlers: HudHandlers = {
    onSelectUnit: (unitId) => {
      if (disposed || session.playbackPhase !== 'idle') return;
      session = { ...session, selectedUnitId: unitId, confirmingHoldFire: false };
      syncAll();
    },
    onSetMode: (mode) => {
      if (disposed || session.playbackPhase !== 'idle') return;
      session = { ...session, mode, confirmingHoldFire: false };
      syncAll();
    },
    onChangeAim: (patch) => {
      if (disposed || session.playbackPhase !== 'idle') return;
      session = {
        ...session,
        draftAim: normalizeDraftAim(session.draftAim, patch),
        confirmingHoldFire: false,
      };
      syncAll();
    },
    onSelectArcPreset: () => {},
    onLoadLastShot: () => {},
    onToggleGhostArc: () => {},
    onFire: () => {
      void runFire();
    },
    onEndTurn: () => {
      void runEndTurn();
    },
    onFocusBookmark: (bookmark) => {
      renderer.focusCamera({ kind: 'bookmark', bookmark });
    },
    onFocusIntel: (intelId) => {
      renderer.focusCamera({ kind: 'intel', intelId });
    },
    onNewMatch: () => {},
    onToggleInspect: () => {},
  };

  hud = mountHudImpl(hudRoot, handlers);

  renderer.mount(dioramaRoot, currentView, {
    onTerrainHover: (worldPos) => {
      if (disposed) return;
      session = { ...session, hoveredTerrainPoint: worldPos };
    },
    onTerrainClick: () => {},
    onUnitClick: (unitId) => {
      handlers.onSelectUnit(unitId);
    },
    onCameraYawChange: (yawRad) => {
      if (disposed) return;
      session = { ...session, cameraYawRad: yawRad };
      updateHudOnly();
    },
  });

  syncAll();

  if (fixture.autoFireOnMount) {
    void runFire();
  }

  return {
    renderer,
    hud,
    defaultDifficulty: DEFAULT_DIFFICULTY_PRESET,
    fixtureName: fixture.name,
    dispose(): void {
      disposed = true;
      hud.dispose();
      renderer.dispose();
    },
  };
}
