import {
  TIMELINE_CONFIG,
  UNIT_PROFILES,
  type DispatchResult,
  type FactionSide,
  type FactionView,
  type MatchConfig,
  type MatchEngine,
  type MatchOutcome,
  type MatchSnapshot,
  type ResolutionTimeline,
  type RevealedMatchHistory,
  type TerrainArchetype,
  type TurnCommand,
  type TurnEndedEvent,
  type TurnHeldFireEvent,
} from '../contracts/sim';
import { isValidAim } from './ballistics';
import {
  createDefaultBatteryUnits,
  evaluateMatchOutcome,
} from './combat';
import {
  ageObserverIntelOnOpposingTurnEnd,
  oppositeSide,
  projectFactionView,
} from './fog-of-war';
import { createHistory, recordTurnUnits, revealHistory } from './history';
import { createPrng, normalizeSeed } from './prng';
import { advanceSideReloadCooldownsOnTurnEnd, resolveFireSalvo } from './salvo';
import { refreshPinnedStates, resolveScootMove } from './scoot';
import {
  cloneResolutionTimeline,
  deserializeMatchState,
  serializeMatchState,
  type InternalMatchState,
  type InternalUnit,
} from './snapshot';
import { generateFairBattlefield } from './spawn-validator';
import { createFlatHeightmap } from './terrain';
import { createInitialWind, shiftWind } from './wind';

function resetSideTurnResources(state: InternalMatchState, side: FactionSide): void {
  for (const unit of state.units) {
    if (unit.side !== side || unit.hp <= 0) continue;
    const profile = UNIT_PROFILES[unit.unitClass];
    unit.fireActionSpent = false;
    unit.remainingBudgetMeters = profile.movementBudgetMeters;
  }
}

