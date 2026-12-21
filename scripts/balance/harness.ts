/**
 * Headless balance harness (issue #57): plays scripted player profiles against the Fair AI
 * through the public `src/sim` seam and aggregates pacing metrics.
 *
 * The harness itself is an omniscient observer: it reads both `FactionView('north')` and
 * `FactionView('south')` to measure damage. The scripted player only ever sees `'north'`.
 */

import type {
  AiHoldFireReason,
  DifficultyPreset,
  FactionSide,
  MatchEngine,
} from '../../src/contracts/sim';
import { createAiCommander, createMatch, diagnoseAiHoldFire } from '../../src/sim';
import { playPlayerTurn, type PlayerProfile } from './player-bot';
import { createRng, hashSeed } from './rng';

export type MatchResult = 'win' | 'draw' | 'loss' | 'unfinished';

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

export function runMatch(spec: MatchSpec): MatchRecord {
  const engine = createMatch({ seed: spec.seed });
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

  while (engine.isMatchOver() === null) {
    const view = engine.getFactionView('north');
    rounds = view.turnNumber;
    if (rounds > spec.maxRounds) {
      rounds = spec.maxRounds;
      break;
    }

    if (view.activeSide === 'north') {
      const southBefore = sideHp(engine, 'south');
      const report = playPlayerTurn(engine, spec.profile, rng, 'north');
      const dealt = southBefore - sideHp(engine, 'south');
      playerTurns += 1;
      damageToAi += dealt;
      if (report.fired) {
        playerFireActions += 1;
        if (dealt > 0) playerContacts += 1;
      }
      if (report.scooted) playerScoots += 1;
      continue;
    }

    const northBefore = sideHp(engine, 'north');
    // The AI plans from exactly this view, so classify it before the turn mutates the match.
    const aiViewBefore = engine.getFactionView('south');
    const summary = aiCommander.playTurn(engine);
    const dealt = northBefore - sideHp(engine, 'north');
    aiTurns += 1;
    damageToPlayer += dealt;
    if (!summary.fired) {
      aiHeldFireTurns += 1;
      aiHeldFireByReason[diagnoseAiHoldFire(aiViewBefore, spec.difficulty)] += 1;
    } else {
      aiFireActions += 1;
      if (dealt > 0) aiContacts += 1;
    }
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
  };
}
