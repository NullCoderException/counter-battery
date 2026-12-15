import type { PlaybackCue } from '../contracts/client';
import {
  BALLISTICS_CONFIG,
  type AiHeldFireEvent,
  type CraterPatch,
  type DestroyedWreckView,
  type FactionSide,
  type OrdnanceType,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type UnitDestroyedEvent,
  type Vec3,
  type VisibleProjectileLaunchedEvent,
} from '../contracts/sim';

export interface ActiveProjectileFrame {
  readonly projectileId: string;
  readonly ordnanceType: OrdnanceType;
  readonly shooterSide: FactionSide;
  readonly position: Vec3;
  readonly velocity: Vec3;
}

export interface TimelineVisualHooks {
  onShellPose(position: Vec3, velocity: Vec3): void;
  onShellVisibility(visible: boolean): void;
  onProjectilesFrame?: (active: readonly ActiveProjectileFrame[], elapsedSec: number) => void;
  onApplyCraterPatch(patch: CraterPatch): void;
  onImpactEffect(position: Vec3): void;
  onUnitDestroyed?: (wreck: DestroyedWreckView) => void;
}

export interface TimelinePlayOptions {
  readonly extraHoldSec?: number;
}

export interface TimelinePlayer {
  play(
    timeline: ResolutionTimeline,
    onCue: (cue: PlaybackCue) => void,
    options?: TimelinePlayOptions,
  ): Promise<void>;
  tick(dtSec: number): void;
  skipHold(): void;
  fastForward(): void;
  cancel(): void;
  isPlaying(): boolean;
  isInPostHold(): boolean;
}

interface ActivePlayback {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  readonly resolve: () => void;
  readonly launches: VisibleProjectileLaunchedEvent[];
  readonly impacts: ProjectileImpactedEvent[];
  readonly destroyedEvents: UnitDestroyedEvent[];
  readonly heldFires: AiHeldFireEvent[];
  readonly appliedImpactIds: Set<string>;
  readonly emittedDestroyedIndices: Set<number>;
  readonly emittedHeldFireIndices: Set<number>;
  extraHoldSec: number;
  elapsedSec: number;
}

function evaluateShellState(
  launch: VisibleProjectileLaunchedEvent,
  tau: number,
): { position: Vec3; velocity: Vec3 } {
  const ax = launch.windAccel.x;
  const ay = -BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const az = launch.windAccel.z;
  const halfTauSq = 0.5 * tau * tau;

  return {
    position: {
      x: launch.origin.x + launch.initialVelocity.x * tau + ax * halfTauSq,
      y: launch.origin.y + launch.initialVelocity.y * tau + ay * halfTauSq,
      z: launch.origin.z + launch.initialVelocity.z * tau + az * halfTauSq,
    },
    velocity: {
      x: launch.initialVelocity.x + ax * tau,
      y: launch.initialVelocity.y + ay * tau,
      z: launch.initialVelocity.z + az * tau,
    },
  };
}

