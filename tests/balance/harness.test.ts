import { describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
} from '../../src/contracts/sim';
import { runMatch, summarize } from '../../scripts/balance/harness';
import { makeProfile } from '../../scripts/balance/player-bot';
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
    expect(UNIT_PROFILES.howitzer.maxHp).toBe(100);
  });

  it('patches Fair AI on/off knobs and the nullable probe memory, and restores them (issue #75)', () => {
    const before = JSON.parse(JSON.stringify(AI_DIFFICULTY_PRESETS));
    const restore = applyRulesetOverrides({
      aiDifficulty: {
        standard: { scootPrediction: true, maxRememberedEmptyProbes: null, howitzerFocus: true },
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

  it('keeps difficulty-a equal to the shipped AI presets and reproduces the presets before it (issue #75)', () => {
    const difficultyA = findRuleset('difficulty-a').overrides.aiDifficulty!;
    for (const preset of ['recruit', 'veteran'] as const) {
      for (const [key, value] of Object.entries(difficultyA[preset]!)) {
        expect(AI_DIFFICULTY_PRESETS[preset][key as keyof (typeof AI_DIFFICULTY_PRESETS)[typeof preset]]).toBe(
          value,
        );
      }
    }
    expect(difficultyA.standard).toBeUndefined();

    const restore = applyRulesetOverrides(findRuleset('pre-difficulty-2026-12').overrides);
    try {
      expect(AI_DIFFICULTY_PRESETS.recruit.windCompensationFactor).toBe(0.6);
      expect(AI_DIFFICULTY_PRESETS.recruit.aimGroundSpreadMeters).toBe(14);
      expect(AI_DIFFICULTY_PRESETS.recruit.mlrsPostFireScootProbability).toBe(0.5);
      expect(AI_DIFFICULTY_PRESETS.veteran.scootPrediction).toBe(false);
      expect(AI_DIFFICULTY_PRESETS.veteran.howitzerFocus).toBe(false);
    } finally {
      restore();
    }
    expect(AI_DIFFICULTY_PRESETS.veteran.scootPrediction).toBe(true);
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
    expect(
      byReason.reloading + byReason.no_intel + byReason.out_of_reach + byReason.guardrail,
    ).toBe(a.aiHeldFireTurns);

    const summary = summarize('veteran', spec.profile.name, [a]);
    expect(summary.matches).toBe(1);
    expect(summary.winRate + summary.drawRate + summary.lossRate + summary.unfinishedRate).toBeCloseTo(1);
    expect(summary.aiHeldScootOnlyRate + summary.aiHeldNoShotRate).toBeCloseTo(summary.aiHeldFireRate);
    expect(
      summary.aiHeldNoIntelRate + summary.aiHeldOutOfReachRate + summary.aiHeldGuardrailRate,
    ).toBeCloseTo(summary.aiHeldNoShotRate);
  });
});

describe('Veteran scoot prediction against a scooting player (issue #75)', () => {
  it('lands more Fire Actions on an always-scooting player than the same AI without it', () => {
    const play = () => {
      const records = Array.from({ length: 8 }, (_, i) =>
        runMatch({
          seed: i + 1,
          difficulty: 'veteran',
          profile: makeProfile('always', true),
          maxRounds: 40,
        }),
      );
      return summarize('veteran', 'always-scoot+wind', records);
    };

    const withPrediction = play();
    const restore = applyRulesetOverrides({
      aiDifficulty: { veteran: { scootPrediction: false, howitzerFocus: false } },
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
