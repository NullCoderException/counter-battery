import { describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
} from '../../src/contracts/sim';
import {
  runMatch,
  summarize,
  type MatchRecord,
} from '../../scripts/balance/harness';
import { findBot, makeBotProfile, makeProfile } from '../../scripts/balance/bots';
import { formatTable } from '../../scripts/balance/main';
import { createMatch } from '../../src/sim';
import { longestQuietRun } from '../../scripts/balance/match-log';
import {
  applyRulesetOverrides,
  findRuleset,
  NAMED_RULESETS,
} from '../../scripts/balance/rulesets';

describe('balance harness ruleset overrides (issue #57)', () => {
  it('patches contract constants and restores the defaults afterwards', () => {
    const defaultHowitzerSplash = UNIT_PROFILES.howitzer.splashRadiusMeters;
    const defaultMlrsOriginZone = COUNTER_BATTERY_CONFIG.originZoneBaseRadiusMeters.mlrs;
    expect(defaultHowitzerSplash).not.toBe(99);
    expect(defaultMlrsOriginZone).not.toBe(3);
    const restore = applyRulesetOverrides({
      unitProfiles: { howitzer: { splashRadiusMeters: 99 } },
      counterBattery: { originZoneBaseRadiusMeters: { mlrs: 3 } },
    });
    try {
      expect(UNIT_PROFILES.howitzer.splashRadiusMeters).toBe(99);
      expect(COUNTER_BATTERY_CONFIG.originZoneBaseRadiusMeters.mlrs).toBe(3);
    } finally {
      restore();
    }
    expect(UNIT_PROFILES.howitzer.splashRadiusMeters).toBe(defaultHowitzerSplash);
    expect(COUNTER_BATTERY_CONFIG.originZoneBaseRadiusMeters.mlrs).toBe(defaultMlrsOriginZone);
  });

  it('rejects overrides for constants that do not exist and leaves defaults intact', () => {
    expect(() =>
      applyRulesetOverrides({
        unitProfiles: { howitzer: { maxHp: 1, bogus: 2 } as never },
      }),
    ).toThrow(/bogus/);
    expect(UNIT_PROFILES.howitzer.maxHp).toBe(120);
  });

  it('patches Fair AI on/off knobs and the nullable probe memory, and restores them (issue #75)', () => {
    const before = JSON.parse(JSON.stringify(AI_DIFFICULTY_PRESETS));
    const restore = applyRulesetOverrides({
      aiDifficulty: {
        standard: { scootPrediction: true, maxRememberedEmptyProbes: null, mlrsFocus: true },
        veteran: { scootPrediction: false, maxRememberedEmptyProbes: 3 },
      },
    });
    try {
      expect(AI_DIFFICULTY_PRESETS.standard.scootPrediction).toBe(true);
      expect(AI_DIFFICULTY_PRESETS.standard.maxRememberedEmptyProbes).toBeNull();
      expect(AI_DIFFICULTY_PRESETS.veteran.scootPrediction).toBe(false);
      expect(AI_DIFFICULTY_PRESETS.veteran.maxRememberedEmptyProbes).toBe(3);
    } finally {
      restore();
    }
    expect(JSON.parse(JSON.stringify(AI_DIFFICULTY_PRESETS))).toEqual(before);
  });

  it('rejects AI overrides of the wrong kind and leaves defaults intact (issue #75)', () => {
    const before = JSON.parse(JSON.stringify(AI_DIFFICULTY_PRESETS));
    expect(() =>
      applyRulesetOverrides({
        aiDifficulty: { veteran: { aimGroundSpreadMeters: 1, scootPrediction: 1 as never } },
      }),
    ).toThrow(/scootPrediction/);
    expect(() =>
      applyRulesetOverrides({
        aiDifficulty: { veteran: { aimGroundSpreadMeters: null as never } },
      }),
    ).toThrow(/aimGroundSpreadMeters/);
    expect(JSON.parse(JSON.stringify(AI_DIFFICULTY_PRESETS))).toEqual(before);
  });

  it('applies the AI presets of the #75 difficulty tuning and the ones before it, and restores the shipped ones', () => {
    const shipped = structuredClone(AI_DIFFICULTY_PRESETS);
    const restoreA = applyRulesetOverrides(findRuleset('difficulty-a').overrides);
    try {
      expect(AI_DIFFICULTY_PRESETS.recruit.windCompensationFactor).toBe(0.4);
      expect(AI_DIFFICULTY_PRESETS.recruit.aimGroundSpreadMeters).toBe(26);
      // #111 kept Veteran's half of it and re-derived Recruit's.
      expect(AI_DIFFICULTY_PRESETS.veteran).toEqual(shipped.veteran);
    } finally {
      restoreA();
    }

    const restore = applyRulesetOverrides(findRuleset('pre-difficulty-2026-12').overrides);
    try {
      expect(AI_DIFFICULTY_PRESETS.recruit.windCompensationFactor).toBe(0.6);
      expect(AI_DIFFICULTY_PRESETS.recruit.aimGroundSpreadMeters).toBe(14);
      expect(AI_DIFFICULTY_PRESETS.veteran.scootPrediction).toBe(false);
      expect(AI_DIFFICULTY_PRESETS.veteran.mlrsFocus).toBe(false);
    } finally {
      restore();
    }
    expect(AI_DIFFICULTY_PRESETS).toEqual(shipped);
  });

  it('takes Chaff out of the game with chaff-off, and puts it back (issue #107)', () => {
    const stock = () =>
      createMatch({ seed: 1 }).getFactionView('north').friendlyUnits[0]!.remainingChaffRounds;
    const shipped = stock();
    expect(shipped).toBeGreaterThan(0);
    const restore = applyRulesetOverrides(findRuleset('chaff-off').overrides);
    try {
      expect(stock()).toBe(0);
    } finally {
      restore();
    }
    expect(stock()).toBe(shipped);
  });

  it('ships a baseline ruleset with no overrides', () => {
    expect(NAMED_RULESETS.find((r) => r.name === 'baseline')?.overrides).toEqual({});
  });

  it('reproduces the pre-tuning-2026-12 constants and keeps candidate-a equal to the shipped defaults', () => {
    const restore = applyRulesetOverrides(findRuleset('pre-tuning-2026-12').overrides);
    try {
      expect(UNIT_PROFILES.howitzer.movementBudgetMeters).toBe(30);
      expect(UNIT_PROFILES.howitzer.scootClearanceDistanceMeters).toBe(15);
      expect(UNIT_PROFILES.howitzer.splashRadiusMeters).toBe(14);
      expect(UNIT_PROFILES.mlrs.movementBudgetMeters).toBe(48);
      expect(UNIT_PROFILES.mlrs.splashMaxDamage).toBe(20);
    } finally {
      restore();
    }

    // candidate-a was applied as the default on 2026-12-19, so its overrides are a no-op.
    const candidateA = findRuleset('candidate-a').overrides.unitProfiles!;
    for (const unitClass of ['howitzer', 'mlrs'] as const) {
      for (const [key, value] of Object.entries(candidateA[unitClass]!)) {
        expect(UNIT_PROFILES[unitClass][key as keyof (typeof UNIT_PROFILES)[typeof unitClass]]).toBe(
          value,
        );
      }
    }
  });
});

