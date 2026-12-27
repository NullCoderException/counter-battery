// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DioramaRenderer,
  InteractionState,
  RendererCallbacks,
} from '../../src/contracts/client';
import type { FactionView, MatchEngine, MatchSnapshot, Vec2 } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch, readRadarMasking, restoreMatch } from '../../src/sim';

class InstantRenderer implements DioramaRenderer {
  callbacks!: RendererCallbacks;
  view!: FactionView;
  interaction!: InteractionState;

  mount(_c: HTMLElement, view: FactionView, callbacks: RendererCallbacks): void {
    this.view = view;
    this.callbacks = callbacks;
  }
  syncView(view: FactionView, interaction: InteractionState): void {
    this.view = view;
    this.interaction = interaction;
  }
  playTimeline(): Promise<void> {
    return Promise.resolve();
  }
  focusCamera(): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

/** Flat ground with a ridge 10 m high in front of North; the Howitzer starts at `howitzer`. */
function ridgeMatch(howitzer: Vec2, southOverclocks = false): MatchEngine {
  const snap = JSON.parse(
    JSON.stringify(createMatch({ seed: 106, flatTerrain: true }).exportSnapshot()),
  ) as MatchSnapshot;
  const heights = Array.from({ length: 129 * 129 }, (_, i) => {
    const z = Math.floor(i / 129) * 2 - 128;
    return 10 + 10 * Math.max(0, 1 - Math.abs(z + 40) / 20);
  });
  const units = snap.state.units as unknown as readonly { readonly id: string }[];
  const engine = restoreMatch({
    ...snap,
    state: {
      ...snap.state,
      heights,
      initialHeights: heights,
      units: units.map((u) => (u.id === 'north-howitzer' ? { ...u, ...howitzer } : u)),
    },
  });
  if (southOverclocks) {
    engine.dispatch('north', { type: 'end_turn' });
    engine.dispatch('south', { type: 'overclock_radar', unitId: 'south-radar' });
    engine.dispatch('south', { type: 'end_turn' });
  }
  return engine;
}

describe('Radar Masking in the HUD (issue #106)', () => {
  let app: AppShellHandle | null = null;

  afterEach(() => {
    app?.dispose();
    app = null;
    document.body.replaceChildren();
  });

  function setup(engine: MatchEngine) {
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    const renderer = new InstantRenderer();
    app = bootstrapApp(diorama, hud, { renderer, search: '?seed=106', engine });
    return {
      hud,
      renderer,
      pill: (id: string) => hud.querySelector<HTMLElement>(`[data-unit-cover="${id}"]`),
      preview: () => hud.querySelector<HTMLElement>('[data-hud-scoot-cover]')!,
      hover: (at: Vec2) => renderer.callbacks.onTerrainHover({ ...at, y: 0 }),
      scootMode: () =>
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true })),
    };
  }

  it('says on every friendly card how well the ground hides that Unit', () => {
    const { pill } = setup(ridgeMatch({ x: 0, z: -62 }));
    expect(pill('north-howitzer')!.textContent).toBe('Cover: Masked');
    expect(pill('north-radar')!.textContent).toBe('Cover: Exposed');
    expect(pill('south-howitzer')).toBeNull();
  });

  it('previews the cover where a hovered Scoot ends, and hands it to the renderer', () => {
    const { renderer, preview, hover, scootMode } = setup(ridgeMatch({ x: 0, z: -82 }));
    scootMode();
    expect(preview().hidden).toBe(true);
    const seen = [-84, -78, -72, -66].map((z) => {
      hover({ x: 2, z });
      const end = renderer.interaction.hoveredScootPath!.waypoints.at(-1)!;
      expect(renderer.interaction.hoveredRadarMasking).toEqual(
        readRadarMasking(renderer.view, 'north-howitzer', end),
      );
      expect(preview().hidden).toBe(false);
      return preview().dataset.cover;
    });
    expect(seen[0]).not.toBe('masked');
    expect(seen.at(-1)).toBe('masked');
    expect(preview().textContent).toMatch(/^Cover: Masked · Origin Zone ×1\.[45] wider$/);

    hover({ x: 118, z: 118 });
    expect(preview().hidden).toBe(true);
    expect(renderer.interaction.hoveredRadarMasking).toBeNull();
  });

  it('says that cover will not help while the enemy radar is known to be Overclocked', () => {
    const { pill, preview, hover, scootMode } = setup(ridgeMatch({ x: 0, z: -62 }, true));
    const howPill = pill('north-howitzer')!;
    expect(howPill.textContent).toBe('Cover: No Help');
    expect(howPill.title).toContain('Overclocked');
    expect(howPill.dataset.defeated).toBe('true');
    expect(howPill.classList.contains('cb-unit-pill--cover-defeated')).toBe(true);

    const radarPill = pill('north-radar')!;
    expect(radarPill.textContent).toBe('Cover: Exposed');
    expect(radarPill.dataset.defeated).toBe('false');
    expect(radarPill.classList.contains('cb-unit-pill--muted')).toBe(true);

    scootMode();
    hover({ x: 8, z: -62 });
    expect(preview().textContent).toContain('no help this turn');
    expect(preview().dataset.defeated).toBe('true');
  });

  it('says nothing about cover on the enemy side of the HUD', () => {
    const { hud } = setup(ridgeMatch({ x: 0, z: -62 }, true));
    expect(hud.querySelector('[data-hud-intel-feed]')!.textContent).not.toMatch(/mask|cover/i);
  });
});
