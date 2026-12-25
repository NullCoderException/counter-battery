import {
  UNIT_PROFILES,
  isChaff,
  type AiCommander,
  type FactionSide,
  type MatchConfig,
  type MatchEngine,
  type RevealedMatchHistory,
  type TurnCommand,
} from '../../src/contracts/sim';
import { createAiCommander, createMatch, solveAimForTarget } from '../../src/sim';

/**
 * Deterministic finished match for the Reveal tests (issue #79).
 *
 * The scripted player Scoots a little and fires every turn, but always aims well wide of the
 * nearest enemy Unit, so the match has player impacts, misses and Scoots, and the AI wins it on
 * its own turn. That lets a test hand the app a live engine one End Turn away from the end.
 */
export const REVEAL_MATCH_CONFIG: MatchConfig = {
  seed: 64,
  archetype: 'central_ridge_passes',
};

/** Metres the scripted player aims off the enemy Unit: beyond any weapon's splash radius. */
export const AIM_OFFSET_METERS = 45;

/** The Howitzer fires a Chaff round in place of its shell in this round (issue #107). */
export const CHAFF_ROUND = 1;

interface TrueUnit {
  readonly id: string;
  readonly side: FactionSide;
  readonly x: number;
  readonly z: number;
  readonly hp: number;
}

function trueUnits(engine: MatchEngine): TrueUnit[] {
  // Test-only: the snapshot is the authoritative state, used here to script the player's fire.
  return engine.exportSnapshot().state.units as unknown as TrueUnit[];
}

/** North commands of one round, up to but not including `end_turn`. */
function playerRoundCommands(engine: MatchEngine, round: number): TurnCommand[] {
  const commands: TurnCommand[] = [];
  const view = engine.getFactionView('north');
  const shooter = view.friendlyUnits.find((u) => u.hp > 0 && u.needsReload === false);
  const target = trueUnits(engine).find((u) => u.side === 'south' && u.hp > 0);
  if (!shooter || !target) return commands;
  if (round % 2 === 1) {
    const move: TurnCommand = {
      type: 'move',
      unitId: shooter.id,
      destination: { x: shooter.position.x + 3, z: shooter.position.z + 2 },
    };
    if (engine.dispatch('north', move).ok) commands.push(move);
  }
  const solved = solveAimForTarget(
    engine.getFactionView('north'),
    shooter.id,
    { x: target.x + AIM_OFFSET_METERS, y: 0, z: target.z },
    45,
  );
  const fire: TurnCommand = {
    type: 'fire',
    unitId: shooter.id,
    aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
    ...(round === CHAFF_ROUND && { ordnanceType: 'howitzer_chaff_155mm' }),
  };
  if (engine.dispatch('north', fire).ok) commands.push(fire);
  return commands;
}

export interface ScriptedRound {
  readonly commands: readonly TurnCommand[];
}

/** Plays the scripted match to its end and returns the engine plus every round's commands. */
export function playRevealMatch(maxRounds = 120): { engine: MatchEngine; rounds: ScriptedRound[] } {
  const engine = createMatch(REVEAL_MATCH_CONFIG);
  const southAi = createAiCommander({
    side: 'south',
    seed: REVEAL_MATCH_CONFIG.seed,
    difficulty: 'standard',
  });
  const rounds: ScriptedRound[] = [];
  for (let round = 0; round < maxRounds && engine.isMatchOver() === null; round += 1) {
    rounds.push({ commands: playerRoundCommands(engine, round) });
    if (engine.isMatchOver() !== null) break;
    engine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(engine);
  }
  return { engine, rounds };
}

/**
 * Replays the same match on a fresh engine and stops with the last round's North commands
 * issued but its `end_turn` not: the match is still live, and one End Turn finishes it.
 */
export function replayUntilFinalEndTurn(
  rounds: readonly ScriptedRound[],
): { engine: MatchEngine; aiCommander: AiCommander } {
  const engine = createMatch(REVEAL_MATCH_CONFIG);
  const aiCommander = createAiCommander({
    side: 'south',
    seed: REVEAL_MATCH_CONFIG.seed,
    difficulty: 'standard',
  });
  rounds.forEach((round, index) => {
    for (const command of round.commands) engine.dispatch('north', command);
    if (index < rounds.length - 1) {
      engine.dispatch('north', { type: 'end_turn' });
      aiCommander.playTurn(engine);
    }
  });
  return { engine, aiCommander };
}

/**
 * Closest miss worked out straight from the history, independently of `src/app/reveal-model.ts`:
 * the smallest ground distance from any North impact that landed outside its weapon's splash
 * radius to where the enemy Unit stood when that shot landed.
 */
export function closestMissFromHistory(
  history: RevealedMatchHistory,
  enemyUnitId: string,
): number | null {
  let best: number | null = null;
  history.turns.forEach((turn, index) => {
    if (turn.side !== 'north') return;
    const before = index === 0 ? history.initialUnits : history.turns[index - 1]!.unitsAtEnd;
    const enemy = before.find((u) => u.unitId === enemyUnitId);
    if (!enemy || enemy.hp <= 0) return;
    for (const action of turn.actions) {
      if (action.type !== 'fire' || isChaff(action.ordnanceType)) continue;
      for (const projectile of action.projectiles) {
        if (projectile.outOfBounds) continue;
        const dx = projectile.impactPosition.x - enemy.position.x;
        const dz = projectile.impactPosition.z - enemy.position.z;
        const distance = Math.sqrt(dx * dx + dz * dz);
        if (distance <= UNIT_PROFILES[action.unitClass].splashRadiusMeters) continue;
        if (best === null || distance < best) best = distance;
      }
    }
  });
  return best;
}
