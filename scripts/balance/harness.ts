/**
 * Headless balance harness (issue #57): plays scripted player profiles against the Fair AI
 * through the public `src/sim` seam and aggregates pacing metrics.
 *
 * The harness itself is an omniscient observer: it reads both `FactionView('north')` and
 * `FactionView('south')` to measure damage. The scripted player only ever sees `'north'`.
 */

import {
  AI_HOLD_FIRE_REASONS,
  type AiHoldFireReason,
  type DifficultyPreset,
  type FactionSide,
} from '../../src/contracts/sim';
import { createAiCommander, diagnoseAiHoldFire } from '../../src/sim';
import { createBotActor, type PlayerProfile } from './bots';
import {
  ARMED_CLASSES,
  firedBy,
  measureActionMix,
  measurePipSpends,
  measureRadar,
  measureShape,
  playLoggedMatch,
  type ArmedUnitClass,
  type MatchLog,
  type MatchShape,
  type PipSpendMix,
  type RadarSummary,
  type SideActor,
  type TurnLog,
} from './match-log';
import { createRng, hashSeed } from './rng';
import { percentile, percentileOf, ratio } from './stats';

export type MatchResult = 'win' | 'draw' | 'loss' | 'unfinished';

export type FireActionsByClass = Readonly<Record<ArmedUnitClass, number>>;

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
  readonly shape: MatchShape;
  /** Turns, both sides, that ended with no Fire Action. */
  readonly noFireTurns: number;
  readonly playerFireActionsByClass: FireActionsByClass;
  readonly aiFireActionsByClass: FireActionsByClass;
  /** Turn-by-turn record every number above is derived from. */
  readonly log: MatchLog;
}

export interface MatchSpec {
  readonly seed: number;
  readonly difficulty: DifficultyPreset;
  readonly profile: PlayerProfile;
  readonly maxRounds: number;
}

export function createAiActor(
  side: FactionSide,
  difficulty: DifficultyPreset,
  seed: number,
): SideActor {
  const commander = createAiCommander({ side, difficulty, seed });
  return {
    playTurn(engine) {
      // The AI plans from exactly this view, so take it before the turn mutates the match.
      const viewBefore = engine.getFactionView(side);
      const turn = commander.playTurn(engine);
      return turn.fired ? null : diagnoseAiHoldFire(viewBefore, difficulty, turn);
    },
  };
}

/** What one side did over a match, from the turns it played. */
export interface SideTally {
  readonly turns: number;
  readonly fireActions: number;
  /** Fire Actions that damaged at least one opposing Unit (an Impact Contact or a kill). */
  readonly contacts: number;
  readonly scoots: number;
  /** HP the opposing side lost during this side's turns. */
  readonly damageDealt: number;
  readonly fireActionsByClass: FireActionsByClass;
}

export function tallySide(log: MatchLog, side: FactionSide): SideTally {
  const enemy: FactionSide = side === 'north' ? 'south' : 'north';
  const turns = log.turns.filter((t) => t.side === side);
  const shots = turns.flatMap((t) => t.actions.filter((a) => a.type === 'fire'));
  return {
    turns: turns.length,
    fireActions: shots.length,
    contacts: shots.filter((a) => a.hitOpponent).length,
    scoots: turns.filter((t) => t.actions.some((a) => a.type === 'scoot')).length,
    damageDealt: turns.reduce((sum, t) => sum + t.hpLost[enemy], 0),
    fireActionsByClass: Object.fromEntries(
      ARMED_CLASSES.map((c) => [c, shots.filter((a) => a.unitClass === c).length]),
    ) as Record<ArmedUnitClass, number>,
  };
}

export const countNoFireTurns = (log: MatchLog) => log.turns.filter((t) => !firedBy(t)).length;

export function runMatch(spec: MatchSpec): MatchRecord {
  const rng = createRng(hashSeed(`${spec.seed}|${spec.difficulty}|${spec.profile.name}`));
  const log = playLoggedMatch({
    seed: spec.seed,
    maxRounds: spec.maxRounds,
    actors: {
      north: createBotActor(spec.profile, 'north', rng),
      south: createAiActor('south', spec.difficulty, spec.seed),
    },
  });
  const player = tallySide(log, 'north');
  const ai = tallySide(log, 'south');
  const held = (reason: AiHoldFireReason) =>
    log.turns.filter((t) => t.side === 'south' && t.holdReason === reason).length;

  return {
    seed: spec.seed,
    result:
      log.winner === 'unfinished'
        ? 'unfinished'
        : log.winner === null
          ? 'draw'
          : log.winner === 'north'
            ? 'win'
            : 'loss',
    rounds: log.rounds,
    playerTurns: player.turns,
    aiTurns: ai.turns,
    playerFireActions: player.fireActions,
    playerContacts: player.contacts,
    playerScoots: player.scoots,
    aiFireActions: ai.fireActions,
    aiContacts: ai.contacts,
    aiHeldFireTurns: log.turns.filter((t) => t.side === 'south' && !firedBy(t)).length,
    aiHeldFireByReason: Object.fromEntries(
      AI_HOLD_FIRE_REASONS.map((reason) => [reason, held(reason)]),
    ) as Record<AiHoldFireReason, number>,
    damageToAi: player.damageDealt,
    damageToPlayer: ai.damageDealt,
    shape: measureShape(log),
    noFireTurns: countNoFireTurns(log),
    playerFireActionsByClass: player.fireActionsByClass,
    aiFireActionsByClass: ai.fireActionsByClass,
    log,
  };
}

