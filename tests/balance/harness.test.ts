import { describe, expect, it } from 'vitest';
import { COUNTER_BATTERY_CONFIG, UNIT_PROFILES } from '../../src/contracts/sim';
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
