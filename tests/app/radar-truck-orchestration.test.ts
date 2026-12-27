// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import {
  type DestroyedWreckView,
  type FactionView,
  type MatchEngine,
  type MatchSnapshot,
  type ResolutionTimeline,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch, restoreMatch } from '../../src/sim';

/** Resolves every timeline at once and passes on the two cues these tests need. */
class InstantRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  onCue: ((cue: PlaybackCue) => void) | null = null;

  mount(_c: HTMLElement, _v: FactionView, _callbacks: RendererCallbacks): void {}
  syncView(view: FactionView, interaction: InteractionState): void {
    this.syncCalls.push({ view, interaction });
  }
  playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
    this.onCue = onCue;
    for (const e of timeline.events) {
      if (e.type === 'unit_destroyed') {
        onCue({ type: 'unit_destroyed', timeSec: e.timeSec, wreck: e.wreck });
      }
    }
    return Promise.resolve();
  }
  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

/** A flat match with some hit points changed. */
function flatMatch(hp: Readonly<Record<string, number>> = {}): MatchEngine {
  const snap = JSON.parse(
    JSON.stringify(createMatch({ seed: 112, flatTerrain: true }).exportSnapshot()),
  ) as MatchSnapshot;
  const units = snap.state.units as unknown as readonly { readonly id: string; readonly hp: number }[];
  return restoreMatch({
    ...snap,
    state: { ...snap.state, units: units.map((u) => ({ ...u, hp: hp[u.id] ?? u.hp })) },
  });
}

describe('Radar Truck in the app shell (issue #112)', () => {
  let app: AppShellHandle | null = null;
  const roots: HTMLElement[] = [];

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const root of roots.splice(0)) root.remove();
  });

  function setup(engine = flatMatch()) {
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    roots.push(diorama, hud);
    const renderer = new InstantRenderer();
    app = bootstrapApp(diorama, hud, { renderer, search: '?seed=112', engine });
    const button = (action: string) =>
      hud.querySelector<HTMLButtonElement>(`[data-hud-action="${action}"]`)!;
    return {
      hud,
      renderer,
      engine,
      button,
      card: (id: string) => hud.querySelector<HTMLButtonElement>(`[data-unit-card="${id}"]`)!,
      pipsLeft: () => hud.querySelector<HTMLElement>('[data-hud-command-pips]')!.dataset.pipsLeft,
      radarStatus: () =>
        hud.querySelector<HTMLElement>('[data-hud-radar-status]')!.dataset.radarStatus,
    };
  }

  const press = (key: string) =>
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

  it('swaps Fire for Overclock while the truck is selected, and spends one Pip on it', () => {
    const { button, card, pipsLeft, radarStatus, engine } = setup();
    expect(radarStatus()).toBe('passive');
    expect(button('fire').hidden).toBe(false);
    expect(button('overclock').hidden).toBe(true);

    card('north-radar').click();
    expect(button('fire').hidden).toBe(true);
    expect(button('overclock').hidden).toBe(false);
    expect(button('overclock').textContent).toBe('Overclock · 1 ◆');
    button('overclock').click();

    expect(pipsLeft()).toBe('2');
    expect(radarStatus()).toBe('overclocked');
    expect(button('overclock').disabled).toBe(true);
    expect(engine.getFactionView('north').friendlyUnits[2]!.overclocked).toBe(true);
  });

  it('Overclocks from the card or with O while a gun stays selected, once per turn', () => {
    for (const trigger of [
      (s: ReturnType<typeof setup>) => s.button('overclock-card').click(),
      () => press('o'),
    ]) {
      const s = setup();
      expect(s.card('north-howitzer').dataset.unitSelected).toBe('true');
      trigger(s);
      expect(s.pipsLeft()).toBe('2');
      expect(s.card('north-howitzer').dataset.unitSelected).toBe('true');
      expect(s.button('fire').disabled).toBe(false);
      press('o');
      expect(s.pipsLeft()).toBe('2');
      app!.dispose();
      app = null;
    }
  });

  it('never fires or aims with the truck', () => {
    const { card, renderer, pipsLeft } = setup();
    card('north-radar').click();
    press(' ');
    expect(pipsLeft()).toBe('3');
    expect(renderer.syncCalls.at(-1)!.interaction.aimPreview).toBeNull();
  });

  it('says so when the radar is gone and offers no Overclock', () => {
    const { button, card, radarStatus, pipsLeft, hud } = setup(flatMatch({ 'north-radar': 0 }));
    expect(radarStatus()).toBe('fallback');
    expect(card('north-radar').textContent).toContain('DESTROYED');
    expect(hud.textContent).toContain('Acoustic Fallback');
    press('o');
    expect(pipsLeft()).toBe('3');
    expect(button('overclock-card').hidden || button('overclock-card').disabled).toBe(true);
  });

  it('announces a lost Radar Truck on either side', () => {
    const { hud, renderer, button } = setup();
    button('fire').click();
    const wreck = (side: 'north' | 'south'): DestroyedWreckView => ({
      id: `${side}-radar`,
      side,
      unitClass: 'radar',
      position: { x: 0, y: 0, z: 0 },
      destroyedOnTurn: 1,
    });
    renderer.onCue!({ type: 'unit_destroyed', timeSec: 0, wreck: wreck('south') });
    expect(hud.textContent).toContain('Enemy radar down');
    renderer.onCue!({ type: 'unit_destroyed', timeSec: 0, wreck: wreck('north') });
    expect(hud.textContent).toContain('Radar down — Acoustic Fallback');
  });

  it('exits stale Scoot mode when spending the last Pip on Overclock while another Unit is selected with 0 m free', async () => {
    const { hud, renderer, button, card, pipsLeft } = setup();
    // Spend 2 Pips firing the MLRS Salvo -> post-fire enters Scoot with 0 m free and 1 Pip left.
    card('north-mlrs').click();
    button('fire').click();
    await Promise.resolve();
    await Promise.resolve();

    expect(pipsLeft()).toBe('1');
    expect(renderer.syncCalls.at(-1)!.interaction.mode).toBe('scoot');
    const scootPanel = hud.querySelector<HTMLElement>('[data-hud-scoot-panel="true"]')!;
    expect(scootPanel.hidden).toBe(false);

    // Spend the last Pip on Overclock from the Radar Truck card while MLRS stays selected.
    button('overclock-card').click();
    expect(pipsLeft()).toBe('0');
    expect(renderer.syncCalls.at(-1)!.interaction.selectedUnitId).toBe('north-mlrs');
    expect(renderer.syncCalls.at(-1)!.interaction.mode).toBe('aim');
    expect(scootPanel.hidden).toBe(true);
    expect(hud.querySelector<HTMLButtonElement>('[data-hud-mode-btn="scoot"]')!.disabled).toBe(true);
  });
});
