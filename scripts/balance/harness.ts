/**
 * Headless balance harness (issue #57): plays scripted player profiles against the Fair AI
 * through the public `src/sim` seam and aggregates pacing metrics.
 *
 * The harness itself is an omniscient observer: it reads both `FactionView('north')` and
 * `FactionView('south')` to measure damage. The scripted player only ever sees `'north'`.
 */

import {
  UNIT_PROFILES,
  type AiHoldFireReason,
  type DifficultyPreset,
  type FactionSide,
  type MatchEngine,
  type UnitClass,
} from '../../src/contracts/sim';
import { createAiCommander, createMatch, diagnoseAiHoldFire } from '../../src/sim';
import { playPlayerTurn, type PlayerProfile } from './player-bot';
import { createRng, hashSeed } from './rng';

export type MatchResult = 'win' | 'draw' | 'loss' | 'unfinished';

export type FireActionsByClass = Readonly<Record<UnitClass, number>>;

/** Every Unit class in the rules, in report order. */
export const UNIT_CLASSES = Object.keys(UNIT_PROFILES) as readonly UnitClass[];

export interface MatchRecord {
  readonly seed: number;
  readonly result: MatchResult;
  /** Round in which the match ended (one round = one player turn + one AI turn). */
  readonly rounds: number;
  readonly playerTurns: number;
  readonly aiTurns: number;
  readonly playerFireActions: number;
  /** Player Fire Actions that damaged at least one AI Unit (i.e. produced an Impact Contact or kill). */
  readonly playerContacts: number;
  readonly playerScoots: number;
  readonly aiFireActions: number;
  /** AI Fire Actions that damaged at least one player Unit. */
  readonly aiContacts: number;
  readonly aiHeldFireTurns: number;
  /** Held-fire AI turns by reason; the values sum to `aiHeldFireTurns`. */
  readonly aiHeldFireByReason: Readonly<Record<AiHoldFireReason, number>>;
  /** AI HP lost during player turns. */
  readonly damageToAi: number;
  /** Player HP lost during AI turns. */
  readonly damageToPlayer: number;
  /** Longest run of consecutive rounds in which neither side lost HP (issue #119). */
  readonly longestQuietRun: number;
  /** Turns, both sides, that ended with no Fire Action. */
  readonly noFireTurns: number;
  readonly playerFireActionsByClass: FireActionsByClass;
  readonly aiFireActionsByClass: FireActionsByClass;
}

export interface MatchSpec {
  readonly seed: number;
  readonly difficulty: DifficultyPreset;
  readonly profile: PlayerProfile;
  readonly maxRounds: number;
}

function sideHp(engine: MatchEngine, side: FactionSide): number {
  let hp = 0;
  for (const u of engine.getFactionView(side).friendlyUnits) hp += Math.max(0, u.hp);
  return hp;
}

/**
 * Longest run of consecutive quiet rounds, given whether each round (in order) saw any HP loss
 * on either side. A run still open at the last round counts, whether or not the match finished.
 */
export function longestQuietRun(hpLostByRound: readonly boolean[]): number {
  let longest = 0;
  let current = 0;
  for (const hpLost of hpLostByRound) {
    current = hpLost ? 0 : current + 1;
    longest = Math.max(longest, current);
  }
  return longest;
}

function zeroByClass(): Record<UnitClass, number> {
  return Object.fromEntries(UNIT_CLASSES.map((c) => [c, 0])) as Record<UnitClass, number>;
}

/** Passes everything through to `engine`, counting each accepted Fire Action by side and class. */
function countFireActions(
  engine: MatchEngine,
  counts: Readonly<Record<FactionSide, Record<UnitClass, number>>>,
): MatchEngine {
  return {
    getFactionView: (side) => engine.getFactionView(side),
    getIncomingTimeline: (viewerSide) => engine.getIncomingTimeline(viewerSide),
    exportSnapshot: () => engine.exportSnapshot(),
    isMatchOver: () => engine.isMatchOver(),
    getRevealedHistory: () => engine.getRevealedHistory(),
    dispatch: (side, command) => {
      const result = engine.dispatch(side, command);
      if (result.ok && command.type === 'fire') {
        const shooter = result.view.friendlyUnits.find((u) => u.id === command.unitId);
        if (!shooter) throw new Error(`Fire Action by unknown Unit '${command.unitId}'.`);
        counts[side][shooter.unitClass] += 1;
      }
      return result;
    },
  };
}

