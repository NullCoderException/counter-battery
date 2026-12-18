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
  DestroyedWreckView,
  DifficultyPreset,
  FactionSide,
  FactionView,
  FriendlyUnitView,
  ImpactContactIntel,
  IntelId,
  MatchOutcome,
  OpposingUnitSummary,
  OriginZoneIntel,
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

export type InteractionMode = 'aim' | 'scoot';

export type ArcPreset = 'low' | 'standard' | 'high';

export const ARC_PRESET_ELEVATION_DEG: Readonly<Record<ArcPreset, number>> = {
  low: 25,
  standard: 45,
  high: 68,
} as const;

export type SectorBookmark = 'friendly' | 'valley' | 'target';

export type PlaybackPhase =
  | 'idle'
  | 'player_flight'
  | 'ai_turn'
  | 'ai_incoming'
  | 'ai_held_fire';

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
// Renderer Port (`src/render/`) — Zero Three.js Types Exposed
// ---------------------------------------------------------------------------

export interface InteractionState {
  readonly selectedUnitId: UnitId | null;
  readonly mode: InteractionMode;
  readonly draftAim: AimSolution;
  readonly arcPreset: ArcPreset | null;
  readonly aimPreview: AimPreviewResult | null;
  readonly showGhostArc: boolean;
  readonly ghostArcPoints: readonly Vec3[] | null;
  readonly scootField: ScootField | null;
  readonly hoveredScootPath: ScootPathSample | null;
  readonly hoveredTerrainPoint: Vec3 | null;
  readonly playbackPhase: PlaybackPhase;
  readonly inspectingBattlefield: boolean;
}

/** Visual milestone cues emitted during `DioramaRenderer.playTimeline` for HUD sync. */
export type PlaybackCue =
  | { readonly type: 'incoming_visible'; readonly timeSec: number; readonly unitClass: UnitClass }
  | { readonly type: 'impact_contact'; readonly timeSec: number; readonly intel: ImpactContactIntel }
  | { readonly type: 'unit_destroyed'; readonly timeSec: number; readonly wreck: DestroyedWreckView }
  | { readonly type: 'origin_zone_plotted'; readonly timeSec: number; readonly intel: OriginZoneIntel }
  | { readonly type: 'ai_held_fire'; readonly timeSec: number; readonly durationSec: number };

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
  dispose(): void;
}

// ---------------------------------------------------------------------------
// HUD Port (`src/ui/`) — Pure Serializable Snapshots & Semantic Callbacks
// ---------------------------------------------------------------------------

export type HudToastTone = 'info' | 'warning' | 'danger' | 'success';

export interface HudToast {
  readonly id?: string;
  readonly message: string;
  readonly tone: HudToastTone;
  readonly durationMs?: number;
}

export interface HudState {
  readonly turnNumber: number;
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
  readonly activatedUnitId: UnitId | null;
  readonly mode: InteractionMode;
  readonly draftAim: AimSolution;
  readonly arcPreset: ArcPreset | null;
  readonly clipRisk: ClipRiskInfo | null;
  readonly canFire: boolean;
  readonly canScoot: boolean;
  readonly hasUnusedFireAction: boolean;
  readonly confirmingHoldFire: boolean;
  readonly lastShotAim: AimSolution | null;
  readonly showGhostArc: boolean;
  readonly hoveredScootPath: ScootPathSample | null;
  readonly hotkeyOverlayOpen: boolean;
  readonly matchStartOpen: boolean;
  readonly matchOutcome: MatchOutcome | null;
  readonly inspectingBattlefield: boolean;
  readonly statusPillText: string | null;
}

export interface HudHandlers {
  readonly onSelectUnit: (unitId: UnitId) => void;
  readonly onSetMode: (mode: InteractionMode) => void;
  readonly onChangeAim: (patch: Partial<AimSolution>) => void;
  readonly onSelectArcPreset: (preset: ArcPreset) => void;
  readonly onLoadLastShot: () => void;
  readonly onToggleGhostArc: () => void;
  readonly onFire: () => void;
  readonly onEndTurn: () => void;
  readonly onFocusBookmark: (bookmark: SectorBookmark) => void;
  readonly onFocusIntel: (intelId: IntelId) => void;
  readonly onNewMatch: (difficulty: DifficultyPreset, seed?: number | string) => void;
  readonly onToggleInspect: () => void;
  readonly onToggleHotkeyOverlay?: () => void;
  readonly onOpenMatchStart?: () => void;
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
  readonly arcPreset: ArcPreset | null;
  readonly lastShotByUnit: Readonly<Record<UnitId, LastShotMemory>>;
  readonly showGhostArc: boolean;
  readonly cachedScootField: ScootField | null;
  readonly hoveredScootPath: ScootPathSample | null;
  readonly hoveredTerrainPoint: Vec3 | null;
  readonly playbackPhase: PlaybackPhase;
  readonly confirmingHoldFire: boolean;
  readonly inspectingBattlefield: boolean;
  readonly hotkeyOverlayOpen: boolean;
  readonly matchStartOpen: boolean;
  /** Clockwise from North (`-Z`) in radians, matching `sim` compass azimuth sign. */
  readonly cameraYawRad: number;
  /** Sector Bookmark the camera was last sent to (drives the bookmark strip highlight). */
  readonly activeBookmark: SectorBookmark | null;
}
