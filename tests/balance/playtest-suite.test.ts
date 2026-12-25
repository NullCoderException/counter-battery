import { describe, expect, it } from 'vitest';
import type { FactionSide } from '../../src/contracts/sim';
import { digest, formatAudit, worstBy, AUDIT_METRICS, type AuditEntry } from '../../scripts/balance/audit';
import {
  BOTS,
  createBotActor,
  findBot,
  makeBotProfile,
  makeProfile,
  type PlaytestBot,
} from '../../scripts/balance/bots';
import { duelLegs, runDuel, summarizeDuels, type DuelRecord } from '../../scripts/balance/duel';
import { runMatch, summarize } from '../../scripts/balance/harness';
import {
  DEFAULT_OPTIONS,
  formatDuelTable,
  formatShapeTable,
  parseArgs,
  runBalance,
} from '../../scripts/balance/main';
import {
  ACTION_MIX,
  measureActionMix,
  measurePipSpends,
  measureShape,
  pipSpendOf,
  playLoggedMatch,
  type LoggedAction,
  type MatchLog,
  type TurnLog,
} from '../../scripts/balance/match-log';
import { createRng } from '../../scripts/balance/rng';
import { findRuleset } from '../../scripts/balance/rulesets';
import { withRules } from '../support/rules';

type Hp = readonly [howitzer: number, mlrs: number];

/** A match written as `[side, north HP, south HP, actions]` per turn, north opening. */
function logOf(
  seed: number,
  winner: MatchLog['winner'],
  script: readonly (readonly [FactionSide, Hp, Hp, (readonly LoggedAction[])?])[],
): MatchLog {
  const units = ([howitzer, mlrs]: Hp) => [
    { unitClass: 'howitzer' as const, hp: howitzer },
    { unitClass: 'mlrs' as const, hp: mlrs },
  ];
  const total = ([h, m]: Hp) => h + m;
  let before: readonly [Hp, Hp] = [
    [100, 70],
    [100, 70],
  ];
  const turns = script.map(([side, north, south, actions = []], i): TurnLog => {
    const hpLost = {
      north: total(before[0]) - total(north),
      south: total(before[1]) - total(south),
    };
    before = [north, south];
    return {
      round: Math.floor(i / 2) + 1,
      side,
      actions,
      holdReason: null,
      hpLost,
      units: { north: units(north), south: units(south) },
    };
  });
  return {
    seed,
    archetype: 'rolling_highlands',
    startingSide: 'north',
    initialUnits: { north: units([100, 70]), south: units([100, 70]) },
    turns,
    winner,
    rounds: turns.at(-1)?.round ?? 0,
    rejectedCommands: 0,
  };
}

const FULL: Hp = [100, 70];
const FIRE_H: LoggedAction = { type: 'fire', unitClass: 'howitzer', pipCost: 1, hitOpponent: false };
const FIRE_M: LoggedAction = { type: 'fire', unitClass: 'mlrs', pipCost: 1, hitOpponent: false };
const SCOOT_H: LoggedAction = { type: 'scoot', unitClass: 'howitzer', pipCost: 1, hitOpponent: false };
const FREE_SCOOT_H: LoggedAction = { ...SCOOT_H, pipCost: 0 };

/** First blood in round 2, first wreck in round 3, quiet rounds 4 and 5, over in round 6. */
const SAMPLE = logOf(7, 'north', [
  ['north', FULL, FULL, [FIRE_H, SCOOT_H]],
  ['south', FULL, FULL, [FIRE_M]],
  ['north', FULL, [60, 70], [FIRE_M]],
  ['south', FULL, [60, 70]],
  ['north', FULL, [0, 70], [FIRE_H]],
  ['south', FULL, [0, 70], [FIRE_M]],
  ['north', FULL, [0, 70], [FIRE_H]],
  ['south', FULL, [0, 70]],
  ['north', FULL, [0, 70], [FIRE_H]],
  ['south', FULL, [0, 70]],
  ['north', FULL, [0, 0], [FIRE_H]],
]);

