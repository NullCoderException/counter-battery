import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { PlaybackCue } from '../../src/contracts/client';
import type {
  ChaffCloudView,
  FactionSide,
  MatchEngine,
  ResolutionTimeline,
  TerrainView,
} from '../../src/contracts/sim';
import {
  computeChaffCloudRemainingTurns,
  createChaffCloudOverlay,
  formatChaffCloudBadgeLabel,
  MAX_CHAFF_CLOUDS,
} from '../../src/render/chaff-cloud-overlay';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createMatch } from '../../src/sim';

const terrain: TerrainView = createMatch({ seed: 107 }).getFactionView('north').terrain;

const cloud = (id: string, side: FactionSide, x: number, z: number, lastTurn = 5): ChaffCloudView => ({
  id,
  side,
  center: { x, y: 10, z },
  radiusMeters: 38,
  createdOnTurn: 3,
  lastTurn,
});

/** Every typed array the overlay would upload, in a stable order. */
function buffers(group: THREE.Group): ArrayLike<number>[] {
  const found: ArrayLike<number>[] = [];
  group.traverse((node) => {
    if (!(node instanceof THREE.Mesh || node instanceof THREE.LineSegments)) return;
    const geometry = node.geometry as THREE.BufferGeometry;
    for (const attribute of Object.values(geometry.attributes)) found.push(attribute.array);
    if (node instanceof THREE.InstancedMesh) {
      found.push(node.instanceMatrix.array, node.instanceColor!.array);
    }
  });
  return found;
}

const parts = (group: THREE.Group) => ({
  puffs: group.getObjectByName('chaff-cloud-puffs') as THREE.InstancedMesh,
  rings: group.getObjectByName('chaff-cloud-rings') as THREE.LineSegments,
});

