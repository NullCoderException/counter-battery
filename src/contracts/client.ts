/**
 * Client Presentation Contracts (ADR-0003)
 *
 * IMPORT CONSTRAINT: This file may import ONLY from `./sim.ts`.
 * Zero `three` imports and zero `THREE.*` types are permitted across the
 * renderer or HUD ports.
 */

import type {
  AimPreviewResult,
  AimSolution,
  BattlefieldIntelView,
  ClipRiskInfo,
  CommandPipCost,
  DestroyedWreckView,
  DifficultyPreset,
  FactionSide,
  FactionView,
  FriendlyUnitView,
  ImpactContactIntel,
  IntelId,
  MatchOutcome,
  OpposingUnitSummary,
  OrdnanceType,
  OriginZoneIntel,
  ProjectileId,
  RadarMaskingReadout,
  ResolutionTimeline,
  ScootField,
  ScootPathSample,
  UnitClass,
  UnitId,
  Vec2,
  Vec3,
  WindVector,
} from './sim';

// ---------------------------------------------------------------------------
// Interaction Modes, Arc Presets & Camera Targets
// ---------------------------------------------------------------------------

export type InteractionMode = 'aim' | 'scoot' | 'pin';

export const MAX_MAP_PINS = 12;

export interface MapPin {
  readonly id: string;
  readonly position: Vec2;
  readonly turnPlaced: number;
}

export type ArcPreset = 'low' | 'standard' | 'high';

export const ARC_PRESET_ELEVATION_DEG: Readonly<Record<ArcPreset, number>> = {
  low: 25,
  standard: 45,
  high: 68,
} as const;

/** What the selected Howitzer fires next: its high-explosive shell or a Chaff round (issue #107). */
export type OrdnanceChoice = 'he' | 'chaff';

export type SectorBookmark = 'friendly' | 'valley' | 'target';

export type PlaybackPhase =
  | 'idle'
  | 'outgoing_flight'
  | 'opposing_turn'
  | 'incoming_fire'
  | 'turn_held_fire';

export type CameraFocusTarget =
  | { readonly kind: 'bookmark'; readonly bookmark: SectorBookmark }
  | { readonly kind: 'world_point'; readonly position: Vec2 }
  | { readonly kind: 'intel'; readonly intelId: IntelId }
  | { readonly kind: 'unit'; readonly unitId: UnitId };

