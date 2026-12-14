import {
  AI_DIFFICULTY_PRESETS,
  BATTLEFIELD_CONFIG,
  DEFAULT_DIFFICULTY_PRESET,
  UNIT_PROFILES,
  type AiHeldFireEvent,
  type AiTurnResult,
  type CraterPatch,
  type DispatchResult,
  type FactionSide,
  type FactionView,
  type FriendlyUnitView,
  type MatchConfig,
  type MatchEngine,
  type MatchEndedEvent,
  type MatchOutcome,
  type MatchSnapshot,
  type PlayerCommand,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type TerrainArchetype,
  type TimelineEvent,
  type TurnEndedEvent,
  type Vec2,
  type VisibleProjectileLaunchedEvent,
} from '../contracts/sim';
import {
  computeInitialVelocity,
  computeMuzzleSpeed,
  isValidAim,
  traceBallisticImpact,
} from './ballistics';
import {
  buildDestroyedWrecks,
  buildLivingUnitHitboxes,
  buildUnitDestroyedEvents,
  createDefaultBatteryUnits,
  evaluateMatchOutcome,
  resolveImpactDamage,
} from './combat';
import { carveCrater } from './crater';
import { createPrng, normalizeSeed } from './prng';
import {
  deserializeMatchState,
  serializeMatchState,
  type InternalMatchState,
  type InternalUnit,
} from './snapshot';
import { generateFairBattlefield } from './spawn-validator';
import { createFlatHeightmap, sampleHeight } from './terrain';
import { computeUnitWindAccel, createInitialWind, shiftWind } from './wind';

function buildFriendlyUnitView(unit: InternalUnit, heights: Float32Array): FriendlyUnitView {
  const profile = UNIT_PROFILES[unit.unitClass];
  const y = sampleHeight(heights, unit.x, unit.z);
  const scootRadius = profile.scootClearanceDistanceMeters;
  let lockResetCleared = true;
  if (unit.lastFiredPosition !== null) {
    const dx = unit.x - unit.lastFiredPosition.x;
    const dz = unit.z - unit.lastFiredPosition.z;
    lockResetCleared = Math.hypot(dx, dz) >= scootRadius;
  }

  return {
    id: unit.id,
    side: unit.side,
    unitClass: unit.unitClass,
    position: { x: unit.x, y, z: unit.z },
    hp: unit.hp,
    maxHp: profile.maxHp,
    destroyed: unit.hp <= 0,
    movementBudgetMeters: profile.movementBudgetMeters,
    remainingBudgetMeters: unit.remainingBudgetMeters,
    reloadCooldownTurns: unit.reloadCooldownTurns,
    isPinned: unit.isPinned,
    fireActionSpent: unit.fireActionSpent,
    counterBatteryLockLevel: unit.counterBatteryLockLevel,
    lastFiredPosition: unit.lastFiredPosition ? { ...unit.lastFiredPosition } : null,
    scootClearanceRadiusMeters: scootRadius,
    lockResetCleared,
  };
}

function projectFactionView(state: InternalMatchState, side: FactionSide): FactionView {
  const friendlyUnits = state.units
    .filter((u) => u.side === side)
    .map((u) => buildFriendlyUnitView(u, state.heights));

  const opposingUnits = state.units
    .filter((u) => u.side !== side)
    .map((u) => ({
      id: u.id,
      unitClass: u.unitClass,
      visibility: u.hp > 0 ? ('hidden' as const) : ('destroyed' as const),
    }));

  return {
    viewerSide: side,
    turnNumber: state.turnNumber,
    activeSide: state.activeSide,
    activatedUnitId: state.activeSide === side ? state.activatedUnitId : null,
    difficulty: state.difficulty,
    archetype: state.archetype,
    seed: state.seed,
    wind: { ...state.wind },
    previousWind: state.previousWind ? { ...state.previousWind } : null,
    terrain: {
      worldSizeMeters: BATTLEFIELD_CONFIG.worldSizeMeters,
      gridCells: BATTLEFIELD_CONFIG.gridCells,
      gridVertices: BATTLEFIELD_CONFIG.gridVertices,
      cellSizeMeters: BATTLEFIELD_CONFIG.cellSizeMeters,
      playableMinCoord: BATTLEFIELD_CONFIG.playableMinCoord,
      playableMaxCoord: BATTLEFIELD_CONFIG.playableMaxCoord,
      initialHeights: new Float32Array(state.initialHeights),
      heights: new Float32Array(state.heights),
    },
    friendlyUnits,
    opposingUnits,
    destroyedWrecks: buildDestroyedWrecks(state.units, state.heights, state.turnNumber),
    intel: {
      deploymentZone: state.deploymentZones[side]
        ? {
            ...state.deploymentZones[side]!,
            center: { ...state.deploymentZones[side]!.center },
          }
        : null,
      originZones: [],
      impactContacts: [],
    },
    matchOutcome: evaluateMatchOutcome(state),
  };
}

