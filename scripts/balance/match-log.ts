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
  fireActionPipCost,
  hasRadar,
  isChaff,
  isArmed,
  type AiHoldFireReason,
  type CommandPipCost,
  type FactionSide,
  type MatchEngine,
  type TerrainArchetype,
  type UnitClass,
} from '../../src/contracts/sim';
import { createMatch } from '../../src/sim';
import { percentile, ratio } from './stats';

/** Every Unit class in the rules, in report order. */
export const UNIT_CLASSES = Object.keys(UNIT_PROFILES) as readonly UnitClass[];

/** The classes that can fire, in report order. */
export type ArmedUnitClass = Exclude<UnitClass, 'radar'>;
export const ARMED_CLASSES = UNIT_CLASSES.filter(isArmed) as readonly ArmedUnitClass[];

export interface LoggedAction {
  /** `chaff` is a Fire Action too, but nothing is shot at: contact and no-fire rates leave it out. */
  readonly type: 'fire' | 'chaff' | 'scoot' | 'reload' | 'overclock';
  readonly unitClass: UnitClass;
  /** Command Pips the action spent: 0 only for a Scoot inside Movement Budget already bought. */
  readonly pipCost: CommandPipCost;
  /** A Fire Action that damaged at least one opposing Unit (an Impact Contact or a kill). */
  readonly hitOpponent: boolean;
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
  /** Accepted Fire Actions (Chaff included), Scoots, Manual Reloads and Overclocks, in the order they were made. */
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
  /** Picked by the seed. */
  readonly archetype: TerrainArchetype;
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

const LOGGED_ACTION_TYPES = {
  fire: 'fire',
  move: 'scoot',
  reload: 'reload',
  overclock_radar: 'overclock',
} as const;

/** Passes everything through to `engine`, reporting accepted actions and refusals. */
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
        const events = result.timeline.events;
        const moved = events.find((e) => e.type === 'unit_moved');
        onAction({
          type:
            command.type === 'fire' && command.ordnanceType && isChaff(command.ordnanceType)
              ? 'chaff'
              : LOGGED_ACTION_TYPES[command.type],
          unitClass: unit.unitClass,
          pipCost:
            moved?.type === 'unit_moved'
              ? moved.commandPipCost
              : command.type === 'fire'
                ? fireActionPipCost(unit.unitClass, command.ordnanceType)
                : 1,
          // Only the shooter's own timeline is read: what it shows is what the shooter may know.
          hitOpponent:
            command.type === 'fire' &&
            events.some(
              (e) =>
                e.type === 'impact_contact_plotted' ||
                (e.type === 'unit_destroyed' && e.wreck.side !== side),
            ),
        });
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
    archetype: engine.getFactionView(startingSide).archetype,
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

const overclocked = (turn: TurnLog): boolean => turn.actions.some((a) => a.type === 'overclock');

export interface ActionMixEntry {
  readonly label: string;
  /** Whether a turn counts towards this entry. Entries may overlap. */
  readonly matches: (turn: TurnLog) => boolean;
}

export const firedBy = (turn: TurnLog, unitClass?: UnitClass): boolean =>
  turn.actions.some((a) => a.type === 'fire' && (!unitClass || a.unitClass === unitClass));

/**
 * What the action-mix columns report, each as a share of a side's turns. This is the extension
 * point for new actions: log the action in `observeActions`, then add an entry here. How a turn's Command Pips were spent is in `PIP_SPENDS` below.
 */
export const ACTION_MIX: readonly ActionMixEntry[] = [
  ...ARMED_CLASSES.map((c) => ({ label: `fire ${c}`, matches: (t: TurnLog) => firedBy(t, c) })),
  { label: 'chaff', matches: (t) => t.actions.some((a) => a.type === 'chaff') },
  { label: 'hold fire', matches: (t) => !firedBy(t) },
  { label: 'scoot', matches: (t) => t.actions.some((a) => a.type === 'scoot') },
  { label: 'reload', matches: (t) => t.actions.some((a) => a.type === 'reload') },
  { label: 'overclock', matches: overclocked },
];

/** Share of `turns` matching each `ACTION_MIX` entry, in the same order. */
export function measureActionMix(turns: readonly TurnLog[]): number[] {
  return ACTION_MIX.map((entry) =>
    turns.length > 0 ? turns.filter(entry.matches).length / turns.length : 0,
  );
}

// ---------------------------------------------------------------------------
// Command Pip spends (issue #111)
// ---------------------------------------------------------------------------

const PIP_ACTION_NAMES = {
  fire: 'Fire',
  chaff: 'Chaff',
  scoot: 'Scoot',
  reload: 'Reload',
  overclock: 'Overclock',
} as const;

/** Every way to spend a 2-Pip turn, in spend order, then the turns that left a Pip or both. */
export const PIP_SPENDS = [
  'Fire + Scoot',
  'Scoot + Fire',
  'Fire + Fire',
  'Fire + Reload',
  'Reload + Fire',
  'Reload + Scoot',
  'Scoot + Reload',
  'Scoot + Scoot',
  'Overclock + Fire',
  'Fire + Overclock',
  'Overclock + Scoot',
  'Scoot + Overclock',
  'Overclock + Reload',
  'Reload + Overclock',
  'Chaff + Fire',
  'Fire + Chaff',
  'Chaff + Scoot',
  'Scoot + Chaff',
  'Chaff + Reload',
  'Reload + Chaff',
  'Chaff + Overclock',
  'Overclock + Chaff',
  'Fire',
  'Chaff',
  'Reload',
  'Scoot',
  'Overclock',
  'none',
  'other',
] as const;

export type PipSpend = (typeof PIP_SPENDS)[number];

/**
 * The turn's Pip-spending actions in the order they were made. A Scoot inside Movement Budget
 * already bought spends nothing and is left out. `other` only shows up under a ruleset with a
 * different number of Pips per turn.
 */
export function pipSpendOf(turn: TurnLog): PipSpend {
  const label = turn.actions
    .filter((a) => a.pipCost > 0)
    .map((a) => PIP_ACTION_NAMES[a.type])
    .join(' + ');
  if (label === '') return 'none';
  return (PIP_SPENDS as readonly string[]).includes(label) ? (label as PipSpend) : 'other';
}

export interface PipSpendMix {
  /** Share of `turns` per `PIP_SPENDS` entry, in the same order; they sum to 1. */
  readonly shares: readonly number[];
  /**
   * Action entropy: Shannon entropy of `shares` in bits. 0 means every turn was spent the same
   * way; the more evenly a side mixes its turns, the higher it gets (at most about 4.9).
   */
  readonly entropyBits: number;
}

export function measurePipSpends(turns: readonly TurnLog[]): PipSpendMix {
  const counts = PIP_SPENDS.map(() => 0);
  for (const turn of turns) counts[PIP_SPENDS.indexOf(pipSpendOf(turn))]! += 1;
  const shares = counts.map((c) => (turns.length > 0 ? c / turns.length : 0));
  const entropyBits = shares.reduce((sum, p) => (p > 0 ? sum - p * Math.log2(p) : sum), 0);
  return { shares, entropyBits };
}

// ---------------------------------------------------------------------------
// Radar Truck (issue #112)
// ---------------------------------------------------------------------------

export interface RadarSummary {
  /** Share of the side's turns with an Overclock. */
  readonly overclockRate: number;
  /** Share of matches in which the side lost its last Radar Truck and fell back to acoustics. */
  readonly lostRate: number;
  /** Median round of that loss, over the matches that had one; `null` when none did. */
  readonly medianLostRound: number | null;
  /** Turns that directly followed an opposing Overclock, and the share of them without a shot. */
  readonly turnsAfterOverclock: number;
  readonly heldAfterOverclockRate: number;
  /** The same share over the side's other turns. */
  readonly heldOtherwiseRate: number;
}

const radarAlive = (units: readonly LoggedUnit[]) =>
  units.some((u) => hasRadar(u.unitClass) && u.hp > 0);

/** Radar figures of one seat per match; list a match twice, once per side, for a mirror. */
export function measureRadar(
  seats: readonly { readonly log: MatchLog; readonly side: FactionSide }[],
): RadarSummary {
  let turns = 0;
  let overclocks = 0;
  const lostRounds: number[] = [];
  const after = { turns: 0, held: 0 };
  const otherwise = { turns: 0, held: 0 };
  for (const { log, side } of seats) {
    if (radarAlive(log.initialUnits[side])) {
      const loss = log.turns.find((t) => !radarAlive(t.units[side]));
      if (loss) lostRounds.push(loss.round);
    }
    log.turns.forEach((turn, i) => {
      if (turn.side !== side) return;
      turns += 1;
      if (overclocked(turn)) overclocks += 1;
      const previous = log.turns[i - 1];
      const bucket = previous && overclocked(previous) ? after : otherwise;
      bucket.turns += 1;
      if (!firedBy(turn)) bucket.held += 1;
    });
  }
  return {
    overclockRate: ratio(overclocks, turns),
    lostRate: ratio(lostRounds.length, seats.length),
    medianLostRound: percentile(lostRounds.sort((a, b) => a - b), 0.5),
    turnsAfterOverclock: after.turns,
    heldAfterOverclockRate: ratio(after.held, after.turns),
    heldOtherwiseRate: ratio(otherwise.held, otherwise.turns),
  };
}