function buildEngineFromState(state: InternalMatchState): MatchEngine {
  return {
    getFactionView(side: FactionSide): FactionView {
      return projectFactionView(state, side);
    },

    dispatch(side: FactionSide, command: TurnCommand): DispatchResult {
      if (evaluateMatchOutcome(state) !== null) {
        return {
          ok: false,
          code: 'match_over',
          message: 'Match has already ended.',
        };
      }

      if (side !== state.activeSide) {
        return {
          ok: false,
          code: 'not_active_side',
          message: `Cannot dispatch commands for '${side}' during '${state.activeSide}' turn.`,
        };
      }

      if (command.type === 'end_turn') {
        const nextSide = oppositeSide(side);
        recordTurnUnits(state);
        advanceSideReloadCooldownsOnTurnEnd(state, side);
        ageObserverIntelOnOpposingTurnEnd(state, side);
        if (side === oppositeSide(state.startingSide)) {
          state.turnNumber += 1;
        }
        resetSideTurnResources(state, nextSide);
        state.activeSide = nextSide;
        state.activatedUnitId = null;
        state.previousWind = { ...state.wind };
        state.wind = shiftWind(state.wind, state.prng);

        const actorTurnEnded: TurnEndedEvent = {
          type: 'turn_ended',
          timeSec: 0,
          endedSide: side,
          nextSide,
          nextTurnNumber: state.turnNumber,
          nextWind: { ...state.wind },
        };

        // Finalize the opposing side's ADR-0001 incoming turn recap (ADR-0005).
        if (state.pendingIncomingFireTimeline !== null) {
          const pending = state.pendingIncomingFireTimeline;
          const opposingTurnEnded: TurnEndedEvent = {
            type: 'turn_ended',
            timeSec: pending.durationSec,
            endedSide: side,
            nextSide,
            nextTurnNumber: state.turnNumber,
            nextWind: { ...state.wind },
          };
          state.lastIncomingTimeline = {
            viewerSide: nextSide,
            durationSec: pending.durationSec,
            events: [...pending.events, opposingTurnEnded],
          };
          state.pendingIncomingFireTimeline = null;
        } else {
          const heldFireSec = TIMELINE_CONFIG.heldFireBeatSec;
          const heldFireEvent: TurnHeldFireEvent = {
            type: 'turn_held_fire',
            timeSec: 0,
            durationSec: heldFireSec,
            side,
          };
          const opposingTurnEnded: TurnEndedEvent = {
            type: 'turn_ended',
            timeSec: heldFireSec,
            endedSide: side,
            nextSide,
            nextTurnNumber: state.turnNumber,
            nextWind: { ...state.wind },
          };
          state.lastIncomingTimeline = {
            viewerSide: nextSide,
            durationSec: heldFireSec,
            events: [heldFireEvent, opposingTurnEnded],
          };
        }

        return {
          ok: true,
          timeline: {
            viewerSide: side,
            durationSec: 0,
            events: [actorTurnEnded],
          },
          view: projectFactionView(state, side),
        };
      }

      if (command.type === 'fire') {
        const unit = state.units.find((u) => u.id === command.unitId && u.side === side);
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

        const { actorTimeline, opposingTimeline } = resolveFireSalvo(state, unit, command.aim);
        refreshPinnedStates(state);

        if (evaluateMatchOutcome(state) !== null) {
          // A match-ending Fire Action concludes the turn immediately (no `end_turn` follows).
          state.lastIncomingTimeline = opposingTimeline;
          state.pendingIncomingFireTimeline = null;
        } else {
          state.pendingIncomingFireTimeline = opposingTimeline;
        }

        return {
          ok: true,
          timeline: actorTimeline,
          view: projectFactionView(state, side),
        };
      }

      const moveUnit = state.units.find((u) => u.id === command.unitId && u.side === side);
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
      const moveRes = resolveScootMove(state, moveUnit, command.destination, side);
      if (!moveRes.ok) {
        return moveRes;
      }

      return {
        ok: true,
        timeline: moveRes.timeline,
        view: projectFactionView(state, side),
      };
    },

    getIncomingTimeline(viewerSide: FactionSide): ResolutionTimeline | null {
      if (
        state.lastIncomingTimeline === null ||
        state.lastIncomingTimeline.viewerSide !== viewerSide
      ) {
        return null;
      }
      return cloneResolutionTimeline(state.lastIncomingTimeline);
    },

    exportSnapshot(): MatchSnapshot {
      return serializeMatchState(state);
    },

    isMatchOver(): MatchOutcome | null {
      return evaluateMatchOutcome(state);
    },

    getRevealedHistory(): RevealedMatchHistory | null {
      // Structural no-leak gate (ADR-0001): this is the only reader of `state.history`, and it
      // answers only once the match is decided.
      const outcome = evaluateMatchOutcome(state);
      if (outcome === null || state.history === null) return null;
      return revealHistory(state.history, outcome);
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
  const startingSide: FactionSide = config.startingSide ?? 'north';
  const prng = createPrng(seed);

  let archetype: TerrainArchetype;
  let initialHeights: Float32Array;
  let units: InternalUnit[];
  let deploymentZones: InternalMatchState['deploymentZones'];

  if (config.flatTerrain) {
    archetype = 'flat';
    initialHeights = createFlatHeightmap();
    units = createDefaultBatteryUnits();
    deploymentZones = { north: null, south: null };
  } else {
    const battlefield = generateFairBattlefield(seed, config.archetype);
    archetype = battlefield.archetype;
    initialHeights = battlefield.heights;
    units = [
      makeUnit(
        'north-howitzer',
        'north',
        'howitzer',
        battlefield.northSpawns.howitzer.x,
        battlefield.northSpawns.howitzer.z,
      ),
      makeUnit(
        'north-mlrs',
        'north',
        'mlrs',
        battlefield.northSpawns.mlrs.x,
        battlefield.northSpawns.mlrs.z,
      ),
      makeUnit(
        'south-howitzer',
        'south',
        'howitzer',
        battlefield.southSpawns.howitzer.x,
        battlefield.southSpawns.howitzer.z,
      ),
      makeUnit(
        'south-mlrs',
        'south',
        'mlrs',
        battlefield.southSpawns.mlrs.x,
        battlefield.southSpawns.mlrs.z,
      ),
    ];
    deploymentZones = {
      north: battlefield.northDeploymentZone,
      south: battlefield.southDeploymentZone,
    };
  }

  const heights = new Float32Array(initialHeights);
  const state: InternalMatchState = {
    seed,
    startingSide,
    archetype,
    prng,
    turnNumber: 1,
    activeSide: startingSide,
    activatedUnitId: null,
    wind: createInitialWind(prng),
    previousWind: null,
    initialHeights,
    heights,
    units,
    deploymentZones,
    originZones: {
      north: [],
      south: [],
    },
    impactContacts: {
      north: [],
      south: [],
    },
    shotsFired: {
      north: 0,
      south: 0,
    },
    hits: {
      north: 0,
      south: 0,
    },
    cratersCarved: 0,
    nextProjectileSeq: 1,
    nextIntelSeq: 1,
    pendingIncomingFireTimeline: null,
    lastIncomingTimeline: null,
    history: config.recordHistory === false ? null : createHistory(units),
  };

  refreshPinnedStates(state);
  return buildEngineFromState(state);
}

export function restoreMatchEngine(snapshot: MatchSnapshot): MatchEngine {
  const state = deserializeMatchState(snapshot);
  refreshPinnedStates(state);
  return buildEngineFromState(state);
}