/** The match-shape columns of one report row (issue #121). */
export interface ShapeSummary {
  readonly label: string;
  readonly medianFirstBlood: number | null;
  readonly p90FirstBlood: number | null;
  /** `null` means the percentile falls among unfinished matches. */
  readonly medianEndgameDrag: number | null;
  readonly p90EndgameDrag: number | null;
  /** Share of each group's turns per `ACTION_MIX` entry. */
  readonly actionMix: readonly { readonly who: string; readonly shares: readonly number[] }[];
  /** How each group spent its Command Pips per turn (issue #111). */
  readonly pipSpends: readonly ({ readonly who: string } & PipSpendMix)[];
  /** Radar Truck use and survival per group (issue #112). */
  readonly radar: readonly ({ readonly who: string } & RadarSummary)[];
}

/** One group of a report row: the seats it held, one or two per match. */
export interface SeatGroup {
  readonly who: string;
  readonly seats: readonly { readonly log: MatchLog; readonly side: FactionSide }[];
}

export function summarizeShape(
  label: string,
  shapes: readonly MatchShape[],
  groups: readonly SeatGroup[],
): ShapeSummary {
  const turnsBy = groups.map(({ who, seats }) => ({
    who,
    turns: seats.flatMap(({ log, side }) => log.turns.filter((t: TurnLog) => t.side === side)),
  }));
  const firstBlood = shapes.map((s) => s.firstBloodRound);
  const drag = shapes.map((s) => s.endgameDrag);
  return {
    label,
    medianFirstBlood: percentileOf(firstBlood, 0.5),
    p90FirstBlood: percentileOf(firstBlood, 0.9),
    medianEndgameDrag: percentileOf(drag, 0.5),
    p90EndgameDrag: percentileOf(drag, 0.9),
    actionMix: turnsBy.map(({ who, turns }) => ({ who, shares: measureActionMix(turns) })),
    pipSpends: turnsBy.map(({ who, turns }) => ({ who, ...measurePipSpends(turns) })),
    radar: groups.map(({ who, seats }) => ({ who, ...measureRadar(seats) })),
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
  /** Share of AI turns held by choice, with a safe shot open: Chaff, a Manual Reload, an Overclock or Scoots instead. */
  readonly aiHeldByChoiceRate: number;
  readonly aiHeldChoseChaffRate: number;
  readonly aiHeldChoseReloadRate: number;
  readonly aiHeldChoseOverclockRate: number;
  readonly aiHeldChoseScootRate: number;
  /** Share of AI turns where the AI found no shot; sum of the three below. */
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
  readonly shape: ShapeSummary;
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
  const quietRuns = records.map((m) => m.shape.longestQuietRun).sort((a, b) => a - b);
  const perMatchByClass = (f: (m: MatchRecord) => FireActionsByClass) => {
    return Object.fromEntries(
      ARMED_CLASSES.map((c) => [c, ratio(sum((m) => f(m)[c]), n)]),
    ) as Record<ArmedUnitClass, number>;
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
    aiHeldByChoiceRate: ratio(
      held('chose_chaff') + held('chose_reload') + held('chose_overclock') + held('chose_scoot'),
      aiTurns,
    ),
    aiHeldChoseChaffRate: ratio(held('chose_chaff'), aiTurns),
    aiHeldChoseReloadRate: ratio(held('chose_reload'), aiTurns),
    aiHeldChoseOverclockRate: ratio(held('chose_overclock'), aiTurns),
    aiHeldChoseScootRate: ratio(held('chose_scoot'), aiTurns),
    aiHeldNoShotRate: ratio(held('no_intel') + held('out_of_reach') + held('guardrail'), aiTurns),
    aiHeldNoIntelRate: ratio(held('no_intel'), aiTurns),
    aiHeldOutOfReachRate: ratio(held('out_of_reach'), aiTurns),
    aiHeldGuardrailRate: ratio(held('guardrail'), aiTurns),
    medianLongestQuietRun: percentile(quietRuns, 0.5),
    p90LongestQuietRun: percentile(quietRuns, 0.9),
    noFireTurnRate: ratio(sum((m) => m.noFireTurns), sum((m) => m.playerTurns + m.aiTurns)),
    playerFireActionsPerMatch: perMatchByClass((m) => m.playerFireActionsByClass),
    aiFireActionsPerMatch: perMatchByClass((m) => m.aiFireActionsByClass),
    shape: summarizeShape(
      `${difficulty} vs ${profile}`,
      records.map((m) => m.shape),
      [
        { who: 'player', seats: records.map(({ log }) => ({ log, side: 'north' })) },
        { who: 'AI', seats: records.map(({ log }) => ({ log, side: 'south' })) },
      ],
    ),
  };
}