describe('balance harness match runner (issue #57)', () => {
  it('plays a short capped match deterministically through the public sim seam', () => {
    const spec = {
      seed: 3,
      difficulty: 'veteran' as const,
      profile: makeProfile('always', true),
      maxRounds: 4,
    };
    const a = runMatch(spec);
    const b = runMatch(spec);
    expect(a).toEqual(b);
    expect(a.rounds).toBeLessThanOrEqual(4);
    expect(a.playerTurns).toBeGreaterThan(0);
    expect(a.aiTurns).toBeGreaterThan(0);

    // #74: every held-fire turn is attributed to exactly one reason.
    const byReason = a.aiHeldFireByReason;
    expect(Object.values(byReason).reduce((sum, n) => sum + n, 0)).toBe(a.aiHeldFireTurns);

    const summary = summarize('veteran', spec.profile.name, [a]);
    expect(summary.matches).toBe(1);
    expect(summary.winRate + summary.drawRate + summary.lossRate + summary.unfinishedRate).toBeCloseTo(1);
    expect(summary.aiHeldByChoiceRate + summary.aiHeldNoShotRate).toBeCloseTo(summary.aiHeldFireRate);
    expect(
      summary.aiHeldChoseChaffRate + summary.aiHeldChoseReloadRate + summary.aiHeldChoseScootRate,
    ).toBeCloseTo(summary.aiHeldByChoiceRate);
    expect(
      summary.aiHeldNoIntelRate + summary.aiHeldOutOfReachRate + summary.aiHeldGuardrailRate,
    ).toBeCloseTo(summary.aiHeldNoShotRate);
  });
});

