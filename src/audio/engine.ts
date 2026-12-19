/**
 * Procedural audio engine (issue #60, ADR-0004).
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

import type { AudioEngine, ClientSettings, PlaybackCue } from '../contracts/client';
import { DEFAULT_CLIENT_SETTINGS } from '../contracts/client';
import {
  IMPACT_DEFAULT_DISTANCE_METERS,
  IMPACT_PROFILES,
  LAUNCH_LEVELS,
  buildHowitzerDischarge,
  buildImpact,
  buildMlrsIgnition,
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

export interface VoiceTraceEvent {
  readonly kind: SoundKind;
  /** Audio-clock time the voice starts at. */
  readonly startTimeSec: number;
  /** Bus level after ordnance and distance scaling, before master volume. */
  readonly level: number;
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

  const stealOldestVoice = (now: number): void => {
    const stolen = voices.shift();
    if (!stolen) return;
    stolen.bus.gain.cancelScheduledValues(now);
    stolen.bus.gain.setTargetAtTime(0, now, STEAL_FADE_SEC / 5);
    for (const source of stolen.sources) {
      try {
        source.stop(now + STEAL_FADE_SEC);
      } catch {
        // Already stopped.
      }
    }
  };

  const play = (
    kind: SoundKind,
    level: number,
    build: (sc: SoundContext, out: AudioNode, t0: number) => BuiltSound,
    lowpassHz?: number,
  ): void => {
    // Muted or hidden: skip the voice entirely. Scheduling against a suspended clock would
    // replay every skipped sound at once when the tab comes back.
    if (!ctx || !master || !sound || settings.muted || isHidden()) return;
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

    voices.push({ bus, sources: built.sources, endTimeSec: now + built.durationSec });
    options.onVoice?.({ kind, startTimeSec: now, level });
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
          } else {
            play('howitzer_discharge', LAUNCH_LEVELS.howitzer_discharge, buildHowitzerDischarge);
          }
          break;
        case 'projectile_impacted': {
          // Loudness depends on ordnance type and camera distance only: never on who fired,
          // and never on whether anything was hit (the cue does not even say).
          const distance = cue.cameraDistanceMeters ?? IMPACT_DEFAULT_DISTANCE_METERS;
          const level = IMPACT_PROFILES[cue.ordnanceType].level * impactDistanceGain(distance);
          const ordnanceType = cue.ordnanceType;
          play(
            'impact',
            level,
            (sc, out, t0) => buildImpact(sc, out, t0, ordnanceType),
            impactDistanceCutoffHz(distance),
          );
          break;
        }
        default:
          // Every other cue is silent in this ticket (incoming whistle and UI sounds are #82).
          break;
      }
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
      if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {});
      ctx = null;
      master = null;
      sound = null;
    },
  };
}
