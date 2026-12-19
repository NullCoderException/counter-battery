// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/contracts/client';
import {
  createSettingsStore,
  SETTINGS_STORAGE_KEY,
  type SettingsStorage,
} from '../../src/app/settings-store';

function memoryStorage(initial: Record<string, string> = {}): SettingsStorage & {
  readonly data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('Settings store (issue #77)', () => {
  it('starts from defaults and takes reducedMotion from prefers-reduced-motion', () => {
    const calm = createSettingsStore({ storage: memoryStorage(), prefersReducedMotion: () => false });
    expect(calm.get()).toEqual(DEFAULT_CLIENT_SETTINGS);
    const reduced = createSettingsStore({ storage: memoryStorage(), prefersReducedMotion: () => true });
    expect(reduced.get().reducedMotion).toBe(true);
  });

  it('persists changes across reloads', () => {
    const storage = memoryStorage();
    const first = createSettingsStore({ storage, prefersReducedMotion: () => false });
    first.update({ muted: true, volume: 0.35 });
    first.update({ reducedMotion: true, effectsQuality: 'low' });

    const reloaded = createSettingsStore({ storage, prefersReducedMotion: () => false });
    expect(reloaded.get()).toEqual({
      muted: true,
      volume: 0.35,
      reducedMotion: true,
      effectsQuality: 'low',
      hints: true,
    });
  });

  it('stores the Hints switch and reports which settings were chosen explicitly (issue #81)', () => {
    const storage = memoryStorage();
    const first = createSettingsStore({ storage, prefersReducedMotion: () => false });
    expect(first.get().hints).toBe(true);
    expect(first.isExplicit('hints')).toBe(false);
    first.update({ hints: false });
    expect(first.isExplicit('hints')).toBe(true);
    expect(first.isExplicit('muted')).toBe(false);

    const reloaded = createSettingsStore({ storage, prefersReducedMotion: () => false });
    expect(reloaded.get().hints).toBe(false);
    expect(reloaded.isExplicit('hints')).toBe(true);
  });

  it('keeps following the OS reduced-motion preference until the player overrides it', () => {
    const storage = memoryStorage();
    createSettingsStore({ storage, prefersReducedMotion: () => false }).update({ muted: true });
    // Only the changed field was stored, so a later OS preference change still applies.
    expect(createSettingsStore({ storage, prefersReducedMotion: () => true }).get().reducedMotion).toBe(true);

    createSettingsStore({ storage, prefersReducedMotion: () => true }).update({ reducedMotion: false });
    expect(createSettingsStore({ storage, prefersReducedMotion: () => true }).get().reducedMotion).toBe(false);
  });

  it('works for the session when storage throws on every access', () => {
    const blocked: SettingsStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const store = createSettingsStore({ storage: blocked, prefersReducedMotion: () => false });
    expect(store.get()).toEqual(DEFAULT_CLIENT_SETTINGS);
    expect(() => store.update({ muted: true })).not.toThrow();
    expect(store.get().muted).toBe(true);
  });

  it('works with no storage at all and when window.localStorage itself throws', () => {
    const none = createSettingsStore({ storage: null, prefersReducedMotion: () => false });
    expect(none.update({ volume: 0.5 }).volume).toBe(0.5);

    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError: storage is blocked');
      },
    });
    try {
      const store = createSettingsStore();
      expect(store.get().volume).toBe(DEFAULT_CLIENT_SETTINGS.volume);
      expect(store.update({ muted: true }).muted).toBe(true);
    } finally {
      if (original) Object.defineProperty(window, 'localStorage', original);
    }
  });

  it('ignores corrupt or malformed stored values and clamps volume', () => {
    const corrupt = createSettingsStore({
      storage: memoryStorage({ [SETTINGS_STORAGE_KEY]: '{not json' }),
      prefersReducedMotion: () => false,
    });
    expect(corrupt.get()).toEqual(DEFAULT_CLIENT_SETTINGS);

    const malformed = createSettingsStore({
      storage: memoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({
          muted: 'yes',
          volume: 7,
          effectsQuality: 'ultra',
          bogus: 1,
        }),
      }),
      prefersReducedMotion: () => false,
    });
    expect(malformed.get()).toEqual({ ...DEFAULT_CLIENT_SETTINGS, volume: 1 });
    expect(malformed.update({ volume: -3 }).volume).toBe(0);
  });

  it('notifies subscribers until they unsubscribe', () => {
    const store = createSettingsStore({ storage: null, prefersReducedMotion: () => false });
    const seen: boolean[] = [];
    const off = store.subscribe((s) => seen.push(s.muted));
    store.update({ muted: true });
    off();
    store.update({ muted: false });
    expect(seen).toEqual([true]);
  });
});
