import {
  MAX_MAP_PINS,
  type AudioEngine,
  type ClientSessionState,
  type DioramaRenderer,
  type HudController,
  type HudHandlers,
  type HudRevealScrubberState,
  type HudState,
  type MountHudFn,
  type OrdnanceChoice,
  type PlaybackCue,
  type RevealOverlayModel,
} from '../contracts/client';
import {
  CHAFF_CONFIG,
  COUNTER_BATTERY_CONFIG,
  DEFAULT_DIFFICULTY_PRESET,
  hasRadar,
  isArmed,
  isChaff,
  unitDisplayName,
  type AiCommander,
  type AimPreviewResult,
  type DestroyedWreckView,
  type DifficultyPreset,
  type FactionSide,
  type FactionView,
  type MatchConfig,
  type MatchEngine,
  type OrdnanceType,
  type ResolutionTimeline,
  type RevealedMatchHistory,
} from '../contracts/sim';
import { createAudioEngine } from '../audio';
import { createDioramaRenderer } from '../render';
import {
  computeScootField,
  createAiCommander,
  createMatch,
  previewAim,
  sampleScootPath,
} from '../sim';
import { mountHud, resolveSmartInteractionMode, type SmartModeTrigger } from '../ui';
import {
  attachAimKeyboardController,
  computeDefaultChaffAim,
  matchArcPreset,
  resolveArcPresetAim,
  resolveTerrainAimInteraction,
} from './aim-input';
import {
  COACHING_HINT_DURATION_MS,
  COACHING_HINT_MESSAGES,
  createCoachingHints,
} from './coaching-hints';
import { resolveFixture } from './fixture-harness';
import { buildRevealStepModel, projectRevealStepView, revealStepCount } from './reveal-steps';
import { buildRevealOverlayModel } from './reveal-model';
import {
  createInitialSessionState,
  normalizeDraftAim,
  projectHudState,
  projectInteractionState,
  readHoveredRadarMasking,
  resolveOrdnance,
  toggleMapPinAt,
} from './session-state';
import { createSettingsStore, type SettingsStore } from './settings-store';

export interface BootstrapAppOptions {
  readonly renderer?: DioramaRenderer;
  readonly mountHudFn?: MountHudFn;
  readonly matchConfig?: MatchConfig;
  readonly difficulty?: DifficultyPreset;
  readonly engine?: MatchEngine;
  readonly aiCommander?: AiCommander;
  readonly search?: string;
  /** Seed source for Start Match with a blank seed (injectable for tests). */
  readonly randomSeed?: () => number;
  /** Audio engine driven by playback cues (ADR-0004). Defaults to the `src/audio` engine. */
  readonly audio?: AudioEngine;
  /** Persisted player preferences. Defaults to a `localStorage`-backed store. */
  readonly settingsStore?: SettingsStore;
}

const HUMAN_SIDE: FactionSide = 'north';
const AI_SIDE: FactionSide = 'south';

