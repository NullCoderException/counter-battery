import {
  BATTERY_COMMAND_CONFIG,
  TIMELINE_CONFIG,
  UNIT_PROFILES,
  CHAFF_CONFIG,
  carriesChaff,
  fireActionPipCost,
  hasRadar,
  isChaff,
  type DispatchResult,
  type FactionSide,
  type FactionView,
  type MatchConfig,
  type MatchEngine,
  type MatchOutcome,
  type MatchSnapshot,
  type ResolutionTimeline,
  type RadarOverclockedEvent,
  type RevealedMatchHistory,
  type TerrainArchetype,
  type TurnCommand,
  type TurnEndedEvent,
  type TurnHeldFireEvent,
  type UnitReloadedEvent,
} from '../contracts/sim';
import { isValidAim } from './ballistics';
import { createBatteryUnits, createFlatBatteryUnits, resolveRosters } from './battery';
import { expireChaffClouds } from './chaff';
import { evaluateMatchOutcome } from './combat';
import { recordOverclockOriginZone } from './counter-battery';
import {
  ageObserverIntelOnOpposingTurnEnd,
  announceEmOriginZone,
  concatMaskedIncomingTimelines,
  oppositeSide,
  projectFactionView,
} from './fog-of-war';
import {
  createHistory,
  recordOverclock,
  recordReload,
  recordTurnUnits,
  revealHistory,
} from './history';
import { createPrng, normalizeSeed } from './prng';
import { resolveFireSalvo } from './salvo';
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

/** Seconds the acting side's view holds on a Manual Reload. */
const RELOAD_BEAT_SEC = 0.6;
/** Seconds the acting side's view holds on an Overclock. */
const OVERCLOCK_BEAT_SEC = 0.6;

/**
 * Starts `side`'s turn (ADR-0006): a full Battery Command Pool, no Unit has fired, and no
 * Movement Budget is bought yet. Budget the other side bought and did not drive is lost. An
 * Overclock from `side`'s last turn has covered the opponent's turn in between and runs out.
 */
function resetSideTurnResources(state: InternalMatchState, side: FactionSide): void {
  state.remainingCommandPips = BATTERY_COMMAND_CONFIG.pipsPerTurn;
  for (const unit of state.units) {
    unit.remainingBudgetMeters = 0;
    if (unit.side === side) {
      unit.fireActionSpent = false;
      unit.overclocked = false;
    }
  }
}