describe('quiet-run and no-fire metrics (issue #119)', () => {
  const Q = false;
  const HIT = true;

  it('measures the longest run of rounds without HP loss, including a run still open at the end', () => {
    expect(longestQuietRun([])).toBe(0);
    expect(longestQuietRun([HIT, HIT])).toBe(0);
    expect(longestQuietRun([Q, Q, HIT, Q])).toBe(2);
    expect(longestQuietRun([Q, HIT, Q, Q, Q])).toBe(3);
    expect(longestQuietRun([Q, Q, Q])).toBe(3);
  });

  it('counts Fire Actions and no-fire turns consistently with the existing per-side counts', () => {
    for (const seed of [1, 2, 3]) {
      const m = runMatch({
        seed,
        difficulty: 'standard',
        profile: makeProfile('always', true),
        maxRounds: 12,
      });
      const player = m.playerFireActionsByClass;
      const ai = m.aiFireActionsByClass;
      expect(player.howitzer + player.mlrs).toBe(m.playerFireActions);
      expect(ai.howitzer + ai.mlrs).toBe(m.aiFireActions);
      expect(player.mlrs).toBeGreaterThan(0);
      expect(m.noFireTurns).toBe(m.playerTurns - m.playerFireActions + m.aiHeldFireTurns);
    }
  });

  it('counts a match capped before any HP loss as one quiet run of the capped length', () => {
    // Neither a hit nor Splash hurts anything: every round is quiet, so the run ends only at the cap.
    const harmless = { splashRadiusMeters: 0.001, directHitDamage: 0 };
    const restore = applyRulesetOverrides({ unitProfiles: { howitzer: harmless, mlrs: harmless } });
    try {
      const m = runMatch({
        seed: 5,
        difficulty: 'standard',
        profile: makeProfile('always', true),
        maxRounds: 6,
      });
      expect(m.result).toBe('unfinished');
      expect(m.damageToAi + m.damageToPlayer).toBe(0);
      expect(m.shape.longestQuietRun).toBe(6);
    } finally {
      restore();
    }
  });

  it('aggregates a cell and appends the new columns after the existing ones', () => {
    const base = runMatch({
      seed: 1,
      difficulty: 'recruit',
      profile: makeProfile('never', false),
      maxRounds: 2,
    });
    const record = (over: Partial<MatchRecord>): MatchRecord => ({ ...base, ...over });
    const records = Array.from({ length: 10 }, (_, i) =>
      record({
        shape: { ...base.shape, longestQuietRun: 10 - i },
        playerTurns: 5,
        aiTurns: 5,
        noFireTurns: i < 5 ? 1 : 2,
        playerFireActionsByClass: { howitzer: 3, mlrs: i % 2 },
        aiFireActionsByClass: { howitzer: 0, mlrs: 4 },
      }),
    );
    const cell = summarize('recruit', 'never-scoot', records);
    expect(cell.medianLongestQuietRun).toBe(5);
    expect(cell.p90LongestQuietRun).toBe(9);
    expect(cell.noFireTurnRate).toBeCloseTo(0.15);
    expect(cell.playerFireActionsPerMatch).toEqual({ howitzer: 3, mlrs: 0.5 });
    expect(cell.aiFireActionsPerMatch).toEqual({ howitzer: 0, mlrs: 4 });

    const [header, sep, row] = formatTable([cell], 150).split('\n');
    expect(header).toContain(
      'guardrail | Median quiet run | p90 quiet run | No-fire turns | Player fires/match: howitzer / mlrs | AI fires/match: howitzer / mlrs |',
    );
    expect(row!.endsWith('| 5 | 9 | 15% | 3.0 / 0.5 | 0.0 / 4.0 |')).toBe(true);
    const columns = (line: string) => line.split('|').length;
    expect(columns(sep!)).toBe(columns(header!));
    expect(columns(row!)).toBe(columns(header!));
  });
});

describe('Veteran scoot prediction against a scooting player (issue #75)', () => {
  it('lands more Fire Actions on the scooting profile than the same AI without it', () => {
    const play = () => {
      const records = Array.from({ length: 30 }, (_, i) =>
        runMatch({
          seed: i + 1,
          difficulty: 'veteran',
          profile: makeBotProfile(findBot('shoot-and-scoot'), true),
          maxRounds: 40,
        }),
      );
      return summarize('veteran', 'shoot-and-scoot+wind', records);
    };

    const withPrediction = play();
    const restore = applyRulesetOverrides({
      aiDifficulty: { veteran: { scootPrediction: false, mlrsFocus: false } },
    });
    let withoutPrediction;
    try {
      withoutPrediction = play();
    } finally {
      restore();
    }

    expect(withPrediction.aiContactRate).toBeGreaterThan(withoutPrediction.aiContactRate);
    expect(withPrediction.aiDamagePerTurn).toBeGreaterThan(withoutPrediction.aiDamagePerTurn);
  }, 30_000);
});
