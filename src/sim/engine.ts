import {
  AI_DIFFICULTY_PRESETS,
  DEFAULT_DIFFICULTY_PRESET,
  UNIT_PROFILES,
  type AiHeldFireEvent,
  type AiTurnResult,
  type DispatchResult,
  type FactionSide,
  type FactionView,
  type MatchConfig,
  type MatchEngine,
  type MatchOutcome,
  type MatchSnapshot,
  type PlayerCommand,
  type RevealedMatchHistory,
  type TerrainArchetype,
  type TimelineEvent,
  type TurnEndedEvent,
} from '../contracts/sim';
import {
  chooseAiScootDestination,
  createEmptyAiMemory,
  planAiTurnFromView,
  recordAiEmptyProbe,
  recordAiScootDirection,
} from './ai-commander';
import { isValidAim } from './ballistics';
import {
  createDefaultBatteryUnits,
  evaluateMatchOutcome,
} from './combat';
import {
  ageObserverIntelOnOpposingTurnEnd,
  projectFactionView,
} from './fog-of-war';
import { createHistory, recordTurnUnits, revealHistory } from './history';
import { createPrng, normalizeSeed } from './prng';
import { advanceSideReloadCooldownsOnTurnEnd, resolveFireSalvo } from './salvo';
import { refreshPinnedStates, resolveScootMove } from './scoot';
import {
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
        recordTurnUnits(state);
        advanceSideReloadCooldownsOnTurnEnd(state, 'player');
        ageObserverIntelOnOpposingTurnEnd(state, 'player');
        resetSideTurnResources(state, 'ai');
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

        const timeline = resolveFireSalvo(state, unit, command.aim, 'player');
        refreshPinnedStates(state);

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
      const moveRes = resolveScootMove(state, moveUnit, command.destination, 'player');
      if (!moveRes.ok) {
        return moveRes;
      }

      return {
        ok: true,
        timeline: moveRes.timeline,
        view: projectFactionView(state, 'player'),
      };
    },

    stepAiTurn(): AiTurnResult {
      // Turn guard: the AI only acts on its own turn. Outside it (or once the match is
      // decided) this is a no-op returning an empty timeline and the unchanged player view.
      if (state.activeSide !== 'ai' || evaluateMatchOutcome(state) !== null) {
        return {
          timeline: {
            viewerSide: 'player',
            durationSec: 0,
            events: [],
          },
          view: projectFactionView(state, 'player'),
        };
      }

      const preset = AI_DIFFICULTY_PRESETS[state.difficulty];
      const aiView = projectFactionView(state, 'ai');
      const plan = planAiTurnFromView(aiView, state.aiMemory, state.prng);

      // Execute silent pre-fire Scoot (or Scoot-Only repositioning) inside sim — NEVER emit UnitMovedEvent to player (ADR-0001)
      if (plan.unitId !== null && plan.preFireMoveDestination !== null) {
        const moveUnit = state.units.find((u) => u.id === plan.unitId && u.side === 'ai');
        if (moveUnit && moveUnit.hp > 0) {
          const fromPos = { x: moveUnit.x, z: moveUnit.z };
          const moveRes = resolveScootMove(state, moveUnit, plan.preFireMoveDestination, 'ai');
          if (moveRes.ok) {
            recordAiScootDirection(state.aiMemory, moveUnit.id, fromPos, {
              x: moveUnit.x,
              z: moveUnit.z,
            });
          }
        }
      }

      if (plan.kind === 'fire' && plan.unitId !== null && plan.aim !== null) {
        const aiUnit = state.units.find((u) => u.id === plan.unitId && u.side === 'ai');
        if (aiUnit && aiUnit.hp > 0 && aiUnit.reloadCooldownTurns === 0 && !aiUnit.fireActionSpent) {
          const preFireAiView = projectFactionView(state, 'ai');
          const preContactIds = new Set(preFireAiView.intel.impactContacts.map((c) => c.id));
          const preWreckIds = new Set(preFireAiView.destroyedWrecks.map((w) => w.id));

          const maskedTimeline = resolveFireSalvo(state, aiUnit, plan.aim, 'player', {
            preFireBeatSec: preset.preFireBeatSec,
          });
          refreshPinnedStates(state);

          // Update AI epistemic memory strictly from AI's own observed FactionView outcomes (ADR-0001)
          const postFireAiView = projectFactionView(state, 'ai');
          const confirmedHit =
            postFireAiView.intel.impactContacts.some((c) => !preContactIds.has(c.id)) ||
            postFireAiView.destroyedWrecks.some((w) => !preWreckIds.has(w.id));

          if (!confirmedHit) {
            // Compute centroid of non-OOB landing points from this shot and remember as empty probe
            let sumX = 0;
            let sumZ = 0;
            let count = 0;
            for (const evt of maskedTimeline.events) {
              if (evt.type === 'projectile_impacted' && !evt.outOfBounds) {
                sumX += evt.position.x;
                sumZ += evt.position.z;
                count += 1;
              }
            }
            if (count > 0) {
              recordAiEmptyProbe(
                state.aiMemory,
                { x: sumX / count, z: sumZ / count },
                preset.maxRememberedEmptyProbes,
                {
                  turnNumber: state.turnNumber,
                  clearRadiusMeters: UNIT_PROFILES[aiUnit.unitClass].splashRadiusMeters,
                },
              );
            }
          }

          // Disciplined own-history post-fire Scoot (silent in simulation, ADR-0001 / ADR-0002)
          if (evaluateMatchOutcome(state) === null && aiUnit.hp > 0 && !aiUnit.isPinned) {
            const postFireUnitView = postFireAiView.friendlyUnits.find((u) => u.id === aiUnit.id);
            if (postFireUnitView) {
              const postDest = chooseAiScootDestination(
                postFireAiView,
                postFireUnitView,
                state.aiMemory,
                state.prng,
                'post_fire',
              );
              if (postDest) {
                const fromPos = { x: aiUnit.x, z: aiUnit.z };
                const scootRes = resolveScootMove(state, aiUnit, postDest, 'ai');
                if (scootRes.ok) {
                  recordAiScootDirection(state.aiMemory, aiUnit.id, fromPos, {
                    x: aiUnit.x,
                    z: aiUnit.z,
                  });
                }
              }
            }
          }

          recordTurnUnits(state);
          advanceSideReloadCooldownsOnTurnEnd(state, 'ai');
          ageObserverIntelOnOpposingTurnEnd(state, 'ai');

          const events: TimelineEvent[] = [...maskedTimeline.events];
          if (evaluateMatchOutcome(state) === null) {
            state.turnNumber += 1;
            state.activeSide = 'player';
            state.activatedUnitId = null;
            state.previousWind = { ...state.wind };
            state.wind = shiftWind(state.wind, state.prng);
            resetSideTurnResources(state, 'player');
            events.push({
              type: 'turn_ended',
              timeSec: maskedTimeline.durationSec,
              endedSide: 'ai',
              nextSide: 'player',
              nextTurnNumber: state.turnNumber,
              nextWind: { ...state.wind },
            });
          }

          return {
            timeline: {
              viewerSide: 'player',
              durationSec: maskedTimeline.durationSec,
              events,
            },
            view: projectFactionView(state, 'player'),
          };
        }
      }

      const heldFireSec = preset.heldFireBeatSec;
      recordTurnUnits(state);
      advanceSideReloadCooldownsOnTurnEnd(state, 'ai');
      ageObserverIntelOnOpposingTurnEnd(state, 'ai');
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
    originZones: {
      player: [],
      ai: [],
    },
    impactContacts: {
      player: [],
      ai: [],
    },
    aiMemory: createEmptyAiMemory(),
    playerShotsFired: 0,
    playerHits: 0,
    aiShotsFired: 0,
    aiHits: 0,
    cratersCarved: 0,
    nextProjectileSeq: 1,
    nextIntelSeq: 1,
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
