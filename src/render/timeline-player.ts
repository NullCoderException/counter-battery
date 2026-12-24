import type { PlaybackCue } from '../contracts/client';
import {
  BALLISTICS_CONFIG,
  isChaff,
  type ChaffCloudDeployedEvent,
  type ChaffCloudView,
  type CraterPatch,
  type DeploymentZoneClearedEvent,
  type DestroyedWreckView,
  type FactionSide,
  type FriendlyDamageReport,
  type ImpactContactIntel,
  type ImpactContactPlottedEvent,
  type IntelId,
  type MaskedProjectileLaunchedEvent,
  type OrdnanceType,
  type OriginZoneIntel,
  type OriginZonePlottedEvent,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type TurnHeldFireEvent,
  type UnitDestroyedEvent,
  type UnitMovedEvent,
  type Vec3,
  type VisibleProjectileLaunchedEvent,
} from '../contracts/sim';
import { sampleMoveEventPose } from './scoot-overlay';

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
  onImpactEffect(position: Vec3, ordnanceType: OrdnanceType): void;
  onChaffCloudDeployed?: (cloud: ChaffCloudView) => void;
  onImpactContactPlotted?: (intel: ImpactContactIntel) => void;
  onOriginZonePlotted?: (intel: OriginZoneIntel, replacedOriginZoneId: IntelId | null) => void;
  onDeploymentZoneCleared?: (deploymentZoneId: IntelId) => void;
  onUnitDestroyed?: (
    wreck: DestroyedWreckView,
    clearedImpactContactIds: readonly IntelId[],
    clearedOriginZoneId: IntelId | null,
  ) => void;
  onUnitMovePose?: (unitId: string, position: Vec3, headingRad: number) => void;
  /** Current camera position, used to stamp impact cues with their camera distance (issue #60). */
  getCameraPosition?: () => Vec3 | null;
  /**
   * Fires every tick while one of the viewer's own Units is mid-Scoot (issue #84 scoot dust).
   * Never fires for an opposing `unit_moved` event, nor once the move has finished (ADR-0001).
   */
  onFriendlyScootProgress?: (unitId: string, position: Vec3, headingRad: number) => void;
  /** Exact friendly HP delta at the moment of impact; viewer-side Units only (ADR-0001). */
  onFriendlyDamage?: (report: FriendlyDamageReport) => void;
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
  readonly maskedLaunches: MaskedProjectileLaunchedEvent[];
  readonly impacts: ProjectileImpactedEvent[];
  readonly impactContacts: ImpactContactPlottedEvent[];
  readonly originZones: OriginZonePlottedEvent[];
  readonly deploymentClears: DeploymentZoneClearedEvent[];
  readonly destroyedEvents: UnitDestroyedEvent[];
  readonly heldFires: TurnHeldFireEvent[];
  readonly chaffClouds: ChaffCloudDeployedEvent[];
  readonly moves: UnitMovedEvent[];
  readonly appliedImpactIds: Set<string>;
  readonly emittedContactIndices: Set<number>;
  readonly emittedOriginZoneIndices: Set<number>;
  readonly emittedDeployClearIndices: Set<number>;
  readonly emittedDestroyedIndices: Set<number>;
  readonly emittedHeldFireIndices: Set<number>;
  readonly deployedCloudIds: Set<string>;
  readonly emittedLaunchIds: Set<string>;
  readonly emittedVisibleIds: Set<string>;
  readonly emittedScootStartIndices: Set<number>;
  readonly emittedScootEndIndices: Set<number>;
  emittedIncomingCue: boolean;
  extraHoldSec: number;
  elapsedSec: number;
}

