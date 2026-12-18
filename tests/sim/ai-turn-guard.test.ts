import { describe, expect, it } from 'vitest';
import { createMatch } from '../../src/sim';

describe('MatchEngine.stepAiTurn turn guard (sim seam)', () => {
  it('is a no-op during the player turn: no events, no state or PRNG change', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const before = engine.exportSnapshot();
    const playerViewBefore = engine.getFactionView('player');
    const aiViewBefore = engine.getFactionView('ai');
    expect(playerViewBefore.activeSide).toBe('player');

    const res = engine.stepAiTurn();

    expect(res.timeline.events).toEqual([]);
    expect(res.timeline.durationSec).toBe(0);
    expect(res.view).toEqual(playerViewBefore);
    expect(engine.exportSnapshot()).toEqual(before);
    expect(engine.getFactionView('ai')).toEqual(aiViewBefore);
    expect(engine.getFactionView('player').turnNumber).toBe(playerViewBefore.turnNumber);
  });

  it('stays a no-op after the player has acted mid-turn, then resolves normally after end_turn', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const unit = engine.getFactionView('player').friendlyUnits[0]!;
    const fired = engine.dispatch({
      type: 'fire',
      unitId: unit.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(fired.ok).toBe(true);

    const midTurn = engine.exportSnapshot();
    const blocked = engine.stepAiTurn();
    expect(blocked.timeline.events).toEqual([]);
    expect(engine.exportSnapshot()).toEqual(midTurn);
    expect(engine.getFactionView('player').activeSide).toBe('player');

    // Player can still end the turn, and the AI then acts on its own turn.
    const endRes = engine.dispatch({ type: 'end_turn' });
    expect(endRes.ok).toBe(true);
    const aiRes = engine.stepAiTurn();
    expect(aiRes.timeline.events.some((e) => e.type === 'turn_ended')).toBe(true);
    expect(aiRes.view.activeSide).toBe('player');
    expect(aiRes.view.turnNumber).toBe(2);
  });
});
