// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AudioEngine,
  CameraFocusTarget,
  ClientSettings,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type { FactionView, ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createSettingsStore, SETTINGS_STORAGE_KEY } from '../../src/app/settings-store';

class CueRenderer implements DioramaRenderer {
  readonly appliedSettings: ClientSettings[] = [];
  cuesToEmit: PlaybackCue[] = [];
  mount(_c: HTMLElement, _v: FactionView, _cb: RendererCallbacks): void {}
  syncView(_v: FactionView, _i: InteractionState): void {}
  playTimeline(_t: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
    for (const cue of this.cuesToEmit) onCue(cue);
    return Promise.resolve();
  }
  focusCamera(_t: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  applySettings(settings: ClientSettings): void {
    this.appliedSettings.push(settings);
  }
  dispose(): void {}
}

class RecordingAudio implements AudioEngine {
  readonly cues: PlaybackCue[] = [];
  readonly settings: ClientSettings[] = [];
  disposed = false;
  handleCue(cue: PlaybackCue): void {
    this.cues.push(cue);
  }
  applySettings(settings: ClientSettings): void {
    this.settings.push(settings);
  }
  dispose(): void {
    this.disposed = true;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('Settings control, settings store and audio seam wiring (issue #77)', () => {
  let app: AppShellHandle | null = null;
  let roots: HTMLElement[] = [];

  const mount = (options: Parameters<typeof bootstrapApp>[2]): HTMLElement => {
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    roots = [diorama, hud];
    app = bootstrapApp(diorama, hud, { search: '?seed=32', ...options });
    return hud;
  };

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const r of roots) r.remove();
    roots = [];
    window.localStorage.clear();
  });

  it('pushes stored settings to audio and renderer on start and on every change, and persists them', () => {
    const renderer = new CueRenderer();
    const audio = new RecordingAudio();
    const hud = mount({ renderer, audio });

    expect(audio.settings).toHaveLength(1);
    expect(audio.settings[0]!.muted).toBe(false);
    expect(renderer.appliedSettings).toHaveLength(1);

    const trigger = hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-settings"]')!;
    const panel = hud.querySelector<HTMLElement>('[data-settings-panel]')!;
    expect(trigger.querySelector('svg[data-sound-icon="unmuted"]')).not.toBeNull();
    expect(trigger.dataset.muted).toBe('false');
    expect(trigger.textContent).toBe('');
    expect(panel.hidden).toBe(true);
    trigger.click();
    expect(panel.hidden).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const mute = hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-mute"]')!;
    mute.click();
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    expect(trigger.querySelector('svg[data-sound-icon="muted"]')).not.toBeNull();
    expect(trigger.dataset.muted).toBe('true');
    expect(audio.settings.at(-1)!.muted).toBe(true);
    expect(renderer.appliedSettings.at(-1)!.muted).toBe(true);

    const down = hud.querySelector<HTMLButtonElement>('[data-hud-action="volume-down"]')!;
    const up = hud.querySelector<HTMLButtonElement>('[data-hud-action="volume-up"]')!;
    expect(down.disabled).toBe(true);
    mute.click();
    expect(down.disabled).toBe(false);
    down.click();
    down.click();
    expect(audio.settings.at(-1)!.volume).toBeCloseTo(0.6, 5);
    expect(hud.querySelector('[data-settings-volume-value]')!.textContent).toBe('60%');
    for (let i = 0; i < 4; i += 1) up.click();
    expect(audio.settings.at(-1)!.volume).toBe(1);
    expect(up.disabled).toBe(true);
    down.click();

    const motion = hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-reduced-motion"]')!;
    motion.click();
    expect(motion.getAttribute('aria-pressed')).toBe('true');
    expect(renderer.appliedSettings.at(-1)!.reducedMotion).toBe(true);

    // Persisted: a fresh store (a "reload") reads the same values back.
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({
      muted: false,
      volume: 0.9,
      reducedMotion: true,
    });
    const reloaded = createSettingsStore().get();
    expect(reloaded.volume).toBeCloseTo(0.9, 5);
    expect(reloaded.reducedMotion).toBe(true);

    // Clicking outside closes the popover.
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(panel.hidden).toBe(true);
  });

  it('restores persisted settings into the HUD control on the next start', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ muted: true, volume: 0.2 }));
    const audio = new RecordingAudio();
    const hud = mount({ renderer: new CueRenderer(), audio });
    expect(audio.settings[0]).toMatchObject({ muted: true, volume: 0.2 });
    expect(
      hud.querySelector('[data-hud-action="toggle-mute"]')!.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(hud.querySelector('[data-settings-volume-value]')!.textContent).toBe('20%');
  });

  it('still starts and accepts changes with localStorage blocked', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage')!;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError: storage is blocked');
      },
    });
    try {
      const audio = new RecordingAudio();
      const hud = mount({ renderer: new CueRenderer(), audio });
      expect(hud.querySelector('[data-hud-root]')).not.toBeNull();
      hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-mute"]')!.click();
      expect(audio.settings.at(-1)!.muted).toBe(true);
    } finally {
      Object.defineProperty(window, 'localStorage', original);
    }
  });

  it('does not bind M to mute: M still toggles Aim / Scoot', () => {
    const audio = new RecordingAudio();
    mount({ renderer: new CueRenderer(), audio });
    const before = audio.settings.length;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm' }));
    expect(audio.settings).toHaveLength(before);
  });

  it('forwards every playback cue to the audio engine and disposes it with the app', async () => {
    const renderer = new CueRenderer();
    const audio = new RecordingAudio();
    const hud = mount({ renderer, audio });
    const cue: PlaybackCue = {
      type: 'projectile_impacted',
      timeSec: 1,
      projectileId: 'p-1',
      shooterSide: 'north',
      ordnanceType: 'howitzer_shell_155mm',
      position: { x: 0, y: 0, z: 0 },
    };
    renderer.cuesToEmit = [cue];
    hud.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!.click();
    await settle();
    expect(audio.cues).toEqual([cue]);

    app!.dispose();
    app = null;
    expect(audio.disposed).toBe(true);
  });
});
