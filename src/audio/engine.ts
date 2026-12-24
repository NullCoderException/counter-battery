/**
 * Procedural audio engine (issues #60 and #82, ADR-0004).
 *
 * One `AudioContext`, created on the first user gesture (browsers refuse to start audio before
 * one). Voices feed a master gain, which feeds a `DynamicsCompressorNode` used as a limiter. A
 * voice cap keeps a full MLRS Salvo, or a fast-forwarded burst of cues, from piling up.
 *
 * The engine hears the match only through `PlaybackCue`s. A sound starts when its cue arrives,
 * which is the renderer's visual milestone on the playback clock; the engine starts no timers of
 * its own. Where `AudioContext` is missing (jsdom, some headless browsers) or fails to start,
 * every method is a silent no-op.
 */

import type { AudioEngine, ClientSettings, InterfaceSound, PlaybackCue } from '../contracts/client';
import { DEFAULT_CLIENT_SETTINGS } from '../contracts/client';
import { isChaff } from '../contracts/sim';
import {
  IMPACT_DEFAULT_DISTANCE_METERS,
  IMPACT_PROFILES,
  LAUNCH_LEVELS,
  QUIET_LEVELS,
  WHISTLE_PROFILES,
  buildChaffBurst,
  buildChaffLaunch,
  buildHowitzerDischarge,
  buildImpact,
  buildIncomingWhistle,
  buildInterfaceSound,
  buildMlrsIgnition,
  buildRadarPing,
  buildRadioClick,
  buildUnitScoot,
  whistleDurationSec,
  impactDistanceCutoffHz,
  impactDistanceGain,
  type BuiltSound,
  type SoundContext,
  type SoundKind,
} from './sounds';

/** Most voices that may sound at once. A stolen voice fades out over a few milliseconds. */
export const AUDIO_VOICE_CAP = 12;

const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'keydown', 'touchend'] as const;
const STEAL_FADE_SEC = 0.03;
const NOISE_BUFFER_SEC = 2;
/**
 * Intel and interface sounds of the same kind closer together than this are played once. A
 * fast-forwarded turn can deliver a whole Salvo's Impact Contacts in one frame.
 */
const QUIET_REPEAT_GUARD_SEC = 0.05;

export interface VoiceTraceEvent {
  readonly kind: SoundKind;
  /** Audio-clock time the voice starts at. */
  readonly startTimeSec: number;
  /** Bus level after ordnance and distance scaling, before master volume. */
  readonly level: number;
  /** Scheduled length of the voice. */
  readonly durationSec: number;
}

export interface AudioEngineOptions {
  /**
   * Builds the `AudioContext`. Defaults to `window.AudioContext` (or the `webkit` prefix).
   * Return `null` when audio is unavailable. Injectable for tests.
   */
  readonly createContext?: () => AudioContext | null;
  /** Small per-voice variation only. Defaults to `Math.random`. */
  readonly random?: () => number;
  /** Called once per voice actually started (tests, soundboard readout). */
  readonly onVoice?: (event: VoiceTraceEvent) => void;
}

/** The port plus read-only diagnostics. `src/app/` needs only the `AudioEngine` part. */
export interface ProceduralAudioEngine extends AudioEngine {
  playInterfaceSound(sound: InterfaceSound): void;
  /** Voices currently counted against `AUDIO_VOICE_CAP`. */
  readonly activeVoiceCount: number;
}

interface Voice {
  readonly bus: GainNode;
  readonly sources: readonly AudioScheduledSourceNode[];
  readonly endTimeSec: number;
}

function defaultCreateContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return typeof Ctor === 'function' ? new Ctor() : null;
}

/** Perceived loudness is closer to the square of the slider than to the slider itself. */
function masterGainFor(settings: ClientSettings): number {
  if (settings.muted) return 0;
  const v = Math.max(0, Math.min(1, settings.volume));
  return v * v;
}

