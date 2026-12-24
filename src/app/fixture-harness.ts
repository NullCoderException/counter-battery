import {
  CHAFF_CONFIG,
  DEFAULT_DIFFICULTY_PRESET,
  isArmed,
  type AimSolution,
  type BattlefieldArchetype,
  type DifficultyPreset,
  type FactionSide,
  type JsonObject,
  type MatchConfig,
  type MatchEngine,
  type MatchSnapshot,
} from '../contracts/sim';
import { createMatch, restoreMatch } from '../sim';
import { DEFAULT_WALKING_SKELETON_AIM } from './session-state';

export interface ResolvedFixture {
  readonly name: string | null;
  readonly matchConfig: MatchConfig;
  readonly difficulty: DifficultyPreset;
  readonly initialAim: AimSolution;
  readonly autoFireOnMount: boolean;
  readonly createEngine?: () => MatchEngine;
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

/**
 * `?fixture=audio` is the audio soundboard (issue #60). It is a page of its own with no match
 * and no diorama, so `src/main.ts` routes it instead of it resolving to a `MatchConfig` here.
 */
export const AUDIO_SOUNDBOARD_FIXTURE = 'audio';

export function isAudioSoundboardRoute(search: string): boolean {
  return parseFixtureName(search) === AUDIO_SOUNDBOARD_FIXTURE;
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
      difficulty: DEFAULT_DIFFICULTY_PRESET,
      initialAim: DEFAULT_WALKING_SKELETON_AIM,
      autoFireOnMount: false,
    };
  }

  const seedOverride = parseSeedParam(params, 33);
  const archetypeOverride = parseArchetypeParam(params);

  switch (name) {
    case 'counter-battery-radar':
      return {
        name,
        matchConfig: {
          seed: 39,
          archetype: 'central_ridge_passes',
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
        createEngine: () => {
          const base = createMatch({
            seed: 39,
            archetype: 'central_ridge_passes',
          });
          const snap = base.exportSnapshot();
          const rawUnits = snap.state.units as Array<{
            id: string;
            side: string;
            x: number;
            z: number;
            counterBatteryLockLevel: number;
            lastFiredPosition: { x: number; z: number } | null;
          }>;
          const northHow = rawUnits.find((u) => u.id === 'north-howitzer');
          if (northHow) {
            northHow.counterBatteryLockLevel = 2;
            northHow.lastFiredPosition = { x: northHow.x, z: northHow.z };
          }
          const dz = (snap.state.deploymentZones as { north?: { center?: { x: number; z: number } } })
            ?.north?.center ?? { x: 0, z: 72 };
          const nextSnap: MatchSnapshot = {
            ...snap,
            state: {
              ...snap.state,
              turnNumber: 4,
              deploymentZones: {
                ...(snap.state.deploymentZones as Record<string, unknown>),
                north: null,
              },
              originZones: {
                north: [
                  {
                    id: 'oz-fixture-how',
                    sourceUnitId: 'south-howitzer',
                    unitClass: 'howitzer',
                    center: { x: dz.x - 10, z: dz.z - 4 },
                    radiusMeters: 23.4,
                    lockLevel: 2,
                    createdOnTurn: 2,
                    ageTurns: 1,
                  },
                  {
                    id: 'oz-fixture-mlrs',
                    sourceUnitId: 'south-mlrs',
                    unitClass: 'mlrs',
                    center: { x: dz.x + 8, z: dz.z + 2 },
                    radiusMeters: 6,
                    lockLevel: 3,
                    createdOnTurn: 4,
                    ageTurns: 0,
                  },
                  // The enemy Radar Truck Overclocked: an EM Origin Zone (issue #112).
                  {
                    id: 'oz-fixture-radar',
                    sourceUnitId: 'south-radar',
                    unitClass: 'radar',
                    center: { x: dz.x + 32, z: dz.z + 14 },
                    radiusMeters: 23.4,
                    lockLevel: 2,
                    createdOnTurn: 4,
                    ageTurns: 0,
                  },
                ],
                south: [],
              },
              impactContacts: {
                north: [
                  {
                    id: 'ic-fixture-overlap',
                    position: { x: dz.x + 8, y: 12, z: dz.z + 2 },
                    hitBand: 'heavy',
                    createdOnTurn: 4,
                    ageTurns: 0,
                    affectedUnitIds: ['south-mlrs'],
                  },
                ],
                south: [],
              },
              nextIntelSeq: 10,
            },
          };
          return restoreMatch(nextSnap);
        },
      };
    case 'fog-of-war-contacts':
      return {
        name,
        matchConfig: {
          seed: 38,
          archetype: 'central_ridge_passes',
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
        createEngine: () => {
          const base = createMatch({
            seed: 38,
            archetype: 'central_ridge_passes',
          });
          const snap = base.exportSnapshot();
          const dz = (snap.state.deploymentZones as { north?: { center?: { x: number; z: number } } })
            ?.north?.center ?? { x: 0, z: 70 };
          const nextSnap: MatchSnapshot = {
            ...snap,
            state: {
              ...snap.state,
              impactContacts: {
                north: [
                  {
                    id: 'ic-fixture-1',
                    position: { x: dz.x - 14, y: 12, z: dz.z - 6 },
                    hitBand: 'light',
                    createdOnTurn: 1,
                    ageTurns: 0,
                    affectedUnitIds: ['south-mlrs'],
                  },
                  {
                    id: 'ic-fixture-2',
                    position: { x: dz.x - 10, y: 12, z: dz.z - 4 },
                    hitBand: 'heavy',
                    createdOnTurn: 1,
                    ageTurns: 0,
                    affectedUnitIds: ['south-mlrs'],
                  },
                  {
                    id: 'ic-fixture-3',
                    position: { x: dz.x - 7, y: 12, z: dz.z - 7 },
                    hitBand: 'light',
                    createdOnTurn: 1,
                    ageTurns: 0,
                    affectedUnitIds: ['south-mlrs'],
                  },
                  {
                    id: 'ic-fixture-4',
                    position: { x: dz.x + 18, y: 12, z: dz.z + 8 },
                    hitBand: 'direct',
                    createdOnTurn: 1,
                    ageTurns: 1,
                    affectedUnitIds: ['south-howitzer'],
                  },
                ],
                south: [],
              },
              nextIntelSeq: 5,
            },
          };
          return restoreMatch(nextSnap);
        },
      };
    case 'fog-of-war-incoming':
      return {
        name,
        matchConfig: {
          seed: 38,
          archetype: 'central_ridge_passes',
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'two-unit-battery':
      return {
        name,
        matchConfig: {
          seed: 35,
          flatTerrain: true,
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'three-unit-battery':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          rosters: {
            north: ['howitzer', 'mlrs', 'mlrs'],
            south: ['howitzer', 'howitzer', 'mlrs'],
          },
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'chaff':
      // Turn 3: a fresh cloud over the player's guns and an enemy cloud in its last turn (issue #107).
      return {
        name,
        matchConfig: { seed: seedOverride },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
        createEngine: () => {
          const base = createMatch({ seed: seedOverride });
          const snap = base.exportSnapshot();
          const cloudOver = (side: FactionSide, createdOnTurn: number): JsonObject => {
            const guns = base
              .getFactionView(side)
              .friendlyUnits.filter((u) => isArmed(u.unitClass))
              .map((u) => u.position);
            const mean = (axis: 'x' | 'y' | 'z'): number =>
              guns.reduce((sum, p) => sum + p[axis], 0) / guns.length;
            return {
              id: `chaff-fixture-${side}`,
              side,
              center: { x: mean('x'), y: mean('y'), z: mean('z') },
              radiusMeters: CHAFF_CONFIG.cloudRadiusMeters,
              createdOnTurn,
              lastTurn: createdOnTurn + CHAFF_CONFIG.cloudDurationTurns,
            };
          };
          return restoreMatch({
            ...snap,
            state: {
              ...snap.state,
              turnNumber: 3,
              chaffClouds: [cloudOver('north', 2), cloudOver('south', 1)],
            },
          });
        },
      };
    case 'walking-skeleton-crater':
      return {
        name,
        matchConfig: {
          seed: 32,
          flatTerrain: true,
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 48 },
        autoFireOnMount: true,
      };
    case 'walking-skeleton':
      return {
        name,
        matchConfig: {
          seed: 32,
          flatTerrain: true,
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'central-ridge':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          archetype: 'central_ridge_passes',
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'twin-ridges':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          archetype: 'twin_ridges_valley',
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    case 'rolling-highlands':
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          archetype: 'rolling_highlands',
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
    default:
      return {
        name,
        matchConfig: {
          seed: seedOverride,
          ...(archetypeOverride ? { archetype: archetypeOverride } : {}),
        },
        difficulty: DEFAULT_DIFFICULTY_PRESET,
        initialAim: DEFAULT_WALKING_SKELETON_AIM,
        autoFireOnMount: false,
      };
  }
}
