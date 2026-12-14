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
  type MatchOutcome,
  type MatchSnapshot,
  type PlayerCommand,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type TerrainArchetype,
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
import { carveCrater } from './crater';
import { createPrng, normalizeSeed } from './prng';
import {
  deserializeMatchState,
  serializeMatchState,
  ZERO_WIND,
  type InternalMatchState,
  type InternalUnit,
} from './snapshot';
import { createFlatHeightmap, sampleHeight } from './terrain';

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
    destroyedWrecks: [],
    intel: {
      deploymentZone: null,
      originZones: [],
      impactContacts: [],
    },
    matchOutcome: null,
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
        const windAccel: Vec2 = {
          x: state.wind.x * profile.windSensitivity,
          z: state.wind.z * profile.windSensitivity,
        };
        const origin = {
          x: unit.x,
          y: sampleHeight(state.heights, unit.x, unit.z),
          z: unit.z,
        };

        const impact = traceBallisticImpact(origin, v0, windAccel, state.heights);
        const projectileId = `proj-${state.turnNumber}-${state.nextProjectileSeq}`;
        state.nextProjectileSeq += 1;

        let craterPatch: CraterPatch | null = null;
        if (!impact.outOfBounds) {
          craterPatch = carveCrater(state.heights, impact.position, profile.crater);
          state.cratersCarved += 1;
        }

        unit.fireActionSpent = true;
        unit.lastFiredPosition = { x: unit.x, z: unit.z };
        state.activatedUnitId = unit.id;
        state.playerShotsFired += 1;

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
          friendlyDamage: [],
        };

        const timeline: ResolutionTimeline = {
          viewerSide: 'player',
          durationSec: impact.timeSec,
          events: [launchEvent, impactEvent],
        };

        return {
          ok: true,
          timeline,
          view: projectFactionView(state, 'player'),
        };
      }

      return {
        ok: false,
        code: 'unreachable_destination',
        message: 'Scoot movement is scheduled for a downstream slice (issue #37).',
      };
    },

    stepAiTurn(): AiTurnResult {
      const heldFireSec = AI_DIFFICULTY_PRESETS[state.difficulty].heldFireBeatSec;
      state.turnNumber += 1;
      state.activeSide = 'player';
      state.activatedUnitId = null;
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
      return null;
    },
  };
}

export function createMatchEngine(config: MatchConfig): MatchEngine {
  const seed = normalizeSeed(config.seed);
  const difficulty = config.difficulty ?? DEFAULT_DIFFICULTY_PRESET;
  const archetype: TerrainArchetype = config.flatTerrain ? 'flat' : (config.archetype ?? 'flat');
  const prng = createPrng(seed);
  const initialHeights = createFlatHeightmap();
  const heights = new Float32Array(initialHeights);

  const howitzerProfile = UNIT_PROFILES.howitzer;
  const state: InternalMatchState = {
    seed,
    difficulty,
    archetype,
    prng,
    turnNumber: 1,
    activeSide: 'player',
    activatedUnitId: null,
    wind: { ...ZERO_WIND },
    previousWind: null,
    initialHeights,
    heights,
    units: [
      {
        id: 'player-howitzer',
        side: 'player',
        unitClass: 'howitzer',
        x: 0,
        z: -80,
        hp: howitzerProfile.maxHp,
        remainingBudgetMeters: howitzerProfile.movementBudgetMeters,
        reloadCooldownTurns: 0,
        isPinned: false,
        fireActionSpent: false,
        counterBatteryLockLevel: 1,
        lastFiredPosition: null,
      },
    ],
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
