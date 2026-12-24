import { describe, expect, it } from 'vitest';
import { createAiCommander, createMatch } from '../../src/sim';

describe('AiCommander turn guard & side-neutral dispatch guard (sim seam)', () => {
  it('AiCommander.playTurn is a no-op during the opposing turn: no state or PRNG change', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const ai = createAiCommander({ side: 'south', seed: 32 });
    const before = engine.exportSnapshot();
    const aiBefore = ai.exportSnapshot();
    const northViewBefore = engine.getFactionView('north');
    const southViewBefore = engine.getFactionView('south');
    expect(northViewBefore.activeSide).toBe('north');

    const summary = ai.playTurn(engine);

    expect(summary).toEqual({ acted: false, fired: false, scooted: false, reloaded: false, overclocked: false, firedChaff: false });
    expect(engine.exportSnapshot()).toEqual(before);
    expect(ai.exportSnapshot()).toEqual(aiBefore);
    expect(engine.getFactionView('south')).toEqual(southViewBefore);
    expect(engine.getFactionView('north').turnNumber).toBe(northViewBefore.turnNumber);
  });

  it('stays a no-op after north has acted mid-turn, then resolves normally after end_turn', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const ai = createAiCommander({ side: 'south', seed: 32 });
    const unit = engine.getFactionView('north').friendlyUnits[0]!;
    const fired = engine.dispatch('north', {
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(fired.ok).toBe(true);

    const midTurn = engine.exportSnapshot();
    const blocked = ai.playTurn(engine);
    expect(blocked).toEqual({ acted: false, fired: false, scooted: false, reloaded: false, overclocked: false, firedChaff: false });
    expect(engine.exportSnapshot()).toEqual(midTurn);
    expect(engine.getFactionView('north').activeSide).toBe('north');

    // Direct dispatch for south during north turn is rejected with not_active_side
    const wrongSide = engine.dispatch('south', { type: 'end_turn' });
    expect(wrongSide.ok).toBe(false);
    if (!wrongSide.ok) expect(wrongSide.code).toBe('not_active_side');

    // North ends turn, and south AI then acts on its own turn.
    const endRes = engine.dispatch('north', { type: 'end_turn' });
    expect(endRes.ok).toBe(true);
    const aiSummary = ai.playTurn(engine);
    expect(aiSummary.acted).toBe(true);
    const incoming = engine.getIncomingTimeline('north');
    expect(incoming).not.toBeNull();
    expect(incoming!.events.some((e) => e.type === 'turn_ended')).toBe(true);
    expect(engine.getFactionView('north').activeSide).toBe('north');
    expect(engine.getFactionView('north').turnNumber).toBe(2);
  });
});
