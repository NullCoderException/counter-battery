/**
 * Turn-by-turn match runner and match-shape metrics for the balance harness (issue #121).
 *
 * `playLoggedMatch` drives two `SideActor`s (a scripted bot or a Fair AI) through the public
 * `src/sim` seam and records what each turn did. Every metric is then derived from that log, so
 * a new one needs no change to the match loop.
 *
 * The log is an omniscient observer's: it reads both sides' `FactionView`s for HP. The actors
 * only ever see their own.
 */

import {
  UNIT_PROFILES,
  type AiHoldFireReason,
  type FactionSide,
  type MatchEngine,
  type UnitClass,
} from '../../src/contracts/sim';
import { createMatch } from '../../src/sim';

/** Every Unit class in the rules, in report order. */
export const UNIT_CLASSES = Object.keys(UNIT_PROFILES) as readonly UnitClass[];

export interface LoggedAction {
  readonly type: 'fire' | 'scoot';
  readonly unitClass: UnitClass;
}

export interface LoggedUnit {
  readonly unitClass: UnitClass;
  /** Never negative; 0 means destroyed. */
  readonly hp: number;
}

export type LoggedUnits = Readonly<Record<FactionSide, readonly LoggedUnit[]>>;

export interface TurnLog {
  readonly round: number;
  readonly side: FactionSide;
  /** Accepted Fire Actions and Scoots, in the order they were made. */
  readonly actions: readonly LoggedAction[];
  /** Why a Fair AI held fire, when the actor can tell. */
  readonly holdReason: AiHoldFireReason | null;
  /** HP each side lost during this turn, own Splash included. */
  readonly hpLost: Readonly<Record<FactionSide, number>>;
  /** Both Batteries as the turn ended. */
  readonly units: LoggedUnits;
}

export interface MatchLog {
  readonly seed: number;
  readonly startingSide: FactionSide;
  readonly initialUnits: LoggedUnits;
  readonly turns: readonly TurnLog[];
  /** Winning side, `null` for a Draw, `'unfinished'` when the round cap stopped the match. */
  readonly winner: FactionSide | null | 'unfinished';
  /** Round in which the match ended, or the round cap. */
  readonly rounds: number;
  /** Commands the engine refused, from either side. */
  readonly rejectedCommands: number;
}

/** Plays one side's whole turn, `end_turn` included, and may say why a Fair AI held fire. */
export interface SideActor {
  playTurn(engine: MatchEngine): AiHoldFireReason | null;
}

export interface LoggedMatchSpec {
  readonly seed: number;
  readonly startingSide?: FactionSide;
  readonly maxRounds: number;
  readonly actors: Readonly<Record<FactionSide, SideActor>>;
}

/** Passes everything through to `engine`, reporting accepted Fire Actions and Scoots, and refusals. */
function observeActions(
  engine: MatchEngine,
  onAction: (action: LoggedAction) => void,
  onRejected: () => void,
): MatchEngine {
  return {
    getFactionView: (side) => engine.getFactionView(side),
    getIncomingTimeline: (viewerSide) => engine.getIncomingTimeline(viewerSide),
    exportSnapshot: () => engine.exportSnapshot(),
    isMatchOver: () => engine.isMatchOver(),
    getRevealedHistory: () => engine.getRevealedHistory(),
    dispatch: (side, command) => {
      const result = engine.dispatch(side, command);
      if (!result.ok) {
        onRejected();
      } else if (command.type !== 'end_turn') {
        const unit = result.view.friendlyUnits.find((u) => u.id === command.unitId);
        if (!unit) throw new Error(`Accepted '${command.type}' by unknown Unit '${command.unitId}'.`);
        onAction({ type: command.type === 'fire' ? 'fire' : 'scoot', unitClass: unit.unitClass });
      }
      return result;
    },
  };
}

function readUnits(engine: MatchEngine): LoggedUnits {
  const of = (side: FactionSide): LoggedUnit[] =>
    engine
      .getFactionView(side)
      .friendlyUnits.map((u) => ({ unitClass: u.unitClass, hp: Math.max(0, u.hp) }));
  return { north: of('north'), south: of('south') };
}

const totalHp = (units: readonly LoggedUnit[]) => units.reduce((sum, u) => sum + u.hp, 0);