export interface PointerModifiers {
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

export interface LastShotMemory {
  readonly aim: AimSolution;
  readonly previewPoints: readonly Vec3[];
}

// ---------------------------------------------------------------------------
// Post-match Reveal (issue #79)
// ---------------------------------------------------------------------------

/** An enemy Unit's true final state. */
export interface RevealUnitMarker {
  readonly unitId: UnitId;
  readonly unitClass: UnitClass;
  readonly position: Vec2;
  readonly hp: number;
  readonly maxHp: number;
  readonly destroyed: boolean;
}

export interface RevealScootTrack {
  readonly unitId: UnitId;
  readonly side: FactionSide;
  readonly turnNumber: number;
  /** Ground path driven, start first. */
  readonly waypoints: readonly Vec3[];
}

/** Where one shell or rocket landed on the Battlefield (out-of-bounds projectiles are left out). */
export interface RevealImpactPoint {
  readonly projectileId: ProjectileId;
  readonly side: FactionSide;
  readonly turnNumber: number;
  readonly position: Vec3;
}

/**
 * The player's nearest impact to one enemy Unit that could not have damaged it: it landed
 * farther from the Unit than the firing weapon's splash radius. `distanceMeters` is the ground
 * (horizontal) distance from the impact to where the Unit stood when the shot landed.
 */
export interface RevealClosestMiss {
  readonly targetUnitId: UnitId;
  readonly targetUnitClass: UnitClass;
  readonly targetPosition: Vec2;
  readonly projectileId: ProjectileId;
  readonly impactPosition: Vec3;
  readonly turnNumber: number;
  readonly distanceMeters: number;
}

/** HP one Unit lost during one side's turn. */
export interface RevealDamageEntry {
  readonly turnNumber: number;
  /** Whose turn it was when the damage landed. */
  readonly actingSide: FactionSide;
  readonly unitId: UnitId;
  readonly unitSide: FactionSide;
  readonly unitClass: UnitClass;
  readonly damage: number;
  readonly remainingHp: number;
  readonly destroyed: boolean;
}

/** A Unit of either side as it stood at the end of one Reveal Step (issue #85). */
export interface RevealStepUnit extends RevealUnitMarker {
  readonly side: FactionSide;
}

/** One shell's or rocket's whole flight, drawn as a static arc on its Reveal Step (issue #85). */
export interface RevealShotArc {
  readonly projectileId: ProjectileId;
  readonly side: FactionSide;
  /** Launch point first, impact (or the point it left the Battlefield) last. */
  readonly points: readonly Vec3[];
}

/** An Origin Zone as `observerSide` was first issued it during a Reveal Step (issue #85). */
export interface RevealIssuedOriginZone {
  readonly observerSide: FactionSide;
  /** Class of the Unit it was issued for: a Radar Truck marks an EM Origin Zone (issue #112). */
  readonly unitClass: UnitClass;
  readonly center: Vec2;
  readonly radiusMeters: number;
}

/** An Impact Contact as `observerSide` was first issued it during a Reveal Step (issue #85). */
export interface RevealIssuedImpactContact {
  readonly observerSide: FactionSide;
  readonly position: Vec3;
}

/** One action of a Reveal Step and the Command Pips it spent (issue #111). */
export interface RevealStepAction {
  readonly type: 'scoot' | 'fire' | 'chaff' | 'reload' | 'overclock';
  readonly unitId: UnitId;
  readonly unitClass: UnitClass;
  readonly commandPipCost: CommandPipCost;
}

/** How one side spent its Command Pips over the whole match (issue #111). */
export interface RevealPipSpends {
  readonly side: FactionSide;
  readonly fire: number;
  /** Chaff rounds (issue #107), which `fire` leaves out. */
  readonly chaff: number;
  readonly scoot: number;
  readonly reload: number;
  readonly overclock: number;
}

/** A side lost its last Radar Truck, which put it on Acoustic Fallback (issue #112). */
export interface RevealRadarLoss {
  readonly side: FactionSide;
  readonly turnNumber: number;
}

/**
 * What a `RevealOverlayModel` carries on top of its usual layers when it shows one Reveal Step
 * instead of the whole match (issue #85). Step 0 is the match start; step `n` is the state at
 * the end of the `n`th recorded turn.
 */
export interface RevealStep {
  readonly stepIndex: number;
  /** 0 for the match start. */
  readonly turnNumber: number;
  /** Whose turn the step is; `null` for the match start. */
  readonly side: FactionSide | null;
  /** Wind during that turn; `null` for the match start. */
  readonly wind: WindVector | null;
  /** Every Unit of both sides at the end of the step. */
  readonly units: readonly RevealStepUnit[];
  readonly shotArcs: readonly RevealShotArc[];
  /** The turn's Scoots, Fire Actions, Chaff rounds, Manual Reloads and Overclocks in order, with what each cost (issue #111). */
  readonly actions: readonly RevealStepAction[];
  readonly commandPipsSpent: number;
  readonly issuedOriginZones: readonly RevealIssuedOriginZone[];
  readonly issuedImpactContacts: readonly RevealIssuedImpactContact[];
}

/**
 * Overlay shown in Inspect Battlefield after the match: the static whole-match Reveal
 * (issue #79), or one Reveal Step of it when `step` is set (issue #85).
 *
 * LEAK RULE (ADR-0001): `src/app/` builds this only from `MatchEngine.getRevealedHistory()`,
 * which is `null` until the match is decided, so no Reveal data can exist during live play.
 */
export interface RevealOverlayModel {
  /** Perspective side for friendly/enemy styling (defaults to `'north'` when omitted). */
  readonly viewerSide?: FactionSide;
  readonly enemyUnits: readonly RevealUnitMarker[];
  readonly scootTracks: readonly RevealScootTrack[];
  readonly impacts: readonly RevealImpactPoint[];
  /** At most one per enemy Unit, in `enemyUnits` order. */
  readonly closestMisses: readonly RevealClosestMiss[];
  /** In the order the damage happened. */
  readonly damageLog: readonly RevealDamageEntry[];
  /** Command Pips spent per action over the whole match, one entry per side (issue #111). */
  readonly pipSpends: readonly RevealPipSpends[];
  /** When each side switched to Acoustic Fallback, if it did (issue #112). On a Reveal Step, that turn's switch only. */
  readonly radarLosses: readonly RevealRadarLoss[];
  /**
   * Set when this model shows one Reveal Step (issue #85): the layers above then hold only that
   * turn's Scoots, impacts and damage, and `enemyUnits` is where the enemy stood at its end.
   * `null` or omitted for the whole-match overlay.
   */
  readonly step?: RevealStep | null;
}

/** Turn scrubber of the Reveal panel (issue #85). */
export interface HudRevealScrubberState {
  /** Number of recorded turns: the scrubber runs from step 0 (match start) to this. */
  readonly stepCount: number;
  /** Selected step, or `null` while the whole-match overlay is shown. */
  readonly stepIndex: number | null;
}

/** Reveal as the HUD sees it: present only once the match is over and its history is readable. */
export interface HudRevealState {
  readonly active: boolean;
  /** The whole-match model, or the selected Reveal Step's. */
  readonly model: RevealOverlayModel;
  /** Omitted by callers that have no turn scrubber to offer. */
  readonly scrubber?: HudRevealScrubberState | null;
}

// ---------------------------------------------------------------------------
// Renderer Port (`src/render/`) — Zero Three.js Types Exposed
// ---------------------------------------------------------------------------

export interface InteractionState {
  readonly selectedUnitId: UnitId | null;
  readonly mode: InteractionMode;
  readonly draftAim: AimSolution;
  readonly arcPreset: ArcPreset | null;
  /** Active ordnance for the selected Howitzer (`'he'` when omitted). */
  readonly ordnance?: OrdnanceChoice;
  readonly aimPreview: AimPreviewResult | null;
  readonly showGhostArc: boolean;
  readonly ghostArcPoints: readonly Vec3[] | null;
  readonly scootField: ScootField | null;
  readonly hoveredScootPath: ScootPathSample | null;
  /** Radar Masking at the end of `hoveredScootPath` (issue #106); `null` or omitted without a valid one. */
  readonly hoveredRadarMasking?: RadarMaskingReadout | null;
  readonly hoveredTerrainPoint: Vec3 | null;
  readonly playbackPhase: PlaybackPhase;
  readonly inspectingBattlefield: boolean;
  /**
   * Post-match Reveal layers to draw (issue #79). Non-null only while the player has Reveal
   * switched on in Inspect Battlefield after the match; `null` or omitted draws nothing.
   */
  readonly reveal?: RevealOverlayModel | null;
  readonly mapPins?: readonly MapPin[];
}

/**
 * Playback cues emitted during `DioramaRenderer.playTimeline` so `src/app/` can sync the HUD
 * and drive audio and effects at visual milestones (ADR-0003, ADR-0004).
 *
 * LEAK RULE (ADR-0001): every cue is derived only from the player-projected
 * `ResolutionTimeline`. No cue exists for a hidden enemy launch, Scoot or position, and no
 * payload carries more than the player's view already shows:
 * - `projectile_launched` fires only for the viewer's own projectiles (one per projectile, so an
 *   MLRS Salvo emits one per rocket).
 * - `projectile_visible` fires for a terminal-masked incoming projectile at its
 *   `visibleFromTimeSec`, carrying only the masked entry position.
 * - `unit_scoot_started` / `unit_scoot_ended` fire only for `unit_moved` events, which the sim
 *   never emits to the player for opposing Units.
 *
 * `incoming_visible` is the once-per-turn HUD cue ("Incoming Fire!"), which an enemy Chaff round
 * does not set off; `projectile_visible` is the per-projectile cue for audio and effects.
 */
export type PlaybackCue =
  | { readonly type: 'incoming_visible'; readonly timeSec: number; readonly unitClass: UnitClass }
  | { readonly type: 'impact_contact'; readonly timeSec: number; readonly intel: ImpactContactIntel }
  | { readonly type: 'unit_destroyed'; readonly timeSec: number; readonly wreck: DestroyedWreckView }
  | { readonly type: 'origin_zone_plotted'; readonly timeSec: number; readonly intel: OriginZoneIntel }
  | {
      readonly type: 'turn_held_fire';
      readonly timeSec: number;
      readonly durationSec: number;
      readonly side: FactionSide;
    }
  | {
      readonly type: 'projectile_launched';
      readonly timeSec: number;
      readonly projectileId: ProjectileId;
      readonly unitId: UnitId;
      readonly unitClass: UnitClass;
      readonly ordnanceType: OrdnanceType;
      readonly position: Vec3;
    }
  | {
      readonly type: 'projectile_visible';
      readonly timeSec: number;
      readonly projectileId: ProjectileId;
      readonly unitClass: UnitClass;
      readonly ordnanceType: OrdnanceType;
      readonly position: Vec3;
      /**
       * Length of the visible terminal window, `impactTimeSec - visibleFromTimeSec` of the masked
       * launch (issue #82), so the incoming whistle can fill exactly that window. Both ends are
       * already in the player's view; nothing about the hidden part of the flight is carried.
       * Omitted by emitters that do not know it (test doubles).
       */
      readonly visibleWindowSec?: number;
    }
  | {
      readonly type: 'projectile_impacted';
      readonly timeSec: number;
      readonly projectileId: ProjectileId;
      readonly shooterSide: FactionSide;
      readonly ordnanceType: OrdnanceType;
      readonly position: Vec3;
      /**
       * Distance from the player's camera to the impact when the cue fired (issue #60), so audio
       * can scale loudness by distance. It describes the player's own viewpoint, never enemy
       * state. Omitted by emitters that have no camera (test doubles).
       */
      readonly cameraDistanceMeters?: number;
    }
  | {
      readonly type: 'unit_scoot_started';
      readonly timeSec: number;
      readonly unitId: UnitId;
      readonly position: Vec3;
    }
  | {
      readonly type: 'unit_scoot_ended';
      readonly timeSec: number;
      readonly unitId: UnitId;
      readonly position: Vec3;
    };

// ---------------------------------------------------------------------------
// Client Settings & Audio Port (`src/app/` settings store, `src/audio/`) — ADR-0004
// ---------------------------------------------------------------------------

export type EffectsQuality = 'low' | 'high';

/** Persisted player preferences owned by the `src/app/` settings store. */
export interface ClientSettings {
  readonly muted: boolean;
  /** Master volume in [0, 1]. */
  readonly volume: number;
  /** Suppresses camera motion effects. Defaults from `prefers-reduced-motion`. */
  readonly reducedMotion: boolean;
  readonly effectsQuality: EffectsQuality;
  /**
   * First-match coaching hints (issue #81). On until the player switches them off; the app
   * also switches them off after the first completed match unless the player chose a value.
   */
  readonly hints: boolean;
}

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  muted: false,
  volume: 0.8,
  reducedMotion: false,
  effectsQuality: 'high',
  hints: true,
} as const;

