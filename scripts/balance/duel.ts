/**
 * AI-vs-AI duels (issue #121): a Fair AI on each side, with independent difficulties, through the
 * public `src/sim` seam (ADR-0005).
 *
 * Two things other than skill can decide a duel: which side opens the match, and which end of the
 * Battlefield a side holds. With `swapSides` each seed is played once per arrangement of both, so
 * neither can tilt a result: a mirror matchup takes 2 matches per seed (each side opens once), an
 * asymmetric one takes 4 (each difficulty also commands each side).
 */

import type { DifficultyPreset, FactionSide } from '../../src/contracts/sim';
import {
  countNoFireTurns,
  createAiActor,
  summarizeShape,
  tallySide,
  type ShapeSummary,
  type SideTally,
} from './harness';
import { measureShape, playLoggedMatch, type MatchLog, type MatchShape } from './match-log';
import { percentileOf, ratio } from './stats';

export interface Matchup {
  readonly a: DifficultyPreset;
  readonly b: DifficultyPreset;
}

export const matchupName = ({ a, b }: Matchup) => `${a} vs ${b}`;
export const isMirror = ({ a, b }: Matchup) => a === b;

/** How one match of a matchup is arranged. */
export interface DuelLeg {
  /** Side commanded by difficulty `a`; `b` commands the other. */
  readonly aSide: FactionSide;
  readonly startingSide: FactionSide;
}

export function duelLegs(matchup: Matchup, swapSides: boolean): DuelLeg[] {
  if (!swapSides) return [{ aSide: 'north', startingSide: 'north' }];
  const aSides: readonly FactionSide[] = isMirror(matchup) ? ['north'] : ['north', 'south'];
  return aSides.flatMap((aSide) => [
    { aSide, startingSide: 'north' as const },
    { aSide, startingSide: 'south' as const },
  ]);
}

export interface DuelRecord {
  readonly matchup: Matchup;
  readonly leg: DuelLeg;
  readonly log: MatchLog;
  readonly shape: MatchShape;
  readonly a: SideTally;
  readonly b: SideTally;
}

const opposite = (side: FactionSide): FactionSide => (side === 'north' ? 'south' : 'north');

export function runDuel(
  matchup: Matchup,
  leg: DuelLeg,
  seed: number,
  maxRounds: number,
): DuelRecord {
  const difficultyOf = (side: FactionSide) => (side === leg.aSide ? matchup.a : matchup.b);
  const log = playLoggedMatch({
    seed,
    startingSide: leg.startingSide,
    maxRounds,
    actors: {
      north: createAiActor('north', difficultyOf('north'), seed),
      south: createAiActor('south', difficultyOf('south'), seed),
    },
  });
  return {
    matchup,
    leg,
    log,
    shape: measureShape(log),
    a: tallySide(log, leg.aSide),
    b: tallySide(log, opposite(leg.aSide)),
  };
}

export interface DuelSummary {
  readonly matchup: Matchup;
  readonly swapSides: boolean;
  readonly matches: number;
  readonly aWinRate: number;
  readonly bWinRate: number;
  readonly drawRate: number;
  readonly unfinishedRate: number;
  readonly northWinRate: number;
  readonly southWinRate: number;
  /** Share of matches won by the side that opened them. */
  readonly openerWinRate: number;
  /** `null` means the percentile falls among unfinished matches. */
  readonly medianRounds: number | null;
  readonly p90Rounds: number | null;
  readonly medianQuietRun: number | null;
  readonly p90QuietRun: number | null;
  readonly noFireTurnRate: number;
  readonly aContactRate: number;
  readonly bContactRate: number;
  readonly aDamagePerTurn: number;
  readonly bDamagePerTurn: number;
  readonly shape: ShapeSummary;
}

export function summarizeDuels(
  matchup: Matchup,
  swapSides: boolean,
  records: readonly DuelRecord[],
): DuelSummary {
  const n = records.length;
  const share = (f: (r: DuelRecord) => boolean) => ratio(records.filter(f).length, n);
  const sum = (f: (r: DuelRecord) => number) => records.reduce((acc, r) => acc + f(r), 0);
  const rounds = records.map((r) => (r.log.winner === 'unfinished' ? null : r.log.rounds));
  const quiet = records.map((r) => r.shape.longestQuietRun);
  const turnsOf = (side: (r: DuelRecord) => FactionSide) =>
    records.flatMap((r) => r.log.turns.filter((t) => t.side === side(r)));
  const aSide = (r: DuelRecord) => r.leg.aSide;
  const bSide = (r: DuelRecord) => opposite(r.leg.aSide);
  return {
    matchup,
    swapSides,
    matches: n,
    aWinRate: share((r) => r.log.winner === aSide(r)),
    bWinRate: share((r) => r.log.winner === bSide(r)),
    drawRate: share((r) => r.log.winner === null),
    unfinishedRate: share((r) => r.log.winner === 'unfinished'),
    northWinRate: share((r) => r.log.winner === 'north'),
    southWinRate: share((r) => r.log.winner === 'south'),
    openerWinRate: share((r) => r.log.winner === r.leg.startingSide),
    medianRounds: percentileOf(rounds, 0.5),
    p90Rounds: percentileOf(rounds, 0.9),
    medianQuietRun: percentileOf(quiet, 0.5),
    p90QuietRun: percentileOf(quiet, 0.9),
    noFireTurnRate: ratio(
      sum((r) => countNoFireTurns(r.log)),
      sum((r) => r.log.turns.length),
    ),
    aContactRate: ratio(sum((r) => r.a.contacts), sum((r) => r.a.fireActions)),
    bContactRate: ratio(sum((r) => r.b.contacts), sum((r) => r.b.fireActions)),
    aDamagePerTurn: ratio(sum((r) => r.a.damageDealt), sum((r) => r.a.turns)),
    bDamagePerTurn: ratio(sum((r) => r.b.damageDealt), sum((r) => r.b.turns)),
    shape: summarizeShape(
      matchupName(matchup),
      records.map((r) => r.shape),
      isMirror(matchup)
        ? [{ who: 'both', turns: records.flatMap((r) => r.log.turns) }]
        : [
            { who: matchup.a, turns: turnsOf(aSide) },
            { who: matchup.b, turns: turnsOf(bSide) },
          ],
    ),
  };
}