export function createAudioEngine(options: AudioEngineOptions = {}): ProceduralAudioEngine {
  const createContext = options.createContext ?? defaultCreateContext;
  const random = options.random ?? Math.random;
  const eventTarget = typeof window !== 'undefined' ? window : null;
  const doc = typeof document !== 'undefined' ? document : null;

  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let sound: SoundContext | null = null;
  let unavailable = false;
  let disposed = false;
  let settings: ClientSettings = DEFAULT_CLIENT_SETTINGS;
  let voices: Voice[] = [];
  /** Whistles still sounding, by projectile, so the impact can end its own whistle. */
  const whistles = new Map<string, Voice>();
  const lastQuietStartSec = new Map<SoundKind, number>();

  const isHidden = (): boolean => doc?.visibilityState === 'hidden';

  const removeUnlockListeners = (): void => {
    for (const type of UNLOCK_EVENTS) eventTarget?.removeEventListener(type, onGesture, true);
  };

  const ensureContext = (): AudioContext | null => {
    if (ctx || unavailable || disposed) return ctx;
    try {
      const created = createContext();
      if (!created) {
        unavailable = true;
        return null;
      }
      const limiter = created.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.knee.value = 4;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.2;
      limiter.connect(created.destination);

      const masterGain = created.createGain();
      masterGain.gain.value = masterGainFor(settings);
      masterGain.connect(limiter);

      const frames = Math.floor(created.sampleRate * NOISE_BUFFER_SEC);
      const noise = created.createBuffer(1, frames, created.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = random() * 2 - 1;

      ctx = created;
      master = masterGain;
      sound = { ctx: created, noise, random };
    } catch {
      // Audio is a nicety: if the browser refuses, the game carries on silently.
      unavailable = true;
      ctx = null;
    }
    return ctx;
  };

  const resume = (): void => {
    if (!ctx || isHidden() || ctx.state === 'running' || ctx.state === 'closed') return;
    void ctx.resume().catch(() => {});
  };

  function onGesture(): void {
    if (disposed) return;
    ensureContext();
    if (unavailable) {
      removeUnlockListeners();
      return;
    }
    resume();
    // Keep listening until the context really runs: one gesture type may not count as activation.
    if (ctx?.state === 'running') removeUnlockListeners();
  }

  const onVisibilityChange = (): void => {
    if (!ctx || ctx.state === 'closed') return;
    if (isHidden()) {
      void ctx.suspend().catch(() => {});
    } else {
      resume();
    }
  };

  for (const type of UNLOCK_EVENTS) eventTarget?.addEventListener(type, onGesture, true);
  doc?.addEventListener('visibilitychange', onVisibilityChange);

  const pruneEndedVoices = (now: number): void => {
    voices = voices.filter((v) => v.endTimeSec > now);
  };

  const fadeOutVoice = (voice: Voice, now: number): void => {
    voice.bus.gain.cancelScheduledValues(now);
    voice.bus.gain.setTargetAtTime(0, now, STEAL_FADE_SEC / 5);
    for (const source of voice.sources) {
      try {
        source.stop(now + STEAL_FADE_SEC);
      } catch {
        // Already stopped.
      }
    }
  };

  const stealOldestVoice = (now: number): void => {
    const stolen = voices.shift();
    if (stolen) fadeOutVoice(stolen, now);
  };

  /** Ends a voice early and frees its slot (a whistle whose impact has arrived). */
  const cutVoice = (voice: Voice, now: number): void => {
    const index = voices.indexOf(voice);
    if (index < 0) return;
    voices.splice(index, 1);
    fadeOutVoice(voice, now);
  };

  const play = (
    kind: SoundKind,
    level: number,
    build: (sc: SoundContext, out: AudioNode, t0: number) => BuiltSound,
    lowpassHz?: number,
  ): Voice | null => {
    // Muted or hidden: skip the voice entirely. Scheduling against a suspended clock would
    // replay every skipped sound at once when the tab comes back.
    if (!ctx || !master || !sound || settings.muted || isHidden()) return null;
    const now = ctx.currentTime;
    pruneEndedVoices(now);
    while (voices.length >= AUDIO_VOICE_CAP) stealOldestVoice(now);

    const bus = ctx.createGain();
    bus.gain.value = level;
    let input: AudioNode = bus;
    if (lowpassHz !== undefined) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lowpassHz;
      filter.connect(bus);
      input = filter;
    }
    bus.connect(master);

    const built = build(sound, input, now);
    let remaining = built.sources.length;
    for (const source of built.sources) {
      source.onended = () => {
        remaining -= 1;
        if (remaining === 0) bus.disconnect();
      };
    }

    const voice: Voice = { bus, sources: built.sources, endTimeSec: now + built.durationSec };
    voices.push(voice);
    options.onVoice?.({ kind, startTimeSec: now, level, durationSec: built.durationSec });
    return voice;
  };

  /** Intel, Scoot and interface sounds: quiet, and never doubled up inside one frame. */
  const playQuiet = (
    kind: keyof typeof QUIET_LEVELS,
    build: (sc: SoundContext, out: AudioNode, t0: number) => BuiltSound,
  ): void => {
    if (!ctx) return;
    const now = ctx.currentTime;
    const last = lastQuietStartSec.get(kind);
    if (last !== undefined && now - last < QUIET_REPEAT_GUARD_SEC) return;
    if (play(kind, QUIET_LEVELS[kind], build)) lastQuietStartSec.set(kind, now);
  };

  return {
    get activeVoiceCount(): number {
      if (ctx) pruneEndedVoices(ctx.currentTime);
      return voices.length;
    },

    handleCue(cue: PlaybackCue): void {
      if (disposed) return;
      switch (cue.type) {
        case 'projectile_launched':
          // The cue contract emits this for the viewer's own projectiles only (ADR-0001), one
          // per projectile, so a Salvo gets one ignition per rocket.
          if (cue.ordnanceType === 'mlrs_rocket') {
            play('mlrs_ignition', LAUNCH_LEVELS.mlrs_ignition, buildMlrsIgnition);
          } else if (isChaff(cue.ordnanceType)) {
            play('chaff_launch', LAUNCH_LEVELS.chaff_launch, buildChaffLaunch);
          } else {
            play('howitzer_discharge', LAUNCH_LEVELS.howitzer_discharge, buildHowitzerDischarge);
          }
          break;
        case 'projectile_visible': {
          // Incoming fire only: this cue exists just for terminal-masked projectiles, and fires
          // when the visible window opens. The whistle fills that window and nothing more; its
          // pitch and length come from the window, never from the hidden flight (ADR-0001).
          const ordnanceType = cue.ordnanceType;
          const durationSec = whistleDurationSec(cue.visibleWindowSec);
          const voice = play('incoming_whistle', WHISTLE_PROFILES[ordnanceType].level, (sc, out, t0) =>
            buildIncomingWhistle(sc, out, t0, ordnanceType, durationSec),
          );
          if (ctx) {
            for (const [id, v] of whistles) if (v.endTimeSec <= ctx.currentTime) whistles.delete(id);
          }
          if (voice) whistles.set(cue.projectileId, voice);
          break;
        }
        case 'origin_zone_plotted':
          playQuiet('radar_ping', buildRadarPing);
          break;
        case 'impact_contact':
          playQuiet('radio_click', buildRadioClick);
          break;
        case 'unit_scoot_started':
          // Emitted for the viewer's own Units only, so an AI Scoot is always silent (ADR-0001).
          playQuiet('unit_scoot', buildUnitScoot);
          break;
        case 'projectile_impacted': {
          // The whistle ends on its impact, also when playback is skipped or fast-forwarded.
          const whistle = whistles.get(cue.projectileId);
          if (whistle && ctx) {
            cutVoice(whistle, ctx.currentTime);
            whistles.delete(cue.projectileId);
          }
          // Loudness depends on ordnance type and camera distance only: never on who fired,
          // and never on whether anything was hit (the cue does not even say).
          const distance = cue.cameraDistanceMeters ?? IMPACT_DEFAULT_DISTANCE_METERS;
          const level = IMPACT_PROFILES[cue.ordnanceType].level * impactDistanceGain(distance);
          const ordnanceType = cue.ordnanceType;
          const chaff = isChaff(ordnanceType);
          play(
            chaff ? 'chaff_burst' : 'impact',
            level,
            chaff
              ? buildChaffBurst
              : (sc, out, t0) => buildImpact(sc, out, t0, ordnanceType),
            impactDistanceCutoffHz(distance),
          );
          break;
        }
        default:
          // `incoming_visible`, `turn_held_fire`, `unit_destroyed` and `unit_scoot_ended` are silent.
          break;
      }
    },

    playInterfaceSound(kind: InterfaceSound): void {
      if (disposed) return;
      playQuiet(`ui_${kind}`, (sc, out, t0) => buildInterfaceSound(sc, out, t0, kind));
    },

    applySettings(next: ClientSettings): void {
      settings = next;
      if (ctx && master) {
        master.gain.setTargetAtTime(masterGainFor(next), ctx.currentTime, 0.015);
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      removeUnlockListeners();
      doc?.removeEventListener('visibilitychange', onVisibilityChange);
      voices = [];
      whistles.clear();
      if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {});
      ctx = null;
      master = null;
      sound = null;
    },
  };
}
