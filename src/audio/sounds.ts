/**
 * Procedural sound recipes (issues #60 and #82). Zero assets: every sound is built from oscillators and
 * one shared white-noise buffer, scheduled on the Web Audio clock from the moment its cue arrives.
 *
 * Each recipe wires its nodes into `out` and returns the scheduled sources, already started and
 * stopped, so the engine can count the voice and cut it short if the voice cap needs the slot.
 * All tuning numbers live here so the owner can adjust a sound without touching the engine.
 */

import type { InterfaceSound } from '../contracts/client';
import type { OrdnanceType } from '../contracts/sim';

export type SoundKind =
  | 'howitzer_discharge'
  | 'mlrs_ignition'
  | 'impact'
  | 'incoming_whistle'
  | 'radar_ping'
  | 'radio_click'
  | 'unit_scoot'
  | `ui_${InterfaceSound}`;

export interface SoundContext {
  readonly ctx: BaseAudioContext;
  readonly noise: AudioBuffer;
  /** Returns a value in [0, 1). Used only for small per-voice variation, never for timing. */
  readonly random: () => number;
}

export interface BuiltSound {
  readonly sources: readonly AudioScheduledSourceNode[];
  readonly durationSec: number;
}

/** Silence floor (-60 dB) for exponential ramps, which cannot reach zero. */
const FLOOR = 0.001;

/** Per-ordnance impact character. `size` 1 is the 155 mm shell; smaller is lighter and shorter. */
export const IMPACT_PROFILES: Readonly<Record<OrdnanceType, { readonly size: number; readonly level: number }>> = {
  howitzer_shell_155mm: { size: 1, level: 1 },
  mlrs_rocket: { size: 0.55, level: 0.6 },
};

/** Bus levels for the launch sounds (impacts use `IMPACT_PROFILES[...].level`). */
export const LAUNCH_LEVELS = {
  howitzer_discharge: 0.75,
  mlrs_ignition: 0.6,
} as const;

/** Distance at which an impact has lost half its loudness. */
export const IMPACT_REFERENCE_DISTANCE_METERS = 220;
/** A far impact stays audible: it is still the confirmation that the shot landed. */
export const IMPACT_MIN_DISTANCE_GAIN = 0.3;
/** Used when a cue carries no camera distance (test doubles, the soundboard default). */
export const IMPACT_DEFAULT_DISTANCE_METERS = 150;

/** Loudness factor in [IMPACT_MIN_DISTANCE_GAIN, 1] for an impact `distanceMeters` from the camera. */
export function impactDistanceGain(distanceMeters: number): number {
  const d = Number.isFinite(distanceMeters) ? Math.max(0, distanceMeters) : IMPACT_DEFAULT_DISTANCE_METERS;
  const ratio = d / IMPACT_REFERENCE_DISTANCE_METERS;
  return Math.max(IMPACT_MIN_DISTANCE_GAIN, 1 / (1 + ratio * ratio));
}

/** Low-pass cutoff for an impact: air eats the highs, so far impacts are duller as well as quieter. */
export function impactDistanceCutoffHz(distanceMeters: number): number {
  const d = Number.isFinite(distanceMeters) ? Math.max(0, distanceMeters) : IMPACT_DEFAULT_DISTANCE_METERS;
  const t = Math.min(1, d / 600);
  return 9000 * Math.pow(900 / 9000, t);
}

function envelope(
  param: AudioParam,
  t0: number,
  peak: number,
  attackSec: number,
  endSec: number,
): void {
  param.setValueAtTime(FLOOR, t0);
  param.linearRampToValueAtTime(peak, t0 + attackSec);
  param.exponentialRampToValueAtTime(FLOOR, t0 + endSec);
}

function sweep(param: AudioParam, t0: number, fromHz: number, toHz: number, overSec: number): void {
  param.setValueAtTime(fromHz, t0);
  param.exponentialRampToValueAtTime(toHz, t0 + overSec);
}

function tone(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  type: OscillatorType,
  fromHz: number,
  toHz: number,
  sweepSec: number,
  peak: number,
  attackSec: number,
  endSec: number,
): AudioScheduledSourceNode {
  const osc = sc.ctx.createOscillator();
  osc.type = type;
  sweep(osc.frequency, t0, fromHz, toHz, sweepSec);
  const gain = sc.ctx.createGain();
  envelope(gain.gain, t0, peak, attackSec, endSec);
  osc.connect(gain);
  gain.connect(out);
  osc.start(t0);
  osc.stop(t0 + endSec + 0.02);
  return osc;
}