export function createTimelinePlayer(hooks: TimelineVisualHooks): TimelinePlayer {
  let active: ActivePlayback | null = null;

  const processPlaybackAtCurrentTime = (playback: ActivePlayback): boolean => {
    const t = playback.elapsedSec;

    for (let i = 0; i < playback.heldFires.length; i += 1) {
      if (playback.emittedHeldFireIndices.has(i)) continue;
      const evt = playback.heldFires[i]!;
      if (t >= evt.timeSec) {
        playback.emittedHeldFireIndices.add(i);
        playback.onCue({
          type: 'ai_held_fire',
          timeSec: evt.timeSec,
          durationSec: evt.durationSec,
        });
      }
    }

    const activeFrames: ActiveProjectileFrame[] = [];
    for (const launch of playback.launches) {
      if (t >= launch.launchTimeSec && t < launch.impactTimeSec) {
        const tau = Math.max(0, t - launch.launchTimeSec);
        const { position, velocity } = evaluateShellState(launch, tau);
        activeFrames.push({
          projectileId: launch.projectileId,
          ordnanceType: launch.ordnanceType,
          shooterSide: launch.shooterSide,
          position,
          velocity,
        });
      }
    }

    hooks.onProjectilesFrame?.(activeFrames, t);

    const primaryShell = activeFrames[0] ?? null;
    if (primaryShell) {
      hooks.onShellVisibility(true);
      hooks.onShellPose(primaryShell.position, primaryShell.velocity);
    } else {
      hooks.onShellVisibility(false);
    }

    for (const impact of playback.impacts) {
      if (playback.appliedImpactIds.has(impact.projectileId)) continue;
      if (t >= impact.timeSec) {
        playback.appliedImpactIds.add(impact.projectileId);
        if (!impact.outOfBounds) {
          hooks.onImpactEffect(impact.position);
          if (impact.craterPatch) {
            hooks.onApplyCraterPatch(impact.craterPatch);
          }
        }
      }
    }

    for (let i = 0; i < playback.destroyedEvents.length; i += 1) {
      if (playback.emittedDestroyedIndices.has(i)) continue;
      const evt = playback.destroyedEvents[i]!;
      if (t >= evt.timeSec) {
        playback.emittedDestroyedIndices.add(i);
        hooks.onUnitDestroyed?.(evt.wreck);
        playback.onCue({
          type: 'unit_destroyed',
          timeSec: evt.timeSec,
          wreck: evt.wreck,
        });
      }
    }

    return t >= playback.timeline.durationSec + playback.extraHoldSec;
  };

  const finishActive = (playback: ActivePlayback): void => {
    active = null;
    hooks.onProjectilesFrame?.([], playback.elapsedSec);
    hooks.onShellVisibility(false);
    playback.resolve();
  };

  return {
    play(
      timeline: ResolutionTimeline,
      onCue: (cue: PlaybackCue) => void,
      options?: TimelinePlayOptions,
    ): Promise<void> {
      if (active) {
        finishActive(active);
      }

      const launches = timeline.events.filter(
        (e): e is VisibleProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'visible',
      );
      const impacts = timeline.events.filter(
        (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
      );
      const destroyedEvents = timeline.events.filter(
        (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
      );
      const heldFires = timeline.events.filter(
        (e): e is AiHeldFireEvent => e.type === 'ai_held_fire',
      );

      return new Promise<void>((resolve) => {
        const playback: ActivePlayback = {
          timeline,
          onCue,
          resolve,
          launches,
          impacts,
          destroyedEvents,
          heldFires,
          appliedImpactIds: new Set<string>(),
          emittedDestroyedIndices: new Set<number>(),
          emittedHeldFireIndices: new Set<number>(),
          extraHoldSec: Math.max(0, options?.extraHoldSec ?? 0),
          elapsedSec: 0,
        };
        active = playback;

        // Immediately evaluate t = 0 so instant 0-duration timelines complete cleanly
        const done = processPlaybackAtCurrentTime(playback);
        if (done) {
          finishActive(playback);
        }
      });
    },

    tick(dtSec: number): void {
      if (!active) return;
      active.elapsedSec += Math.max(0, Math.min(dtSec, 0.1));
      const done = processPlaybackAtCurrentTime(active);
      if (done) {
        finishActive(active);
      }
    },

    skipHold(): void {
      if (!active) return;
      active.extraHoldSec = 0;
      if (active.elapsedSec >= active.timeline.durationSec) {
        finishActive(active);
      }
    },

    fastForward(): void {
      if (!active) return;
      active.extraHoldSec = 0;
      active.elapsedSec = active.timeline.durationSec;
      processPlaybackAtCurrentTime(active);
      finishActive(active);
    },

    cancel(): void {
      if (!active) return;
      finishActive(active);
    },

    isPlaying(): boolean {
      return active !== null;
    },

    isInPostHold(): boolean {
      return active !== null && active.elapsedSec >= active.timeline.durationSec;
    },
  };
}
