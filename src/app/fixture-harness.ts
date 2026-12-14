import {
  DEFAULT_DIFFICULTY_PRESET,
  type AimSolution,
  type BattlefieldArchetype,
  type MatchConfig,
} from '../contracts/sim';
import { DEFAULT_WALKING_SKELETON_AIM } from './session-state';

export interface ResolvedFixture {
  readonly name: string | null;
  readonly matchConfig: MatchConfig;
  readonly initialAim: AimSolution;
  readonly autoFireOnMount: boolean;
}

const VALID_ARCHETYPES: ReadonlySet<string> = new Set<BattlefieldArchetype>([
  'central_ridge_passes',
  'twin_ridges_valley',
  'rolling_highlands',
]);

function parseQueryParams(search: string): URLSearchParams {
  if (!search) return new URLSearchParams();
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
}

export function parseFixtureName(search: string): string | null {
  const raw = parseQueryParams(search).get('fixture');
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseSeedParam(params: URLSearchParams, fallback: number): number | string {
  const raw = params.get('seed');
  if (!raw || raw.trim().length === 0) return fallback;
  const trimmed = raw.trim();
  if (/^-?\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) return num;
  }
  return trimmed;
}

function parseArchetypeParam(params: URLSearchParams): BattlefieldArchetype | undefined {
  const raw = params.get('archetype')?.trim();
  if (raw && VALID_ARCHETYPES.has(raw)) {
    return raw as BattlefieldArchetype;
  }
  return undefined;
}

export function resolveFixture(search: string, overrideConfig?: MatchConfig): ResolvedFixture {
  const params = parseQueryParams(search);
  const name = parseFixtureName(search);

  if (overrideConfig) {
    return {
      name,
      matchConfig: overrideConfig,
      initialAim: DEFAULT_WALKING_SKELETON_AIM,
      autoFireOnMount: false,
    };
  }

  const seedOverride = parseSeedParam(params, 33);
  const archetypeOverride = parseArchetypeParam(params);

  switch (name) {
    case 'two-unit-battery':
      return {
        name,
        matchConfig: {
          seed: 35,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          flatTerrain: true,
        },
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'walking-skeleton-crater':
      return {
        name,
        matchConfig: {
          seed: 32,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          flatTerrain: true,
        },
        initialAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 48 },
        autoFireOnMount: true,
      };
    case 'walking-skeleton':
      return {
        name,
        matchConfig: {
          seed: 32,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          flatTerrain: true,
        },
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'central-ridge':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          archetype: 'central_ridge_passes',
        },
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'twin-ridges':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          archetype: 'twin_ridges_valley',
        },
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'rolling-highlands':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          archetype: 'rolling_highlands',
        },
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    default:
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          difficulty: DEFAULT_DIFFICULTY_PRESET,
          ...(archetypeOverride ? { archetype: archetypeOverride } : {}),
        },
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
  }
}
