// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildRevealStepModel } from '../../src/app/reveal-steps';
import { buildRevealOverlayModel } from '../../src/app/reveal-model';
import {
  createRevealOverlay,
  formatClosestMissLabel,
  formatRevealUnitLabel,
} from '../../src/render/reveal-overlay';
import { unitDisplayName } from '../../src/contracts/sim';
import { closestMissFromHistory, playRevealMatch } from '../reveal/scripted-match';

function finishedMatch() {
  const { engine } = playRevealMatch();
  const history = engine.getRevealedHistory()!;
  return {
    history,
    model: buildRevealOverlayModel(history),
    terrain: engine.getFactionView('north').terrain,
  };
}

describe('Reveal overlay layers (#79)', () => {
  it('draws enemy positions, both sides\' Scoot tracks and impacts, and labels each closest miss with its distance', () => {
    const { history, model, terrain } = finishedMatch();
    const overlay = createRevealOverlay();
    expect(overlay.group.visible).toBe(false);
    expect(overlay.group.children).toHaveLength(0);

    overlay.sync(model, terrain);
    expect(overlay.group.visible).toBe(true);

    for (const unit of model.enemyUnits) {
      const ring = overlay.group.getObjectByName(`reveal-enemy-ring-${unit.unitId}`)!;
      expect(ring.position.x).toBe(unit.position.x);
      expect(ring.position.z).toBe(unit.position.z);
      expect(overlay.getLabels()).toContain(formatRevealUnitLabel(unit));

      const expected = closestMissFromHistory(history, unit.unitId)!;
      const label = overlay.group.getObjectByName(`reveal-closest-miss-label-${unit.unitId}`)!;
      const name = unitDisplayName(unit.unitId, unit.unitClass).toUpperCase();
      expect(label.userData.label).toBe(`CLOSEST MISS · ${name} · ${expected.toFixed(1)} m`);
    }
    for (const miss of model.closestMisses) {
      expect(overlay.getLabels()).toContain(formatClosestMissLabel(miss));
    }

    for (const side of ['north', 'south'] as const) {
      const impacts = overlay.group.getObjectByName(`reveal-impacts-${side}`) as THREE.InstancedMesh;
      expect(impacts.count).toBe(model.impacts.filter((p) => p.side === side).length);
      const tracks = model.scootTracks.filter((t) => t.side === side);
      expect(tracks.length).toBeGreaterThan(0);
      tracks.forEach((_, i) => {
        expect(overlay.group.getObjectByName(`reveal-scoot-track-${side}-${i}`)).toBeTruthy();
      });
    }
    overlay.dispose();
  });

  it('frees every geometry, material and instance buffer when the model goes away (New Match)', () => {
    const { model, terrain } = finishedMatch();
    const overlay = createRevealOverlay();
    overlay.sync(model, terrain);

    const pending = new Set<object>();
    const track = (target: THREE.EventDispatcher<{ dispose: object }>): void => {
      if (pending.has(target)) return;
      pending.add(target);
      target.addEventListener('dispose', () => pending.delete(target));
    };
    let drawables = 0;
    const trackAll = (): void => {
      overlay.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        // Every Sprite shares one page-wide quad owned by three.js; it is not per-Reveal.
        if (mesh.geometry && !(obj instanceof THREE.Sprite)) {
          drawables += 1;
          track(mesh.geometry);
        }
        const material = mesh.material as THREE.Material | undefined;
        if (material) track(material);
        if (obj instanceof THREE.InstancedMesh) track(obj);
      });
    };
    trackAll();
    expect(drawables).toBeGreaterThan(10);
    expect(pending.size).toBeGreaterThan(10);

    // Same model again is a no-op: nothing is rebuilt per sync.
    const firstChild = overlay.group.children[0];
    overlay.sync(model, terrain);
    expect(overlay.group.children[0]).toBe(firstChild);

    overlay.sync(null, terrain);
    expect(pending.size).toBe(0);
    expect(overlay.group.children).toHaveLength(0);
    expect(overlay.group.visible).toBe(false);
    expect(overlay.getLabels()).toHaveLength(0);

    // Rebuilding and disposing the overlay itself leaves nothing behind either.
    overlay.sync(model, terrain);
    trackAll();
    expect(pending.size).toBeGreaterThan(10);
    overlay.dispose();
    expect(pending.size).toBe(0);
    expect(overlay.group.children).toHaveLength(0);
  });

  it('draws a Reveal Step\'s shot arcs and issued intel, and frees them when the step changes (#85)', () => {
    const { history, model: whole, terrain } = finishedMatch();
    const steps = history.turns.map((_, i) => buildRevealStepModel(history, whole, i + 1));
    const withShots = steps.find((s) => s.step!.shotArcs.length > 0 && s.step!.side === 'north')!;
    const withZone = steps.find((s) => s !== withShots && s.step!.issuedOriginZones.length > 0)!;
    expect(withShots).toBeTruthy();
    expect(withZone).toBeTruthy();

    const overlay = createRevealOverlay();
    const pending = new Set<object>();
    const trackAll = (): void => {
      const track = (target: THREE.EventDispatcher<{ dispose: object }>): void => {
        if (pending.has(target)) return;
        pending.add(target);
        target.addEventListener('dispose', () => pending.delete(target));
      };
      overlay.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry && !(obj instanceof THREE.Sprite)) track(mesh.geometry);
        const material = mesh.material as THREE.Material | undefined;
        if (material) track(material);
        if (obj instanceof THREE.InstancedMesh) track(obj);
      });
    };

    overlay.sync(withShots, terrain);
    withShots.step!.shotArcs.forEach((arc, i) => {
      expect(overlay.group.getObjectByName(`reveal-shot-arc-${arc.side}-${i}`)).toBeTruthy();
    });
    const impacts = overlay.group.getObjectByName('reveal-impacts-north') as THREE.InstancedMesh;
    expect(impacts.count).toBe(withShots.impacts.length);
    // Only this turn's layers: nothing of the other side's.
    expect(overlay.group.getObjectByName('reveal-impacts-south')).toBeUndefined();
    trackAll();
    expect(pending.size).toBeGreaterThan(3);

    // Another step: everything the previous one allocated is freed before the new one is built.
    overlay.sync(withZone, terrain);
    expect(pending.size).toBe(0);
    const zone = withZone.step!.issuedOriginZones[0]!;
    expect(overlay.group.getObjectByName(`reveal-issued-origin-zone-${zone.observerSide}-0`)).toBeTruthy();
    for (const unit of withZone.enemyUnits) {
      expect(overlay.getLabels()).toContain(formatRevealUnitLabel(unit));
    }
    trackAll();

    // Back to the whole match, then New Match: nothing of any step is left.
    overlay.sync(whole, terrain);
    expect(pending.size).toBe(0);
    expect(overlay.group.getObjectByName(`reveal-issued-origin-zone-${zone.observerSide}-0`)).toBeUndefined();
    trackAll();
    overlay.sync(null, terrain);
    expect(pending.size).toBe(0);
    expect(overlay.group.children).toHaveLength(0);
  });
});
