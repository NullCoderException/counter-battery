import type { PrngState } from '../contracts/sim';

export interface Prng {
  next(): number;
  nextUint32(): number;
  getState(): PrngState;
}

/** Deterministic 32-bit FNV-1a hash for string seeds. */
export function normalizeSeed(seed: number | string): number {
  if (typeof seed === 'number') {
    return Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 0;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function splitMix32Step(state: { value: number }): number {
  state.value = (state.value + 0x9e3779b9) >>> 0;
  let t = state.value;
  t = Math.imul(t ^ (t >>> 16), 0x21f0aaad);
  t = Math.imul(t ^ (t >>> 15), 0x735a2d97);
  return (t ^ (t >>> 15)) >>> 0;
}

export function restorePrng(initialState: PrngState): Prng {
  let a = initialState[0] >>> 0;
  let b = initialState[1] >>> 0;
  let c = initialState[2] >>> 0;
  let d = initialState[3] >>> 0;

  const nextUint32 = (): number => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };

  return {
    nextUint32,
    next(): number {
      return nextUint32() / 4294967296;
    },
    getState(): PrngState {
      return [a >>> 0, b >>> 0, c >>> 0, d >>> 0];
    },
  };
}

export function createPrng(seed: number | string): Prng {
  const mixState = { value: normalizeSeed(seed) };
  const prng = restorePrng([
    splitMix32Step(mixState),
    splitMix32Step(mixState),
    splitMix32Step(mixState),
    splitMix32Step(mixState),
  ]);
  for (let i = 0; i < 15; i += 1) {
    prng.nextUint32();
  }
  return prng;
}
