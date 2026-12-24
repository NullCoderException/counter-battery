// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import { isChaff, type FactionView, type ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { playRevealMatch, replayUntilFinalEndTurn } from '../reveal/scripted-match';

class StubRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  mount(_container: HTMLElement, _initialView: FactionView, _callbacks: RendererCallbacks): void {}
  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }
  playTimeline(_timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    return Promise.resolve();
  }
  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
  get last(): { view: FactionView; interaction: InteractionState } {
    return this.syncCalls[this.syncCalls.length - 1]!;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

const differingVertices = (a: Float32Array, b: Float32Array): number => {
  let count = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) count += 1;
  return count;
};

describe('Reveal turn scrubber (#85)', () => {
  let app: AppShellHandle | null = null;
  let roots: HTMLElement[] = [];

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const r of roots) r.remove();
    roots = [];
  });

  it('steps a finished match turn by turn: Units, that turn\'s actions and the terrain as it was', async () => {
    const { rounds } = playRevealMatch();
    const { engine, aiCommander } = replayUntilFinalEndTurn(rounds);
    const dioramaRoot = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(dioramaRoot, hud);
    roots = [dioramaRoot, hud];
    const stub = new StubRenderer();
    app = bootstrapApp(dioramaRoot, hud, { renderer: stub, engine, aiCommander, search: '' });

    const scrubber = () => hud.querySelector<HTMLElement>('[data-reveal-scrubber="true"]');
    const slider = () => hud.querySelector<HTMLInputElement>('[data-reveal-step-slider="true"]')!;
    const label = () => hud.querySelector<HTMLElement>('[data-reveal-step-label="true"]')!.textContent;
    const button = (action: string) =>
      hud.querySelector<HTMLButtonElement>(`[data-hud-action="${action}"]`)!;
    const setSlider = (value: number): void => {
      slider().value = String(value);
      slider().dispatchEvent(new Event('input', { bubbles: true }));
    };

    // Live match: no scrubber, and the renderer never gets a Reveal Step.
    expect(scrubber()).toBeNull();
    button('end-turn').click();
    await settle();
    if (stub.last.view.matchOutcome === null) {
      button('end-turn').click();
      await settle();
    }
    expect(stub.last.view.matchOutcome).not.toBeNull();
    expect(stub.syncCalls.every((c) => (c.interaction.reveal?.step ?? null) === null)).toBe(true);
    const history = engine.getRevealedHistory()!;
    const finalView = stub.last.view;
    const stepCount = history.turns.length;
    expect(stepCount).toBeGreaterThan(3);

    // Summary modal, then Inspect Battlefield with Reveal still off: no scrubber.
    expect(scrubber()).toBeNull();
    button('inspect-battlefield').click();
    expect(scrubber()).toBeNull();

    // Reveal on: the whole-match overlay of #79 is the default, untouched by the scrubber.
    button('toggle-reveal').click();
    expect(scrubber()).not.toBeNull();
    expect(slider().min).toBe('0');
    expect(slider().max).toBe(String(stepCount));
    expect(label()).toBe('Whole match');
    const whole = stub.last.interaction.reveal!;
    expect(whole.step ?? null).toBeNull();
    expect(stub.last.view).toBe(finalView);
    expect(hud.querySelector('[data-reveal-closest-misses="true"]')).not.toBeNull();

    // Step 0: the match start. Pristine terrain, starting positions, nothing fired yet.
    setSlider(0);
    expect(label()).toBe(`Match start (0 of ${stepCount})`);
    let shown = stub.last;
    expect(shown.interaction.reveal!.step!.stepIndex).toBe(0);
    expect(Array.from(shown.view.terrain.heights)).toEqual(Array.from(finalView.terrain.initialHeights));
    expect(shown.interaction.reveal!.scootTracks).toHaveLength(0);
    expect(shown.interaction.reveal!.step!.shotArcs).toHaveLength(0);
    expect(shown.view.destroyedWrecks).toHaveLength(0);
    expect(button('reveal-step-prev').disabled).toBe(true);
    // The HUD outside the panel still shows the real end of the match.
    expect(hud.querySelector('[data-reveal-closest-misses="true"]')).toBeNull();

    // Every step, walked with the Next button.
    let chaffShown = 0;
    let cratersSoFar = 0;
    let sawMidMatchCraters = false;
    for (let step = 1; step <= stepCount; step += 1) {
      button('reveal-step-next').click();
      const turn = history.turns[step - 1]!;
      shown = stub.last;
      const model = shown.interaction.reveal!;
      const stepInfo = model.step!;
      expect(stepInfo.stepIndex).toBe(step);
      expect(slider().value).toBe(String(step));
      expect(label()).toBe(
        `Turn ${turn.turnNumber} · ${turn.side === 'north' ? 'Your turn' : 'Enemy turn'} (${step} of ${stepCount})`,
      );

      // Units of both sides: positions and HP straight from the history.
      expect(stepInfo.units.map((u) => ({ id: u.unitId, side: u.side, ...u.position, hp: u.hp }))).toEqual(
        turn.unitsAtEnd.map((u) => ({ id: u.unitId, side: u.side, ...u.position, hp: Math.max(0, u.hp) })),
      );
      expect(model.enemyUnits.map((u) => u.unitId)).toEqual(
        turn.unitsAtEnd.filter((u) => u.side === 'south').map((u) => u.unitId),
      );
      for (const unit of turn.unitsAtEnd) {
        const row = hud.querySelector<HTMLElement>(`[data-reveal-step-unit="${unit.unitId}"]`)!;
        expect(row.textContent).toContain(unit.hp <= 0 ? 'Wreck' : `${unit.hp}/`);
      }
      // The friendly Unit meshes are put back where they stood.
      for (const friendly of shown.view.friendlyUnits) {
        const then = turn.unitsAtEnd.find((u) => u.unitId === friendly.id)!;
        expect({ x: friendly.position.x, z: friendly.position.z }).toEqual(then.position);
        expect(friendly.hp).toBe(Math.max(0, then.hp));
        expect(friendly.destroyed).toBe(then.hp <= 0);
      }
      expect(shown.view.destroyedWrecks.map((w) => w.id).sort()).toEqual(
        turn.unitsAtEnd.filter((u) => u.hp <= 0).map((u) => u.unitId).sort(),
      );

      // Only this turn's Scoots, shots and damage.
      const scoots = turn.actions.filter((a) => a.type === 'scoot');
      const projectiles = turn.actions.flatMap((a) => (a.type === 'fire' ? a.projectiles : []));
      expect(model.scootTracks).toHaveLength(scoots.length);
      expect(model.scootTracks.every((t) => t.side === turn.side)).toBe(true);
      expect(stepInfo.shotArcs.map((a) => a.projectileId)).toEqual(projectiles.map((p) => p.projectileId));
      // A Chaff round is drawn as an arc and a cloud, not as an impact.
      const chaff = turn.actions.flatMap((a) =>
        a.type === 'fire' && isChaff(a.ordnanceType) ? a.projectiles : [],
      );
      expect(shown.view.chaffClouds).toEqual(turn.chaffCloudsAtEnd);
      expect(shown.view.turnNumber).toBe(turn.turnNumber);
      expect(stepInfo.actions.filter((a) => a.type === 'chaff')).toHaveLength(chaff.length);
      chaffShown += chaff.length;
      expect(model.impacts.map((p) => p.projectileId)).toEqual(
        projectiles.filter((p) => !p.outOfBounds && !chaff.includes(p)).map((p) => p.projectileId),
      );
      for (const arc of stepInfo.shotArcs) {
        const projectile = projectiles.find((p) => p.projectileId === arc.projectileId)!;
        expect(arc.points[0]).toEqual(projectile.origin);
        // The closed-form flight really does come down where the shot landed.
        const beforeLast = arc.points[arc.points.length - 2]!;
        const flightSec = projectile.impactTimeSec - projectile.launchTimeSec;
        const stepMeters = (Math.hypot(...Object.values(projectile.initialVelocity)) + 20 * flightSec) * (flightSec / 24);
        expect(
          Math.hypot(
            beforeLast.x - projectile.impactPosition.x,
            beforeLast.y - projectile.impactPosition.y,
            beforeLast.z - projectile.impactPosition.z,
          ),
        ).toBeLessThan(stepMeters * 1.5);
      }
      expect(model.damageLog).toEqual(
        whole.damageLog.filter((d) => d.turnNumber === turn.turnNumber && d.actingSide === turn.side),
      );
      expect(hud.querySelectorAll('[data-reveal-damage-log="true"] [data-reveal-damage]')).toHaveLength(
        model.damageLog.length,
      );
      expect(stepInfo.issuedOriginZones).toHaveLength(
        turn.intelIssued.north.originZones.length + turn.intelIssued.south.originZones.length,
      );
      // The player's live intel layers are off while a step is shown.
      expect(shown.view.intel).toEqual({ deploymentZone: null, originZones: [], impactContacts: [] });

      // Terrain: exactly the craters made up to this step, none from later turns.
      const patches = projectiles.flatMap((p) => (p.craterPatch ? [p.craterPatch] : []));
      cratersSoFar += patches.length;
      const heights = shown.view.terrain.heights;
      const last = patches[patches.length - 1];
      if (last) {
        expect(heights[last.dirtyRect.minIz * finalView.terrain.gridVertices + last.dirtyRect.minIx]).toBe(
          last.heights[0],
        );
      }
      if (cratersSoFar > 0 && step < stepCount) {
        const fromStart = differingVertices(heights, finalView.terrain.initialHeights);
        const toEnd = differingVertices(heights, finalView.terrain.heights);
        if (fromStart > 0 && toEnd > 0) sawMidMatchCraters = true;
      }
    }
    expect(sawMidMatchCraters).toBe(true);
    expect(cratersSoFar).toBeGreaterThan(1);
    expect(chaffShown).toBeGreaterThan(0);

    // Last step: the terrain is the final one, and there is nowhere further to go.
    expect(Array.from(stub.last.view.terrain.heights)).toEqual(Array.from(finalView.terrain.heights));
    expect(button('reveal-step-next').disabled).toBe(true);

    // The same step again hands the renderer the same objects, so it rebuilds nothing.
    const lastStep = stub.last;
    setSlider(stepCount - 1);
    setSlider(stepCount);
    expect(stub.last.interaction.reveal).not.toBe(lastStep.interaction.reveal);
    const again = stub.last;
    button('show-summary').click();
    expect(stub.last.view).toBe(finalView);
    expect(stub.last.interaction.reveal ?? null).toBeNull();
    button('inspect-battlefield').click();
    expect(stub.last.view).toBe(again.view);
    expect(stub.last.interaction.reveal).toBe(again.interaction.reveal);

    // Whole match: back to the untouched #79 overlay and the real final view.
    button('reveal-whole-match').click();
    expect(label()).toBe('Whole match');
    expect(stub.last.interaction.reveal).toBe(whole);
    expect(stub.last.view).toBe(finalView);
    // From there, Previous lands on the last turn.
    button('reveal-step-prev').click();
    expect(stub.last.interaction.reveal!.step!.stepIndex).toBe(stepCount);

    // Reveal off: the Battlefield is the final one again even though a step is remembered.
    button('toggle-reveal').click();
    expect(scrubber()).toBeNull();
    expect(stub.last.view).toBe(finalView);
    button('toggle-reveal').click();
    expect(stub.last.interaction.reveal!.step!.stepIndex).toBe(stepCount);

    // New Match clears the scrubber and every trace of the stepInfo.
    button('show-summary').click();
    button('new-match').click();
    expect(stub.last.view.matchOutcome).toBeNull();
    expect(stub.last.interaction.reveal ?? null).toBeNull();
    expect(scrubber()).toBeNull();
    expect(stub.last.view.terrain.heights).not.toBe(again.view.terrain.heights);
  });
});
