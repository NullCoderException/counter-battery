// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AudioEngine,
  CameraFocusTarget,
  ClientSettings,
  DioramaRenderer,
  InteractionState,
  InterfaceSound,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type { FactionView, ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';

class InstantRenderer implements DioramaRenderer {
  timelines: ResolutionTimeline[] = [];
  mount(_c: HTMLElement, _v: FactionView, _cb: RendererCallbacks): void {}
  syncView(_v: FactionView, _i: InteractionState): void {}
  playTimeline(timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    this.timelines.push(timeline);
    return Promise.resolve();
  }
  focusCamera(_t: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

class RecordingAudio implements AudioEngine {
  readonly sounds: InterfaceSound[] = [];
  handleCue(_cue: PlaybackCue): void {}
  playInterfaceSound(sound: InterfaceSound): void {
    this.sounds.push(sound);
  }
  applySettings(_settings: ClientSettings): void {}
  dispose(): void {}
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe('Interface sounds follow the player\'s own accepted input (issue #82)', () => {
  let app: AppShellHandle | null = null;
  let roots: HTMLElement[] = [];

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const r of roots) r.remove();
    roots = [];
    window.localStorage.clear();
  });

  it('plays unit select, mode toggle and fire confirm once each, and nothing during the AI turn', async () => {
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    roots = [diorama, hud];
    const renderer = new InstantRenderer();
    const audio = new RecordingAudio();
    app = bootstrapApp(diorama, hud, { search: '?seed=32', renderer, audio });
    // Mounting, the first selection and the smart default mode are not the player's input.
    expect(audio.sounds).toEqual([]);

    const cards = [...hud.querySelectorAll<HTMLButtonElement>('[data-unit-card]')];
    const selected = cards.find((c) => c.dataset.unitSelected === 'true')!;
    const other = cards.find((c) => c.dataset.unitSelected !== 'true')!;
    selected.click();
    expect(audio.sounds).toEqual([]);
    other.click();
    expect(audio.sounds).toEqual(['unit_select']);
    selected.click();
    expect(audio.sounds).toEqual(['unit_select', 'unit_select']);

    const aimBtn = hud.querySelector<HTMLButtonElement>('[data-hud-mode-btn="aim"]')!;
    const scootBtn = hud.querySelector<HTMLButtonElement>('[data-hud-mode-btn="scoot"]')!;
    expect(aimBtn.dataset.active).toBe('true');
    aimBtn.click();
    expect(audio.sounds).toHaveLength(2);
    scootBtn.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm' }));
    expect(audio.sounds.slice(2)).toEqual(['mode_toggle', 'mode_toggle']);
    expect(aimBtn.dataset.active).toBe('true');

    hud.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!.click();
    await settle();
    expect(audio.sounds.slice(4)).toEqual(['fire_confirm']);
    expect(renderer.timelines).toHaveLength(1);

    // End the turn: the AI's whole turn, and the smart mode changes around it, add no sound.
    const endTurnBtn = hud.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    endTurnBtn.click(); // Leave 1 ◆ unspent?
    endTurnBtn.click();
    await settle();
    expect(renderer.timelines.length).toBeGreaterThan(1);
    expect(audio.sounds).toHaveLength(5);
  });
});