/**
 * Sounds for the player's own input (issue #82). `src/app/` plays one only in response to an
 * accepted action of the player, so none of them can describe enemy state. A friendly Scoot is
 * not here: it is heard through the `unit_scoot_started` cue.
 */
export type InterfaceSound = 'unit_select' | 'mode_toggle' | 'fire_confirm';

/**
 * Audio port implemented by `src/audio/` and driven only by `src/app/` (ADR-0004).
 * It hears the match exclusively through `PlaybackCue`s, so it inherits their leak rule.
 */
export interface AudioEngine {
  handleCue(cue: PlaybackCue): void;
  /** Plays a sound for the player's own input. Optional for test doubles. */
  playInterfaceSound?(sound: InterfaceSound): void;
  applySettings(settings: ClientSettings): void;
  dispose(): void;
}

export type CreateAudioEngineFn = () => AudioEngine;

export interface RendererCallbacks {
  readonly onTerrainHover: (worldPos: Vec3 | null) => void;
  readonly onTerrainClick: (worldPos: Vec3, modifiers: PointerModifiers) => void;
  readonly onUnitClick: (unitId: UnitId) => void;
  /**
   * Emits current camera yaw in radians using the canonical compass sign convention
   * (`Math.atan2(forward.x, -forward.z)`, clockwise from North `-Z`).
   */
  readonly onCameraYawChange: (yawRad: number) => void;
}

