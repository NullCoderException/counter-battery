// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import {
  CHAFF_CONFIG,
  type FactionView,
  type MatchEngine,
  type MatchSnapshot,
  type ResolutionTimeline,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch, restoreMatch } from '../../src/sim';

const ROUNDS = CHAFF_CONFIG.roundsPerHowitzer;

class StubRenderer implements DioramaRenderer {
  view!: FactionView;
  interaction!: InteractionState;
  callbacks!: RendererCallbacks;

  mount(_c: HTMLElement, view: FactionView, callbacks: RendererCallbacks): void {
    this.view = view;
    this.callbacks = callbacks;
  }
  syncView(view: FactionView, interaction: InteractionState): void {
    this.view = view;
    this.interaction = interaction;
  }
  playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
    for (const e of timeline.events) {
      if (e.type !== 'projectile_impacted' || e.outOfBounds) continue;
      const { timeSec, projectileId, shooterSide, ordnanceType, position } = e;
      onCue({ type: 'projectile_impacted', timeSec, projectileId, shooterSide, ordnanceType, position });
    }
    return Promise.resolve();
  }
  focusCamera(): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe('Chaff in the HUD (issue #107)', () => {
  let app: AppShellHandle | null = null;

  afterEach(() => {
    app?.dispose();
    app = null;
    document.body.replaceChildren();
  });

  function setup(engine: MatchEngine = createMatch({ seed: 107, flatTerrain: true })) {
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    const renderer = new StubRenderer();
    app = bootstrapApp(diorama, hud, { renderer, search: '?seed=107', engine });
    const get = <T extends HTMLElement = HTMLButtonElement>(selector: string) => hud.querySelector<T>(selector)!;
    return {
      hud,
      renderer,
      toggle: () => get('[data-hud-ordnance]'),
      he: () => get('[data-hud-ordnance-btn="he"]'),
      chaff: () => get('[data-hud-ordnance-btn="chaff"]'),
      fire: () => get('[data-hud-action="fire"]'),
      card: (id: string) => get(`[data-unit-card="${id}"]`),
      cover: (id: string) => get(`[data-unit-cover="${id}"]`).textContent,
      chaffPreview: () => get('[data-hud-chaff-preview]'),
      prevReadout: () => get('[data-hud-prev-readout]'),
      key: (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
      setAim: (azimuth: number, elevation: number, power: number) => {
        const set = (field: string, value: number) => {
          const input = get<HTMLInputElement>(`[data-hud-input="${field}"]`);
          input.value = String(value);
          input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('azimuth', azimuth);
        set('elevation', elevation);
        set('power', power);
      },
      /** Lobs the round at the Howitzer's own MLRS. */
      aimHome: () => {
        const [x, z] = [26, -68];
        const gun = renderer.view.friendlyUnits[0]!.position;
        const set = (field: string, value: number) => {
          const input = get<HTMLInputElement>(`[data-hud-input="${field}"]`);
          input.value = String(value);
          input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('azimuth', (Math.atan2(x - gun.x, z - gun.z) * 180) / Math.PI);
        set('elevation', 70);
        set('power', 28);
      },
    };
  }

  it('offers HE / Chaff (N) for the Howitzer alone, by click or C', () => {
    const { toggle, he, chaff, fire, card, key } = setup();
    expect(toggle().hidden).toBe(false);
    expect(chaff().textContent).toBe(`Chaff (${ROUNDS})`);
    expect([he(), chaff()].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);

    chaff().click();
    expect([he(), chaff()].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(fire().textContent).toContain('Chaff');
    key('c');
    expect(chaff().dataset.active).toBe('false');
    expect(fire().textContent).not.toContain('Chaff');
    key('c');
    expect(chaff().dataset.active).toBe('true');

    card('north-mlrs').click();
    expect(toggle().hidden).toBe(true);
    key('c');
    expect(fire().textContent).not.toContain('Chaff');
    card('north-howitzer').click();
    expect(chaff().dataset.active).toBe('false');
  });

  it('fires the picked round for one Pip, says so, goes back to HE and keeps the last HE aim', async () => {
    const { hud, renderer, chaff, fire, cover, aimHome, setAim, prevReadout } = setup();
    const units = () => renderer.view.friendlyUnits;
    setAim(185, 42, 65);
    const savedHeAim = { ...renderer.interaction.draftAim };

    chaff().click();
    aimHome();
    const before = renderer.view.remainingCommandPips;
    fire().click();
    await settle();

    expect(renderer.view.remainingCommandPips).toBe(before - 1);
    expect(units()[0]!.remainingChaffRounds).toBe(ROUNDS - 1);
    expect(renderer.view.chaffClouds).toHaveLength(1);
    expect(units().every((u) => u.hp === u.maxHp)).toBe(true);
    expect(chaff().textContent).toBe(`Chaff (${ROUNDS - 1})`);
    expect(chaff().dataset.active).toBe('false');
    expect(renderer.interaction.ordnance).toBe('he');
    expect(renderer.interaction.draftAim).toEqual(savedHeAim);
    expect(prevReadout().textContent).toBe('Prev: —');
    expect(hud.textContent).toContain('Chaff Cloud up');
    expect(cover('north-mlrs')).toBe(`Cover: Chaff ×${CHAFF_CONFIG.originZoneMultiplier.toFixed(1)}`);
  });

  it('maintains separate HE vs. Chaff draft aims and defaults Chaff over the friendly Battery', async () => {
    const { renderer, he, chaff, fire, card, setAim, prevReadout } = setup();
    // Aim HE at the enemy half and fire one HE shot first to verify Prev/Ghost stays HE-only.
    setAim(176, 44, 62);
    const enemyHeAim = { ...renderer.interaction.draftAim };
    fire().click();
    await settle();
    expect(prevReadout().textContent).toContain('176°');

    // Re-enter aim mode and tweak HE aim further.
    const aimBtn = document.querySelector<HTMLButtonElement>('[data-hud-mode-btn="aim"]')!;
    aimBtn.click();
    setAim(184, 48, 70);
    const tweakedHeAim = { ...renderer.interaction.draftAim };

    // Toggling to Chaff switches draft aim over the friendly Battery (NOT enemy half).
    chaff().click();
    expect(renderer.interaction.ordnance).toBe('chaff');
    const defaultChaffAim = { ...renderer.interaction.draftAim };
    expect(defaultChaffAim).not.toEqual(tweakedHeAim);
    const landing = renderer.interaction.aimPreview?.landingPoint;
    expect(landing).not.toBeNull();
    // Friendly north Battery is in z < -50; enemy half is z > 0.
    expect(landing!.z).toBeLessThan(-40);

    // Tweaking Chaff aim does not clobber HE aim, and toggling back and forth preserves both.
    setAim(95, 72, 18);
    const tweakedChaffAim = { ...renderer.interaction.draftAim };
    he().click();
    expect(renderer.interaction.ordnance).toBe('he');
    expect(renderer.interaction.draftAim).toEqual(tweakedHeAim);
    chaff().click();
    expect(renderer.interaction.draftAim).toEqual(tweakedChaffAim);

    // Selecting another Unit (MLRS) while Chaff is active restores HE aim (no friendly-fire carryover).
    card('north-mlrs').click();
    expect(renderer.interaction.ordnance).toBe('he');
    expect(renderer.interaction.draftAim).toEqual(tweakedHeAim);

    // Selecting Howitzer again, toggling Chaff, and firing Chaff restores HE aim and keeps Prev on HE.
    card('north-howitzer').click();
    aimBtn.click();
    chaff().click();
    fire().click();
    await settle();
    expect(renderer.interaction.ordnance).toBe('he');
    expect(renderer.interaction.draftAim).toEqual(tweakedHeAim);
    expect(prevReadout().textContent).toContain(`${enemyHeAim.azimuthDeg}°`);
  });

  it('shows HUD friendly-unit coverage readout and highlights covered Battery cards while aiming Chaff', () => {
    const { renderer, he, chaff, card, chaffPreview, aimHome, setAim } = setup();
    // Hidden in HE mode.
    expect(chaffPreview().hidden).toBe(true);
    expect(card('north-howitzer').dataset.chaffPreviewCovered).toBe('false');
    expect(card('north-mlrs').dataset.chaffPreviewCovered).toBe('false');

    // Toggling to Chaff defaults over the friendly Battery and highlights covered friendly Units.
    chaff().click();
    expect(chaffPreview().hidden).toBe(false);
    expect(chaffPreview().textContent).toContain(`Chaff ${CHAFF_CONFIG.cloudRadiusMeters} m`);
    expect(Number(chaffPreview().dataset.coveredCount)).toBeGreaterThanOrEqual(1);
    expect(card('north-howitzer').dataset.chaffPreviewCovered).toBe('true');

    // Aiming directly at the MLRS covers the MLRS card and names it in the readout.
    aimHome();
    expect(chaffPreview().textContent).toContain('MLRS');
    expect(card('north-mlrs').dataset.chaffPreviewCovered).toBe('true');

    // Aiming into the enemy half (in-bounds) reports no friendly Units covered and clears card highlights.
    setAim(180, 45, 50);
    expect(chaffPreview().hidden).toBe(false);
    expect(chaffPreview().dataset.coveredCount).toBe('0');
    expect(chaffPreview().textContent).toContain('Covers: None');
    expect(card('north-howitzer').dataset.chaffPreviewCovered).toBe('false');
    expect(card('north-mlrs').dataset.chaffPreviewCovered).toBe('false');
    expect(card('north-radar').dataset.chaffPreviewCovered).toBe('false');

    // Switching back to HE hides the readout.
    he().click();
    expect(chaffPreview().hidden).toBe(true);
    expect(renderer.interaction.ordnance).toBe('he');
  });

  it('defaults Chaff over the Howitzer itself when it is the last living friendly Unit', () => {
    const engine = createMatch({ seed: 107, flatTerrain: true });
    const snap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    const units = snap.state.units as unknown as readonly {
      readonly id: string;
      readonly hp: number;
    }[];
    const soloEngine = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        units: units.map((u) =>
          u.id === 'north-mlrs' || u.id === 'north-radar' ? { ...u, hp: 0 } : u,
        ),
      },
    });
    const { renderer, chaff, card, chaffPreview } = setup(soloEngine);
    chaff().click();
    const landing = renderer.interaction.aimPreview?.landingPoint;
    const howitzer = renderer.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(landing).not.toBeNull();
    expect(Math.hypot(landing!.x - howitzer.position.x, landing!.z - howitzer.position.z)).toBeLessThanOrEqual(
      CHAFF_CONFIG.cloudRadiusMeters,
    );
    expect(card('north-howitzer').dataset.chaffPreviewCovered).toBe('true');
    expect(chaffPreview().textContent).toContain('Howitzer');
  });

  it('leaves the Howitzer its shot, and offers Chaff again once that is fired (issue #136)', async () => {
    const { hud, renderer, chaff, fire, aimHome } = setup();
    const status = () => hud.querySelector('[data-hud-fire-dock]')!.textContent;
    chaff().click();
    aimHome();
    fire().click();
    await settle();
    // Straight back to aiming the shells, not to a Scoot.
    expect(renderer.interaction.mode).toBe('aim');
    expect(fire().disabled).toBe(false);
    expect(fire().textContent).toContain('Fire');

    fire().click();
    await settle();
    expect(renderer.view.friendlyUnits[0]!.fireActionSpent).toBe(true);
    expect(renderer.view.remainingCommandPips).toBe(1);
    hud.querySelector<HTMLButtonElement>('[data-hud-mode-btn="aim"]')!.click();
    expect(fire().disabled).toBe(true);
    expect(status()).toContain('FIRED');
    chaff().click();
    expect(fire().disabled).toBe(false);
    expect(status()).not.toContain('FIRED');
  });

  it('shows the cloud in the Scoot cover preview, inside it and not outside', async () => {
    const { hud, renderer, chaff, fire, card, key, aimHome } = setup();
    chaff().click();
    aimHome();
    fire().click();
    await settle();
    const { center, radiusMeters } = renderer.view.chaffClouds[0]!;
    const inside = (p: { x: number; z: number }) =>
      Math.hypot(p.x - center.x, p.z - center.z) <= radiusMeters;

    card('north-mlrs').click();
    if (renderer.interaction.mode !== 'scoot') key('m');
    const { x, z } = renderer.view.friendlyUnits[1]!.position;
    const seen = new Set<boolean>();
    for (const dx of [2, 10, 20, 30, 40]) {
      renderer.callbacks.onTerrainHover({ x: x + dx, y: 0, z });
      const path = renderer.interaction.hoveredScootPath;
      if (!path?.valid) continue;
      const covered = inside(path.waypoints.at(-1)!);
      const text = hud.querySelector('[data-hud-scoot-cover]')!.textContent!;
      expect(text.includes('Chaff'), `${dx} m`).toBe(covered);
      seen.add(covered);
    }
    expect([...seen].sort()).toEqual([false, true]);
  });

  it('disables Chaff once the stock is gone', () => {
    const snap = createMatch({ seed: 107, flatTerrain: true });
    const { chaff, he } = setup(emptied(snap));
    expect(chaff().textContent).toBe('Chaff (0)');
    expect(chaff().disabled).toBe(true);
    expect(he().dataset.active).toBe('true');
  });
});

/** The same match with no Chaff left in the north Howitzer. */
function emptied(engine: MatchEngine): MatchEngine {
  const snap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
  const units = snap.state.units as unknown as readonly { readonly id: string }[];
  return restoreMatch({
    ...snap,
    state: {
      ...snap.state,
      units: units.map((u) => (u.id === 'north-howitzer' ? { ...u, remainingChaffRounds: 0 } : u)),
    },
  });
}