/** Fresh human-readable 6-digit seed, same range as the Match-Start "Random Seed" button. */
export function pickRandomSeed(): number {
  let r: number;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    r = crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
  } else {
    r = Math.random();
  }
  return 100000 + Math.floor(r * 900000);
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
  const queryParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const openMatchStartOnMount =
    fixture.name === 'match-start' ||
    (fixture.name === null &&
      !options.matchConfig &&
      !options.engine &&
      !queryParams.has('seed') &&
      !queryParams.has('archetype'));

  let activeDifficulty: DifficultyPreset = options.difficulty ?? fixture.difficulty;
  let engine: MatchEngine =
    options.engine ??
    (fixture.createEngine ? fixture.createEngine() : createMatch(fixture.matchConfig));
  const renderer: DioramaRenderer = options.renderer ?? createDioramaRenderer();
  const mountHudImpl: MountHudFn = options.mountHudFn ?? mountHud;
  const randomSeed = options.randomSeed ?? pickRandomSeed;
  const audio: AudioEngine = options.audio ?? createAudioEngine();
  const settingsStore: SettingsStore = options.settingsStore ?? createSettingsStore();

  let currentView: FactionView = engine.getFactionView(HUMAN_SIDE);
  let aiCommander: AiCommander =
    options.aiCommander ??
    createAiCommander({
      side: AI_SIDE,
      difficulty: activeDifficulty,
      seed: currentView.seed,
    });
  let session: ClientSessionState = createInitialSessionState(
    currentView,
    fixture.initialAim,
    openMatchStartOnMount,
  );
  let pinnedGroundTargetByOrdnance: Record<
    OrdnanceChoice,
    { readonly x: number; readonly y: number; readonly z: number } | null
  > = { he: null, chaff: null };
  let nextMapPinSeq = 1;
  let isAnimatingMove = false;
  let disposed = false;

  const isMatchInteractionIdle = (): boolean =>
    !disposed &&
    !isAnimatingMove &&
    !session.matchStartOpen &&
    session.playbackPhase === 'idle' &&
    currentView.matchOutcome === null;

  const isTextInputFocused = (target: EventTarget | null): boolean => {
    const activeEl =
      target instanceof HTMLElement
        ? target
        : typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    if (!activeEl) return false;
    const tag = activeEl.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl.isContentEditable;
  };

  const computeCurrentAimPreview = (): AimPreviewResult | null => {
    const unit = getSelectedLivingUnit();
    if (!unit || !isArmed(unit.unitClass) || !session.selectedUnitId || session.mode !== 'aim') {
      return null;
    }
    return previewAim(currentView, session.selectedUnitId, session.draftAim, selectedOrdnanceType());
  };

  const activeOrdnance = (): OrdnanceChoice => resolveOrdnance(currentView, session);

  /** `undefined` is the Unit's own weapon. */
  const selectedOrdnanceType = (): OrdnanceType | undefined =>
    activeOrdnance() === 'chaff' ? 'howitzer_chaff_155mm' : undefined;

  /** Updates `draftAim` and keeps the separate HE / Chaff draft slots in sync. */
  const withUpdatedDraftAim = (
    current: ClientSessionState,
    nextAim: ClientSessionState['draftAim'],
    nextArcPreset: ClientSessionState['arcPreset'],
  ): ClientSessionState => {
    const ordnance = resolveOrdnance(currentView, current);
    return {
      ...current,
      draftAim: nextAim,
      heDraftAim: ordnance === 'he' ? nextAim : current.heDraftAim,
      chaffDraftAim: ordnance === 'chaff' ? nextAim : current.chaffDraftAim,
      arcPreset: nextArcPreset,
    };
  };

  /** Leaves Chaff mode and restores the saved HE draft aim (no friendly-fire carryover). */
  const restoreHeDraftAim = (
    current: ClientSessionState,
    clearChaffDraft = false,
  ): ClientSessionState => {
    const wasChaff = current.ordnance === 'chaff';
    const nextHeAim = current.heDraftAim;
    return {
      ...current,
      ordnance: 'he',
      draftAim: wasChaff ? nextHeAim : current.draftAim,
      arcPreset: wasChaff ? matchArcPreset(nextHeAim.elevationDeg) : current.arcPreset,
      chaffDraftAim: clearChaffDraft
        ? null
        : wasChaff
          ? current.draftAim
          : current.chaffDraftAim,
    };
  };

  const getSelectedLivingUnit = () =>
    currentView.friendlyUnits.find((u) => u.id === session.selectedUnitId && !u.destroyed) ?? null;

  const rebuildScootField = (forceRecompute = false): void => {
    const unit = getSelectedLivingUnit();
    if (
      session.mode !== 'scoot' ||
      !unit ||
      currentView.matchOutcome !== null ||
      session.playbackPhase !== 'idle'
    ) {
      if (session.cachedScootField !== null || session.hoveredScootPath !== null) {
        session = { ...session, cachedScootField: null, hoveredScootPath: null };
      }
      return;
    }

    if (
      !forceRecompute &&
      session.cachedScootField !== null &&
      session.cachedScootField.unitId === unit.id &&
      Math.abs(session.cachedScootField.remainingBudgetMeters - unit.remainingBudgetMeters) < 1e-4 &&
      session.cachedScootField.topUpBudgetMeters > 0 === currentView.remainingCommandPips >= 1 &&
      Math.abs(session.cachedScootField.origin.x - unit.position.x) < 1e-4 &&
      Math.abs(session.cachedScootField.origin.z - unit.position.z) < 1e-4
    ) {
      return;
    }

    const field = computeScootField(currentView, unit.id);
    const hovered =
      session.hoveredTerrainPoint !== null
        ? sampleScootPath(field, {
            x: session.hoveredTerrainPoint.x,
            z: session.hoveredTerrainPoint.z,
          })
        : null;
    session = { ...session, cachedScootField: field, hoveredScootPath: hovered };
  };

  const applySmartMode = (trigger: SmartModeTrigger): void => {
    const unit = getSelectedLivingUnit();
    const nextMode = resolveSmartInteractionMode(
      unit,
      currentView.remainingCommandPips,
      trigger,
    );
    session = {
      ...session,
      mode: nextMode,
      cachedScootField: null,
      // Drop the stale hover sample (last aim point / just-reached move destination) so the
      // Scoot readout doesn't claim "Unreachable" or "Path 0 m" before the next real hover.
      hoveredTerrainPoint: null,
      hoveredScootPath: null,
    };
    rebuildScootField(true);
  };

  /**
   * Post-match Reveal (issue #79) and its turn scrubber (issue #85). Built once per finished
   * match, and only from `getRevealedHistory()`, which the engine keeps `null` while the match
   * is live (ADR-0001).
   */
  interface RevealCache {
    readonly engine: MatchEngine;
    readonly history: RevealedMatchHistory | null;
    readonly whole: RevealOverlayModel | null;
    /** Last Reveal Step shown: its model and the rewound view the renderer draws for it. */
    step: { readonly index: number; readonly model: RevealOverlayModel; readonly view: FactionView } | null;
  }
  let cachedReveal: RevealCache | null = null;
  const getRevealCache = (): RevealCache | null => {
    if (currentView.matchOutcome === null) return null;
    if (cachedReveal === null || cachedReveal.engine !== engine) {
      const history = engine.getRevealedHistory();
      cachedReveal = {
        engine,
        history,
        whole: history ? buildRevealOverlayModel(history, currentView.viewerSide) : null,
        step: null,
      };
    }
    return cachedReveal;
  };
  /** The selected Reveal Step, or `null` while the whole match is shown. */
  const getRevealStep = (): RevealCache['step'] => {
    const cache = getRevealCache();
    if (!cache?.history || !cache.whole || session.revealStep === null) return null;
    if (cache.step === null || cache.step.index !== session.revealStep) {
      const model = buildRevealStepModel(cache.history, cache.whole, session.revealStep);
      cache.step = {
        index: session.revealStep,
        model,
        view: projectRevealStepView(currentView, cache.history, model),
      };
    }
    return cache.step;
  };
  const getRevealModel = (): RevealOverlayModel | null =>
    getRevealStep()?.model ?? getRevealCache()?.whole ?? null;
  const getRevealScrubber = (): HudRevealScrubberState | null => {
    const history = getRevealCache()?.history;
    return history
      ? { stepCount: revealStepCount(history), stepIndex: session.revealStep }
      : null;
  };
  /** The renderer draws the rewound Battlefield only while a Reveal Step is actually on show. */
  const getRenderView = (): FactionView => {
    if (!session.revealActive || !session.inspectingBattlefield) return currentView;
    return getRevealStep()?.view ?? currentView;
  };

  let hud!: HudController;

  const projectHud = (preview: AimPreviewResult | null): HudState =>
    projectHudState(
      currentView,
      session,
      preview,
      activeDifficulty,
      settingsStore.get(),
      getRevealModel(),
      getRevealScrubber(),
    );

  const updateHudOnly = (): void => {
    if (disposed) return;
    hud.update(projectHud(computeCurrentAimPreview()));
  };

  const syncAll = (): void => {
    if (disposed) return;
    const preview = computeCurrentAimPreview();
    renderer.syncView(
      getRenderView(),
      projectInteractionState(
        session,
        preview,
        getRevealModel(),
        readHoveredRadarMasking(currentView, session),
        activeOrdnance(),
      ),
    );
    hud.update(projectHud(preview));
  };

  const emitFriendlyDamageToasts = (timeline: ResolutionTimeline, view: FactionView): void => {
    const totals = new Map<string, { damage: number; remainingHp: number }>();
    for (const evt of timeline.events) {
      if (evt.type !== 'projectile_impacted') continue;
      for (const report of evt.friendlyDamage) {
        const prev = totals.get(report.unitId);
        totals.set(report.unitId, {
          damage: (prev?.damage ?? 0) + report.damage,
          remainingHp: report.remainingHp,
        });
      }
    }
    for (const [unitId, summary] of totals.entries()) {
      if (summary.damage <= 0) continue;
      const unit = view.friendlyUnits.find((u) => u.id === unitId);
      const name = unit ? unitDisplayName(unit.id, unit.unitClass) : 'Unit';
      const maxHp = unit?.maxHp ?? 100;
      hud.pushToast({
        message: `Friendly ${name} hit (-${summary.damage} HP · ${summary.remainingHp}/${maxHp} HP)`,
        tone: 'danger',
        durationMs: 3000,
      });
    }
  };

  /**
   * First-match coaching hints (issue #81). Evaluated only when the coordinator adopts a new
   * player `FactionView` (plus that step's player-projected timeline), so no hint can depend
   * on hidden enemy state (ADR-0001). At most one hint is shown per step.
   */
  const coachingHints = createCoachingHints();

  const showCoachingHint = (
    previous: FactionView | null,
    timeline: ResolutionTimeline | null,
  ): void => {
    if (disposed) return;
    const hintId = coachingHints.evaluate(
      { previous, next: currentView, timeline },
      settingsStore.get().hints,
    );
    if (hintId === null) return;
    hud.pushToast({
      id: `hint-${hintId}`,
      message: COACHING_HINT_MESSAGES[hintId],
      tone: 'hint',
      durationMs: COACHING_HINT_DURATION_MS,
    });
  };

  /** Hints default to off once a first match has been played out, unless the player chose. */
  const retireHintsAfterCompletedMatch = (previous: FactionView): void => {
    if (previous.matchOutcome !== null || currentView.matchOutcome === null) return;
    if (settingsStore.isExplicit('hints')) return;
    settingsStore.update({ hints: false });
    updateHudOnly();
  };

  /** Losing the last Radar Truck changes the match for that side, so it gets its own message. */
  const announceRadarLoss = (wreck: DestroyedWreckView): void => {
    const isEnemy = wreck.side !== currentView.viewerSide;
    const standsAnother = isEnemy
      ? currentView.opposingUnits.some(
          (u) => u.id !== wreck.id && hasRadar(u.unitClass) && u.visibility === 'hidden',
        )
      : currentView.friendlyUnits.some(
          (u) => u.id !== wreck.id && hasRadar(u.unitClass) && !u.destroyed,
        );
    if (standsAnother) return;
    const factor = COUNTER_BATTERY_CONFIG.acousticFallbackMultiplier;
    hud.pushToast({
      message: isEnemy
        ? `Enemy radar down — their Origin Zones on you are ×${factor} wider`
        : `Radar down — Acoustic Fallback, enemy Origin Zones ×${factor} wider`,
      tone: isEnemy ? 'success' : 'danger',
      durationMs: 5000,
    });
  };

  const handlePlaybackCue = (cue: PlaybackCue): void => {
    if (disposed) return;
    // Audio hears the match only through these cues (ADR-0004), so it cannot leak hidden state.
    audio.handleCue(cue);
    if (cue.type === 'turn_held_fire') {
      session = { ...session, playbackPhase: 'turn_held_fire' };
      updateHudOnly();
      hud.pushToast({
        // An EM Origin Zone may still follow (issue #112), so this speaks of shots only.
        message: 'Enemy battery held fire — no shots traced',
        tone: 'info',
        durationMs: 3000,
      });
    } else if (cue.type === 'incoming_visible') {
      session = { ...session, playbackPhase: 'incoming_fire' };
      updateHudOnly();
      hud.pushToast({
        message: 'Incoming Fire!',
        tone: 'danger',
        durationMs: 3000,
      });
    } else if (cue.type === 'impact_contact') {
      const bandLabel =
        cue.intel.hitBand === 'direct'
          ? 'Direct Hit!'
          : cue.intel.hitBand === 'heavy'
            ? 'Heavy Splash!'
            : 'Light Splash';
      hud.pushToast({
        message: `Impact Contact — ${bandLabel}`,
        tone: cue.intel.hitBand === 'light' ? 'info' : 'success',
        durationMs: 3000,
      });
    } else if (cue.type === 'projectile_impacted' && isChaff(cue.ordnanceType)) {
      const factor = CHAFF_CONFIG.originZoneMultiplier;
      const isEnemy = cue.shooterSide !== currentView.viewerSide;
      hud.pushToast({
        message: isEnemy
          ? `Enemy Chaff Cloud — shots from inside it give you Origin Zones ×${factor} wider`
          : `Chaff Cloud up — shots from inside it give Origin Zones ×${factor} wider`,
        tone: isEnemy ? 'warning' : 'success',
        durationMs: 4000,
      });
    } else if (cue.type === 'origin_zone_plotted') {
      const name = unitDisplayName(cue.intel.sourceUnitId, cue.intel.unitClass);
      hud.pushToast({
        message: hasRadar(cue.intel.unitClass)
          ? `EM Contact — Enemy ${name} Overclocked (L${cue.intel.lockLevel})`
          : `Radar Contact — Enemy ${name} Origin Zone (L${cue.intel.lockLevel})`,
        tone: 'warning',
        durationMs: 3000,
      });
    } else if (cue.type === 'unit_destroyed') {
      const name = unitDisplayName(cue.wreck.id, cue.wreck.unitClass);
      const isEnemy = cue.wreck.side !== currentView.viewerSide;
      hud.pushToast({
        message: isEnemy ? `Enemy ${name} Destroyed!` : `Friendly ${name} Destroyed!`,
        tone: isEnemy ? 'success' : 'danger',
        durationMs: 3000,
      });
      if (hasRadar(cue.wreck.unitClass)) announceRadarLoss(cue.wreck);
    }
  };

  /**
   * Plays a timeline but never lets a renderer failure escape: a rejected/throwing
   * playTimeline would otherwise leave `playbackPhase` / `isAnimatingMove` stuck and
   * lock the game. The sim has already resolved, so callers always continue to adopt
   * the authoritative view, restore an idle state and resync.
   */
  const playTimelineSafely = async (timeline: ResolutionTimeline): Promise<void> => {
    try {
      await renderer.playTimeline(timeline, handlePlaybackCue);
    } catch (error) {
      reportPlaybackFailure(error);
    }
  };

  const reportPlaybackFailure = (error: unknown): void => {
    if (disposed) return;
    console.error('[counter-battery] playback failed; resyncing view', error);
    hud.pushToast({
      message: 'Playback interrupted — battlefield resynced',
      tone: 'warning',
      durationMs: 2500,
    });
  };

  const runFire = async (): Promise<void> => {
    if (
      disposed ||
      isAnimatingMove ||
      session.matchStartOpen ||
      session.playbackPhase !== 'idle' ||
      !session.selectedUnitId
    ) {
      return;
    }

    const unitId = session.selectedUnitId;
    const aim = session.draftAim;
    const viewBeforeFire = currentView;
    const ordnanceType = selectedOrdnanceType();
    const result = engine.dispatch(HUMAN_SIDE, {
      type: 'fire',
      unitId,
      aim,
      ...(ordnanceType && { ordnanceType }),
    });

    if (!result.ok) {
      hud.pushToast({ message: result.message, tone: 'warning', durationMs: 2500 });
      return;
    }

    audio.playInterfaceSound?.('fire_confirm');
    const preview = previewAim(currentView, unitId, aim, ordnanceType);
    if (ordnanceType) {
      pinnedGroundTargetByOrdnance.chaff = null;
    }
    const restoredSession = ordnanceType ? restoreHeDraftAim(session, true) : session;
    session = {
      ...restoredSession,
      playbackPhase: 'outgoing_flight',
      confirmingEndTurn: false,
      ordnance: 'he',
      // A Chaff round goes over the player's own guns, so it is no shot to correct from.
      lastShotByUnit: ordnanceType
        ? session.lastShotByUnit
        : {
            ...session.lastShotByUnit,
            [unitId]: { aim: { ...aim }, previewPoints: preview.points },
          },
    };

    // Lock HUD during playback; DEFER authoritative renderer.syncView until playTimeline resolves (ADR-0003).
    updateHudOnly();

    await playTimelineSafely(result.timeline);
    if (disposed) return;

    currentView = result.view;
    session = {
      ...session,
      playbackPhase: 'idle',
      confirmingEndTurn: false,
      inspectingBattlefield: currentView.matchOutcome ? false : session.inspectingBattlefield,
      cachedScootField: null,
      hoveredScootPath: null,
    };
    if (currentView.matchOutcome === null) {
      // A Chaff round leaves the Howitzer its shot, so the next thing to do is usually to aim it.
      applySmartMode(ordnanceType ? 'post_chaff' : 'post_fire');
    }
    syncAll();
    emitFriendlyDamageToasts(result.timeline, currentView);
    showCoachingHint(viewBeforeFire, result.timeline);
    retireHintsAfterCompletedMatch(viewBeforeFire);
  };

  const runMove = async (worldPos: { readonly x: number; readonly z: number }): Promise<void> => {
    if (
      disposed ||
      isAnimatingMove ||
      session.matchStartOpen ||
      session.playbackPhase !== 'idle' ||
      currentView.activeSide !== currentView.viewerSide ||
      currentView.matchOutcome !== null ||
      !session.selectedUnitId
    ) {
      return;
    }

    const unitId = session.selectedUnitId;
    const viewBeforeMove = currentView;
    const result = engine.dispatch(HUMAN_SIDE, {
      type: 'move',
      unitId,
      destination: { x: worldPos.x, z: worldPos.z },
    });

    if (!result.ok) {
      hud.pushToast({ message: result.message, tone: 'warning', durationMs: 2400 });
      return;
    }

    isAnimatingMove = true;
    session = {
      ...session,
      confirmingEndTurn: false,
      hoveredScootPath: null,
    };

    // Defer authoritative renderer.syncView until movement timeline completes (ADR-0003).
    try {
      await playTimelineSafely(result.timeline);
    } finally {
      isAnimatingMove = false;
    }
    if (disposed) return;

    currentView = result.view;
    applySmartMode('post_move');
    syncAll();
    showCoachingHint(viewBeforeMove, result.timeline);
  };

  /** Manual Reload of the selected Unit (issue #111). */
  const runReload = async (): Promise<void> => {
    if (!isMatchInteractionIdle() || !session.selectedUnitId) return;
    const viewBeforeReload = currentView;
    const result = engine.dispatch(HUMAN_SIDE, { type: 'reload', unitId: session.selectedUnitId });
    if (!result.ok) {
      hud.pushToast({ message: result.message, tone: 'warning', durationMs: 2500 });
      return;
    }

    audio.playInterfaceSound?.('mode_toggle');
    currentView = result.view;
    session = { ...session, confirmingEndTurn: false };
    applySmartMode('post_reload');
    syncAll();
    showCoachingHint(viewBeforeReload, result.timeline);
  };

  /** High-Gain Overclock (issue #112): the selected Radar Truck, else the first living one. */
  const runOverclock = (): void => {
    if (!isMatchInteractionIdle()) return;
    const trucks = currentView.friendlyUnits.filter((u) => !u.destroyed && hasRadar(u.unitClass));
    const truck = trucks.find((u) => u.id === session.selectedUnitId) ?? trucks[0];
    if (!truck) return;
    const viewBeforeOverclock = currentView;
    const result = engine.dispatch(HUMAN_SIDE, { type: 'overclock_radar', unitId: truck.id });
    if (!result.ok) {
      hud.pushToast({ message: result.message, tone: 'warning', durationMs: 2500 });
      return;
    }

    audio.playInterfaceSound?.('fire_confirm');
    currentView = result.view;
    session = { ...session, confirmingEndTurn: false };
    // The Pip may have been the last one, which changes what the selected Unit can still do.
    const selected = getSelectedLivingUnit();
    const selectedLostScoot =
      session.mode === 'scoot' &&
      (!selected || (selected.remainingBudgetMeters <= 1e-3 && currentView.remainingCommandPips < 1));
    if (truck.id === session.selectedUnitId || selectedLostScoot) {
      applySmartMode('post_overclock');
    } else {
      rebuildScootField(true);
    }
    syncAll();
    showCoachingHint(viewBeforeOverclock, result.timeline);
  };

  const runEndTurn = async (): Promise<void> => {
    if (
      disposed ||
      isAnimatingMove ||
      session.matchStartOpen ||
      session.playbackPhase !== 'idle' ||
      currentView.activeSide !== currentView.viewerSide ||
      currentView.matchOutcome !== null
    ) {
      return;
    }

    const hudSnapshot = projectHud(computeCurrentAimPreview());
    if (
      (hudSnapshot.hasUnspentCommandPips || hudSnapshot.hasUnspentFreeScoot) &&
      !session.confirmingEndTurn
    ) {
      session = { ...session, confirmingEndTurn: true };
      updateHudOnly();
      return;
    }

    session = { ...session, confirmingEndTurn: false };
    const viewBeforeEndTurn = currentView;
    const endRes = engine.dispatch(HUMAN_SIDE, { type: 'end_turn' });
    if (!endRes.ok) {
      hud.pushToast({ message: endRes.message, tone: 'warning', durationMs: 2500 });
      return;
    }

    currentView = endRes.view;
    session = { ...session, playbackPhase: 'opposing_turn' };
    updateHudOnly();

    let incomingTimeline: ResolutionTimeline | null = null;
    try {
      if (endRes.timeline.durationSec > 0) {
        await playTimelineSafely(endRes.timeline);
        if (disposed) return;
      }

      aiCommander.playTurn(engine);
      incomingTimeline = engine.getIncomingTimeline(HUMAN_SIDE);
      if (incomingTimeline) {
        await playTimelineSafely(incomingTimeline);
      }
    } catch (error) {
      // External AI commander or playback threw: still hand control back rather than locking the game.
      reportPlaybackFailure(error);
    }
    if (disposed) return;

    currentView = engine.getFactionView(HUMAN_SIDE);
    const stillAliveSelected = currentView.friendlyUnits.some(
      (u) => u.id === session.selectedUnitId && !u.destroyed,
    );
    const firstAlive = currentView.friendlyUnits.find((u) => !u.destroyed) ?? null;
    pinnedGroundTargetByOrdnance.chaff = null;
    session = {
      ...restoreHeDraftAim(session, true),
      selectedUnitId: stillAliveSelected
        ? session.selectedUnitId
        : firstAlive
          ? firstAlive.id
          : null,
      playbackPhase: 'idle',
      confirmingEndTurn: false,
      cachedScootField: null,
      hoveredScootPath: null,
    };
    applySmartMode('turn_start');
    syncAll();
    if (incomingTimeline) emitFriendlyDamageToasts(incomingTimeline, currentView);
    showCoachingHint(viewBeforeEndTurn, incomingTimeline);
    retireHintsAfterCompletedMatch(viewBeforeEndTurn);
  };

  const canAdjustSelectedUnitAim = (): boolean => {
    if (
      disposed ||
      session.matchStartOpen ||
      session.playbackPhase !== 'idle' ||
      currentView.activeSide !== currentView.viewerSide ||
      currentView.matchOutcome !== null ||
      !session.selectedUnitId
    ) {
      return false;
    }
    const unit = getSelectedLivingUnit();
    return unit !== null && isArmed(unit.unitClass);
  };

  const handlers: HudHandlers = {
    onSelectUnit: (unitId) => {
      if (disposed || isAnimatingMove || session.playbackPhase !== 'idle' || currentView.matchOutcome !== null) {
        return;
      }
      // Interface sounds answer the player's own accepted input only (issue #82).
      if (unitId !== session.selectedUnitId) {
        audio.playInterfaceSound?.('unit_select');
        pinnedGroundTargetByOrdnance = { he: null, chaff: null };
      }
      session = {
        ...restoreHeDraftAim(session),
        selectedUnitId: unitId,
        confirmingEndTurn: false,
        cachedScootField: null,
        hoveredScootPath: null,
      };
      applySmartMode('select_unit');
      syncAll();
    },
    onSetMode: (requestedMode) => {
      if (disposed || isAnimatingMove || session.playbackPhase !== 'idle' || currentView.matchOutcome !== null) {
        return;
      }
      // An unarmed Unit has nothing to aim: leaving Scoot or Pin mode puts it back in its smart mode.
      const selected = getSelectedLivingUnit();
      const mode =
        requestedMode === 'aim' && selected && !isArmed(selected.unitClass)
          ? resolveSmartInteractionMode(selected, currentView.remainingCommandPips, 'select_unit')
          : requestedMode;
      if (mode === 'scoot') {
        const unit = getSelectedLivingUnit();
        if (!unit) return;
        if (unit.isPinned) {
          hud.pushToast({
            message: 'Unit is Pinned (>32° slopes) and cannot Scoot — Aim & Fire still available.',
            tone: 'warning',
            durationMs: 2600,
          });
          return;
        }
        if (unit.remainingBudgetMeters <= 1e-3 && currentView.remainingCommandPips < 1) {
          return;
        }
      }
      if (mode !== session.mode) audio.playInterfaceSound?.('mode_toggle');
      session = {
        ...session,
        mode,
        confirmingEndTurn: false,
        hoveredTerrainPoint: null,
        hoveredScootPath: null,
      };
      rebuildScootField(true);
      syncAll();
    },
    onChangeAim: (patch) => {
      if (!canAdjustSelectedUnitAim()) return;
      pinnedGroundTargetByOrdnance[activeOrdnance()] = null;
      const nextAim = normalizeDraftAim(session.draftAim, patch);
      session = {
        ...withUpdatedDraftAim(session, nextAim, matchArcPreset(nextAim.elevationDeg)),
        confirmingEndTurn: false,
      };
      syncAll();
    },
    onSelectArcPreset: (preset) => {
      if (!canAdjustSelectedUnitAim()) return;
      const nextAim = resolveArcPresetAim(
        currentView,
        session.selectedUnitId,
        session.draftAim,
        preset,
        pinnedGroundTargetByOrdnance[activeOrdnance()],
      );
      session = {
        ...withUpdatedDraftAim(session, nextAim, preset),
        confirmingEndTurn: false,
      };
      syncAll();
    },
    onLoadLastShot: () => {
      if (!canAdjustSelectedUnitAim() || !session.selectedUnitId) return;
      const lastShot = session.lastShotByUnit[session.selectedUnitId];
      if (!lastShot) return;
      pinnedGroundTargetByOrdnance[activeOrdnance()] = null;
      const nextAim = normalizeDraftAim(session.draftAim, lastShot.aim);
      session = {
        ...withUpdatedDraftAim(session, nextAim, matchArcPreset(nextAim.elevationDeg)),
        confirmingEndTurn: false,
      };
      syncAll();
    },
    onToggleGhostArc: () => {
      if (disposed) return;
      session = { ...session, showGhostArc: !session.showGhostArc };
      syncAll();
    },
    onFire: () => {
      void runFire();
    },
    onSelectOrdnance: (ordnance) => {
      if (!canAdjustSelectedUnitAim()) return;
      const before = activeOrdnance();
      const after = resolveOrdnance(currentView, { ...session, ordnance });
      if (after === before) {
        session = { ...session, ordnance: after, confirmingEndTurn: false };
        syncAll();
        return;
      }
      audio.playInterfaceSound?.('mode_toggle');
      if (after === 'chaff') {
        const nextChaffAim =
          session.chaffDraftAim ?? computeDefaultChaffAim(currentView, session.selectedUnitId);
        session = {
          ...session,
          ordnance: 'chaff',
          heDraftAim: session.draftAim,
          chaffDraftAim: nextChaffAim,
          draftAim: nextChaffAim,
          arcPreset: matchArcPreset(nextChaffAim.elevationDeg),
          confirmingEndTurn: false,
        };
      } else {
        session = {
          ...restoreHeDraftAim(session),
          confirmingEndTurn: false,
        };
      }
      syncAll();
    },
    onReload: () => {
      void runReload();
    },
    onOverclock: () => {
      runOverclock();
    },
    onEndTurn: () => {
      void runEndTurn();
    },
    onFocusBookmark: (bookmark) => {
      if (disposed) return;
      renderer.focusCamera({ kind: 'bookmark', bookmark });
      session = { ...session, activeBookmark: bookmark };
      updateHudOnly();
    },
    onFocusIntel: (intelId) => {
      if (disposed) return;
      renderer.focusCamera({ kind: 'intel', intelId });
      session = { ...session, activeBookmark: null };
      updateHudOnly();
    },
    onNewMatch: (difficulty, seed) => {
      if (disposed || session.playbackPhase !== 'idle') return;
      // Blank seed -> fresh random map; typed seeds (and ?seed=) stay deterministic.
      let nextSeed: number | string;
      if (seed !== undefined) {
        nextSeed = seed;
      } else {
        const fresh = randomSeed() >>> 0;
        nextSeed = fresh === currentView.seed ? (fresh + 1) >>> 0 : fresh;
      }
      activeDifficulty = difficulty;
      engine = createMatch({
        ...fixture.matchConfig,
        seed: nextSeed,
      });
      pinnedGroundTargetByOrdnance = { he: null, chaff: null };
      nextMapPinSeq = 1;
      currentView = engine.getFactionView(HUMAN_SIDE);
      aiCommander = createAiCommander({
        side: AI_SIDE,
        difficulty: activeDifficulty,
        seed: currentView.seed,
      });
      session = {
        ...createInitialSessionState(currentView, fixture.initialAim, false),
        // The camera does not move on New Match and the rig only emits yaw on change, so
        // carry the live yaw (and bookmark) over instead of resetting the compass to 0.
        cameraYawRad: session.cameraYawRad,
        activeBookmark: session.activeBookmark,
      };
      syncAll();
      coachingHints.reset();
      showCoachingHint(null, null);
    },
    onOpenMatchStart: () => {
      if (disposed || session.playbackPhase !== 'idle') return;
      session = {
        ...session,
        matchStartOpen: true,
        confirmingEndTurn: false,
      };
      updateHudOnly();
    },
    onToggleInspect: () => {
      if (disposed || currentView.matchOutcome === null) return;
      session = {
        ...session,
        inspectingBattlefield: !session.inspectingBattlefield,
      };
      syncAll();
    },
    onToggleReveal: () => {
      if (disposed || currentView.matchOutcome === null || getRevealModel() === null) return;
      session = { ...session, revealActive: !session.revealActive };
      syncAll();
    },
    onSetRevealStep: (stepIndex) => {
      const scrubber = getRevealScrubber();
      if (disposed || scrubber === null || !session.revealActive) return;
      const next =
        stepIndex === null || !Number.isFinite(stepIndex)
          ? null
          : Math.max(0, Math.min(scrubber.stepCount, Math.round(stepIndex)));
      if (next === session.revealStep) return;
      session = { ...session, revealStep: next };
      syncAll();
    },
    onChangeSettings: (patch) => {
      if (disposed) return;
      const next = settingsStore.update(patch);
      audio.applySettings(next);
      renderer.applySettings?.(next);
      updateHudOnly();
    },
    onToggleHotkeyOverlay: () => {
      if (disposed) return;
      session = {
        ...session,
        hotkeyOverlayOpen: !session.hotkeyOverlayOpen,
      };
      updateHudOnly();
    },
    onClearMapPins: () => {
      if (disposed || session.mapPins.length === 0) return;
      session = {
        ...session,
        mapPins: [],
      };
      syncAll();
    },
  };

  const cycleUnitSelection = (): void => {
    if (disposed || session.playbackPhase !== 'idle' || currentView.matchOutcome !== null) return;
    const aliveUnits = currentView.friendlyUnits.filter((u) => !u.destroyed);
    if (aliveUnits.length < 2) return;
    const currentIdx = aliveUnits.findIndex((u) => u.id === session.selectedUnitId);
    const nextUnit = aliveUnits[(currentIdx + 1) % aliveUnits.length]!;
    handlers.onSelectUnit(nextUnit.id);
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (disposed || isTextInputFocused(event.target)) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      cycleUnitSelection();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '?' || event.key.toLowerCase() === 'h') {
      event.preventDefault();
      handlers.onToggleHotkeyOverlay?.();
      return;
    }
    if (event.key === 'Escape' && session.hotkeyOverlayOpen) {
      event.preventDefault();
      handlers.onToggleHotkeyOverlay?.();
      return;
    }
    if (event.key === '1') {
      handlers.onFocusBookmark('friendly');
    } else if (event.key === '2') {
      handlers.onFocusBookmark('valley');
    } else if (event.key === '3') {
      handlers.onFocusBookmark('target');
    } else if (event.key.toLowerCase() === 'm') {
      if (session.playbackPhase !== 'idle' || isAnimatingMove || currentView.matchOutcome !== null) return;
      event.preventDefault();
      handlers.onSetMode(session.mode === 'scoot' ? 'aim' : 'scoot');
    } else if (event.key.toLowerCase() === 'r') {
      if (!isMatchInteractionIdle()) return;
      event.preventDefault();
      handlers.onReload();
    } else if (event.key.toLowerCase() === 'c') {
      if (!isMatchInteractionIdle() || session.mode !== 'aim') return;
      event.preventDefault();
      handlers.onSelectOrdnance?.(resolveOrdnance(currentView, session) === 'chaff' ? 'he' : 'chaff');
    } else if (event.key.toLowerCase() === 'o') {
      if (!isMatchInteractionIdle()) return;
      event.preventDefault();
      handlers.onOverclock();
    } else if (event.key.toLowerCase() === 'p') {
      if (!isMatchInteractionIdle()) return;
      event.preventDefault();
      handlers.onSetMode(session.mode === 'pin' ? 'aim' : 'pin');
    } else if (event.key === 'Escape' || event.key === ' ') {
      // Esc / Space skip the cinematic shot camera and hand control back immediately.
      if (event.key === ' ' && session.playbackPhase === 'idle') return;
      if (event.key === ' ') event.preventDefault();
      renderer.cancelCinematic();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeyDown);
  }

  hud = mountHudImpl(hudRoot, handlers);

  renderer.mount(dioramaRoot, currentView, {
    onTerrainHover: (worldPos) => {
      if (disposed) return;
      if (session.mode === 'scoot' && session.cachedScootField && !isAnimatingMove) {
        const hoveredScootPath = worldPos
          ? sampleScootPath(session.cachedScootField, { x: worldPos.x, z: worldPos.z })
          : null;
        session = {
          ...session,
          hoveredTerrainPoint: worldPos,
          hoveredScootPath,
        };
        syncAll();
        return;
      }
      session = { ...session, hoveredTerrainPoint: worldPos };
    },
    onTerrainClick: (worldPos, modifiers) => {
      if (session.mode === 'pin') {
        if (!isMatchInteractionIdle()) return;
        const toggleResult = toggleMapPinAt(
          session.mapPins,
          worldPos,
          currentView.turnNumber,
          () => `pin-${nextMapPinSeq++}`,
        );
        if (toggleResult.kind === 'limit_reached') {
          hud.pushToast({
            message: `Pin limit reached (${MAX_MAP_PINS}/${MAX_MAP_PINS}) — click a pin to remove or clear all`,
            tone: 'warning',
            durationMs: 2500,
          });
          return;
        }
        session = { ...session, mapPins: toggleResult.mapPins };
        syncAll();
        return;
      }
      if (session.mode === 'scoot') {
        void runMove(worldPos);
        return;
      }
      if (!canAdjustSelectedUnitAim() || session.mode !== 'aim' || !session.selectedUnitId) {
        return;
      }
      const update = resolveTerrainAimInteraction(
        currentView,
        session.selectedUnitId,
        session.draftAim,
        worldPos,
        modifiers,
      );
      if (!update) return;
      pinnedGroundTargetByOrdnance[activeOrdnance()] = update.groundTarget;
      session = {
        ...withUpdatedDraftAim(session, update.draftAim, update.arcPreset),
        confirmingEndTurn: false,
      };
      syncAll();
    },
    onUnitClick: (unitId) => {
      handlers.onSelectUnit(unitId);
    },
    onCameraYawChange: (yawRad) => {
      if (disposed) return;
      session = { ...session, cameraYawRad: yawRad };
      updateHudOnly();
    },
  });

  audio.applySettings(settingsStore.get());
  renderer.applySettings?.(settingsStore.get());

  const keyboard = attachAimKeyboardController({
    isAimNudgeAllowed: () => canAdjustSelectedUnitAim() && session.mode === 'aim',
    getDraftAim: () => session.draftAim,
    onNudgeAim: (patch) => handlers.onChangeAim(patch),
    onFire: () => handlers.onFire(),
    onLoadLastShot: () => handlers.onLoadLastShot(),
    onToggleGhostArc: () => handlers.onToggleGhostArc(),
  });

  syncAll();
  // With the Match-Start modal open the first-turn hint waits for Start Match (`onNewMatch`).
  if (!session.matchStartOpen) showCoachingHint(null, null);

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
      if (typeof window !== 'undefined') {
        window.removeEventListener('keydown', onWindowKeyDown);
      }
      keyboard.dispose();
      hud.dispose();
      audio.dispose();
      renderer.dispose();
    },
  };
}
