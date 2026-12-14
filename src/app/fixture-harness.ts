import { DEFAULT_DIFFICULTY_PRESET, type AimSolution, type MatchConfig } from '../contracts/sim';
import { DEFAULT_WALKING_SKELETON_AIM } from './session-state';

export interface ResolvedFixture {
  readonly name: string | null;
  readonly matchConfig: MatchConfig;
  readonly initialAim: AimSolution;
  readonly autoFireOnMount: boolean;
}

export function parseFixtureName(search: string): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const raw = params.get('fixture');
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveFixture(search: string, overrideConfig?: MatchConfig): ResolvedFixture {
  const name = parseFixtureName(search);

  if (overrideConfig) {
    return {
      name,
      matchConfig: overrideConfig,
      initialAim: DEFAULT_WALKING_SKELETON_AIM,
      autoFireOnMount: false,
    };
  }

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
    default:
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
  }
}
