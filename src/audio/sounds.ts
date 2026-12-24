/**
 * Procedural sound recipes (issues #60, #82 and #108). Zero assets: every sound is built from oscillators and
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
  | 'chaff_launch'
  | 'chaff_burst'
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
/** RMS of the shared noise buffer (uniform in [-1, 1]). */
const WHITE_NOISE_RMS = 1 / Math.sqrt(3);

/** Per-ordnance impact character. `size` 1 is the 155 mm shell; smaller is lighter and shorter. */
export const IMPACT_PROFILES: Readonly<Record<OrdnanceType, { readonly size: number; readonly level: number }>> = {
  howitzer_shell_155mm: { size: 1, level: 1 },
  mlrs_rocket: { size: 0.55, level: 0.6 },
  howitzer_chaff_155mm: { size: 0.3, level: 0.5 },
};

/** Bus levels for the launch sounds (impacts use `IMPACT_PROFILES[...].level`). */
export const LAUNCH_LEVELS = {
  howitzer_discharge: 0.75,
  mlrs_ignition: 0.5,
  chaff_launch: 0.5,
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

/** Peaks, drops quickly to `peak * settleTo` at `settleSec`, then takes until `endSec` to die away. */
function surge(
  param: AudioParam,
  t0: number,
  peak: number,
  attackSec: number,
  settleTo: number,
  settleSec: number,
  endSec: number,
): void {
  param.setValueAtTime(FLOOR, t0);
  param.linearRampToValueAtTime(peak, t0 + attackSec);
  param.exponentialRampToValueAtTime(peak * settleTo, t0 + settleSec);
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

interface NoiseLayer {
  readonly filterType: BiquadFilterType;
  readonly fromHz: number;
  readonly toHz: number;
  /** How long the filter takes to travel from `fromHz` to `toHz`. */
  readonly sweepSec: number;
  readonly q: number;
  /** Turbulence: random loudness flutter. `depth` is its RMS size relative to the layer. */
  readonly flutter?: { readonly rateHz: number; readonly depth: number };
  readonly stopSec: number;
  readonly shape: (gain: AudioParam) => void;
}

function noiseSource(sc: SoundContext, t0: number, stopSec: number): AudioBufferSourceNode {
  const src = sc.ctx.createBufferSource();
  src.buffer = sc.noise;
  src.loop = true;
  // A random offset into the shared buffer keeps simultaneous voices from being identical.
  src.start(t0, sc.random() * Math.max(0, sc.noise.duration - 0.05));
  src.stop(t0 + stopSec);
  return src;
}

/** Filtered noise with its own loudness shape, optionally roughened by a second, slow noise. */
function noiseLayer(sc: SoundContext, out: AudioNode, t0: number, layer: NoiseLayer): AudioScheduledSourceNode[] {
  const src = noiseSource(sc, t0, layer.stopSec);
  const sources: AudioScheduledSourceNode[] = [src];
  const filter = sc.ctx.createBiquadFilter();
  filter.type = layer.filterType;
  filter.Q.value = layer.q;
  if (layer.fromHz === layer.toHz) {
    filter.frequency.setValueAtTime(layer.fromHz, t0);
  } else {
    sweep(filter.frequency, t0, layer.fromHz, layer.toHz, layer.sweepSec);
  }
  const gain = sc.ctx.createGain();
  layer.shape(gain.gain);
  src.connect(filter);
  filter.connect(gain);

  if (layer.flutter) {
    const { rateHz, depth } = layer.flutter;
    const wobbleSrc = noiseSource(sc, t0, layer.stopSec);
    const wobbleFilter = sc.ctx.createBiquadFilter();
    wobbleFilter.type = 'lowpass';
    wobbleFilter.frequency.value = rateHz;
    // Low-passing white noise this hard leaves very little of it, so scale it back up to `depth`.
    const leftoverRms = WHITE_NOISE_RMS * Math.sqrt(rateHz / (sc.ctx.sampleRate / 2));
    const wobbleDepth = sc.ctx.createGain();
    wobbleDepth.gain.value = depth / leftoverRms;
    const wobble = sc.ctx.createGain();
    wobbleSrc.connect(wobbleFilter);
    wobbleFilter.connect(wobbleDepth);
    wobbleDepth.connect(wobble.gain);
    gain.connect(wobble);
    wobble.connect(out);
    sources.push(wobbleSrc);
  } else {
    gain.connect(out);
  }
  return sources;
}

/** A single noise burst with the plain attack-and-decay envelope. */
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
  flutter?: NoiseLayer['flutter'],
): AudioScheduledSourceNode[] {
  return noiseLayer(sc, out, t0, {
    filterType,
    fromHz,
    toHz,
    sweepSec,
    q,
    stopSec: endSec + 0.02,
    shape: (gain) => envelope(gain, t0, peak, attackSec, endSec),
    ...(flutter ? { flutter } : {}),
  });
}

/** Loudest input the saturation curve can take before it clips flat. */
const SATURATION_RANGE = 6;
const SATURATION_CURVE = Float32Array.from({ length: 2049 }, (_, i) =>
  Math.tanh(((i / 2048) * 2 - 1) * SATURATION_RANGE),
);

/**
 * Soft saturation in front of `out`. It gives the deep layers overtones that small speakers can
 * play, packs the layers into one dense blast, and keeps a voice inside [-1, 1] before its level.
 */
function saturate(sc: SoundContext, out: AudioNode): AudioNode {
  const input = sc.ctx.createGain();
  input.gain.value = 1 / SATURATION_RANGE;
  const shaper = sc.ctx.createWaveShaper();
  shaper.curve = SATURATION_CURVE;
  shaper.oversample = '2x';
  input.connect(shaper);
  shaper.connect(out);
  return input;
}

/** Howitzer discharge: a noise crack, a saturated low blast, and a rumble rolling away. */
export function buildHowitzerDischarge(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const pitch = 0.94 + sc.random() * 0.12;
  const blast = saturate(sc, out);
  const sources = [
    // Body: a deep thump under a wide blast that darkens as it opens.
    tone(sc, blast, t0, 'sine', 150 * pitch, 38 * pitch, 0.16, 1.7, 0.003, 0.75),
    ...noise(sc, blast, t0, 'lowpass', 4500 * pitch, 260, 0.5, 0.7, 2.8, 0.002, 0.8),
    // Crack: the muzzle report, noise only.
    ...noise(sc, blast, t0, 'highpass', 1500, 1500, 0, 0.7, 2.6, 0.001, 0.16),
    // Tail: the report rolling across the valley.
    ...noiseLayer(sc, blast, t0, {
      filterType: 'lowpass',
      fromHz: 650,
      toHz: 140,
      sweepSec: 1.4,
      q: 0.7,
      flutter: { rateHz: 9, depth: 0.35 },
      stopSec: 1.92,
      shape: (gain) => surge(gain, t0, 2.6, 0.06, 0.3, 0.9, 1.9),
    }),
  ];
  return { sources, durationSec: 1.92 };
}

/**
 * One MLRS rocket leaving the rail: a high-pressure hiss, a tearing mid-band roar, and a longer
 * low rumble. The hiss surges and then settles, so a Salvo ripples rocket by rocket; there is no
 * tone and no instant attack, which is what made the old one read as a drum.
 */
export function buildMlrsIgnition(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const pitch = 0.86 + sc.random() * 0.28;
  const roar = saturate(sc, out);
  const sources = [
    // Hiss: the "shhh" of the motor lighting.
    ...noiseLayer(sc, roar, t0, {
      filterType: 'bandpass',
      fromHz: 6000 * pitch,
      toHz: 3200 * pitch,
      sweepSec: 0.9,
      q: 0.8,
      flutter: { rateHz: 45, depth: 0.2 },
      stopSec: 1.12,
      shape: (gain) => surge(gain, t0, 0.95, 0.018, 0.2, 0.2, 1.1),
    }),
    // Tear: fast, deep flutter on the mid band is the crackle of the exhaust.
    ...noiseLayer(sc, roar, t0, {
      filterType: 'bandpass',
      fromHz: 1900 * pitch,
      toHz: 650 * pitch,
      sweepSec: 1.2,
      q: 0.9,
      flutter: { rateHz: 90, depth: 0.5 },
      stopSec: 1.42,
      shape: (gain) => surge(gain, t0, 3.0, 0.035, 0.28, 0.26, 1.4),
    }),
    // Rumble: outlasts the rest.
    ...noiseLayer(sc, roar, t0, {
      filterType: 'lowpass',
      fromHz: 300,
      toHz: 120,
      sweepSec: 1.6,
      q: 0.7,
      flutter: { rateHz: 12, depth: 0.3 },
      stopSec: 2.22,
      shape: (gain) => surge(gain, t0, 3.4, 0.09, 0.35, 1.0, 2.2),
    }),
  ];
  return { sources, durationSec: 2.22 };
}

/** A Chaff round leaving the barrel (issue #107): a hollow canister pop, lighter than a shell, and a hiss. */
export function buildChaffLaunch(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const pitch = 0.95 + sc.random() * 0.1;
  const body = saturate(sc, out);
  const sources = [
    tone(sc, body, t0, 'sine', 310 * pitch, 95 * pitch, 0.09, 1.5, 0.002, 0.26),
    ...noise(sc, body, t0, 'bandpass', 1100 * pitch, 500, 0.12, 0.9, 2.2, 0.002, 0.2),
    ...noise(sc, body, t0 + 0.05, 'highpass', 3600, 2400, 0.5, 0.7, 0.7, 0.04, 0.6, {
      rateHz: 30,
      depth: 0.25,
    }),
  ];
  return { sources, durationSec: 0.67 };
}

/** The canister opening over the guns: a dry pop, then foil hissing down as the cloud spreads. */
export function buildChaffBurst(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const pitch = 0.95 + sc.random() * 0.1;
  const body = saturate(sc, out);
  const sources = [
    tone(sc, body, t0, 'triangle', 520 * pitch, 170 * pitch, 0.06, 1.2, 0.001, 0.14),
    ...noise(sc, body, t0, 'bandpass', 2200 * pitch, 900, 0.08, 0.8, 2.4, 0.001, 0.12),
    ...noiseLayer(sc, body, t0, {
      filterType: 'bandpass',
      fromHz: 7200 * pitch,
      toHz: 4200 * pitch,
      sweepSec: 1.5,
      q: 0.8,
      flutter: { rateHz: 22, depth: 0.45 },
      stopSec: 1.72,
      shape: (gain) => surge(gain, t0 + 0.03, 1.5, 0.08, 0.4, 0.6, 1.65),
    }),
  ];
  return { sources, durationSec: 1.72 };
}

/** Impact: crack, saturated blast, falling debris, and a long rumble. `size` comes from the ordnance type only. */
export function buildImpact(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  ordnanceType: OrdnanceType,
): BuiltSound {
  const { size } = IMPACT_PROFILES[ordnanceType];
  const pitch = 0.92 + sc.random() * 0.16;
  const rumbleEnd = 1.2 + 1.4 * size;
  const blast = saturate(sc, out);
  const sources = [
    // Body.
    tone(sc, blast, t0, 'sine', (170 - 50 * size) * pitch, 30, 0.3, 2.0, 0.003, 0.5 + 0.6 * size),
    ...noise(sc, blast, t0, 'lowpass', 3800 * pitch, 200, 0.55, 0.7, 3.2, 0.003, 0.45 + 0.45 * size),
    // Crack.
    ...noise(sc, blast, t0, 'highpass', 1200, 1200, 0, 0.7, 2.4, 0.001, 0.14),
    // Debris thrown up and pattering down.
    ...noise(sc, blast, t0, 'bandpass', 1500 * pitch, 500, 0.9, 0.8, 0.9, 0.12, 0.7 + 0.7 * size, {
      rateHz: 28,
      depth: 0.5,
    }),
    // Rumble tail.
    ...noiseLayer(sc, blast, t0, {
      filterType: 'lowpass',
      fromHz: 320,
      toHz: 100,
      sweepSec: rumbleEnd * 0.7,
      q: 0.7,
      flutter: { rateHz: 8, depth: 0.35 },
      stopSec: rumbleEnd + 0.02,
      shape: (gain) => surge(gain, t0, 3.8, 0.04, 0.3, rumbleEnd * 0.45, rumbleEnd),
    }),
  ];
  return { sources, durationSec: rumbleEnd + 0.02 };
}

// ---------------------------------------------------------------------------
// Issue #82: incoming whistle, intel cues and interface sounds
// ---------------------------------------------------------------------------

/**
 * Per-ordnance whistle character. The centre of the rushing band falls from `fromHz` to `toHz`
 * across the visible window, whatever its length, so the fall says nothing about the hidden part
 * of the flight. `tearHz` is how fast the rush flutters: a shell tumbles air, a rocket rips it.
 */
export const WHISTLE_PROFILES: Readonly<
  Record<OrdnanceType, { readonly fromHz: number; readonly toHz: number; readonly level: number; readonly tearHz: number }>
> = {
  howitzer_shell_155mm: { fromHz: 2400, toHz: 480, level: 0.6, tearHz: 26 },
  mlrs_rocket: { fromHz: 4200, toHz: 1100, level: 0.34, tearHz: 60 },
  howitzer_chaff_155mm: { fromHz: 2400, toHz: 480, level: 0.6, tearHz: 26 },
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

/** Gain that climbs from a murmur to `peak` at `t0 + durationSec`, then releases quickly. */
function swell(param: AudioParam, t0: number, peak: number, durationSec: number): void {
  const onset = Math.min(0.06, durationSec * 0.3);
  param.setValueAtTime(FLOOR, t0);
  param.linearRampToValueAtTime(peak * 0.14, t0 + onset);
  param.exponentialRampToValueAtTime(peak, t0 + durationSec);
  param.setTargetAtTime(0, t0 + durationSec, WHISTLE_RELEASE_SEC / 5);
}

/**
 * Incoming whistle: turbulent air, not a tone. Bands of noise fall in pitch and rise in level
 * across the visible terminal window and end on the impact. `durationSec` is the visible window;
 * nothing else about the flight reaches this recipe.
 */
export function buildIncomingWhistle(
  sc: SoundContext,
  out: AudioNode,
  t0: number,
  ordnanceType: OrdnanceType,
  durationSec: number,
): BuiltSound {
  const { fromHz, toHz, tearHz } = WHISTLE_PROFILES[ordnanceType];
  const pitch = 0.94 + sc.random() * 0.12;
  const rush = saturate(sc, out);
  const band = (scale: number, q: number, peak: number, depth: number): AudioScheduledSourceNode[] =>
    noiseLayer(sc, rush, t0, {
      filterType: 'bandpass',
      fromHz: fromHz * pitch * scale,
      toHz: toHz * pitch * scale,
      sweepSec: durationSec,
      q,
      flutter: { rateHz: tearHz, depth },
      stopSec: durationSec + WHISTLE_RELEASE_SEC,
      shape: (gain) => swell(gain, t0, peak, durationSec),
    });
  const sources = [
    // The rush itself: wide enough that no single pitch stands out.
    ...band(1, 1.3, 3.2, 0.35),
    // A narrower edge, still noise, that lets the ear follow the fall.
    ...band(1.5, 4.5, 1.6, 0.25),
    // The weight of the projectile arriving underneath.
    ...band(0.4, 0.9, 2.6, 0.4),
  ];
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
    ...noise(sc, out, t0, 'bandpass', 1800, 1800, 0, 1.2, 1.0, 0.001, 0.03),
    tone(sc, out, t0, 'sine', 900, 880, 0.03, 0.25, 0.002, 0.04),
    ...noise(sc, out, t0 + 0.055, 'bandpass', 2600, 2600, 0, 2, 0.45, 0.001, 0.05),
  ];
  return { sources, durationSec: 0.13 };
}

/** A friendly Unit starting its Scoot: a short, low engine rev. */
export function buildUnitScoot(sc: SoundContext, out: AudioNode, t0: number): BuiltSound {
  const sources = [
    tone(sc, out, t0, 'triangle', 78, 128, 0.3, 1.0, 0.03, 0.38),
    ...noise(sc, out, t0, 'lowpass', 320, 320, 0, 0.7, 0.9, 0.04, 0.32),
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
          ...noise(sc, out, t0, 'highpass', 3000, 3000, 0, 0.7, 0.5, 0.001, 0.02),
        ],
        durationSec: 0.11,
      };
  }
}
