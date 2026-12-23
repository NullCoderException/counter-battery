/**
 * Worst-seed audit (issue #121): averages hide miserable matches, so `--audit` lists the outliers
 * of each cell with a digest short enough to read, and the seed to open in the browser.
 */

import type { FactionSide } from '../../src/contracts/sim';
import type { LoggedUnit, MatchLog, MatchShape, TurnLog } from './match-log';

export interface AuditEntry {
  /** Tells apart matches of one cell on the same seed, e.g. `south opens`; empty when none share one. */
  readonly arrangement: string;
  /** E.g. `player loss` or `veteran won`. */
  readonly result: string;
  readonly log: MatchLog;
  readonly shape: MatchShape;
}

interface AuditMetric {
  readonly label: string;
  readonly value: (e: AuditEntry) => number | null;
}

export const AUDIT_METRICS: readonly AuditMetric[] = [
  { label: 'Longest quiet run', value: (e) => e.shape.longestQuietRun },
  { label: 'Longest match', value: (e) => e.log.rounds },
  { label: 'Longest endgame drag', value: (e) => e.shape.endgameDrag },
];

export const AUDIT_TOP = 3;

/** The `AUDIT_TOP` highest entries, ties kept in play order. Entries without a value are left out. */
export function worstBy(
  entries: readonly AuditEntry[],
  metric: AuditMetric,
): { readonly entry: AuditEntry; readonly value: number }[] {
  return entries
    .flatMap((entry) => {
      const value = metric.value(entry);
      return value === null ? [] : [{ entry, value }];
    })
    .sort((x, y) => y.value - x.value)
    .slice(0, AUDIT_TOP);
}

const matchName = ({ log, arrangement }: AuditEntry) =>
  `seed ${log.seed}${arrangement ? ` (${arrangement})` : ''}`;

const SIDES: readonly FactionSide[] = ['north', 'south'];
const letter = (side: FactionSide) => (side === 'north' ? 'N' : 'S');

/** `H100 M70`: Unit class initial and HP, `--` for a wreck. */
const units = (list: readonly LoggedUnit[]) =>
  list.map((u) => `${u.unitClass[0]!.toUpperCase()}${u.hp > 0 ? u.hp : '--'}`).join(' ');

const actions = (turn: TurnLog) =>
  turn.actions.length > 0
    ? turn.actions
        .map((a) => (a.type === 'scoot' ? (a.pipCost > 0 ? 'scoot' : 'scoot (free)') : `${a.type} ${a.unitClass}`))
        .join(' + ')
    : 'hold';

/** One line per round that cost HP; consecutive quiet rounds are folded into one line. */
export function digest(log: MatchLog): string[] {
  const rows: { label: string; text: string }[] = [
    {
      label: 'start',
      text: `N ${units(log.initialUnits.north)} | S ${units(log.initialUnits.south)}`,
    },
  ];
  let quiet: TurnLog[] = [];
  const flushQuiet = () => {
    if (quiet.length === 0) return;
    const first = quiet[0]!.round;
    const last = quiet.at(-1)!.round;
    const fired = SIDES.map((side) => {
      const own = quiet.filter((t) => t.side === side);
      const shots = own.filter((t) => t.actions.some((a) => a.type === 'fire')).length;
      return `${letter(side)} fired on ${shots} of ${own.length} turns`;
    });
    rows.push({ label: first === last ? `r${first}` : `r${first}-r${last}`, text: `quiet: ${fired.join(', ')}` });
    quiet = [];
  };

  for (let round = 1; round <= log.rounds; round += 1) {
    const turns = log.turns.filter((t) => t.round === round);
    if (turns.every((t) => t.hpLost.north + t.hpLost.south === 0)) {
      quiet.push(...turns);
      continue;
    }
    flushQuiet();
    const { north, south } = turns.at(-1)!.units;
    const did = turns.map((t) => `${letter(t.side)}: ${actions(t)}`).join('; ');
    rows.push({ label: `r${round}`, text: `N ${units(north)} | S ${units(south)}  (${did})` });
  }
  flushQuiet();
  return rows.map((r) => `${r.label.padEnd(9)} ${r.text}`);
}

/** Markdown audit of one cell: the ranking per metric, then a digest of each match named in it. */
export function formatAudit(cell: string, entries: readonly AuditEntry[]): string {
  const lines = [`#### Worst seeds: ${cell}`, ''];
  const listed = new Set<AuditEntry>();
  for (const metric of AUDIT_METRICS) {
    const worst = worstBy(entries, metric);
    const ranking = worst.map(({ entry, value }) => {
      listed.add(entry);
      return `${matchName(entry)}: ${value}`;
    });
    lines.push(`- ${metric.label} (rounds): ${ranking.join('; ') || 'none'}`);
  }
  lines.push('', '```');
  for (const entry of listed) {
    const { log, shape, result } = entry;
    lines.push(
      `${matchName(entry)}: ${result}, ${log.rounds} rounds, quiet run ${shape.longestQuietRun}, first blood r${shape.firstBloodRound ?? '-'}, endgame drag ${shape.endgameDrag ?? '-'}`,
      ...digest(log).map((l) => `  ${l}`),
      '',
    );
  }
  lines[lines.length - 1] = '```';
  return lines.join('\n');
}
