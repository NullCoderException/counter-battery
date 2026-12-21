import { describe, expect, it } from 'vitest';
import {
  TIMELINE_CONFIG,
  UNIT_PROFILES,
  type AiCommanderSnapshot,
  type MatchEndedEvent,
  type MatchSnapshot,
  type TurnBeatEvent,
  type TurnEndedEvent,
  type TurnHeldFireEvent,
} from '../../src/contracts/sim';
import {
  createAiCommander,
  createMatch,
  restoreAiCommander,
  restoreMatch,
} from '../../src/sim';

describe('Side-neutral MatchEngine contract & external AiCommander (ADR-0005, #87)', () => {
  it('rejects wrong-side dispatch with not_active_side and enforces explicit-side projection for both sides', () => {
    const engine = createMatch({ seed: 8701, flatTerrain: true });
    expect(engine.getFactionView('north').activeSide).toBe('north');
    expect(engine.getFactionView('south').activeSide).toBe('north');

    // South cannot act during North turn
    const southReject = engine.dispatch('south', { type: 'end_turn' });
    expect(southReject.ok).toBe(false);
    if (!southReject.ok) expect(southReject.code).toBe('not_active_side');

    // North fires and receives strictly North-projected view and timeline
    const northFire = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
    });
    expect(northFire.ok).toBe(true);
    if (!northFire.ok) return;
    expect(northFire.view.viewerSide).toBe('north');
    expect(northFire.timeline.viewerSide).toBe('north');
    expect(northFire.timeline.events.some((e) => e.type === 'origin_zone_plotted')).toBe(false);

    // North ends turn -> South becomes active; North is now rejected with not_active_side
    const northEnd = engine.dispatch('north', { type: 'end_turn' });
    expect(northEnd.ok).toBe(true);
    if (!northEnd.ok) return;
    expect(northEnd.view.viewerSide).toBe('north');
    expect(northEnd.view.activeSide).toBe('south');

    const northReject = engine.dispatch('north', { type: 'end_turn' });
    expect(northReject.ok).toBe(false);
    if (!northReject.ok) expect(northReject.code).toBe('not_active_side');

    // South fires and receives strictly South-projected view and timeline
    const southFire = engine.dispatch('south', {
      type: 'fire',
      unitId: 'south-howitzer',
      aim: { azimuthDeg: 0, elevationDeg: 45, powerPct: 50 },
    });
    expect(southFire.ok).toBe(true);
    if (!southFire.ok) return;
    expect(southFire.view.viewerSide).toBe('south');
    expect(southFire.timeline.viewerSide).toBe('south');
    expect(southFire.timeline.events.some((e) => e.type === 'origin_zone_plotted')).toBe(false);
  });

  it('supports startingSide: "south" with turnNumber incrementing when North ends its turn, and preserves startingSide across snapshots', () => {
    const engine = createMatch({ seed: 8702, startingSide: 'south', flatTerrain: true });
    expect(engine.getFactionView('south').activeSide).toBe('south');
    expect(engine.getFactionView('south').turnNumber).toBe(1);

    // North cannot act first when startingSide is 'south'
    const northTooEarly = engine.dispatch('north', { type: 'end_turn' });
    expect(northTooEarly.ok).toBe(false);
    if (!northTooEarly.ok) expect(northTooEarly.code).toBe('not_active_side');

    // South ends Turn 1 -> turnNumber stays 1, activeSide becomes 'north'
    const s1 = engine.dispatch('south', { type: 'end_turn' });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    expect(s1.view.activeSide).toBe('north');
    expect(s1.view.turnNumber).toBe(1);

    // Snapshot round-trip preserves startingSide === 'south'
    const restored = restoreMatch(
      JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot,
    );

    // North ends Turn 1 -> oppositeSide('south') ended, so turnNumber increments to 2!
    const n1 = restored.dispatch('north', { type: 'end_turn' });
    expect(n1.ok).toBe(true);
    if (!n1.ok) return;
    expect(n1.view.activeSide).toBe('south');
    expect(n1.view.turnNumber).toBe(2);
    const turnEnded = n1.timeline.events.find(
      (e): e is TurnEndedEvent => e.type === 'turn_ended',
    );
    expect(turnEnded?.nextTurnNumber).toBe(2);
    expect(turnEnded?.nextSide).toBe('south');
  });

  it('exposes pure getIncomingTimeline(viewerSide) across normal fire, held-fire, lethal shot, and mid-turn snapshot/restore', () => {
    // 1. Initially null for both sides
    const engine = createMatch({ seed: 8703, flatTerrain: true });
    expect(engine.getIncomingTimeline('north')).toBeNull();
    expect(engine.getIncomingTimeline('south')).toBeNull();

    // 2. North scoots + fires (non-lethal) -> mid-turn, turn has NOT concluded yet
    const moveRes = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: -20, z: -80 },
    });
    expect(moveRes.ok).toBe(true);
    const fireRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(fireRes.ok).toBe(true);
    expect(engine.getIncomingTimeline('north')).toBeNull();
    expect(engine.getIncomingTimeline('south')).toBeNull();

    // 3. Mid-turn snapshot/restore after fire and before end_turn MUST preserve pending fire recap (never misreport turn_held_fire!)
    const midTurnSnap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    const restoredMidTurn = restoreMatch(midTurnSnap);
    expect(restoredMidTurn.dispatch('north', { type: 'end_turn' }).ok).toBe(true);

    // Strictly non-null for 'south', null for 'north'
    expect(restoredMidTurn.getIncomingTimeline('north')).toBeNull();
    const southIncoming1 = restoredMidTurn.getIncomingTimeline('south');
    const southIncoming2 = restoredMidTurn.getIncomingTimeline('south');
    expect(southIncoming1).not.toBeNull();
    // Pure (non-destructive) repeated reads return identical timelines
    expect(southIncoming2).toEqual(southIncoming1);

    const events = southIncoming1!.events;
    expect(events.some((e) => e.type === 'unit_moved')).toBe(false);
    expect(events.some((e) => e.type === 'turn_held_fire')).toBe(false);
    const beat = events.find((e): e is TurnBeatEvent => e.type === 'turn_beat');
    expect(beat?.durationSec).toBeCloseTo(TIMELINE_CONFIG.preFireBeatSec, 5);
    expect(beat?.side).toBe('north');
    expect(
      events.some((e) => e.type === 'projectile_launched' && e.visibility === 'masked_incoming'),
    ).toBe(true);
    expect(events.some((e) => e.type === 'origin_zone_plotted')).toBe(true);
    expect(events.some((e) => e.type === 'turn_ended')).toBe(true);

    // Post-end_turn snapshot/restore preserves lastIncomingTimeline
    const postEndRestored = restoreMatch(
      JSON.parse(JSON.stringify(restoredMidTurn.exportSnapshot())) as MatchSnapshot,
    );
    expect(postEndRestored.getIncomingTimeline('south')).toEqual(southIncoming1);
    expect(postEndRestored.getIncomingTimeline('north')).toBeNull();

    // 4. South scoots only and ends turn without firing -> North receives turn_held_fire (never unit_moved)
    expect(
      postEndRestored.dispatch('south', {
        type: 'move',
        unitId: 'south-howitzer',
        destination: { x: 20, z: 80 },
      }).ok,
    ).toBe(true);
    expect(postEndRestored.dispatch('south', { type: 'end_turn' }).ok).toBe(true);

    expect(postEndRestored.getIncomingTimeline('south')).toBeNull();
    const northHeld = postEndRestored.getIncomingTimeline('north');
    expect(northHeld).not.toBeNull();
    expect(northHeld!.events.some((e) => e.type === 'unit_moved')).toBe(false);
    const heldEvt = northHeld!.events.find(
      (e): e is TurnHeldFireEvent => e.type === 'turn_held_fire',
    );
    expect(heldEvt).toBeDefined();
    expect(heldEvt!.side).toBe('south');
    expect(heldEvt!.durationSec).toBeCloseTo(TIMELINE_CONFIG.heldFireBeatSec, 5);
    expect(northHeld!.events.some((e) => e.type === 'turn_ended')).toBe(true);

    // 5. Match-ending lethal shot immediately populates opposing incoming timeline with match_ended (no end_turn required)
    const lethalBase = createMatch({ seed: 8704, flatTerrain: true }).exportSnapshot();
    const lethalEngine = restoreMatch({
      ...lethalBase,
      state: {
        ...lethalBase.state,
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
            unitClass: 'howitzer',
            x: 0,
            z: -50,
            hp: 100,
            remainingBudgetMeters: UNIT_PROFILES.howitzer.movementBudgetMeters,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'north-mlrs',
            side: 'north',
            unitClass: 'mlrs',
            x: 50,
            z: -50,
            hp: 0,
            remainingBudgetMeters: 0,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 1,
          },
          {
            id: 'south-howitzer',
            side: 'south',
            unitClass: 'howitzer',
            x: 0,
            z: 50,
            hp: 30,
            remainingBudgetMeters: UNIT_PROFILES.howitzer.movementBudgetMeters,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'south-mlrs',
            side: 'south',
            unitClass: 'mlrs',
            x: -50,
            z: 50,
            hp: 0,
            remainingBudgetMeters: 0,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 1,
          },
        ],
      },
    });
    const speed = Math.sqrt(100 * 20);
    const powerPct =
      ((speed - UNIT_PROFILES.howitzer.minMuzzleSpeedMetersPerSec) /
        (UNIT_PROFILES.howitzer.maxMuzzleSpeedMetersPerSec -
          UNIT_PROFILES.howitzer.minMuzzleSpeedMetersPerSec)) *
      100;
    const lethalRes = lethalEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct },
    });
    expect(lethalRes.ok).toBe(true);
    expect(lethalEngine.isMatchOver()?.winner).toBe('north');
    expect(lethalEngine.getIncomingTimeline('north')).toBeNull();
    const southLethalIncoming = lethalEngine.getIncomingTimeline('south');
    expect(southLethalIncoming).not.toBeNull();
    const matchEnded = southLethalIncoming!.events.find(
      (e): e is MatchEndedEvent => e.type === 'match_ended',
    );
    expect(matchEnded?.outcome.winner).toBe('north');
    expect(southLethalIncoming!.events.some((e) => e.type === 'turn_ended')).toBe(false);
    expect(
      southLethalIncoming!.events.some(
        (e) => e.type === 'projectile_impacted' && e.friendlyDamage.some((d) => d.unitId === 'south-howitzer'),
      ),
    ).toBe(true);
  });

  it('runs a full two-AiCommander match (north vs south) cleanly to completion through the public src/sim seam', () => {
    const seed = 8710;
    const engine = createMatch({ seed, archetype: 'central_ridge_passes' });
    const northAi = createAiCommander({ side: 'north', difficulty: 'veteran', seed });
    const southAi = createAiCommander({ side: 'south', difficulty: 'standard', seed });

    // Side-salted PRNGs start from distinct states despite sharing the match seed
    expect(northAi.exportSnapshot().prngState).not.toEqual(southAi.exportSnapshot().prngState);

    let turnsPlayed = 0;
    const maxHalfTurns = 120;
    while (engine.isMatchOver() === null && turnsPlayed < maxHalfTurns) {
      const activeSide = engine.getFactionView('north').activeSide;
      const actor = activeSide === 'north' ? northAi : southAi;
      const other = activeSide === 'north' ? southAi : northAi;
      const viewer = activeSide === 'north' ? 'south' : 'north';

      // Calling the inactive AI is always a no-op
      expect(other.playTurn(engine)).toEqual({ acted: false, fired: false, scooted: false });

      const summary = actor.playTurn(engine);
      expect(summary.acted).toBe(true);
      expect(engine.getIncomingTimeline(viewer)).not.toBeNull();
      expect(engine.getIncomingTimeline(activeSide)).toBeNull();
      turnsPlayed += 1;
    }

    const outcome = engine.isMatchOver();
    expect(outcome).not.toBeNull();
    expect(['north', 'south', null]).toContain(outcome!.winner);
    expect(outcome!.stats.bySide.north.shotsFired).toBeGreaterThan(0);
    expect(outcome!.stats.bySide.south.shotsFired).toBeGreaterThan(0);

    const history = engine.getRevealedHistory();
    expect(history).not.toBeNull();
    expect(history!.outcome).toEqual(outcome);
    expect(history!.turns.length).toBe(turnsPlayed);
  });

  it('runs a swapped startingSide: "south" two-AiCommander match cleanly to completion and supports mid-match snapshot/restore', () => {
    const seed = 8720;
    const runMatch = (withRestoreAtHalfTurn: number | null) => {
      let engine = createMatch({ seed, startingSide: 'south', archetype: 'twin_ridges_valley' });
      let northAi = createAiCommander({ side: 'north', difficulty: 'standard', seed });
      let southAi = createAiCommander({ side: 'south', difficulty: 'veteran', seed });

      let halfTurn = 0;
      while (engine.isMatchOver() === null && halfTurn < 120) {
        if (withRestoreAtHalfTurn !== null && halfTurn === withRestoreAtHalfTurn) {
          engine = restoreMatch(JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot);
          northAi = restoreAiCommander(
            JSON.parse(JSON.stringify(northAi.exportSnapshot())) as AiCommanderSnapshot,
          );
          southAi = restoreAiCommander(
            JSON.parse(JSON.stringify(southAi.exportSnapshot())) as AiCommanderSnapshot,
          );
        }

        const activeSide = engine.getFactionView('south').activeSide;
        if (halfTurn === 0) {
          expect(activeSide).toBe('south');
        }
        const actor = activeSide === 'north' ? northAi : southAi;
        const summary = actor.playTurn(engine);
        expect(summary.acted).toBe(true);
        halfTurn += 1;
      }

      return {
        outcome: engine.isMatchOver(),
        history: engine.getRevealedHistory(),
        turns: halfTurn,
      };
    };

    const baseline = runMatch(null);
    const restored = runMatch(5);

    expect(baseline.outcome).not.toBeNull();
    expect(baseline.history!.turns[0]!.side).toBe('south');
    expect(baseline.history!.turns[0]!.turnNumber).toBe(1);
    expect(baseline.history!.turns[1]!.side).toBe('north');
    expect(baseline.history!.turns[1]!.turnNumber).toBe(1);
    if (baseline.history!.turns.length >= 3) {
      expect(baseline.history!.turns[2]!.side).toBe('south');
      expect(baseline.history!.turns[2]!.turnNumber).toBe(2);
    }
    expect(restored).toEqual(baseline);
  });
});