describe('match-shape metrics (issue #121)', () => {
  it('reads first blood, endgame drag and the quiet run off the turn log', () => {
    expect(measureShape(SAMPLE)).toEqual({
      firstBloodRound: 2,
      endgameDrag: 3,
      longestQuietRun: 2,
    });
  });

  it('leaves out what never happened and what an unfinished match cannot tell', () => {
    const quiet = logOf(1, 'unfinished', [
      ['north', FULL, FULL],
      ['south', FULL, FULL],
    ]);
    expect(measureShape(quiet)).toEqual({
      firstBloodRound: null,
      endgameDrag: null,
      longestQuietRun: 1,
    });
    // A Unit fell, but the round cap hides how long the endgame would have dragged.
    const capped = { ...SAMPLE, winner: 'unfinished' as const };
    expect(measureShape(capped).endgameDrag).toBeNull();
  });

  it('counts a match decided in the round of its first wreck as no drag', () => {
    const sudden = logOf(1, 'north', [['north', FULL, [0, 0], [FIRE_M]]]);
    expect(measureShape(sudden).endgameDrag).toBe(0);
  });

  it('breaks turns down by the ACTION_MIX entries', () => {
    const shares = measureActionMix(SAMPLE.turns);
    const byLabel = Object.fromEntries(ACTION_MIX.map((m, i) => [m.label, shares[i]]));
    expect(byLabel).toEqual({
      'fire howitzer': 5 / 11,
      'fire mlrs': 3 / 11,
      'hold fire': 3 / 11,
      scoot: 1 / 11,
      reload: 0,
      overclock: 0,
      chaff: 0,
    });
    expect(measureActionMix([])).toEqual(ACTION_MIX.map(() => 0));
  });

  it('names how each turn spent its Command Pips, and measures how mixed the turns are', () => {
    const turn = (...actions: LoggedAction[]) => ({ ...SAMPLE.turns[0]!, actions });
    const RELOAD_M: LoggedAction = { ...FIRE_M, type: 'reload' };
    expect(pipSpendOf(turn())).toBe('none');
    expect(pipSpendOf(turn(FIRE_H, FIRE_M))).toBe('Fire + Fire');
    expect(pipSpendOf(turn(RELOAD_M, FIRE_M))).toBe('Reload + Fire');
    // The free leg of a split Scoot spends nothing.
    expect(pipSpendOf(turn(SCOOT_H, FIRE_H, FREE_SCOOT_H))).toBe('Scoot + Fire');

    const same = measurePipSpends([turn(FIRE_H), turn(FIRE_H)]);
    expect(same.entropyBits).toBe(0);
    const mixed = measurePipSpends([turn(FIRE_H, FIRE_M), turn(FIRE_H, SCOOT_H)]);
    expect(mixed.entropyBits).toBe(1);
    expect([...mixed.shares]).toEqual([
      ['Fire + Fire', 0.5],
      ['Fire + Scoot', 0.5],
    ]);
  });

  it('reports the columns for a bot-vs-ai cell', () => {
    const profile = makeProfile('always', true);
    const records = [1, 2].map((seed) =>
      runMatch({ seed, difficulty: 'standard', profile, maxRounds: 3 }),
    );
    const { shape } = summarize('standard', profile.name, records);
    // Neither match is over after three rounds, so there is no endgame to measure.
    const [header, sep, row] = formatShapeTable([shape], 3).split('\n');
    expect(row).toContain('| unfin. | unfin. |');
    expect(row).toContain('player: ');
    expect(sep!.split('|')).toHaveLength(header!.split('|').length);
    expect(row!.split('|')).toHaveLength(header!.split('|').length);
  });
});