function resetSideTurnResources(state: InternalMatchState, side: FactionSide): void {
  for (const unit of state.units) {
    if (unit.side !== side || unit.hp <= 0) continue;
    const profile = UNIT_PROFILES[unit.unitClass];
    unit.fireActionSpent = false;
    unit.remainingBudgetMeters = profile.movementBudgetMeters;
    if (unit.reloadCooldownTurns > 0) {
      unit.reloadCooldownTurns -= 1;
    }
  }
}

function buildEngineFromState(state: InternalMatchState): MatchEngine {
  return {
    getFactionView(side: FactionSide): FactionView {
      return projectFactionView(state, side);
    },

    dispatch(command: PlayerCommand): DispatchResult {
      if (evaluateMatchOutcome(state) !== null) {
        return {
          ok: false,
          code: 'match_over',
          message: 'Match has already ended.',
        };
      }

      if (state.activeSide !== 'player') {
        return {
          ok: false,
          code: 'not_player_turn',
          message: 'Cannot dispatch player commands during the AI turn.',
        };
      }

      if (command.type === 'end_turn') {
        state.activeSide = 'ai';
        state.activatedUnitId = null;
        state.previousWind = { ...state.wind };
        state.wind = shiftWind(state.wind, state.prng);

        const turnEndedEvent: TurnEndedEvent = {
          type: 'turn_ended',
          timeSec: 0,
          endedSide: 'player',
          nextSide: 'ai',
          nextTurnNumber: state.turnNumber,
          nextWind: { ...state.wind },
        };

        return {
          ok: true,
          timeline: {
            viewerSide: 'player',
            durationSec: 0,
            events: [turnEndedEvent],
          },
          view: projectFactionView(state, 'player'),
        };
      }

      if (command.type === 'fire') {
        const unit = state.units.find((u) => u.id === command.unitId && u.side === 'player');
        if (!unit || unit.hp <= 0) {
          return {
            ok: false,
            code: 'unit_destroyed',
            message: `Unit '${command.unitId}' is unavailable or destroyed.`,
          };
        }
        if (state.activatedUnitId !== null && state.activatedUnitId !== unit.id) {
          return {
            ok: false,
            code: 'activation_locked',
            message: 'Another unit is already activated this turn.',
          };
        }
        if (unit.reloadCooldownTurns > 0) {
          return {
            ok: false,
            code: 'reloading',
            message: 'Unit is currently on reload cooldown.',
          };
        }
        if (unit.fireActionSpent) {
          return {
            ok: false,
            code: 'fire_spent',
            message: 'This unit has already spent its Fire Action this turn.',
          };
        }
        if (!isValidAim(command.aim)) {
          return {
            ok: false,
            code: 'invalid_aim',
            message: 'Aim solution is outside legal elevation or power bounds.',
          };
        }

        const profile = UNIT_PROFILES[unit.unitClass];
        const speed = computeMuzzleSpeed(profile, command.aim.powerPct);
        const v0 = computeInitialVelocity(command.aim, speed);
        const windAccel: Vec2 = computeUnitWindAccel(state.wind, unit.unitClass);
        const origin = {
          x: unit.x,
          y: sampleHeight(state.heights, unit.x, unit.z),
          z: unit.z,
        };

        const hitboxes = buildLivingUnitHitboxes(state.units, state.heights);
        const impact = traceBallisticImpact(
          origin,
          v0,
          windAccel,
          state.heights,
          hitboxes,
          unit.id,
        );
        const projectileId = `proj-${state.turnNumber}-${state.nextProjectileSeq}`;
        state.nextProjectileSeq += 1;

        unit.fireActionSpent = true;
        unit.lastFiredPosition = { x: unit.x, z: unit.z };
        state.activatedUnitId = unit.id;
        state.playerShotsFired += 1;

        let craterPatch: CraterPatch | null = null;
        let combatRes: {
          readonly friendlyDamage: ProjectileImpactedEvent['friendlyDamage'];
          readonly destroyedUnits: readonly InternalUnit[];
          readonly damagedOpposingUnit: boolean;
        } = {
          friendlyDamage: [],
          destroyedUnits: [],
          damagedOpposingUnit: false,
        };

        if (!impact.outOfBounds) {
          // Resolve direct hit / 3D Splash against pre-crater Unit ground-base coordinates first,
          // then carve the Crater so all living Units and Destroyed wrecks settle into it immediately.
          combatRes = resolveImpactDamage(
            state,
            impact.position,
            impact.directHitUnitId,
            'player',
            'player',
            profile,
          );
          const craterCenter = {
            x: impact.position.x,
            y: sampleHeight(state.heights, impact.position.x, impact.position.z),
            z: impact.position.z,
          };
          craterPatch = carveCrater(state.heights, craterCenter, profile.crater);
          state.cratersCarved += 1;
        }

        const launchEvent: VisibleProjectileLaunchedEvent = {
          type: 'projectile_launched',
          visibility: 'visible',
          timeSec: 0,
          projectileId,
          shooterSide: 'player',
          unitId: unit.id,
          unitClass: unit.unitClass,
          ordnanceType: profile.ordnanceType,
          origin,
          initialVelocity: v0,
          windAccel,
          launchTimeSec: 0,
          impactTimeSec: impact.timeSec,
          outOfBounds: impact.outOfBounds,
        };

        const impactEvent: ProjectileImpactedEvent = {
          type: 'projectile_impacted',
          timeSec: impact.timeSec,
          projectileId,
          shooterSide: 'player',
          ordnanceType: profile.ordnanceType,
          position: impact.position,
          outOfBounds: impact.outOfBounds,
          craterPatch,
          friendlyDamage: combatRes.friendlyDamage,
        };

        const events: TimelineEvent[] = [launchEvent, impactEvent];
        if (combatRes.destroyedUnits.length > 0) {
          events.push(
            ...buildUnitDestroyedEvents(
              combatRes.destroyedUnits,
              state.heights,
              impact.timeSec,
              state.turnNumber,
            ),
          );
        }

        const matchOutcome = evaluateMatchOutcome(state);
        if (matchOutcome !== null) {
          const matchEndedEvent: MatchEndedEvent = {
            type: 'match_ended',
            timeSec: impact.timeSec,
            outcome: matchOutcome,
          };
          events.push(matchEndedEvent);
        }

        const timeline: ResolutionTimeline = {
          viewerSide: 'player',
          durationSec: impact.timeSec,
          events,
        };

        return {
          ok: true,
          timeline,
          view: projectFactionView(state, 'player'),
        };
      }

      const moveUnit = state.units.find((u) => u.id === command.unitId && u.side === 'player');
      if (!moveUnit || moveUnit.hp <= 0) {
        return {
          ok: false,
          code: 'unit_destroyed',
          message: `Unit '${command.unitId}' is unavailable or destroyed.`,
        };
      }
      if (state.activatedUnitId !== null && state.activatedUnitId !== moveUnit.id) {
        return {
          ok: false,
          code: 'activation_locked',
          message: 'Another unit is already activated this turn.',
        };
      }
      if (moveUnit.isPinned) {
        return {
          ok: false,
          code: 'unit_pinned',
          message: 'Unit is pinned by impassable slopes and cannot move.',
        };
      }

      return {
        ok: false,
        code: 'unreachable_destination',
        message: 'Scoot movement is scheduled for a downstream slice (issue #37).',
      };
    },

    stepAiTurn(): AiTurnResult {
      if (evaluateMatchOutcome(state) !== null) {
        return {
          timeline: {
            viewerSide: 'player',
            durationSec: 0,
            events: [],
          },
          view: projectFactionView(state, 'player'),
        };
      }

      const heldFireSec = AI_DIFFICULTY_PRESETS[state.difficulty].heldFireBeatSec;
      state.turnNumber += 1;
      state.activeSide = 'player';
      state.activatedUnitId = null;
      state.previousWind = { ...state.wind };
      state.wind = shiftWind(state.wind, state.prng);
      resetSideTurnResources(state, 'player');

      const heldFireEvent: AiHeldFireEvent = {
        type: 'ai_held_fire',
        timeSec: 0,
        durationSec: heldFireSec,
      };

      const turnEndedEvent: TurnEndedEvent = {
        type: 'turn_ended',
        timeSec: heldFireSec,
        endedSide: 'ai',
        nextSide: 'player',
        nextTurnNumber: state.turnNumber,
        nextWind: { ...state.wind },
      };

      return {
        timeline: {
          viewerSide: 'player',
          durationSec: heldFireSec,
          events: [heldFireEvent, turnEndedEvent],
        },
        view: projectFactionView(state, 'player'),
      };
    },

    exportSnapshot(): MatchSnapshot {
      return serializeMatchState(state);
    },

    isMatchOver(): MatchOutcome | null {
      return evaluateMatchOutcome(state);
    },
  };
}