export interface DioramaRenderer {
  mount(container: HTMLElement, initialView: FactionView, callbacks: RendererCallbacks): void;
  syncView(view: FactionView, interactionState: InteractionState): void;
  playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void>;
  focusCamera(target: CameraFocusTarget): void;
  cancelCinematic(): void;
  /** Applies player preferences (reduced motion, effects quality). Optional for test doubles. */
  applySettings?(settings: ClientSettings): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// HUD Port (`src/ui/`) — Pure Serializable Snapshots & Semantic Callbacks
// ---------------------------------------------------------------------------

/** `hint` is a first-match coaching hint (issue #81): styled apart from event toasts. */
export type HudToastTone = 'info' | 'warning' | 'danger' | 'success' | 'hint';

export interface HudToast {
  readonly id?: string;
  readonly message: string;
  readonly tone: HudToastTone;
  readonly durationMs?: number;
}

/**
 * State of the player's own Counter-Battery Radar (issue #112): listening, in a High-Gain
 * Overclock, or lost, which leaves the Battery on Acoustic Fallback.
 */
export type RadarStatus = 'passive' | 'overclocked' | 'fallback';

export interface HudState {
  readonly turnNumber: number;
  readonly viewerSide: FactionSide;
  readonly activeSide: FactionSide;
  readonly playbackPhase: PlaybackPhase;
  readonly difficulty: DifficultyPreset;
  readonly wind: WindVector;
  readonly previousWind: WindVector | null;
  /** Clockwise from North (`-Z`) in radians, matching `sim` compass azimuth sign. */
  readonly cameraYawRad: number;
  /** Sector Bookmark the camera was last sent to (click or `1`/`2`/`3`), or `null` after an intel focus. */
  readonly activeBookmark: SectorBookmark | null;
  readonly friendlyUnits: readonly FriendlyUnitView[];
  readonly opposingUnits: readonly OpposingUnitSummary[];
  readonly intel: BattlefieldIntelView;
  readonly selectedUnitId: UnitId | null;
  /** The player's Command Pips: how many a turn starts with and how many are left (issue #111). */
  readonly commandPipsPerTurn: number;
  readonly remainingCommandPips: number;
  /** What the Fire button costs with the selected Unit and ordnance (issue #135). */
  readonly firePipCost: CommandPipCost;
  readonly mode: InteractionMode;
  readonly draftAim: AimSolution;
  readonly arcPreset: ArcPreset | null;
  readonly clipRisk: ClipRiskInfo | null;
  /** What the Fire button fires (issue #107). Always `he` when the Unit has no Chaff left. */
  readonly ordnance?: OrdnanceChoice;
  /**
   * Living friendly Units inside the previewed 38 m Chaff Cloud while aiming Chaff,
   * or `null` when not previewing a Chaff landing point.
   */
  readonly chaffPreviewCoveredUnitIds?: readonly UnitId[] | null;
  readonly canFire: boolean;
  readonly canScoot: boolean;
  /** The selected Unit's rack is empty and a Command Pip is left for its Manual Reload. */
  readonly canReload: boolean;
  /** A living Radar Truck has not Overclocked this turn and a Command Pip is left (issue #112). */
  readonly canOverclock: boolean;
  /** The player's own Counter-Battery Radar; `null` for a Battery that never had a Radar Truck. */
  readonly radarStatus: RadarStatus | null;
  /** A Command Pip is left and some living Unit could still spend it: End Turn asks first. */
  readonly hasUnspentCommandPips: boolean;
  /**
   * A living unpinned Unit still has free Movement Budget and has not cleared its Counter-Battery
   * Lock yet (e.g. after Reload + Scoot -> Fire Salvo): End Turn asks before throwing it away.
   */
  readonly hasUnspentFreeScoot?: boolean;
  readonly confirmingEndTurn: boolean;
  readonly lastShotAim: AimSolution | null;
  readonly showGhostArc: boolean;
  readonly hoveredScootPath: ScootPathSample | null;
  /** Radar Masking at the end of `hoveredScootPath` (issue #106); `null` or omitted without a valid one. */
  readonly hoveredRadarMasking?: RadarMaskingReadout | null;
  /** Radar Masking of each living friendly Unit where it stands. Omitted by test doubles. */
  readonly radarMasking?: Readonly<Partial<Record<UnitId, RadarMaskingReadout>>>;
  readonly hotkeyOverlayOpen: boolean;
  readonly matchStartOpen: boolean;
  readonly matchOutcome: MatchOutcome | null;
  readonly inspectingBattlefield: boolean;
  readonly statusPillText: string | null;
  /**
   * Post-match Reveal (issue #79). `null` or omitted while the match is live, so the HUD has
   * no Reveal control to show.
   */
  readonly reveal?: HudRevealState | null;
  /** Client-only player-placed chalk pins on the terrain (never enters `src/sim/`). */
  readonly mapPins?: readonly MapPin[];
  /** Player preferences shown by the top-bar settings control (defaults when omitted). */
  readonly settings?: ClientSettings;
}

export interface HudHandlers {
  readonly onSelectUnit: (unitId: UnitId) => void;
  readonly onSetMode: (mode: InteractionMode) => void;
  readonly onChangeAim: (patch: Partial<AimSolution>) => void;
  readonly onSelectArcPreset: (preset: ArcPreset) => void;
  readonly onLoadLastShot: () => void;
  readonly onToggleGhostArc: () => void;
  readonly onFire: () => void;
  /** Picks the shell or a Chaff round for the selected Howitzer (issue #107). */
  readonly onSelectOrdnance?: (ordnance: OrdnanceChoice) => void;
  /** Manual Reload of the selected Unit (issue #111). */
  readonly onReload: () => void;
  /** High-Gain Overclock of the Radar Truck, whichever Unit is selected (issue #112). */
  readonly onOverclock: () => void;
  readonly onEndTurn: () => void;
  readonly onFocusBookmark: (bookmark: SectorBookmark) => void;
  readonly onFocusIntel: (intelId: IntelId) => void;
  readonly onNewMatch: (difficulty: DifficultyPreset, seed?: number | string) => void;
  readonly onToggleInspect: () => void;
  /** Switches the post-match Reveal layers on or off (issue #79). */
  readonly onToggleReveal?: () => void;
  /** Selects a Reveal Step of the Reveal, or `null` for the whole match (issue #85). */
  readonly onSetRevealStep?: (stepIndex: number | null) => void;
  readonly onToggleHotkeyOverlay?: () => void;
  readonly onOpenMatchStart?: () => void;
  readonly onChangeSettings?: (patch: Partial<ClientSettings>) => void;
  readonly onClearMapPins?: () => void;
}

export interface HudController {
  update(hudState: HudState): void;
  pushToast(toast: HudToast): void;
  dispose(): void;
}

export type MountHudFn = (container: HTMLElement, handlers: HudHandlers) => HudController;

// ---------------------------------------------------------------------------
// App Coordinator Ephemeral Session State (`src/app/`)
// ---------------------------------------------------------------------------

export interface ClientSessionState {
  readonly selectedUnitId: UnitId | null;
  readonly mode: InteractionMode;
  readonly draftAim: AimSolution;
  /** Saved HE draft aim kept intact while aiming a Chaff round. */
  readonly heDraftAim: AimSolution;
  /** Saved Chaff draft aim for this turn (`null` until toggled, defaulting over the friendly Battery). */
  readonly chaffDraftAim: AimSolution | null;
  readonly arcPreset: ArcPreset | null;
  /** The player's pick; read it through `resolveOrdnance`, which knows whether the Unit has any. */
  readonly ordnance: OrdnanceChoice;
  readonly lastShotByUnit: Readonly<Record<UnitId, LastShotMemory>>;
  readonly showGhostArc: boolean;
  readonly cachedScootField: ScootField | null;
  readonly hoveredScootPath: ScootPathSample | null;
  readonly hoveredTerrainPoint: Vec3 | null;
  readonly playbackPhase: PlaybackPhase;
  readonly confirmingEndTurn: boolean;
  readonly inspectingBattlefield: boolean;
  /** Player has the post-match Reveal layers switched on (issue #79). */
  readonly revealActive: boolean;
  /** Reveal Step selected on the Reveal turn scrubber; `null` shows the whole match (issue #85). */
  readonly revealStep: number | null;
  readonly hotkeyOverlayOpen: boolean;
  readonly matchStartOpen: boolean;
  /** Clockwise from North (`-Z`) in radians, matching `sim` compass azimuth sign. */
  readonly cameraYawRad: number;
  /** Sector Bookmark the camera was last sent to (drives the bookmark strip highlight). */
  readonly activeBookmark: SectorBookmark | null;
  /** Client-only player-placed map pins (cleared on New Match). */
  readonly mapPins: readonly MapPin[];
}