function evaluateParabolaState(
  origin: Vec3,
  initialVelocity: Vec3,
  windAccel: { readonly x: number; readonly z: number },
  tau: number,
): { position: Vec3; velocity: Vec3 } {
  const ax = windAccel.x;
  const ay = -BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const az = windAccel.z;
  const halfTauSq = 0.5 * tau * tau;

  return {
    position: {
      x: origin.x + initialVelocity.x * tau + ax * halfTauSq,
      y: origin.y + initialVelocity.y * tau + ay * halfTauSq,
      z: origin.z + initialVelocity.z * tau + az * halfTauSq,
    },
    velocity: {
      x: initialVelocity.x + ax * tau,
      y: initialVelocity.y + ay * tau,
      z: initialVelocity.z + az * tau,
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
          type: 'turn_held_fire',
          timeSec: evt.timeSec,
          durationSec: evt.durationSec,
          side: evt.side,
        });
      }
    }

    const viewerSide = playback.timeline.viewerSide;

    for (let i = 0; i < playback.moves.length; i += 1) {
      const move = playback.moves[i]!;
      if (t < move.timeSec) continue;
      const pose = sampleMoveEventPose(move, t);
      hooks.onUnitMovePose?.(move.unitId, pose.position, pose.headingRad);

      // Scoot cues only for the viewer's own Units (the sim never sends opposing moves; ADR-0001).
      if (move.side !== viewerSide || move.waypoints.length === 0) continue;
      if (!playback.emittedScootStartIndices.has(i)) {
        playback.emittedScootStartIndices.add(i);
        playback.onCue({
          type: 'unit_scoot_started',
          timeSec: move.timeSec,
          unitId: move.unitId,
          position: move.waypoints[0]!,
        });
      }
      const endTimeSec = move.timeSec + move.durationSec;
      if (t < endTimeSec) {
        hooks.onFriendlyScootProgress?.(move.unitId, pose.position, pose.headingRad);
      }
      if (t >= endTimeSec && !playback.emittedScootEndIndices.has(i)) {
        playback.emittedScootEndIndices.add(i);
        playback.onCue({
          type: 'unit_scoot_ended',
          timeSec: endTimeSec,
          unitId: move.unitId,
          position: move.waypoints[move.waypoints.length - 1]!,
        });
      }
    }

    const activeFrames: ActiveProjectileFrame[] = [];
    for (const launch of playback.launches) {
      // One launch cue per friendly projectile (an MLRS Salvo emits one per rocket). Never for
      // the opposing side: its launches reach the client only as masked terminal windows.
      if (
        t >= launch.launchTimeSec &&
        launch.shooterSide === viewerSide &&
        !playback.emittedLaunchIds.has(launch.projectileId)
      ) {
        playback.emittedLaunchIds.add(launch.projectileId);
        playback.onCue({
          type: 'projectile_launched',
          timeSec: launch.launchTimeSec,
          projectileId: launch.projectileId,
          unitId: launch.unitId,
          unitClass: launch.unitClass,
          ordnanceType: launch.ordnanceType,
          position: launch.origin,
        });
      }
      if (t >= launch.launchTimeSec && t < launch.impactTimeSec) {
        const tau = Math.max(0, t - launch.launchTimeSec);
        const { position, velocity } = evaluateParabolaState(
          launch.origin,
          launch.initialVelocity,
          launch.windAccel,
          tau,
        );
        activeFrames.push({
          projectileId: launch.projectileId,
          ordnanceType: launch.ordnanceType,
          shooterSide: launch.shooterSide,
          position,
          velocity,
        });
      }
    }

    // Terminal-masked incoming opposing projectiles appear strictly at t >= visibleFromTimeSec (ADR-0001)
    for (const masked of playback.maskedLaunches) {
      if (t >= masked.visibleFromTimeSec) {
        // An enemy Chaff round lands among the enemy's own guns: nothing is coming in.
        if (!playback.emittedIncomingCue && !isChaff(masked.ordnanceType)) {
          playback.emittedIncomingCue = true;
          playback.onCue({
            type: 'incoming_visible',
            timeSec: masked.visibleFromTimeSec,
            unitClass: masked.unitClass,
          });
        }
        if (!playback.emittedVisibleIds.has(masked.projectileId)) {
          playback.emittedVisibleIds.add(masked.projectileId);
          playback.onCue({
            type: 'projectile_visible',
            timeSec: masked.visibleFromTimeSec,
            projectileId: masked.projectileId,
            unitClass: masked.unitClass,
            ordnanceType: masked.ordnanceType,
            position: masked.entryPosition,
            // The visible window only: both ends are in the masked event the player already has.
            visibleWindowSec: Math.max(0, masked.impactTimeSec - masked.visibleFromTimeSec),
          });
        }
        if (t < masked.impactTimeSec) {
          const tau = Math.max(0, t - masked.visibleFromTimeSec);
          const { position, velocity } = evaluateParabolaState(
            masked.entryPosition,
            masked.entryVelocity,
            masked.windAccel,
            tau,
          );
          activeFrames.push({
            projectileId: masked.projectileId,
            ordnanceType: masked.ordnanceType,
            shooterSide: masked.shooterSide,
            position,
            velocity,
          });
        }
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
          hooks.onImpactEffect(impact.position, impact.ordnanceType);
          for (const report of impact.friendlyDamage) {
            hooks.onFriendlyDamage?.(report);
          }
          if (impact.craterPatch) {
            hooks.onApplyCraterPatch(impact.craterPatch);
          }
          const camera = hooks.getCameraPosition?.();
          playback.onCue({
            type: 'projectile_impacted',
            timeSec: impact.timeSec,
            projectileId: impact.projectileId,
            shooterSide: impact.shooterSide,
            ordnanceType: impact.ordnanceType,
            position: impact.position,
            ...(camera
              ? {
                  cameraDistanceMeters: Math.hypot(
                    camera.x - impact.position.x,
                    camera.y - impact.position.y,
                    camera.z - impact.position.z,
                  ),
                }
              : {}),
          });
        }
      }
    }

    for (const { timeSec, cloud } of playback.chaffClouds) {
      if (t < timeSec || playback.deployedCloudIds.has(cloud.id)) continue;
      playback.deployedCloudIds.add(cloud.id);
      hooks.onChaffCloudDeployed?.(cloud);
    }

    for (let i = 0; i < playback.impactContacts.length; i += 1) {
      if (playback.emittedContactIndices.has(i)) continue;
      const evt = playback.impactContacts[i]!;
      if (t >= evt.timeSec) {
        playback.emittedContactIndices.add(i);
        hooks.onImpactContactPlotted?.(evt.intel);
        playback.onCue({
          type: 'impact_contact',
          timeSec: evt.timeSec,
          intel: evt.intel,
        });
      }
    }

    for (let i = 0; i < playback.originZones.length; i += 1) {
      if (playback.emittedOriginZoneIndices.has(i)) continue;
      const evt = playback.originZones[i]!;
      if (t >= evt.timeSec) {
        playback.emittedOriginZoneIndices.add(i);
        hooks.onOriginZonePlotted?.(evt.intel, evt.replacedOriginZoneId);
        playback.onCue({
          type: 'origin_zone_plotted',
          timeSec: evt.timeSec,
          intel: evt.intel,
        });
      }
    }

    for (let i = 0; i < playback.deploymentClears.length; i += 1) {
      if (playback.emittedDeployClearIndices.has(i)) continue;
      const evt = playback.deploymentClears[i]!;
      if (t >= evt.timeSec) {
        playback.emittedDeployClearIndices.add(i);
        hooks.onDeploymentZoneCleared?.(evt.deploymentZoneId);
      }
    }

    for (let i = 0; i < playback.destroyedEvents.length; i += 1) {
      if (playback.emittedDestroyedIndices.has(i)) continue;
      const evt = playback.destroyedEvents[i]!;
      if (t >= evt.timeSec) {
        playback.emittedDestroyedIndices.add(i);
        hooks.onUnitDestroyed?.(
          evt.wreck,
          evt.clearedImpactContactIds,
          evt.clearedOriginZoneId,
        );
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
      const maskedLaunches = timeline.events.filter(
        (e): e is MaskedProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
      );
      const impacts = timeline.events.filter(
        (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
      );
      const impactContacts = timeline.events.filter(
        (e): e is ImpactContactPlottedEvent => e.type === 'impact_contact_plotted',
      );
      const originZones = timeline.events.filter(
        (e): e is OriginZonePlottedEvent => e.type === 'origin_zone_plotted',
      );
      const deploymentClears = timeline.events.filter(
        (e): e is DeploymentZoneClearedEvent => e.type === 'deployment_zone_cleared',
      );
      const destroyedEvents = timeline.events.filter(
        (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
      );
      const heldFires = timeline.events.filter(
        (e): e is TurnHeldFireEvent => e.type === 'turn_held_fire',
      );
      const chaffClouds = timeline.events.filter(
        (e): e is ChaffCloudDeployedEvent => e.type === 'chaff_cloud_deployed',
      );
      const moves = timeline.events.filter(
        (e): e is UnitMovedEvent => e.type === 'unit_moved',
      );

      return new Promise<void>((resolve) => {
        const playback: ActivePlayback = {
          timeline,
          onCue,
          resolve,
          launches,
          maskedLaunches,
          impacts,
          impactContacts,
          originZones,
          deploymentClears,
          destroyedEvents,
          heldFires,
          chaffClouds,
          moves,
          appliedImpactIds: new Set<string>(),
          emittedContactIndices: new Set<number>(),
          emittedOriginZoneIndices: new Set<number>(),
          emittedDeployClearIndices: new Set<number>(),
          emittedDestroyedIndices: new Set<number>(),
          emittedHeldFireIndices: new Set<number>(),
          deployedCloudIds: new Set<string>(),
          emittedLaunchIds: new Set<string>(),
          emittedVisibleIds: new Set<string>(),
          emittedScootStartIndices: new Set<number>(),
          emittedScootEndIndices: new Set<number>(),
          emittedIncomingCue: false,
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