export function runMatch(spec: MatchSpec): MatchRecord {
  const fireActionsByClass = { north: zeroByClass(), south: zeroByClass() };
  const engine = countFireActions(createMatch({ seed: spec.seed }), fireActionsByClass);
  const aiCommander = createAiCommander({
    side: 'south',
    difficulty: spec.difficulty,
    seed: spec.seed,
  });
  const rng = createRng(hashSeed(`${spec.seed}|${spec.difficulty}|${spec.profile.name}`));

  let playerTurns = 0;
  let aiTurns = 0;
  let playerFireActions = 0;
  let playerContacts = 0;
  let playerScoots = 0;
  let aiFireActions = 0;
  let aiContacts = 0;
  let aiHeldFireTurns = 0;
  const aiHeldFireByReason: Record<AiHoldFireReason, number> = {
    reloading: 0,
    no_intel: 0,
    out_of_reach: 0,
    guardrail: 0,
  };
  let damageToAi = 0;
  let damageToPlayer = 0;
  let rounds = 0;
  let noFireTurns = 0;
  /** Index 0 is round 1. HP loss on either side counts, including a side's own Splash. */
  const hpLostByRound: boolean[] = [];

  while (engine.isMatchOver() === null) {
    const view = engine.getFactionView('north');
    rounds = view.turnNumber;
    if (rounds > spec.maxRounds) {
      rounds = spec.maxRounds;
      break;
    }

    const northBefore = sideHp(engine, 'north');
    const southBefore = sideHp(engine, 'south');
    const noteHpLoss = () => {
      const lost = sideHp(engine, 'north') < northBefore || sideHp(engine, 'south') < southBefore;
      hpLostByRound[rounds - 1] = (hpLostByRound[rounds - 1] ?? false) || lost;
    };

    if (view.activeSide === 'north') {
      const report = playPlayerTurn(engine, spec.profile, rng, 'north');
      const dealt = southBefore - sideHp(engine, 'south');
      playerTurns += 1;
      damageToAi += dealt;
      if (report.fired) {
        playerFireActions += 1;
        if (dealt > 0) playerContacts += 1;
      } else {
        noFireTurns += 1;
      }
      if (report.scooted) playerScoots += 1;
      noteHpLoss();
      continue;
    }

    // The AI plans from exactly this view, so classify it before the turn mutates the match.
    const aiViewBefore = engine.getFactionView('south');
    const summary = aiCommander.playTurn(engine);
    const dealt = northBefore - sideHp(engine, 'north');
    aiTurns += 1;
    damageToPlayer += dealt;
    if (!summary.fired) {
      noFireTurns += 1;
      aiHeldFireTurns += 1;
      aiHeldFireByReason[diagnoseAiHoldFire(aiViewBefore, spec.difficulty)] += 1;
    } else {
      aiFireActions += 1;
      if (dealt > 0) aiContacts += 1;
    }
    noteHpLoss();
  }

  const outcome = engine.isMatchOver();
  let result: MatchResult = 'unfinished';
  if (outcome) {
    rounds = engine.getFactionView('north').turnNumber;
    result = outcome.winner === 'north' ? 'win' : outcome.winner === 'south' ? 'loss' : 'draw';
  }

  return {
    seed: spec.seed,
    result,
    rounds,
    playerTurns,
    aiTurns,
    playerFireActions,
    playerContacts,
    playerScoots,
    aiFireActions,
    aiContacts,
    aiHeldFireTurns,
    aiHeldFireByReason,
    damageToAi,
    damageToPlayer,
    longestQuietRun: longestQuietRun(hpLostByRound),
    noFireTurns,
    playerFireActionsByClass: fireActionsByClass.north,
    aiFireActionsByClass: fireActionsByClass.south,
  };
}

