// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioEngine, ClientSettings, InterfaceSound, PlaybackCue } from '../../src/contracts/client';
import { UNIT_PROFILES } from '../../src/contracts/sim';
import { isAudioSoundboardRoute, mountAudioSoundboard, type AudioSoundboardHandle } from '../../src/app';
import { resolveFixture } from '../../src/app/fixture-harness';
import { createSettingsStore, SETTINGS_STORAGE_KEY } from '../../src/app/settings-store';

class RecordingAudio implements AudioEngine {
  readonly cues: PlaybackCue[] = [];
  readonly settings: ClientSettings[] = [];
  readonly interfaceSounds: InterfaceSound[] = [];
  disposed = false;
  handleCue(cue: PlaybackCue): void {
    this.cues.push(cue);
  }
  playInterfaceSound(sound: InterfaceSound): void {
    this.interfaceSounds.push(sound);
  }
  applySettings(settings: ClientSettings): void {
    this.settings.push(settings);
  }
  dispose(): void {
    this.disposed = true;
  }
}

describe('Audio soundboard fixture page (issue #60)', () => {
  let board: AudioSoundboardHandle | null = null;
  let root: HTMLElement | null = null;

  const mount = (audio?: AudioEngine): HTMLElement => {
    root = document.createElement('div');
    document.body.append(root);
    board = mountAudioSoundboard(root, audio ? { audio } : {});
    return root;
  };
  const click = (host: HTMLElement, selector: string): void => {
    host.querySelector<HTMLButtonElement>(selector)!.click();
  };

  afterEach(() => {
    board?.dispose();
    board = null;
    root?.remove();
    root = null;
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it('is routed by ?fixture=audio only, and is not a match fixture', () => {
    expect(isAudioSoundboardRoute('?fixture=audio')).toBe(true);
    expect(isAudioSoundboardRoute('?fixture=walking-skeleton')).toBe(false);
    expect(isAudioSoundboardRoute('')).toBe(false);
    // The match harness has no special case for it: it falls through to the default match.
    expect(resolveFixture('?fixture=audio').createEngine).toBeUndefined();
  });

  it('has one button per sound, each feeding the engine the cue a match would', () => {
    const audio = new RecordingAudio();
    const host = mount(audio);
    const ids = [...host.querySelectorAll<HTMLElement>('[data-sound]')].map((b) => b.dataset.sound);
    expect(ids).toEqual(
      expect.arrayContaining([
        'howitzer-discharge',
        'mlrs-ignition',
        'impact-shell-near',
        'impact-shell-far',
        'impact-rocket-near',
        'impact-rocket-far',
        'chaff-launch',
        'chaff-burst',
      ]),
    );

    click(host, '[data-sound="howitzer-discharge"]');
    expect(audio.cues.at(-1)).toMatchObject({
      type: 'projectile_launched',
      ordnanceType: 'howitzer_shell_155mm',
    });
    click(host, '[data-sound="mlrs-ignition"]');
    expect(audio.cues.at(-1)).toMatchObject({ type: 'projectile_launched', ordnanceType: 'mlrs_rocket' });
    click(host, '[data-sound="impact-shell-near"]');
    const near = audio.cues.at(-1)!;
    click(host, '[data-sound="impact-shell-far"]');
    const far = audio.cues.at(-1)!;
    expect(near.type).toBe('projectile_impacted');
    expect(far.type).toBe('projectile_impacted');
    if (near.type !== 'projectile_impacted' || far.type !== 'projectile_impacted') return;
    expect(far.cameraDistanceMeters!).toBeGreaterThan(near.cameraDistanceMeters!);
  });

  it('has a button for each issue #82 sound: whistles, intel cues, Scoot and interface sounds', () => {
    vi.useFakeTimers();
    const audio = new RecordingAudio();
    const host = mount(audio);

    click(host, '[data-sound="whistle-shell"]');
    expect(audio.cues.at(-1)).toMatchObject({
      type: 'projectile_visible',
      ordnanceType: 'howitzer_shell_155mm',
      visibleWindowSec: 0.9,
    });
    click(host, '[data-sound="whistle-rocket"]');
    expect(audio.cues.at(-1)).toMatchObject({ type: 'projectile_visible', ordnanceType: 'mlrs_rocket' });
    vi.advanceTimersByTime(5_000);
    expect(audio.cues).toHaveLength(2);

    // With impact: the same projectile lands when its visible window closes, as in a match.
    click(host, '[data-sound="whistle-shell-impact"]');
    const opened = audio.cues.at(-1)!;
    expect(audio.cues).toHaveLength(3);
    vi.advanceTimersByTime(900);
    const landed = audio.cues.at(-1)!;
    expect(audio.cues).toHaveLength(4);
    expect(landed.type).toBe('projectile_impacted');
    if (opened.type !== 'projectile_visible' || landed.type !== 'projectile_impacted') return;
    expect(landed.projectileId).toBe(opened.projectileId);

    click(host, '[data-sound="radar-ping"]');
    expect(audio.cues.at(-1)!.type).toBe('origin_zone_plotted');
    click(host, '[data-sound="radio-click"]');
    expect(audio.cues.at(-1)!.type).toBe('impact_contact');
    click(host, '[data-sound="unit-scoot"]');
    expect(audio.cues.at(-1)!.type).toBe('unit_scoot_started');

    click(host, '[data-sound="ui-unit-select"]');
    click(host, '[data-sound="ui-mode-toggle"]');
    click(host, '[data-sound="ui-fire-confirm"]');
    expect(audio.interfaceSounds).toEqual(['unit_select', 'mode_toggle', 'fire_confirm']);

    const rockets = UNIT_PROFILES.mlrs.salvoCount;
    const before = audio.cues.length;
    click(host, '[data-sound="whistle-salvo-impact"]');
    vi.advanceTimersByTime(10_000);
    expect(audio.cues).toHaveLength(before + rockets * 2);
  });

  it('staggers a Salvo one ignition per rocket and cancels pending ones on dispose', () => {
    vi.useFakeTimers();
    const audio = new RecordingAudio();
    const host = mount(audio);
    const rockets = UNIT_PROFILES.mlrs.salvoCount;
    click(host, '[data-sound="mlrs-salvo"]');
    expect(audio.cues).toHaveLength(1);
    vi.advanceTimersByTime(UNIT_PROFILES.mlrs.salvoIntervalSec * 1000 * rockets);
    expect(audio.cues).toHaveLength(rockets);

    click(host, '[data-sound="mlrs-salvo"]');
    board!.dispose();
    vi.advanceTimersByTime(10_000);
    expect(audio.cues).toHaveLength(rockets + 1);
    expect(audio.disposed).toBe(true);
    expect(host.querySelector('[data-audio-soundboard]')).toBeNull();
  });

  it('persists mute and volume through the settings store, across a remount', () => {
    const audio = new RecordingAudio();
    const host = mount(audio);
    expect(audio.settings).toHaveLength(1);

    click(host, '[data-soundboard-action="toggle-mute"]');
    expect(audio.settings.at(-1)!.muted).toBe(true);
    const volume = host.querySelector<HTMLInputElement>('[data-soundboard-volume]')!;
    volume.value = '35';
    volume.dispatchEvent(new Event('input'));
    expect(audio.settings.at(-1)!.volume).toBeCloseTo(0.35, 6);
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({
      muted: true,
      volume: 0.35,
    });

    // "Reload": a fresh store and a fresh page read the same values back.
    board!.dispose();
    root!.remove();
    expect(createSettingsStore().get()).toMatchObject({ muted: true, volume: 0.35 });
    const audio2 = new RecordingAudio();
    const host2 = mount(audio2);
    expect(audio2.settings[0]).toMatchObject({ muted: true, volume: 0.35 });
    expect(host2.querySelector('[data-soundboard-action="toggle-mute"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(host2.querySelector<HTMLInputElement>('[data-soundboard-volume]')!.value).toBe('35');
  });

  it('mounts and plays with the real engine where AudioContext is unavailable (jsdom)', () => {
    const host = mount();
    expect(() => {
      for (const btn of host.querySelectorAll<HTMLButtonElement>('[data-sound]')) {
        btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        btn.click();
      }
    }).not.toThrow();
  });
});