function makeUnit(
  id: string,
  side: FactionSide,
  unitClass: 'howitzer' | 'mlrs',
  x: number,
  z: number,
): InternalUnit {
  const profile = UNIT_PROFILES[unitClass];
  return {
    id,
    side,
    unitClass,
    x,
    z,
    hp: profile.maxHp,
    remainingBudgetMeters: profile.movementBudgetMeters,
    reloadCooldownTurns: 0,
    isPinned: false,
    fireActionSpent: false,
    counterBatteryLockLevel: 1,
    lastFiredPosition: null,
    destroyedOnTurn: null,
  };
}

export function createMatchEngine(config: MatchConfig): MatchEngine {
  const seed = normalizeSeed(config.seed);
  const difficulty = config.difficulty ?? DEFAULT_DIFFICULTY_PRESET;
  const prng = createPrng(seed);

  let archetype: TerrainArchetype;
  let initialHeights: Float32Array;
  let units: InternalUnit[];
  let deploymentZones: InternalMatchState['deploymentZones'];

  if (config.flatTerrain) {
    archetype = 'flat';
    initialHeights = createFlatHeightmap();
    units = createDefaultBatteryUnits();
    deploymentZones = { player: null, ai: null };
  } else {
    const battlefield = generateFairBattlefield(seed, config.archetype);
    archetype = battlefield.archetype;
    initialHeights = battlefield.heights;
    units = [
      makeUnit(
        'player-howitzer',
        'player',
        'howitzer',
        battlefield.playerSpawns.howitzer.x,
        battlefield.playerSpawns.howitzer.z,
      ),
      makeUnit(
        'player-mlrs',
        'player',
        'mlrs',
        battlefield.playerSpawns.mlrs.x,
        battlefield.playerSpawns.mlrs.z,
      ),
      makeUnit(
        'ai-howitzer',
        'ai',
        'howitzer',
        battlefield.aiSpawns.howitzer.x,
        battlefield.aiSpawns.howitzer.z,
      ),
      makeUnit(
        'ai-mlrs',
        'ai',
        'mlrs',
        battlefield.aiSpawns.mlrs.x,
        battlefield.aiSpawns.mlrs.z,
      ),
    ];
    deploymentZones = {
      player: battlefield.playerDeploymentZone,
      ai: battlefield.aiDeploymentZone,
    };
  }

  const heights = new Float32Array(initialHeights);
  const state: InternalMatchState = {
    seed,
    difficulty,
    archetype,
    prng,
    turnNumber: 1,
    activeSide: 'player',
    activatedUnitId: null,
    wind: createInitialWind(prng),
    previousWind: null,
    initialHeights,
    heights,
    units,
    deploymentZones,
    playerShotsFired: 0,
    playerHits: 0,
    aiShotsFired: 0,
    aiHits: 0,
    cratersCarved: 0,
    nextProjectileSeq: 1,
  };

  return buildEngineFromState(state);
}

export function restoreMatchEngine(snapshot: MatchSnapshot): MatchEngine {
  return buildEngineFromState(deserializeMatchState(snapshot));
}