function noise(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  filterType: BiquadFilterType,
  fromHz: number,
  toHz: number,
  sweepSec: number,
  q: number,
  peak: number,
  attackSec: number,
  endSec: number,
): AudioScheduledSourceNode {
  const src = sc.ctx.createBufferSource();
  src.buffer = sc.noise;
  src.loop = true;
  const filter = sc.ctx.createBiquadFilter();
  filter.type = filterType;
  filter.Q.value = q;
  if (fromHz === toHz) {
    filter.frequency.setValueAtTime(fromHz, t0);
  } else {
    sweep(filter.frequency, t0, fromHz, toHz, sweepSec);
  }
  const gain = sc.ctx.createGain();
  envelope(gain.gain, t0, peak, attackSec, endSec);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(out);
  // A random offset into the shared buffer keeps simultaneous voices from being identical.
  src.start(t0, sc.random() * Math.max(0, sc.noise.duration - 0.05));
  src.stop(t0 + endSec + 0.02);
  return src;
}

/** Howitzer discharge: low thump, a sharp transient crack, and a short blast body. */
export function buildHowitzerDischarge(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const pitch = 0.94 + sc.random() * 0.12;
  const sources = [
    tone(sc, out, t0, 'sine', 120 * pitch, 36 * pitch, 0.22, 1.0, 0.004, 0.7),
    noise(sc, out, t0, 'highpass', 2200, 2200, 0, 0.7, 0.55, 0.001, 0.07),
    noise(sc, out, t0, 'lowpass', 900, 150, 0.3, 0.7, 0.6, 0.004, 0.45),
  ];
  return { sources, durationSec: 0.72 };
}

/** One MLRS rocket leaving the rail: ignition pop, rising whoosh, and a short low roar. */
export function buildMlrsIgnition(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const pitch = 0.85 + sc.random() * 0.3;
  const sources = [
    tone(sc, out, t0, 'triangle', 180 * pitch, 70 * pitch, 0.08, 0.5, 0.003, 0.12),
    noise(sc, out, t0, 'bandpass', 420 * pitch, 2600 * pitch, 0.5, 1.2, 1.8, 0.05, 0.8),
    noise(sc, out, t0, 'lowpass', 260, 260, 0, 0.7, 1.4, 0.03, 0.6),
  ];
  return { sources, durationSec: 0.82 };
}

/** Impact: boom, low rumble, and a short noise tail. `size` comes from the ordnance type only. */
export function buildImpact(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  ordnanceType: OrdnanceType,
): BuiltSound {
  const { size } = IMPACT_PROFILES[ordnanceType];
  const pitch = 0.92 + sc.random() * 0.16;
  const rumbleEnd = 1.0 + 1.2 * size;
  const sources = [
    tone(sc, out, t0, 'sine', (95 - 30 * size) * pitch, 30, 0.35, 1.0, 0.003, 0.5 + 0.5 * size),
    noise(sc, out, t0, 'lowpass', 110, 110, 0, 0.7, 3.0, 0.04, rumbleEnd),
    noise(sc, out, t0, 'bandpass', 1400 * pitch, 350, 0.3, 0.7, 0.45, 0.002, 0.3 + 0.15 * size),
  ];
  return { sources, durationSec: rumbleEnd + 0.02 };
}

// ---------------------------------------------------------------------------
// Issue #82: incoming whistle, intel cues and interface sounds
// ---------------------------------------------------------------------------

/**
 * Per-ordnance whistle character. The pitch falls from `fromHz` to `toHz` across the visible
 * window, whatever its length, so the glide says nothing about the hidden part of the flight.
 */
export const WHISTLE_PROFILES: Readonly<
  Record<OrdnanceType, { readonly fromHz: number; readonly toHz: number; readonly level: number; readonly hiss: number }>
> = {
  howitzer_shell_155mm: { fromHz: 1700, toHz: 620, level: 0.4, hiss: 0.25 },
  mlrs_rocket: { fromHz: 2300, toHz: 1000, level: 0.22, hiss: 0.6 },
};

/** Used when a `projectile_visible` cue carries no window length (test doubles). */
export const WHISTLE_DEFAULT_WINDOW_SEC = 0.9;
export const WHISTLE_MIN_WINDOW_SEC = 0.05;
/** Safety bound only: the sim's terminal window is far shorter than this. */
export const WHISTLE_MAX_WINDOW_SEC = 3;
/** Release after the whistle's scheduled end, which is the impact. */
const WHISTLE_RELEASE_SEC = 0.04;

/** Bus levels for the intel cues, the Scoot cue and the interface sounds. All well under an impact. */
export const QUIET_LEVELS = {
  radar_ping: 0.22,
  radio_click: 0.2,
  unit_scoot: 0.14,
  ui_unit_select: 0.12,
  ui_mode_toggle: 0.1,
  ui_fire_confirm: 0.14,
} as const;

/** The whistle length for a visible window: the window itself, bounded for safety. */
export function whistleDurationSec(visibleWindowSec: number | undefined): number {
  const w =
    visibleWindowSec !== undefined && Number.isFinite(visibleWindowSec)
      ? visibleWindowSec
      : WHISTLE_DEFAULT_WINDOW_SEC;
  return Math.max(WHISTLE_MIN_WINDOW_SEC, Math.min(WHISTLE_MAX_WINDOW_SEC, w));
}

