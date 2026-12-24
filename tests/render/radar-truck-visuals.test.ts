import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  UNIT_PROFILES,
  type FriendlyUnitView,
  type OriginZoneIntel,
  type UnitClass,
} from '../../src/contracts/sim';
import {
  ORIGIN_ZONE_COLORS,
  createOriginZoneOverlay,
  sortOriginZonesByPriority,
} from '../../src/render/origin-zone-overlay';
import { DISH_SPIN_RAD_PER_SEC, createUnitMesh } from '../../src/render/unit-mesh';
import { createWreckMesh } from '../../src/render/wreck-mesh';
import { createMatch } from '../../src/sim';

const { terrain } = createMatch({ seed: 7, flatTerrain: true }).getFactionView('north');

function truckView(overclocked: boolean): FriendlyUnitView {
  const profile = UNIT_PROFILES.radar;
  return {
    id: 'north-radar',
    side: 'north',
    unitClass: 'radar',
    position: { x: 0, y: 0, z: -90 },
    hp: profile.maxHp,
    maxHp: profile.maxHp,
    destroyed: false,
    movementBudgetMeters: profile.movementBudgetMeters,
    remainingBudgetMeters: 0,
    needsReload: false,
    overclocked,
    isPinned: false,
    fireActionSpent: false,
    remainingChaffRounds: 0,
    counterBatteryLockLevel: 1,
    lastFiredPosition: null,
    scootClearanceRadiusMeters: profile.scootClearanceDistanceMeters,
    lockResetCleared: true,
  };
}

const zone = (unitClass: UnitClass, id = `oz-${unitClass}`): OriginZoneIntel => ({
  id,
  sourceUnitId: `south-${unitClass}`,
  unitClass,
  center: { x: 0, z: 60 },
  radiusMeters: 36,
  lockLevel: 1,
  ageTurns: 0,
  freshness: 'fresh',
  createdOnTurn: 1,
});

const triangles = (group: THREE.Object3D): number => {
  let count = 0;
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const geo = o.geometry as THREE.BufferGeometry;
      count += (geo.index ?? geo.getAttribute('position')).count / 3;
    }
  });
  return count;
};

describe('Radar Truck visuals (issue #112)', () => {
  it('is a clickable low-poly model whose dish keeps turning and ignores the drafted aim', () => {
    const truck = createUnitMesh('north-radar', 'radar');
    truck.group.traverse((o) => {
      if (o instanceof THREE.Mesh) expect(o.userData.unitId).toBe('north-radar');
    });
    expect(triangles(truck.group)).toBeLessThan(1200);

    truck.update(truckView(false), null, false, terrain);
    const { y: yaw } = truck.turretPivot.rotation;
    const { x: tilt } = truck.weaponPivot.rotation;
    truck.tick(0.5);
    expect(Math.abs(truck.turretPivot.rotation.y - yaw)).toBeCloseTo(DISH_SPIN_RAD_PER_SEC * 0.5);
    truck.setDishMotion(false);
    const still = truck.turretPivot.rotation.y;
    truck.update(
      truckView(false),
      { azimuthDeg: 90, elevationDeg: 70, powerPct: 50 },
      true,
      terrain,
    );
    truck.tick(0.5);
    expect(truck.turretPivot.rotation.y).toBe(still);
    expect(truck.weaponPivot.rotation.x).toBe(tilt);
    truck.dispose();
  });

  it('glows only while it Overclocks, also with reduced motion, and builds nothing for it', () => {
    const truck = createUnitMesh('north-radar', 'radar');
    const pulse = truck.group.getObjectByName('radar-overclock-pulse')!;
    const geometries = () => {
      const seen = new Set<THREE.BufferGeometry>();
      truck.group.traverse((o) => {
        if (o instanceof THREE.Mesh) seen.add(o.geometry as THREE.BufferGeometry);
      });
      return seen.size;
    };
    truck.update(truckView(false), null, false, terrain);
    expect(pulse.visible).toBe(false);
    const before = geometries();

    truck.setDishMotion(false);
    truck.update(truckView(true), null, false, terrain);
    expect(pulse.visible).toBe(true);
    expect(geometries()).toBe(before);
    truck.update(truckView(false), null, false, terrain);
    expect(pulse.visible).toBe(false);
    truck.dispose();
  });

  it('leaves a wreck of its own', () => {
    const wreckOf = (unitClass: UnitClass) =>
      createWreckMesh(
        { id: `south-${unitClass}`, side: 'south', unitClass, position: { x: 0, y: 0, z: 80 }, destroyedOnTurn: 3 },
        terrain,
      );
    const [radar, howitzer, mlrs] = (['radar', 'howitzer', 'mlrs'] as const).map(wreckOf);
    expect(triangles(radar!.group)).not.toBe(triangles(howitzer!.group));
    expect(triangles(radar!.group)).not.toBe(triangles(mlrs!.group));
    for (const wreck of [radar!, howitzer!, mlrs!]) wreck.dispose();
  });

  it('draws an EM Origin Zone in its own colour, double-ringed and under the shot zones', () => {
    const colors = Object.values(ORIGIN_ZONE_COLORS).map((c) => c.hex);
    expect(new Set(colors).size).toBe(colors.length);
    expect(
      sortOriginZonesByPriority([zone('mlrs'), zone('radar'), zone('howitzer')]).map(
        (z) => z.unitClass,
      ),
    ).toEqual(['mlrs', 'howitzer', 'radar']);

    const overlay = createOriginZoneOverlay();
    overlay.sync([zone('radar'), zone('howitzer')], [], terrain);
    const line = (id: string) =>
      overlay.group.getObjectByName(`origin-zone-perimeter-${id}`) as THREE.LineSegments;
    const maxGap = (id: string): number => {
      const pos = line(id).geometry.getAttribute('position');
      const radii = Array.from({ length: pos.count }, (_, i) =>
        Math.hypot(pos.getX(i), pos.getZ(i) - 60),
      );
      return Math.max(...radii) - Math.min(...radii);
    };
    expect(maxGap('oz-radar')).toBeGreaterThan(2);
    expect(maxGap('oz-howitzer')).toBeLessThan(1);
    expect(line('oz-radar').renderOrder).toBeLessThan(line('oz-howitzer').renderOrder);
    overlay.dispose();
  });
});
