import type { HudHandlers, HudState, RadarStatus } from '../contracts/client';
import {
  COUNTER_BATTERY_CONFIG,
  hasRadar,
  unitDisplayName,
  unitTag,
  type ImpactContactIntel,
  type IntelFreshness,
  type IntelId,
  type QualitativeHitBand,
} from '../contracts/sim';

export interface IntelFeedView {
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

interface GroupedContactChip {
  readonly anchorId: IntelId;
  readonly count: number;
  readonly highestBand: QualitativeHitBand;
  readonly freshness: IntelFreshness;
  readonly ageTurns: number;
  readonly label: string;
}

const COALESCE_RADIUS_METERS = 10;

const BAND_RANK: Readonly<Record<QualitativeHitBand, number>> = {
  light: 1,
  heavy: 2,
  direct: 3,
};

function groupImpactContactsForStrip(
  contacts: readonly ImpactContactIntel[],
): GroupedContactChip[] {
  if (contacts.length === 0) return [];

  const sorted = [...contacts].sort((a, b) => {
    const rankDiff = BAND_RANK[b.hitBand] - BAND_RANK[a.hitBand];
    if (rankDiff !== 0) return rankDiff;
    const ageDiff = a.ageTurns - b.ageTurns;
    if (ageDiff !== 0) return ageDiff;
    return a.id.localeCompare(b.id);
  });

  const assigned = new Set<IntelId>();
  const chips: GroupedContactChip[] = [];

  for (const anchor of sorted) {
    if (assigned.has(anchor.id)) continue;
    assigned.add(anchor.id);

    let count = 1;
    let minAge = anchor.ageTurns;
    let freshest: IntelFreshness = anchor.freshness;

    for (const candidate of sorted) {
      if (assigned.has(candidate.id)) continue;
      const dist2d = Math.hypot(
        candidate.position.x - anchor.position.x,
        candidate.position.z - anchor.position.z,
      );
      if (dist2d < COALESCE_RADIUS_METERS) {
        assigned.add(candidate.id);
        count += 1;
        if (candidate.ageTurns < minAge) {
          minAge = candidate.ageTurns;
          freshest = candidate.freshness;
        }
      }
    }

    const bandUpper = anchor.hitBand.toUpperCase();
    chips.push({
      anchorId: anchor.id,
      count,
      highestBand: anchor.hitBand,
      freshness: freshest,
      ageTurns: minAge,
      label: count > 1 ? `×${count} · ${bandUpper}` : bandUpper,
    });
  }

  return chips;
}

const RADAR_STATUS_COPY: Readonly<Record<RadarStatus, { text: string; title: string }>> = {
  passive: {
    text: 'Radar passive',
    title: 'Your Radar Truck is listening. Origin Zones come at their normal size.',
  },
  overclocked: {
    text: 'Radar high-gain',
    title: "Overclocked: Origin Zones from the enemy's next shots will be tighter.",
  },
  fallback: {
    text: `Acoustic Fallback ×${COUNTER_BATTERY_CONFIG.acousticFallbackMultiplier}`,
    title:
      'Your Radar Truck is destroyed. Origin Zones are wider, and Counter-Battery Lock no longer tightens them.',
  },
};

function freshnessLabel(freshness: IntelFreshness): string {
  switch (freshness) {
    case 'fresh':
      return 'Fresh';
    case 'aging':
      return 'Aging';
    case 'stale':
      return 'Stale';
  }
}

/**
 * Top-right Enemy Battery & Intel strip (ADR-0001):
 * - Displays each opposing Unit strictly as `Hidden` or `Destroyed` (never HP, rack state, or coords).
 * - Displays active Battlefield Intel indicators (Deployment Zone, Origin Zones, Impact Contacts)
 *   with single-click camera targeting via `onFocusIntel` / `onFocusBookmark`.
 */
export function createIntelFeed(handlers: HudHandlers): IntelFeedView {
  const container = document.createElement('section');
  container.className = 'cb-intel-feed';
  container.dataset.hudIntelFeed = 'true';
  container.setAttribute('aria-label', 'Enemy Battery and Intel');

  const batteryRow = document.createElement('div');
  batteryRow.className = 'cb-intel-feed__battery';
  batteryRow.dataset.intelEnemyBattery = 'true';

  const indicatorsRow = document.createElement('div');
  indicatorsRow.className = 'cb-intel-feed__indicators';
  indicatorsRow.dataset.intelIndicators = 'true';

  // The player's own radar (issue #112): it decides how good every chip beside it is.
  const radarEl = document.createElement('span');
  radarEl.className = 'cb-radar-status';
  radarEl.dataset.hudRadarStatus = 'true';
  radarEl.setAttribute('role', 'status');
  radarEl.hidden = true;

  container.append(batteryRow, radarEl, indicatorsRow);

  return {
    element: container,

    update(hudState: HudState): void {
      batteryRow.replaceChildren();
      for (const opp of hudState.opposingUnits) {
        const originZone =
          hudState.intel.originZones.find((z) => z.sourceUnitId === opp.id) ?? null;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cb-enemy-slot';
        btn.dataset.enemyUnit = opp.id;
        btn.dataset.enemyClass = opp.unitClass;
        btn.dataset.enemyVisibility = opp.visibility;

        const nameEl = document.createElement('span');
        nameEl.className = 'cb-enemy-slot__name';
        nameEl.textContent = unitDisplayName(opp.id, opp.unitClass);

        const stateEl = document.createElement('span');
        stateEl.className = 'cb-enemy-slot__state';
        stateEl.textContent = opp.visibility === 'destroyed' ? 'Destroyed' : 'Hidden';

        btn.append(nameEl, stateEl);

        if (opp.visibility === 'hidden' && originZone) {
          const ozBadge = document.createElement('span');
          ozBadge.className = `cb-enemy-slot__meta cb-enemy-slot__meta--${originZone.freshness}`;
          ozBadge.dataset.originZoneBadge = originZone.id;
          ozBadge.dataset.lockLevel = String(originZone.lockLevel);
          ozBadge.dataset.intelFreshness = originZone.freshness;
          ozBadge.dataset.intelAge = String(originZone.ageTurns);
          ozBadge.textContent =
            originZone.ageTurns > 0
              ? `L${originZone.lockLevel} · ${freshnessLabel(originZone.freshness)} (${originZone.ageTurns}t)`
              : `L${originZone.lockLevel} · ${freshnessLabel(originZone.freshness)}`;
          btn.appendChild(ozBadge);
        }

        btn.addEventListener('click', () => {
          if (opp.visibility === 'destroyed') {
            handlers.onFocusIntel(opp.id);
          } else if (originZone) {
            handlers.onFocusIntel(originZone.id);
          } else if (hudState.intel.deploymentZone) {
            handlers.onFocusIntel(hudState.intel.deploymentZone.id);
          } else {
            handlers.onFocusBookmark('target');
          }
        });

        batteryRow.appendChild(btn);
      }

      radarEl.hidden = hudState.radarStatus === null;
      if (hudState.radarStatus !== null && radarEl.dataset.radarStatus !== hudState.radarStatus) {
        radarEl.dataset.radarStatus = hudState.radarStatus;
        radarEl.textContent = RADAR_STATUS_COPY[hudState.radarStatus].text;
        radarEl.title = RADAR_STATUS_COPY[hudState.radarStatus].title;
      }

      indicatorsRow.replaceChildren();
      let hasAnyIndicator = false;

      if (hudState.intel.deploymentZone) {
        hasAnyIndicator = true;
        const dz = hudState.intel.deploymentZone;
        const dzBtn = document.createElement('button');
        dzBtn.type = 'button';
        dzBtn.className = 'cb-intel-chip cb-intel-chip--deploy';
        dzBtn.dataset.intelFocus = dz.id;
        dzBtn.dataset.intelKind = 'deployment_zone';
        dzBtn.textContent = 'Deploy Zone';
        dzBtn.addEventListener('click', () => handlers.onFocusIntel(dz.id));
        indicatorsRow.appendChild(dzBtn);
      }

      for (const oz of hudState.intel.originZones) {
        hasAnyIndicator = true;
        const ozBtn = document.createElement('button');
        ozBtn.type = 'button';
        ozBtn.className = `cb-intel-chip cb-intel-chip--origin cb-intel-chip--${oz.unitClass}`;
        ozBtn.dataset.intelFocus = oz.id;
        ozBtn.dataset.intelKind = 'origin_zone';
        ozBtn.dataset.lockLevel = String(oz.lockLevel);
        ozBtn.dataset.intelAge = String(oz.ageTurns);
        ozBtn.dataset.intelFreshness = oz.freshness;
        const isEm = hasRadar(oz.unitClass);
        const clsTag = `${isEm ? 'EM ' : ''}${unitTag(oz.sourceUnitId, oz.unitClass)}`;
        if (isEm) {
          ozBtn.title = 'EM Origin Zone: the enemy Radar Truck Overclocked somewhere inside it';
        }
        const ageSuffix = oz.ageTurns > 0 ? ` (${oz.ageTurns}t)` : '';
        ozBtn.textContent = `${clsTag} · L${oz.lockLevel} · ${freshnessLabel(oz.freshness)}${ageSuffix}`;
        ozBtn.addEventListener('click', () => handlers.onFocusIntel(oz.id));
        indicatorsRow.appendChild(ozBtn);
      }

      const contactChips = groupImpactContactsForStrip(hudState.intel.impactContacts);
      for (const chip of contactChips) {
        hasAnyIndicator = true;
        const icBtn = document.createElement('button');
        icBtn.type = 'button';
        icBtn.className = `cb-intel-chip cb-intel-chip--contact cb-intel-chip--${chip.highestBand}`;
        icBtn.dataset.intelFocus = chip.anchorId;
        icBtn.dataset.intelKind = 'impact_contact';
        icBtn.dataset.hitBand = chip.highestBand;
        icBtn.dataset.intelFreshness = chip.freshness;
        icBtn.textContent = `${chip.label} · ${freshnessLabel(chip.freshness)}`;
        icBtn.addEventListener('click', () => handlers.onFocusIntel(chip.anchorId));
        indicatorsRow.appendChild(icBtn);
      }

      if (!hasAnyIndicator) {
        const emptyEl = document.createElement('span');
        emptyEl.className = 'cb-intel-feed__empty';
        emptyEl.dataset.intelEmpty = 'true';
        emptyEl.textContent = 'No Active Intel';
        indicatorsRow.appendChild(emptyEl);
      }
    },

    dispose(): void {
      batteryRow.replaceChildren();
      indicatorsRow.replaceChildren();
    },
  };
}
