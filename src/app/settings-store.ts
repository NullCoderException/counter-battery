import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type EffectsQuality,
} from '../contracts/client';

/**
 * Persisted player preferences (issue #77).
 *
 * Only the fields the player has explicitly changed are stored, so `reducedMotion` keeps
 * following the OS `prefers-reduced-motion` setting until the player overrides it. Every
 * storage access is guarded: with `localStorage` blocked or throwing, the store still works
 * for the session and simply does not persist.
 */

export const SETTINGS_STORAGE_KEY = 'counter-battery.settings.v1';

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SettingsStoreOptions {
  /** Injectable for tests. Defaults to `window.localStorage` when it is reachable. */
  readonly storage?: SettingsStorage | null;
  /** Injectable for tests. Defaults to the `prefers-reduced-motion: reduce` media query. */
  readonly prefersReducedMotion?: () => boolean;
}

export interface SettingsStore {
  get(): ClientSettings;
  update(patch: Partial<ClientSettings>): ClientSettings;
  /** True once the player (or the app on their behalf) has stored a value for `key`. */
  isExplicit(key: keyof ClientSettings): boolean;
  subscribe(listener: (settings: ClientSettings) => void): () => void;
}

function resolveDefaultStorage(): SettingsStorage | null {
  try {
    // Merely reading `window.localStorage` throws when storage is blocked.
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function defaultPrefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

function isEffectsQuality(value: unknown): value is EffectsQuality {
  return value === 'low' || value === 'high';
}

/** Keeps only well-typed fields, clamping volume to [0, 1]. Unknown keys are dropped. */
export function sanitizeSettingsPatch(raw: unknown): Partial<ClientSettings> {
  if (typeof raw !== 'object' || raw === null) return {};
  const src = raw as Record<string, unknown>;
  const out: { -readonly [K in keyof ClientSettings]?: ClientSettings[K] } = {};
  if (typeof src.muted === 'boolean') out.muted = src.muted;
  if (typeof src.volume === 'number' && Number.isFinite(src.volume)) {
    out.volume = Math.max(0, Math.min(1, src.volume));
  }
  if (typeof src.reducedMotion === 'boolean') out.reducedMotion = src.reducedMotion;
  if (isEffectsQuality(src.effectsQuality)) out.effectsQuality = src.effectsQuality;
  if (typeof src.hints === 'boolean') out.hints = src.hints;
  return out;
}

export function createSettingsStore(options: SettingsStoreOptions = {}): SettingsStore {
  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();
  const prefersReducedMotion = options.prefersReducedMotion ?? defaultPrefersReducedMotion;

  let overrides: Partial<ClientSettings> = {};
  try {
    const raw = storage?.getItem(SETTINGS_STORAGE_KEY) ?? null;
    if (raw) overrides = sanitizeSettingsPatch(JSON.parse(raw));
  } catch {
    overrides = {};
  }

  const resolve = (): ClientSettings => ({
    ...DEFAULT_CLIENT_SETTINGS,
    reducedMotion: prefersReducedMotion(),
    ...overrides,
  });

  let current = resolve();
  const listeners = new Set<(settings: ClientSettings) => void>();

  return {
    get(): ClientSettings {
      return current;
    },

    update(patch: Partial<ClientSettings>): ClientSettings {
      overrides = { ...overrides, ...sanitizeSettingsPatch(patch) };
      current = resolve();
      try {
        storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(overrides));
      } catch {
        // Storage full or blocked: keep the in-memory value for this session.
      }
      for (const listener of listeners) listener(current);
      return current;
    },

    isExplicit(key: keyof ClientSettings): boolean {
      return overrides[key] !== undefined;
    },

    subscribe(listener: (settings: ClientSettings) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
