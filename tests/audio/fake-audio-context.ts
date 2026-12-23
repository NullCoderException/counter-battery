/**
 * Minimal fake Web Audio graph for Vitest (issue #60). It records what the engine schedules and
 * lets a test move the audio clock; it synthesises nothing.
 */

export class FakeAudioParam {
  value = 0;
  readonly events: Array<{ readonly method: string; readonly value: number; readonly time: number }> = [];
  private record(method: string, value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time)) {
      throw new Error(`AudioParam.${method} got a non-finite argument`);
    }
    if (method === 'exponentialRampToValueAtTime' && value <= 0) {
      throw new RangeError('exponentialRampToValueAtTime needs a positive target');
    }
    this.events.push({ method, value, time });
    return this;
  }
  setValueAtTime(value: number, time: number): this {
    return this.record('setValueAtTime', value, time);
  }
  linearRampToValueAtTime(value: number, time: number): this {
    return this.record('linearRampToValueAtTime', value, time);
  }
  exponentialRampToValueAtTime(value: number, time: number): this {
    return this.record('exponentialRampToValueAtTime', value, time);
  }
  setTargetAtTime(value: number, time: number, timeConstant: number): this {
    if (!(timeConstant >= 0)) throw new RangeError('setTargetAtTime needs a time constant >= 0');
    return this.record('setTargetAtTime', value, time);
  }
  cancelScheduledValues(time: number): this {
    return this.record('cancelScheduledValues', 0, time);
  }
}

export class FakeNode {
  readonly outputs = new Set<FakeNode>();
  constructor(
    readonly context: FakeAudioContext,
    readonly kind: string,
  ) {}
  connect(dest: FakeNode): FakeNode {
    this.outputs.add(dest);
    return dest;
  }
  disconnect(): void {
    this.outputs.clear();
  }
}

export class FakeGain extends FakeNode {
  readonly gain = new FakeAudioParam();
  constructor(context: FakeAudioContext) {
    super(context, 'gain');
    this.gain.value = 1;
  }
}

export class FakeFilter extends FakeNode {
  type = 'lowpass';
  readonly frequency = new FakeAudioParam();
  readonly Q = new FakeAudioParam();
  constructor(context: FakeAudioContext) {
    super(context, 'filter');
  }
}

export class FakeWaveShaper extends FakeNode {
  curve: Float32Array | null = null;
  oversample = 'none';
  constructor(context: FakeAudioContext) {
    super(context, 'wave-shaper');
  }
}

export class FakeCompressor extends FakeNode {
  readonly threshold = new FakeAudioParam();
  readonly knee = new FakeAudioParam();
  readonly ratio = new FakeAudioParam();
  readonly attack = new FakeAudioParam();
  readonly release = new FakeAudioParam();
  constructor(context: FakeAudioContext) {
    super(context, 'compressor');
  }
}

export class FakeSource extends FakeNode {
  type = 'sine';
  readonly frequency = new FakeAudioParam();
  buffer: unknown = null;
  loop = false;
  startTime: number | null = null;
  stopTime: number | null = null;
  ended = false;
  onended: (() => void) | null = null;
  start(when = 0): void {
    if (this.startTime !== null) throw new Error('source started twice');
    this.startTime = when;
  }
  stop(when = 0): void {
    if (this.startTime === null) throw new Error('source stopped before start');
    this.stopTime = when;
  }
}

export class FakeAudioContext {
  currentTime = 0;
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  readonly sampleRate = 8000;
  readonly destination = new FakeNode(this, 'destination');
  readonly sources: FakeSource[] = [];
  readonly gains: FakeGain[] = [];
  readonly filters: FakeFilter[] = [];
  readonly compressors: FakeCompressor[] = [];
  resumeCalls = 0;
  suspendCalls = 0;

  resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = 'running';
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.state = 'suspended';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
  createGain(): FakeGain {
    const node = new FakeGain(this);
    this.gains.push(node);
    return node;
  }
  createBiquadFilter(): FakeFilter {
    const node = new FakeFilter(this);
    this.filters.push(node);
    return node;
  }
  createWaveShaper(): FakeWaveShaper {
    return new FakeWaveShaper(this);
  }
  createDynamicsCompressor(): FakeCompressor {
    const node = new FakeCompressor(this);
    this.compressors.push(node);
    return node;
  }
  createOscillator(): FakeSource {
    const node = new FakeSource(this, 'oscillator');
    this.sources.push(node);
    return node;
  }
  createBufferSource(): FakeSource {
    const node = new FakeSource(this, 'buffer-source');
    this.sources.push(node);
    return node;
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length);
    return { duration: length / sampleRate, getChannelData: () => data };
  }

  /** Moves the audio clock and fires `onended` for every source whose stop time has passed. */
  advanceTo(timeSec: number): void {
    this.currentTime = timeSec;
    for (const source of this.sources) {
      if (!source.ended && source.stopTime !== null && source.stopTime <= timeSec) {
        source.ended = true;
        source.onended?.();
      }
    }
  }

  /** The master gain: the one gain node wired into the limiter. */
  get master(): FakeGain {
    const limiter = this.compressors[0];
    const master = this.gains.find((g) => limiter !== undefined && g.outputs.has(limiter));
    if (!master) throw new Error('no master gain is connected to a limiter');
    return master;
  }

  /** Voice buses still connected to the master gain. */
  get connectedVoiceBuses(): FakeGain[] {
    const master = this.master;
    return this.gains.filter((g) => g.outputs.has(master));
  }

  /** Earliest scheduled start among all sources, or `null` when nothing was ever scheduled. */
  get earliestSourceStart(): number | null {
    const starts = this.sources.map((s) => s.startTime).filter((t): t is number => t !== null);
    return starts.length > 0 ? Math.min(...starts) : null;
  }
}

export function asAudioContext(fake: FakeAudioContext): AudioContext {
  return fake as unknown as AudioContext;
}