describe('worst-seed audit (issue #121)', () => {
  const entry = (log: MatchLog): AuditEntry => ({
    arrangement: '',
    result: 'player win',
    log,
    shape: measureShape(log),
  });

  it('ranks the three highest matches and skips those without a value', () => {
    const drag = AUDIT_METRICS.find((m) => m.label === 'Longest endgame drag')!;
    const withDrag = (seed: number, endgameDrag: number | null): AuditEntry => {
      const base = entry({ ...SAMPLE, seed });
      return { ...base, shape: { ...base.shape, endgameDrag } };
    };
    const entries = [withDrag(1, 4), withDrag(2, null), withDrag(3, 9), withDrag(4, 4), withDrag(5, 1)];
    expect(worstBy(entries, drag).map((w) => [w.entry.log.seed, w.value])).toEqual([
      [3, 9],
      [1, 4],
      [4, 4],
    ]);
  });

  it('writes one line per round that cost HP and folds the quiet ones', () => {
    expect(digest(SAMPLE)).toEqual([
      'start     N H100 M70 | S H100 M70',
      'r1        quiet: N fired on 1 of 1 turns, S fired on 1 of 1 turns',
      'r2        N H100 M70 | S H60 M70  (N: fire mlrs; S: hold)',
      'r3        N H100 M70 | S H-- M70  (N: fire howitzer; S: fire mlrs)',
      'r4-r5     quiet: N fired on 2 of 2 turns, S fired on 0 of 2 turns',
      'r6        N H100 M70 | S H-- M--  (N: fire howitzer)',
    ]);
  });

  it('digests each match once even when it tops several rankings', () => {
    const text = formatAudit('standard vs always-scoot', [entry(SAMPLE)]);
    expect(text).toContain('- Longest quiet run (rounds): seed 7: 2');
    expect(text).toContain('- Longest match (rounds): seed 7: 6');
    expect(text.match(/^seed 7: player win/gm)).toHaveLength(1);
  });
});

describe('AI-vs-AI duels (issue #121)', () => {
  it('plays each side with its own difficulty and the requested opener, deterministically', () => {
    const matchup = { a: 'veteran', b: 'recruit' } as const;
    const leg = { aSide: 'south', startingSide: 'south' } as const;
    const first = runDuel(matchup, leg, 3, 4);
    expect(runDuel(matchup, leg, 3, 4)).toEqual(first);
    expect(first.log.turns[0]!.side).toBe('south');
    expect(first.log.turns.map((t) => t.round).slice(0, 4)).toEqual([1, 1, 2, 2]);
    // Handing South to the other preset changes the match.
    expect(runDuel({ a: 'recruit', b: 'recruit' }, leg, 3, 4).log).not.toEqual(first.log);
  });

  it('swaps the opener for a mirror, and the seats as well for an asymmetric matchup', () => {
    const mirror = { a: 'standard', b: 'standard' } as const;
    const uneven = { a: 'veteran', b: 'standard' } as const;
    expect(duelLegs(mirror, false)).toEqual([{ aSide: 'north', startingSide: 'north' }]);
    expect(duelLegs(mirror, true)).toEqual([
      { aSide: 'north', startingSide: 'north' },
      { aSide: 'north', startingSide: 'south' },
    ]);
    const legs = duelLegs(uneven, true);
    expect(new Set(legs.map((l) => `${l.aSide}/${l.startingSide}`)).size).toBe(4);
  });

  it('credits wins to the difficulty, the side and the opener', () => {
    const matchup = { a: 'veteran', b: 'standard' } as const;
    const winners = ['north', 'north', 'south', null] as const;
    const base = runDuel(matchup, { aSide: 'north', startingSide: 'north' }, 1, 1);
    const records = duelLegs(matchup, true).map(
      (leg, i): DuelRecord => ({ ...base, leg, log: { ...base.log, winner: winners[i]! } }),
    );
    const cell = summarizeDuels(matchup, true, records);
    expect(cell.aWinRate).toBe(0.75);
    expect(cell.bWinRate).toBe(0);
    expect(cell.drawRate).toBe(0.25);
    expect(cell.northWinRate).toBe(0.5);
    expect(cell.southWinRate).toBe(0.25);
    // Openers by leg: north, south, north, south. Only the first leg was won by its opener.
    expect(cell.openerWinRate).toBe(0.25);

    const [header, sep, row] = formatDuelTable([cell], 150).split('\n');
    expect(row).toContain('| veteran vs standard | 4 | 75.0% | 0.0% | 25.0% | 0.0% | 50.0% | 25.0% | 25.0% |');
    expect(sep!.split('|')).toHaveLength(header!.split('|').length);
    expect(row!.split('|')).toHaveLength(header!.split('|').length);
  });

  it('prints the same report twice for the same arguments', () => {
    const run = () => {
      const lines: string[] = [];
      const args = '--mode ai-vs-ai --matchup standard:recruit --swap-sides --audit --matches 1 --max-rounds 5';
      const opts = parseArgs(args.split(' '));
      if (typeof opts === 'string') throw new Error('expected options');
      runBalance(opts, (line) => lines.push(line));
      return lines.join('\n');
    };
    const report = run();
    expect(run()).toBe(report);
    expect(report).toContain('AI-vs-AI run: 1 seeds per cell, sides swapped, seeds 1..1');
    expect(report).toContain('#### Worst seeds: standard vs recruit');
  });
});

