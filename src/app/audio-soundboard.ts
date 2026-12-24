/**
 * Audio soundboard (issues #60 and #82): the `?fixture=audio` page of the dev fixture harness.
 *
 * One button per sound so the owner can audition and tune the procedural sounds in
 * `src/audio/sounds.ts` without playing a match. Each button feeds the engine the same
 * `PlaybackCue`s the renderer emits during playback, so what is heard here is what a match plays.
 * Mute and volume go through the real settings store and persist like they do in the game.
 *
 * The staggered buttons use timers as a stand-in for the playback clock. That is a property of
 * this page only: in a match the engine is driven by the renderer's cues and starts no timers.
 */

import type { AudioEngine, ClientSettings, InterfaceSound, PlaybackCue } from '../contracts/client';
import { UNIT_PROFILES, type OrdnanceType, type UnitClass } from '../contracts/sim';
import { AUDIO_VOICE_CAP, createAudioEngine, type VoiceTraceEvent } from '../audio';
import { createSettingsStore, type SettingsStore } from './settings-store';
import './audio-soundboard.css';

export interface AudioSoundboardOptions {
  /** Defaults to the `src/audio` engine with a voice readout. */
  readonly audio?: AudioEngine;
  readonly settingsStore?: SettingsStore;
}

export interface AudioSoundboardHandle {
  dispose(): void;
}

const NEAR_METERS = 60;
const FAR_METERS = 450;
const ORIGIN = { x: 0, y: 0, z: 0 } as const;

interface SoundButton {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly play: (
    emit: (cue: PlaybackCue) => void,
    later: (delayMs: number, fn: () => void) => void,
    ui: (sound: InterfaceSound) => void,
  ) => void;
}

let cueSeq = 0;

/** The classes that make weapon sounds. */
type FiringClass = Exclude<UnitClass, 'radar'>;

const ORDNANCE: Readonly<Record<FiringClass, OrdnanceType>> = {
  howitzer: 'howitzer_shell_155mm',
  mlrs: 'mlrs_rocket',
};

function launchCue(
  unitClass: FiringClass,
  ordnanceType: OrdnanceType = ORDNANCE[unitClass],
): PlaybackCue {
  cueSeq += 1;
  return {
    type: 'projectile_launched',
    timeSec: 0,
    projectileId: `soundboard-${cueSeq}`,
    unitId: `soundboard-${unitClass}`,
    unitClass,
    ordnanceType,
    position: ORIGIN,
  };
}

function impactCue(ordnanceType: OrdnanceType, cameraDistanceMeters: number): PlaybackCue {
  cueSeq += 1;
  return {
    type: 'projectile_impacted',
    timeSec: 0,
    projectileId: `soundboard-${cueSeq}`,
    shooterSide: 'north',
    ordnanceType,
    position: ORIGIN,
    cameraDistanceMeters,
  };
}

/** A full-length visible terminal window, the longest the sim hands the player. */
const WHISTLE_WINDOW_SEC = 0.9;

/**
 * Incoming fire as a match plays it: the visible-window cue, then the impact of the same
 * projectile when the window closes, which is what ends the whistle.
 */
function incoming(
  unitClass: FiringClass,
  emit: (cue: PlaybackCue) => void,
  later: (delayMs: number, fn: () => void) => void,
  withImpact: boolean,
): void {
  cueSeq += 1;
  const projectileId = `soundboard-${cueSeq}`;
  const ordnanceType = ORDNANCE[unitClass];
  emit({
    type: 'projectile_visible',
    timeSec: 0,
    projectileId,
    unitClass,
    ordnanceType,
    position: { x: 0, y: 60, z: 0 },
    visibleWindowSec: WHISTLE_WINDOW_SEC,
  });
  if (!withImpact) return;
  later(WHISTLE_WINDOW_SEC * 1000, () =>
    emit({
      type: 'projectile_impacted',
      timeSec: WHISTLE_WINDOW_SEC,
      projectileId,
      shooterSide: 'south',
      ordnanceType,
      position: ORIGIN,
      cameraDistanceMeters: NEAR_METERS,
    }),
  );
}

const INTEL_AGE = { ageTurns: 0, freshness: 'fresh', createdOnTurn: 1 } as const;

const MLRS = UNIT_PROFILES.mlrs;
const SALVO_INTERVAL_MS = MLRS.salvoIntervalSec * 1000;