function rejectNoPips(): DispatchResult {
  return {
    ok: false,
    code: 'insufficient_command_pips',
    message: 'Not enough Command Pips are left this turn.',
  };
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
        ageObserverIntelOnOpposingTurnEnd(state, side);
        expireChaffClouds(state, side);
        if (side === oppositeSide(state.startingSide)) {
          state.turnNumber += 1;
        }
        resetSideTurnResources(state, nextSide);
        state.activeSide = nextSide;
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
        state.lastIncomingTimeline = announceEmOriginZone(
          state.lastIncomingTimeline,
          state.pendingEmOriginZone,
        );
        state.pendingEmOriginZone = null;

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
        const primary = UNIT_PROFILES[unit.unitClass].ordnanceType;
        if (primary === null) {
          return {
            ok: false,
            code: 'unit_unarmed',
            message: 'This unit carries no weapon.',
          };
        }
        const ordnanceType = command.ordnanceType ?? primary;
        const firesChaff = isChaff(ordnanceType);
        if (ordnanceType !== primary && !(firesChaff && carriesChaff(unit.unitClass))) {
          return {
            ok: false,
            code: 'ordnance_unavailable',
            message: 'This unit cannot fire that ordnance.',
          };
        }
        if (firesChaff && unit.remainingChaffRounds < 1) {
          return {
            ok: false,
            code: 'chaff_depleted',
            message: 'No Chaff rounds are left.',
          };
        }
        if (unit.fireActionSpent && (!firesChaff || CHAFF_CONFIG.spendsFireAction)) {
          return {
            ok: false,
            code: 'unit_already_fired',
            message: 'This unit has already fired this turn.',
          };
        }
        if (unit.needsReload) {
          return {
            ok: false,
            code: 'needs_reload',
            message: 'The rack is empty: reload this unit before it fires again.',
          };
        }
        if (state.remainingCommandPips < fireActionPipCost(unit.unitClass, ordnanceType)) {
          return rejectNoPips();
        }
        if (!isValidAim(command.aim)) {
          return {
            ok: false,
            code: 'invalid_aim',
            message: 'Aim solution is outside legal elevation or power bounds.',
          };
        }

        const { actorTimeline, opposingTimeline } = resolveFireSalvo(
          state,
          unit,
          ordnanceType,
          command.aim,
        );
        refreshPinnedStates(state);

        // A second Fire Action of the turn plays after the first in the opponent's recap.
        const recap =
          state.pendingIncomingFireTimeline === null
            ? opposingTimeline
            : concatMaskedIncomingTimelines(state.pendingIncomingFireTimeline, opposingTimeline);
        if (evaluateMatchOutcome(state) !== null) {
          // A match-ending Fire Action concludes the turn immediately (no `end_turn` follows).
          state.lastIncomingTimeline = announceEmOriginZone(recap, state.pendingEmOriginZone);
          state.pendingIncomingFireTimeline = null;
          state.pendingEmOriginZone = null;
        } else {
          state.pendingIncomingFireTimeline = recap;
        }

        return {
          ok: true,
          timeline: actorTimeline,
          view: projectFactionView(state, side),
        };
      }

      if (command.type === 'reload') {
        const unit = state.units.find((u) => u.id === command.unitId && u.side === side);
        if (!unit || unit.hp <= 0) {
          return {
            ok: false,
            code: 'unit_destroyed',
            message: `Unit '${command.unitId}' is unavailable or destroyed.`,
          };
        }
        if (!unit.needsReload) {
          return {
            ok: false,
            code: 'already_loaded',
            message: UNIT_PROFILES[unit.unitClass].requiresManualReload
              ? 'This unit is already loaded.'
              : 'This unit never needs a Manual Reload.',
          };
        }
        if (state.remainingCommandPips < 1) return rejectNoPips();

        // No Radar Signature: nothing is added to the opponent's recap (ADR-0006).
        unit.needsReload = false;
        // The crew reloads on the move: before it fires, the same Pip buys a Movement Budget as well.
        if (!unit.fireActionSpent) {
          unit.remainingBudgetMeters += UNIT_PROFILES[unit.unitClass].movementBudgetMeters;
        }
        state.remainingCommandPips -= 1;
        recordReload(state, unit);
        recordTurnUnits(state);

        const reloaded: UnitReloadedEvent = {
          type: 'unit_reloaded',
          timeSec: 0,
          durationSec: RELOAD_BEAT_SEC,
          side,
          unitId: unit.id,
        };
        return {
          ok: true,
          timeline: { viewerSide: side, durationSec: RELOAD_BEAT_SEC, events: [reloaded] },
          view: projectFactionView(state, side),
        };
      }

      if (command.type === 'overclock_radar') {
        const unit = state.units.find((u) => u.id === command.unitId && u.side === side);
        if (!unit || unit.hp <= 0) {
          return {
            ok: false,
            code: 'unit_destroyed',
            message: `Unit '${command.unitId}' is unavailable or destroyed.`,
          };
        }
        if (!hasRadar(unit.unitClass)) {
          return {
            ok: false,
            code: 'no_radar',
            message: 'Only a Radar Truck can Overclock.',
          };
        }
        // Set until this side's next turn starts, so any truck that has it did so this turn.
        if (state.units.some((u) => u.side === side && u.overclocked)) {
          return {
            ok: false,
            code: 'already_overclocked',
            message: 'The radar is already Overclocked this turn.',
          };
        }
        if (state.remainingCommandPips < 1) return rejectNoPips();

        unit.overclocked = true;
        state.remainingCommandPips -= 1;
        // The opponent hears of it in the recap of this turn; the acting side never sees the zone.
        state.pendingEmOriginZone = recordOverclockOriginZone(state, unit);
        recordOverclock(state, unit);
        recordTurnUnits(state);

        const overclocked: RadarOverclockedEvent = {
          type: 'radar_overclocked',
          timeSec: 0,
          durationSec: OVERCLOCK_BEAT_SEC,
          side,
          unitId: unit.id,
        };
        return {
          ok: true,
          timeline: { viewerSide: side, durationSec: OVERCLOCK_BEAT_SEC, events: [overclocked] },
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

export function createMatchEngine(config: MatchConfig): MatchEngine {
  const seed = normalizeSeed(config.seed);
  const startingSide: FactionSide = config.startingSide ?? 'north';
  const rosters = resolveRosters(config.rosters);
  const prng = createPrng(seed);

  let archetype: TerrainArchetype;
  let initialHeights: Float32Array;
  let units: InternalUnit[];
  let deploymentZones: InternalMatchState['deploymentZones'];

  if (config.flatTerrain) {
    archetype = 'flat';
    initialHeights = createFlatHeightmap();
    units = createFlatBatteryUnits(rosters);
    deploymentZones = { north: null, south: null };
  } else {
    const battlefield = generateFairBattlefield(seed, rosters, config.archetype);
    archetype = battlefield.archetype;
    initialHeights = battlefield.heights;
    units = [
      ...createBatteryUnits('north', battlefield.northSpawns),
      ...createBatteryUnits('south', battlefield.southSpawns),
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
    remainingCommandPips: BATTERY_COMMAND_CONFIG.pipsPerTurn,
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
    chaffClouds: [],
    nextProjectileSeq: 1,
    nextIntelSeq: 1,
    pendingIncomingFireTimeline: null,
    pendingEmOriginZone: null,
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