describe('bot registry (issue #121)', () => {
  it('registers the three reference bots under unique names', () => {
    const names = BOTS.map((b) => b.name);
    expect(names.slice(0, 3)).toEqual(['never-scoot', 'always-scoot', 'half-scoot']);
    expect(new Set(names).size).toBe(names.length);
    expect(() => findBot('nope')).toThrow(/Unknown bot 'nope'/);
  });

  it('keeps the reference bots playing exactly as recorded', () => {
    // Recorded for the Fair AI that fires Chaff and the retuned Standard (#107), and played under the
    // rules of that time. A change here means the fixed reference moved: fine for an AI change, never
    // for a harness change.
    const seen = (['never', 'always', 'half'] as const).map((scoot) => {
      const m = withRules(findRuleset('before-gun-balance').overrides, () =>
        runMatch({
          seed: 11,
          difficulty: 'standard',
          profile: makeProfile(scoot, true),
          maxRounds: 10,
        }),
      );
      return [m.result, m.rounds, m.playerFireActions, m.playerScoots, m.damageToAi, m.damageToPlayer];
    });
    expect(seen).toEqual([
      ['loss', 8, 8, 0, 22, 170],
      ['unfinished', 10, 10, 10, 54, 0],
      ['unfinished', 10, 10, 7, 70, 26],
    ]);
  });

  it('plays each Command Pip bot the way its name says', () => {
    const spendsOf = (bot: string) => {
      const profile = makeBotProfile(findBot(bot), true);
      const turns = [1, 2, 3].flatMap(
        (seed) =>
          runMatch({ seed, difficulty: 'recruit', profile, maxRounds: 12 }).log.turns.filter(
            (t) => t.side === 'north',
          ),
      );
      return { turns, spends: new Set(turns.map(pipSpendOf)) };
    };
    const greedy = spendsOf('double-salvo-greedy');
    expect(greedy.spends).toContain('Fire + Fire');
    expect(greedy.turns.flatMap((t) => t.actions).some((a) => a.type === 'scoot')).toBe(false);
    expect(spendsOf('double-scoot-kiter').spends).toContain('Scoot + Scoot');
    expect(spendsOf('shoot-and-scoot').spends).toContain('Fire + Scoot');
    // #107: a cloud first, then the MLRS under it; the camper never drives.
    expect(spendsOf('chaff-opener').turns[0]!.actions[0]!.type).toBe('chaff');
    const camper = spendsOf('chaff-camper').turns.flatMap((t) => t.actions);
    expect(camper.filter((a) => a.type === 'chaff')).toHaveLength(6);
    expect(camper.some((a) => a.type === 'scoot')).toBe(false);
    const silent = spendsOf('howitzer-only').turns.filter((t) =>
      t.actions.some((a) => a.type === 'fire' && a.unitClass === 'mlrs'),
    );
    for (const t of silent) {
      expect(t.units.north.find((u) => u.unitClass === 'howitzer')!.hp).toBe(0);
    }
  });

  it('lets a new bot take several actions in a turn and remember earlier turns', () => {
    const shuttle: PlaytestBot = {
      name: 'shuttle',
      description: 'Scoots its Howitzer back and forth, twice a turn, and never fires.',
      start: () => {
        let step = 0;
        return {
          nextCommand(view, done) {
            if (done.length === 2) return { type: 'end_turn' };
            step += 1;
            const unit = view.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
            const dx = step % 2 === 1 ? 2 : -2;
            const { x, z } = unit.position;
            return { type: 'move', unitId: unit.id, destination: { x: x + dx, z } };
          },
        };
      },
    };
    const idle = createBotActor(makeBotProfile(holdBot, false), 'south', createRng(1));
    const log = playLoggedMatch({
      seed: 1,
      maxRounds: 2,
      actors: { north: createBotActor(makeBotProfile(shuttle, false), 'north', createRng(1)), south: idle },
    });
    const north = log.turns.filter((t) => t.side === 'north');
    expect(north.map((t) => t.actions)).toEqual([
      [SCOOT_H, FREE_SCOOT_H],
      [SCOOT_H, FREE_SCOOT_H],
    ]);
  });

  it('ends the turn on a rejected command and counts it', () => {
    const cheat: PlaytestBot = {
      name: 'cheat',
      description: 'Orders an enemy Unit.',
      start: () => ({
        nextCommand: () => ({ type: 'move', unitId: 'south-mlrs', destination: { x: 0, z: 0 } }),
      }),
    };
    const { log } = runMatch({
      seed: 1,
      difficulty: 'recruit',
      profile: makeBotProfile(cheat, false),
      maxRounds: 2,
    });
    expect(log.rejectedCommands).toBe(2);
    expect(log.turns.map((t) => t.side)).toEqual(['north', 'south', 'north', 'south']);
  });
});