/** Gain that swells from near silence to `peak` at `t0 + durationSec`, then releases quickly. */
function swell(param: AudioParam, t0: number, peak: number, durationSec: number): void {
  const onset = Math.min(0.06, durationSec * 0.3);
  param.setValueAtTime(FLOOR, t0);
  param.linearRampToValueAtTime(peak * 0.45, t0 + onset);
  param.linearRampToValueAtTime(peak, t0 + durationSec);
  param.setTargetAtTime(0, t0 + durationSec, WHISTLE_RELEASE_SEC / 5);
}

/**
 * Incoming whistle: a pitch-dropping whine that fills the visible terminal window and ends on the
 * impact. `durationSec` is the visible window; nothing else about the flight reaches this recipe.
 */
export function buildIncomingWhistle(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  ordnanceType: OrdnanceType,
  durationSec: number,
): BuiltSound {
  const { fromHz, toHz, hiss } = WHISTLE_PROFILES[ordnanceType];
  const pitch = 0.96 + sc.random() * 0.08;
  const stopAt = t0 + durationSec + WHISTLE_RELEASE_SEC;
  const sources: AudioScheduledSourceNode[] = [];

  // Two slightly detuned partials give the whine its uneasy beating.
  for (const [type, detune, peak] of [
    ['sine', 1, 0.8],
    ['triangle', 1.013, 0.3],
  ] as const) {
    const osc = sc.ctx.createOscillator();
    osc.type = type;
    sweep(osc.frequency, t0, fromHz * pitch * detune, toHz * pitch * detune, durationSec);
    const gain = sc.ctx.createGain();
    swell(gain.gain, t0, peak, durationSec);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t0);
    osc.stop(stopAt);
    sources.push(osc);
  }

  // Air rush that follows the pitch down.
  const src = sc.ctx.createBufferSource();
  src.buffer = sc.noise;
  src.loop = true;
  const filter = sc.ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = 5;
  sweep(filter.frequency, t0, fromHz * pitch, toHz * pitch, durationSec);
  const gain = sc.ctx.createGain();
  swell(gain.gain, t0, 2.2 * hiss, durationSec);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(out);
  src.start(t0, sc.random() * Math.max(0, sc.noise.duration - 0.05));
  src.stop(stopAt);
  sources.push(src);

  return { sources, durationSec: durationSec + WHISTLE_RELEASE_SEC };
}

/** New Origin Zone: a soft radar ping, one clear tone with a faint octave above it. */
export function buildRadarPing(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const sources = [
    tone(sc, out, t0, 'sine', 1250, 1240, 0.5, 1.0, 0.004, 0.55),
    tone(sc, out, t0, 'sine', 2500, 2480, 0.25, 0.15, 0.004, 0.25),
  ];
  return { sources, durationSec: 0.57 };
}

/** New Impact Contact: a radio click, key-down tick then a short squelch tail. */
export function buildRadioClick(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const sources = [
    noise(sc, out, t0, 'bandpass', 1800, 1800, 0, 1.2, 1.0, 0.001, 0.03),
    tone(sc, out, t0, 'sine', 900, 880, 0.03, 0.25, 0.002, 0.04),
    noise(sc, out, t0 + 0.055, 'bandpass', 2600, 2600, 0, 2, 0.45, 0.001, 0.05),
  ];
  return { sources, durationSec: 0.13 };
}

/** A friendly Unit starting its Scoot: a short, low engine rev. */
export function buildUnitScoot(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const sources = [
    tone(sc, out, t0, 'triangle', 78, 128, 0.3, 1.0, 0.03, 0.38),
    noise(sc, out, t0, 'lowpass', 320, 320, 0, 0.7, 0.9, 0.04, 0.32),
  ];
  return { sources, durationSec: 0.4 };
}

/** Interface sounds: short, quiet, and distinct enough to tell apart without looking. */
export function buildInterfaceSound(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  kind: InterfaceSound,
): BuiltSound {
  switch (kind) {
    case 'unit_select':
      // One rising blip.
      return { sources: [tone(sc, out, t0, 'sine', 660, 880, 0.05, 1.0, 0.003, 0.08)], durationSec: 0.1 };
    case 'mode_toggle':
      // Two quick ticks, low then high.
      return {
        sources: [
          tone(sc, out, t0, 'triangle', 520, 520, 0.03, 1.0, 0.002, 0.04),
          tone(sc, out, t0 + 0.055, 'triangle', 700, 700, 0.03, 1.0, 0.002, 0.045),
        ],
        durationSec: 0.12,
      };
    case 'fire_confirm':
      // A firm low clack: the order is in.
      return {
        sources: [
          tone(sc, out, t0, 'triangle', 220, 160, 0.07, 1.0, 0.002, 0.09),
          noise(sc, out, t0, 'highpass', 3000, 3000, 0, 0.7, 0.5, 0.001, 0.02),
        ],
        durationSec: 0.11,
      };
  }
}