describe('Chaff Cloud overlay (issue #107)', () => {
  it('allocates every GPU buffer once, however many clouds come and go', () => {
    const overlay = createChaffCloudOverlay();
    const first = buffers(overlay.group);
    expect(first.length).toBeGreaterThan(4);
    const { puffs, rings } = parts(overlay.group);
    expect([puffs.count, rings.geometry.drawRange.count]).toEqual([0, 0]);

    const many = Array.from({ length: MAX_CHAFF_CLOUDS + 3 }, (_, i) =>
      cloud(`c${i}`, i % 2 ? 'south' : 'north', i * 8 - 50, i % 2 ? 70 : -70),
    );
    overlay.sync(many.slice(0, 1), terrain, 3, 'north');
    const perCloud = puffs.count;
    expect(perCloud).toBeGreaterThan(0);
    overlay.sync(many, terrain, 3, 'north');
    expect(puffs.count).toBe(perCloud * MAX_CHAFF_CLOUDS);
    overlay.addLive(cloud('late', 'north', 0, 0), terrain);
    overlay.tick(0.5);
    overlay.sync([], terrain, 9, 'north');
    expect([puffs.count, rings.geometry.drawRange.count]).toEqual([0, 0]);

    const last = buffers(overlay.group);
    expect(last).toHaveLength(first.length);
    last.forEach((array, i) => expect(array).toBe(first[i]));
    overlay.dispose();
  });

  it('draws the edge of the cover on the ground, coloured by side and dashed in the last turn', () => {
    const overlay = createChaffCloudOverlay();
    const { rings } = parts(overlay.group);
    const ring = (side: FactionSide, turnNumber: number) => {
      overlay.sync([cloud('c', side, 10, -40)], terrain, turnNumber, 'north');
      const position = rings.geometry.getAttribute('position');
      const color = rings.geometry.getAttribute('color');
      return { position, count: rings.geometry.drawRange.count, color: [color.getX(0), color.getY(0), color.getZ(0)] };
    };
    const friendly = ring('north', 3);
    for (let i = 0; i < friendly.count; i += 1) {
      expect(Math.hypot(friendly.position.getX(i) - 10, friendly.position.getZ(i) + 40)).toBeCloseTo(38, 3);
    }
    const enemy = ring('south', 3);
    expect(enemy.color).not.toEqual(friendly.color);
    expect(enemy.count).toBe(friendly.count);
    expect(ring('north', 5).count).toBe(friendly.count / 2);
    overlay.dispose();
  });

  it('opens a new cloud over time, and at once with reduced motion', () => {
    const reach = (motion: boolean): number => {
      const overlay = createChaffCloudOverlay();
      overlay.setMotion(motion);
      overlay.addLive(cloud('c', 'north', 0, 0), terrain);
      const { puffs } = parts(overlay.group);
      const matrix = new THREE.Matrix4();
      let far = 0;
      for (let i = 0; i < puffs.count; i += 1) {
        puffs.getMatrixAt(i, matrix);
        far = Math.max(far, Math.hypot(matrix.elements[12]!, matrix.elements[14]!));
      }
      overlay.dispose();
      return far;
    };
    expect(reach(true)).toBeCloseTo(0, 5);
    expect(reach(false)).toBeGreaterThan(30);
  });

  it('renders preallocated floating turn-duration labels (CHAFF · 2t / 1t) that update and hide with zero leaks', () => {
    expect(computeChaffCloudRemainingTurns(cloud('c', 'north', 0, 0, 5), 3)).toBe(3);
    expect(computeChaffCloudRemainingTurns(cloud('c', 'north', 0, 0, 5), 4)).toBe(2);
    expect(computeChaffCloudRemainingTurns(cloud('c', 'north', 0, 0, 5), 5)).toBe(1);
    expect(formatChaffCloudBadgeLabel(2)).toBe('CHAFF · 2t');
    expect(formatChaffCloudBadgeLabel(1)).toBe('CHAFF · 1t');

    const overlay = createChaffCloudOverlay();
    const initialSprites = [...overlay.badgeSprites];
    const initialMaterials = initialSprites.map((s) => s.material);
    expect(initialSprites).toHaveLength(MAX_CHAFF_CLOUDS);
    expect(initialSprites.every((s) => !s.visible)).toBe(true);

    const friendly = cloud('c-friendly', 'north', -20, -70, 5);
    const enemy = cloud('c-enemy', 'south', 20, 70, 4);
    overlay.sync([friendly, enemy], terrain, 4, 'north');

    const visible = overlay.badgeSprites.filter((s) => s.visible);
    expect(visible).toHaveLength(2);
    expect(visible.map((s) => s.userData.label)).toEqual(['CHAFF · 2t', 'CHAFF · 1t']);
    expect(visible.map((s) => s.userData.thinning)).toEqual([false, true]);
    expect(visible[0]!.position.x).toBeCloseTo(-20, 4);
    expect(visible[0]!.position.z).toBeCloseTo(-70, 4);
    expect(visible[0]!.position.y).toBeGreaterThan(20);

    // Advancing turn updates labels in place without reallocating sprites or materials.
    overlay.sync([friendly], terrain, 5, 'north');
    const afterTurn = overlay.badgeSprites.filter((s) => s.visible);
    expect(afterTurn).toHaveLength(1);
    expect(afterTurn[0]!.userData.label).toBe('CHAFF · 1t');
    expect(afterTurn[0]!.userData.thinning).toBe(true);

    // Live burst opens a badge immediately.
    overlay.addLive(cloud('c-live', 'north', 0, -40, 7), terrain);
    expect(overlay.badgeSprites.filter((s) => s.visible)).toHaveLength(2);

    overlay.sync([], terrain, 8, 'north');
    expect(overlay.badgeSprites.every((s) => !s.visible)).toBe(true);

    // Exact same preallocated sprite & material instances throughout.
    expect(overlay.badgeSprites).toEqual(initialSprites);
    expect(overlay.badgeSprites.map((s) => s.material)).toEqual(initialMaterials);
    overlay.dispose();
  });

  it('shapes canopy veils thin and tints friendly vs. enemy clouds in place', () => {
    const overlay = createChaffCloudOverlay();
    overlay.setMotion(false);
    overlay.sync(
      [cloud('c-f', 'north', -10, -50), cloud('c-e', 'south', 10, 50)],
      terrain,
      3,
      'north',
    );
    const { puffs } = parts(overlay.group);
    const perCloud = puffs.count / 2;

    const matrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    puffs.getMatrixAt(0, matrix);
    matrix.decompose(pos, quat, scale);
    // Wispy horizontal veil: vertical thickness is much thinner than horizontal spread.
    expect(scale.y).toBeLessThan(scale.x * 0.25);
    expect(scale.y).toBeLessThan(scale.z * 0.3);

    const friendlyColor = new THREE.Color();
    const enemyColor = new THREE.Color();
    puffs.getColorAt(0, friendlyColor);
    puffs.getColorAt(perCloud, enemyColor);
    expect(friendlyColor.equals(enemyColor)).toBe(false);

    overlay.dispose();
  });
});