export interface CellSummary {
  readonly difficulty: DifficultyPreset;
  readonly profile: string;
  readonly matches: number;
  readonly winRate: number;
  readonly drawRate: number;
  readonly lossRate: number;
  readonly unfinishedRate: number;
  /** Rounds percentile over all matches; `null` means the percentile falls among unfinished matches. */
  readonly medianRounds: number | null;
  readonly p90Rounds: number | null;
  readonly playerContactRate: number;
  readonly aiContactRate: number;
  readonly playerDamagePerTurn: number;
  readonly aiDamagePerTurn: number;
  readonly aiHeldFireRate: number;
  /** Share of AI turns held because no Unit had a Fire Action (deliberate Scoot-only turns). */
  readonly aiHeldScootOnlyRate: number;
  /** Share of AI turns where a Unit could fire but the AI found no shot; sum of the three below. */
  readonly aiHeldNoShotRate: number;
  readonly aiHeldNoIntelRate: number;
  readonly aiHeldOutOfReachRate: number;
  readonly aiHeldGuardrailRate: number;
  /**
   * Longest quiet run per match, percentiles over all matches. Unfinished matches count with the
   * run seen up to the round cap, so a cell with many of them understates the true value.
   */
  readonly medianLongestQuietRun: number | null;
  readonly p90LongestQuietRun: number | null;
  /** Share of all turns, both sides, that ended with no Fire Action. */
  readonly noFireTurnRate: number;
  /** Mean Fire Actions per match by Unit class. */
  readonly playerFireActionsPerMatch: FireActionsByClass;
  readonly aiFireActionsPerMatch: FireActionsByClass;
}

/** Nearest-rank percentile; unfinished matches sort last as +Infinity. */
function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  const v = sorted[idx]!;
  return Number.isFinite(v) ? v : null;
}

function ratio(a: number, b: number): number {
  return b > 0 ? a / b : 0;
}

export function summarize(
  difficulty: DifficultyPreset,
  profile: string,
  records: readonly MatchRecord[],
): CellSummary {
  const n = records.length;
  const count = (r: MatchResult) => records.filter((m) => m.result === r).length;
  const lengths = records
    .map((m) => (m.result === 'unfinished' ? Number.POSITIVE_INFINITY : m.rounds))
    .sort((a, b) => a - b);
  const sum = (f: (m: MatchRecord) => number) => records.reduce((acc, m) => acc + f(m), 0);
  const aiTurns = sum((m) => m.aiTurns);
  const quietRuns = records.map((m) => m.longestQuietRun).sort((a, b) => a - b);
  const perMatchByClass = (f: (m: MatchRecord) => FireActionsByClass) => {
    const out = zeroByClass();
    for (const c of UNIT_CLASSES) out[c] = ratio(sum((m) => f(m)[c]), n);
    return out;
  };
  const held = (reason: AiHoldFireReason) => sum((m) => m.aiHeldFireByReason[reason]);
  return {
    difficulty,
    profile,
    matches: n,
    winRate: ratio(count('win'), n),
    drawRate: ratio(count('draw'), n),
    lossRate: ratio(count('loss'), n),
    unfinishedRate: ratio(count('unfinished'), n),
    medianRounds: percentile(lengths, 0.5),
    p90Rounds: percentile(lengths, 0.9),
    playerContactRate: ratio(sum((m) => m.playerContacts), sum((m) => m.playerFireActions)),
    aiContactRate: ratio(sum((m) => m.aiContacts), sum((m) => m.aiFireActions)),
    playerDamagePerTurn: ratio(sum((m) => m.damageToAi), sum((m) => m.playerTurns)),
    aiDamagePerTurn: ratio(sum((m) => m.damageToPlayer), sum((m) => m.aiTurns)),
    aiHeldFireRate: ratio(sum((m) => m.aiHeldFireTurns), aiTurns),
    aiHeldScootOnlyRate: ratio(held('reloading'), aiTurns),
    aiHeldNoShotRate: ratio(held('no_intel') + held('out_of_reach') + held('guardrail'), aiTurns),
    aiHeldNoIntelRate: ratio(held('no_intel'), aiTurns),
    aiHeldOutOfReachRate: ratio(held('out_of_reach'), aiTurns),
    aiHeldGuardrailRate: ratio(held('guardrail'), aiTurns),
    medianLongestQuietRun: percentile(quietRuns, 0.5),
    p90LongestQuietRun: percentile(quietRuns, 0.9),
    noFireTurnRate: ratio(sum((m) => m.noFireTurns), sum((m) => m.playerTurns + m.aiTurns)),
    playerFireActionsPerMatch: perMatchByClass((m) => m.playerFireActionsByClass),
    aiFireActionsPerMatch: perMatchByClass((m) => m.aiFireActionsByClass),
  };
}
