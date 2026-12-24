// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import { isChaff, type FactionView, type ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import {
  closestMissFromHistory,
  playRevealMatch,
  replayUntilFinalEndTurn,
} from '../reveal/scripted-match';

class StubRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  mount(_container: HTMLElement, _initialView: FactionView, _callbacks: RendererCallbacks): void {}
  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }
  playTimeline(_timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    return Promise.resolve();
  }
  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
  get last(): { view: FactionView; interaction: InteractionState } {
    return this.syncCalls[this.syncCalls.length - 1]!;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe('Post-match Reveal in Inspect Battlefield (#79)', () => {
  let app: AppShellHandle | null = null;
  let roots: HTMLElement[] = [];

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const r of roots) r.remove();
    roots = [];
  });

  it('has no Reveal control while the match is live, and shows the true closest-miss distances after it ends', async () => {
    const { rounds } = playRevealMatch();
    const { engine, aiCommander } = replayUntilFinalEndTurn(rounds);
    expect(engine.isMatchOver()).toBeNull();

    const dioramaRoot = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(dioramaRoot, hud);
    roots = [dioramaRoot, hud];
    const stub = new StubRenderer();
    app = bootstrapApp(dioramaRoot, hud, { renderer: stub, engine, aiCommander, search: '' });

    const toggle = () => hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-reveal"]');
    const panel = () => hud.querySelector<HTMLElement>('[data-reveal-panel="true"]');
    const click = (action: string) =>
      hud.querySelector<HTMLButtonElement>(`[data-hud-action="${action}"]`)!.click();

    // Live match: no control, no panel, nothing handed to the renderer.
    expect(stub.last.view.matchOutcome).toBeNull();
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();
    expect(stub.syncCalls.every((c) => (c.interaction.reveal ?? null) === null)).toBe(true);

    // The AI ends the match on its turn (a second click confirms holding fire, if asked).
    click('end-turn');
    await settle();
    if (stub.last.view.matchOutcome === null) {
      click('end-turn');
      await settle();
    }
    expect(stub.last.view.matchOutcome?.winner).toBe('south');
    const history = engine.getRevealedHistory()!;
    expect(history).not.toBeNull();

    // The summary modal is up: Reveal belongs to Inspect Battlefield, so still no control.
    expect(toggle()).toBeNull();

    click('inspect-battlefield');
    expect(toggle()).not.toBeNull();
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    expect(panel()).toBeNull();
    expect(stub.last.interaction.reveal ?? null).toBeNull();

    click('toggle-reveal');
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    expect(panel()).not.toBeNull();
    const model = stub.last.interaction.reveal!;
    expect(model).toBeTruthy();

    // Enemy final positions are the true ones from the history.
    const finalUnits = history.turns[history.turns.length - 1]!.unitsAtEnd;
    const enemies = finalUnits.filter((u) => u.side === 'south');
    expect(model.enemyUnits.map((u) => ({ id: u.unitId, ...u.position, hp: u.hp }))).toEqual(
      enemies.map((u) => ({ id: u.unitId, ...u.position, hp: u.hp })),
    );

    // Every Scoot and every on-table impact of both sides is in the overlay.
    const actions = history.turns.flatMap((t) => t.actions);
    expect(model.scootTracks).toHaveLength(actions.filter((a) => a.type === 'scoot').length);
    expect(new Set(model.scootTracks.map((t) => t.side))).toEqual(new Set(['north', 'south']));
    const landed = actions.flatMap((a) =>
      a.type === 'fire' && !isChaff(a.ordnanceType) ? a.projectiles.filter((p) => !p.outOfBounds) : [],
    );
    expect(model.impacts).toHaveLength(landed.length);
    expect(new Set(model.impacts.map((p) => p.side))).toEqual(new Set(['north', 'south']));

    // Closest miss per enemy Unit: the distance shown is the one computed from the history.
    expect(enemies.length).toBeGreaterThan(0);
    for (const enemy of enemies) {
      const expected = closestMissFromHistory(history, enemy.unitId);
      expect(expected).not.toBeNull();
      const miss = model.closestMisses.find((m) => m.targetUnitId === enemy.unitId)!;
      expect(miss.distanceMeters).toBeCloseTo(expected!, 9);
      const row = hud.querySelector<HTMLElement>(`[data-reveal-closest-miss="${enemy.unitId}"]`)!;
      expect(row.querySelector<HTMLElement>('[data-reveal-distance]')!.dataset.revealDistance).toBe(
        `${expected!.toFixed(1)} m`,
      );
      expect(row.textContent).toContain(`${expected!.toFixed(1)} m`);
    }

    // Per-turn damage list: one row per Unit damaged in a turn, summing to the HP actually lost.
    const damageRows = hud.querySelectorAll('[data-reveal-damage-log="true"] [data-reveal-damage]');
    expect(damageRows).toHaveLength(model.damageLog.length);
    for (const unit of finalUnits) {
      const start = history.initialUnits.find((u) => u.unitId === unit.unitId)!;
      const logged = model.damageLog
        .filter((d) => d.unitId === unit.unitId)
        .reduce((sum, d) => sum + d.damage, 0);
      expect(logged).toBe(start.hp - unit.hp);
    }

    // Show Summary hides the layers again without forgetting the toggle.
    click('show-summary');
    expect(toggle()).toBeNull();
    expect(stub.last.interaction.reveal ?? null).toBeNull();
    click('inspect-battlefield');
    expect(stub.last.interaction.reveal).toBe(model);

    // New Match: the control and the model are gone, so the renderer frees the layers.
    click('show-summary');
    click('new-match');
    expect(stub.last.view.matchOutcome).toBeNull();
    expect(stub.last.interaction.reveal ?? null).toBeNull();
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();
  });
});