function fireChaff(engine: MatchEngine, side: FactionSide): ResolutionTimeline {
  const result = engine.dispatch(side, {
    type: 'fire',
    unitId: `${side}-howitzer`,
    aim: { azimuthDeg: side === 'north' ? 180 : 0, elevationDeg: 70, powerPct: 25 },
    ordnanceType: 'howitzer_chaff_155mm',
  });
  if (!result.ok) throw new Error(result.message);
  return result.timeline;
}

function play(timeline: ResolutionTimeline) {
  const cues: PlaybackCue[] = [];
  const opened: { readonly cloud: ChaffCloudView; readonly cuesSoFar: number }[] = [];
  const player = createTimelinePlayer({
    onShellPose: () => {},
    onShellVisibility: () => {},
    onApplyCraterPatch: () => {},
    onImpactEffect: () => {},
    onChaffCloudDeployed: (c) => opened.push({ cloud: c, cuesSoFar: cues.length }),
  });
  void player.play(timeline, (cue) => cues.push(cue));
  for (let i = 0; i < 5000 && player.isPlaying(); i += 1) player.tick(0.02);
  expect(player.isPlaying()).toBe(false);
  return { cues, opened };
}

describe('Chaff playback (ADR-0004)', () => {
  it('sends the launch and burst of a friendly round as cues and opens its cloud once', () => {
    const engine = createMatch({ seed: 107, flatTerrain: true });
    const { cues, opened } = play(fireChaff(engine, 'north'));
    expect(
      cues.flatMap((c) =>
        c.type === 'projectile_launched' || c.type === 'projectile_impacted'
          ? [[c.type, c.ordnanceType]]
          : [],
      ),
    ).toEqual([
      ['projectile_launched', 'howitzer_chaff_155mm'],
      ['projectile_impacted', 'howitzer_chaff_155mm'],
    ]);
    expect(opened.map((o) => o.cloud)).toEqual(engine.getFactionView('north').chaffClouds);
  });

  it('gives away no launch and raises no alarm for an enemy round, but shows its public cloud', () => {
    const engine = createMatch({ seed: 107, flatTerrain: true });
    engine.dispatch('north', { type: 'end_turn' });
    fireChaff(engine, 'south');
    engine.dispatch('south', { type: 'end_turn' });
    const { cues, opened } = play(engine.getIncomingTimeline('north')!);
    const types = cues.map((c) => c.type);
    expect(types).not.toContain('projectile_launched');
    expect(types).not.toContain('incoming_visible');
    expect(types).toContain('projectile_impacted');
    expect(opened).toHaveLength(1);
    expect(opened[0]!.cloud.side).toBe('south');

    const gun = engine.getFactionView('south').friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const shown = JSON.stringify({ cues, opened });
    expect(shown).not.toContain(`"x":${gun.position.x},`);
  });
});