export function playLoggedMatch(spec: LoggedMatchSpec): MatchLog {
  const startingSide = spec.startingSide ?? 'north';
  let actions: LoggedAction[] = [];
  let rejectedCommands = 0;
  const engine = observeActions(
    createMatch({ seed: spec.seed, startingSide }),
    (action) => actions.push(action),
    () => {
      rejectedCommands += 1;
    },
  );
  const initialUnits = readUnits(engine);
  const turns: TurnLog[] = [];
  let units = initialUnits;
  let rounds = 0;

  while (engine.isMatchOver() === null) {
    const { turnNumber, activeSide: side } = engine.getFactionView('north');
    if (turnNumber > spec.maxRounds) break;
    rounds = turnNumber;
    actions = [];
    const holdReason = spec.actors[side].playTurn(engine);
    if (engine.isMatchOver() === null && engine.getFactionView('north').activeSide === side) {
      throw new Error(`The ${side} actor did not end its turn (seed ${spec.seed}, round ${rounds}).`);
    }
    const before = units;
    units = readUnits(engine);
    turns.push({
      round: rounds,
      side,
      actions,
      holdReason,
      hpLost: {
        north: totalHp(before.north) - totalHp(units.north),
        south: totalHp(before.south) - totalHp(units.south),
      },
      units,
    });
  }

  const outcome = engine.isMatchOver();
  return {
    seed: spec.seed,
    startingSide,
    initialUnits,
    turns,
    winner: outcome ? outcome.winner : 'unfinished',
    rounds,
    rejectedCommands,
  };
}

// ---------------------------------------------------------------------------
// Match shape
// ---------------------------------------------------------------------------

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

export interface MatchShape {
  /** Longest run of consecutive rounds in which neither side lost HP (issue #119). */
  readonly longestQuietRun: number;
  /** Round in which either side first lost HP; `null` when nobody did. */
  readonly firstBloodRound: number | null;
  /**
   * Rounds from the first Unit destroyed to the match end, 0 when both fall in the same round.
   * `null` for an unfinished match, whose true value is unknown.
   */
  readonly endgameDrag: number | null;
}

const lostHp = (turn: TurnLog) => turn.hpLost.north + turn.hpLost.south > 0;
const hasWreck = (turn: TurnLog) =>
  turn.units.north.some((u) => u.hp === 0) || turn.units.south.some((u) => u.hp === 0);

export function measureShape(log: MatchLog): MatchShape {
  const hpLostByRound: boolean[] = [];
  for (const turn of log.turns) {
    hpLostByRound[turn.round - 1] = (hpLostByRound[turn.round - 1] ?? false) || lostHp(turn);
  }
  const firstWreck = log.turns.find(hasWreck);
  return {
    longestQuietRun: longestQuietRun(hpLostByRound),
    firstBloodRound: log.turns.find(lostHp)?.round ?? null,
    endgameDrag:
      firstWreck && log.winner !== 'unfinished' ? log.rounds - firstWreck.round : null,
  };
}

// ---------------------------------------------------------------------------
// Action mix
// ---------------------------------------------------------------------------

export interface ActionMixEntry {
  readonly label: string;
  /** Whether a turn counts towards this entry. Entries may overlap. */
  readonly matches: (turn: TurnLog) => boolean;
}

export const firedBy = (turn: TurnLog, unitClass?: UnitClass): boolean =>
  turn.actions.some((a) => a.type === 'fire' && (!unitClass || a.unitClass === unitClass));

/**
 * What the action-mix columns report, each as a share of a side's turns. This is the extension
 * point for new actions: log the action in `observeActions`, then add an entry here. For example
 * #111 adds its Pip combinations (`Fire + Fire`, `Fire + Scoot`) and #112 adds Overclock.
 */
export const ACTION_MIX: readonly ActionMixEntry[] = [
  ...UNIT_CLASSES.map((c) => ({ label: `fire ${c}`, matches: (t: TurnLog) => firedBy(t, c) })),
  { label: 'hold fire', matches: (t) => !firedBy(t) },
  { label: 'scoot', matches: (t) => t.actions.some((a) => a.type === 'scoot') },
];

/** Share of `turns` matching each `ACTION_MIX` entry, in the same order. */
export function measureActionMix(turns: readonly TurnLog[]): number[] {
  return ACTION_MIX.map((entry) =>
    turns.length > 0 ? turns.filter(entry.matches).length / turns.length : 0,
  );
}