const SOUND_BUTTONS: readonly SoundButton[] = [
  {
    id: 'howitzer-discharge',
    label: 'Howitzer discharge',
    hint: 'Low thump plus crack',
    play: (emit) => emit(launchCue('howitzer')),
  },
  {
    id: 'mlrs-ignition',
    label: 'MLRS rocket ignition',
    hint: 'One rocket',
    play: (emit) => emit(launchCue('mlrs')),
  },
  {
    id: 'mlrs-salvo',
    label: 'MLRS Salvo launch',
    hint: `${MLRS.salvoCount} ignitions, ${MLRS.salvoIntervalSec} s apart`,
    play: (emit, later) => {
      for (let i = 0; i < MLRS.salvoCount; i += 1) {
        later(i * SALVO_INTERVAL_MS, () => emit(launchCue('mlrs')));
      }
    },
  },
  {
    id: 'impact-shell-near',
    label: 'Shell impact, near',
    hint: `155 mm at ${NEAR_METERS} m`,
    play: (emit) => emit(impactCue('howitzer_shell_155mm', NEAR_METERS)),
  },
  {
    id: 'impact-shell-far',
    label: 'Shell impact, far',
    hint: `155 mm at ${FAR_METERS} m`,
    play: (emit) => emit(impactCue('howitzer_shell_155mm', FAR_METERS)),
  },
  {
    id: 'impact-rocket-near',
    label: 'Rocket impact, near',
    hint: `Rocket at ${NEAR_METERS} m`,
    play: (emit) => emit(impactCue('mlrs_rocket', NEAR_METERS)),
  },
  {
    id: 'impact-rocket-far',
    label: 'Rocket impact, far',
    hint: `Rocket at ${FAR_METERS} m`,
    play: (emit) => emit(impactCue('mlrs_rocket', FAR_METERS)),
  },
  {
    id: 'impact-salvo',
    label: 'Salvo impacts',
    hint: `${MLRS.salvoCount} rocket impacts, ${MLRS.salvoIntervalSec} s apart`,
    play: (emit, later) => {
      for (let i = 0; i < MLRS.salvoCount; i += 1) {
        later(i * SALVO_INTERVAL_MS, () => emit(impactCue('mlrs_rocket', 150)));
      }
    },
  },
  {
    id: 'chaff-launch',
    label: 'Chaff launch',
    hint: 'Canister pop and hiss',
    play: (emit) => emit(launchCue('howitzer', 'howitzer_chaff_155mm')),
  },
  {
    id: 'chaff-burst',
    label: 'Chaff burst',
    hint: 'The cloud opening over the guns',
    play: (emit) => emit(impactCue('howitzer_chaff_155mm', NEAR_METERS)),
  },
  {
    id: 'whistle-shell',
    label: 'Incoming whistle, shell',
    hint: `${WHISTLE_WINDOW_SEC} s visible window, whistle only`,
    play: (emit, later) => incoming('howitzer', emit, later, false),
  },
  {
    id: 'whistle-shell-impact',
    label: 'Incoming shell with impact',
    hint: 'Whistle ending on a near impact',
    play: (emit, later) => incoming('howitzer', emit, later, true),
  },
  {
    id: 'whistle-rocket',
    label: 'Incoming whistle, rocket',
    hint: `${WHISTLE_WINDOW_SEC} s visible window, whistle only`,
    play: (emit, later) => incoming('mlrs', emit, later, false),
  },
  {
    id: 'whistle-salvo-impact',
    label: 'Incoming Salvo with impacts',
    hint: `${MLRS.salvoCount} rockets, ${MLRS.salvoIntervalSec} s apart`,
    play: (emit, later) => {
      for (let i = 0; i < MLRS.salvoCount; i += 1) {
        later(i * SALVO_INTERVAL_MS, () => incoming('mlrs', emit, later, true));
      }
    },
  },
  {
    id: 'radar-ping',
    label: 'Radar ping',
    hint: 'New Origin Zone',
    play: (emit) =>
      emit({
        type: 'origin_zone_plotted',
        timeSec: 0,
        intel: {
          id: 'soundboard-origin-zone',
          sourceUnitId: 'soundboard-source',
          unitClass: 'howitzer',
          center: { x: 0, z: 0 },
          radiusMeters: 40,
          lockLevel: 1,
          ...INTEL_AGE,
        },
      }),
  },
  {
    id: 'radio-click',
    label: 'Radio click',
    hint: 'New Impact Contact',
    play: (emit) =>
      emit({
        type: 'impact_contact',
        timeSec: 0,
        intel: { id: 'soundboard-impact-contact', position: ORIGIN, hitBand: 'light', ...INTEL_AGE },
      }),
  },
  {
    id: 'ui-unit-select',
    label: 'Unit select',
    hint: 'Interface',
    play: (_emit, _later, ui) => ui('unit_select'),
  },
  {
    id: 'ui-mode-toggle',
    label: 'Aim/Scoot mode toggle',
    hint: 'Interface',
    play: (_emit, _later, ui) => ui('mode_toggle'),
  },
  {
    id: 'ui-fire-confirm',
    label: 'Fire confirm',
    hint: 'Interface, before the discharge',
    play: (_emit, _later, ui) => ui('fire_confirm'),
  },
  {
    id: 'unit-scoot',
    label: 'Scoot',
    hint: 'A friendly Unit moving off',
    play: (emit) =>
      emit({ type: 'unit_scoot_started', timeSec: 0, unitId: 'soundboard-howitzer', position: ORIGIN }),
  },
  {
    id: 'burst',
    label: 'Fast-forward burst',
    hint: `${AUDIO_VOICE_CAP * 2} cues in one frame (limiter and voice cap)`,
    play: (emit) => {
      for (let i = 0; i < AUDIO_VOICE_CAP; i += 1) {
        emit(launchCue('mlrs'));
        emit(impactCue('mlrs_rocket', 150));
      }
    },
  },
];