const holdBot: PlaytestBot = {
  name: 'hold',
  description: 'Does nothing.',
  start: () => ({ nextCommand: () => ({ type: 'end_turn' }) }),
};

describe('npm run balance arguments (issue #121)', () => {
  const parse = (args: string) => parseArgs(args.split(' ').filter(Boolean));

  it('still runs the bot-vs-ai grid by default, and --scoot still picks its bots', () => {
    expect(parse('')).toEqual(DEFAULT_OPTIONS);
    expect(DEFAULT_OPTIONS.mode).toBe('bot-vs-ai');
    expect(DEFAULT_OPTIONS.bots).toEqual(['never-scoot', 'always-scoot', 'half-scoot']);
    expect(parse('--scoot always,half')).toEqual(parse('--bot always-scoot,half-scoot'));
  });

  it('reads duel matchups', () => {
    expect(parse('--mode ai-vs-ai --matchup veteran:standard,recruit:recruit --swap-sides')).toMatchObject({
      mode: 'ai-vs-ai',
      swapSides: true,
      matchups: [
        { a: 'veteran', b: 'standard' },
        { a: 'recruit', b: 'recruit' },
      ],
    });
    expect(() => parse('--mode ai-vs-ai --matchup veteran')).toThrow(/pairs/);
    expect(() => parse('--mode ai-vs-ai --matchup veteran:expert')).toThrow(/expert/);
  });

  it('rejects a flag that the chosen mode would ignore', () => {
    expect(() => parse('--swap-sides')).toThrow('--swap-sides only applies to --mode ai-vs-ai.');
    expect(() => parse('--mode ai-vs-ai --difficulty veteran')).toThrow(
      '--difficulty only applies to --mode bot-vs-ai.',
    );
  });
});