export function mountAudioSoundboard(
  root: HTMLElement,
  options: AudioSoundboardOptions = {},
): AudioSoundboardHandle {
  const settingsStore = options.settingsStore ?? createSettingsStore();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;

  const element = document.createElement('section');
  element.className = 'cb-soundboard';
  element.dataset.audioSoundboard = 'true';

  const title = document.createElement('h1');
  title.textContent = 'Audio soundboard';
  const intro = document.createElement('p');
  intro.className = 'cb-soundboard__intro';
  intro.textContent =
    'Each button plays one procedural sound through the same engine, limiter and settings as a match.';

  const readout = document.createElement('p');
  readout.className = 'cb-soundboard__readout';
  readout.dataset.soundboardReadout = 'true';
  readout.setAttribute('aria-live', 'polite');
  readout.textContent = 'Nothing played yet.';

  const onVoice = (event: VoiceTraceEvent): void => {
    readout.textContent = `Last voice: ${event.kind.replace(/_/g, ' ')} at level ${event.level.toFixed(2)}`;
  };
  const audio: AudioEngine = options.audio ?? createAudioEngine({ onVoice });

  const controls = document.createElement('div');
  controls.className = 'cb-soundboard__controls';

  const muteBtn = document.createElement('button');
  muteBtn.type = 'button';
  muteBtn.dataset.soundboardAction = 'toggle-mute';

  const volumeLabel = document.createElement('label');
  volumeLabel.className = 'cb-soundboard__volume';
  const volumeText = document.createElement('span');
  const volumeInput = document.createElement('input');
  volumeInput.type = 'range';
  volumeInput.min = '0';
  volumeInput.max = '100';
  volumeInput.step = '5';
  volumeInput.dataset.soundboardVolume = 'true';
  volumeLabel.append(volumeText, volumeInput);
  controls.append(muteBtn, volumeLabel);

  const renderSettings = (settings: ClientSettings): void => {
    const pct = Math.round(settings.volume * 100);
    muteBtn.textContent = settings.muted ? 'Sound: Off' : 'Sound: On';
    muteBtn.setAttribute('aria-pressed', settings.muted ? 'true' : 'false');
    volumeText.textContent = `Volume ${pct}%`;
    volumeInput.value = String(pct);
  };

  const changeSettings = (patch: Partial<ClientSettings>): void => {
    const next = settingsStore.update(patch);
    audio.applySettings(next);
    renderSettings(next);
  };

  muteBtn.addEventListener('click', () => changeSettings({ muted: !settingsStore.get().muted }));
  volumeInput.addEventListener('input', () => changeSettings({ volume: Number(volumeInput.value) / 100 }));

  const emit = (cue: PlaybackCue): void => {
    if (!disposed) audio.handleCue(cue);
  };
  const ui = (sound: InterfaceSound): void => {
    if (!disposed) audio.playInterfaceSound?.(sound);
  };
  const later = (delayMs: number, fn: () => void): void => {
    if (delayMs <= 0) {
      fn();
      return;
    }
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, delayMs);
    timers.add(id);
  };

  const grid = document.createElement('div');
  grid.className = 'cb-soundboard__grid';
  for (const sound of SOUND_BUTTONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-soundboard__sound';
    btn.dataset.sound = sound.id;
    const label = document.createElement('strong');
    label.textContent = sound.label;
    const hint = document.createElement('span');
    hint.textContent = sound.hint;
    btn.append(label, hint);
    btn.addEventListener('click', () => sound.play(emit, later, ui));
    grid.append(btn);
  }

  element.append(title, intro, controls, grid, readout);
  root.append(element);

  audio.applySettings(settingsStore.get());
  renderSettings(settingsStore.get());

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const id of timers) clearTimeout(id);
      timers.clear();
      audio.dispose();
      element.remove();
    },
  };
}
