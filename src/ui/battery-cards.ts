import type { HudHandlers, HudState } from '../contracts/client';
import {
  hasRadar,
  unitDisplayName,
  type FriendlyUnitView,
  type RadarMaskingReadout,
  type UnitId,
} from '../contracts/sim';
import {
  createPinnedCardPill,
  formatPipCost,
  describeCover,
  isCoverDefeated,
} from './scoot-controls';

export interface BatteryCardsView {
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

export const OVERCLOCK_LABEL = `Overclock · ${formatPipCost(1)}`;
export const OVERCLOCK_TITLE =
  "High-Gain Overclock (O): the enemy's next shots give you tighter Origin Zones, but the enemy gets an EM Origin Zone around this truck.";

type CardState = 'ready' | 'empty' | 'fired' | 'destroyed' | 'passive' | 'overclocked';

function resolveCardState(unit: FriendlyUnitView): CardState {
  if (unit.destroyed) return 'destroyed';
  if (hasRadar(unit.unitClass)) return unit.overclocked ? 'overclocked' : 'passive';
  if (unit.fireActionSpent) return 'fired';
  return unit.needsReload ? 'empty' : 'ready';
}

function stateBadgeLabel(state: CardState): string {
  switch (state) {
    case 'empty':
      return 'EMPTY';
    case 'fired':
      return 'FIRED';
    case 'destroyed':
      return 'DESTROYED';
    case 'ready':
      return 'READY';
    case 'passive':
      return 'PASSIVE';
    case 'overclocked':
      return 'HIGH-GAIN';
  }
}

/** How well terrain and Chaff hide a Unit from the enemy radar where it stands (issues #106, #107). */
function createCoverPill(unitId: UnitId, masking: RadarMaskingReadout): HTMLSpanElement {
  const { label, wider } = describeCover(masking);
  const defeated = !wider && isCoverDefeated(masking);
  const pill = document.createElement('span');
  const tone = wider ? 'cover' : defeated ? 'cover-defeated' : 'muted';
  pill.className = `cb-unit-pill cb-unit-pill--${tone}`;
  pill.dataset.unitCover = unitId;
  pill.dataset.cover = masking.cover;
  pill.dataset.defeated = defeated ? 'true' : 'false';
  pill.dataset.chaff = masking.inChaff ? 'true' : 'false';
  // Three cards share a phone's width, so a Unit in Chaff shows the sum and not its parts.
  pill.textContent = defeated
    ? 'Cover: No Help'
    : `Cover: ${masking.inChaff ? `Chaff ${wider}` : label}`;
  pill.title = defeated
    ? 'The enemy radar is Overclocked and sees past ridges: cover will not help this turn.'
    : wider
      ? `${masking.inChaff ? `Inside a Chaff Cloud (${label})` : 'High ground in front of this Unit'}: its Origin Zone gets ${wider} wider.`
      : 'No high ground between this Unit and the enemy half: its Origin Zone gets no wider.';
  return pill;
}

export function createBatteryCards(handlers: HudHandlers): BatteryCardsView {
  const container = document.createElement('section');
  container.className = 'cb-battery-cards';
  container.dataset.hudBatteryCards = 'true';
  container.setAttribute('aria-label', 'Friendly Battery');

  const cardEls = new Map<
    string,
    {
      /** The card itself, or for a Radar Truck the slot that also holds its Overclock button. */
      root: HTMLElement;
      button: HTMLButtonElement;
      overclockBtn: HTMLButtonElement | null;
      badge: HTMLSpanElement;
      hpText: HTMLSpanElement;
      hpFill: HTMLDivElement;
      budgetText: HTMLSpanElement;
      budgetFill: HTMLDivElement;
      pills: HTMLDivElement;
    }
  >();

  const getOrCreateCard = (unit: FriendlyUnitView) => {
    const existing = cardEls.get(unit.id);
    if (existing) return existing;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cb-unit-card';
    button.dataset.unitCard = unit.id;
    button.dataset.unitClass = unit.unitClass;
    button.addEventListener('click', () => handlers.onSelectUnit(unit.id));

    const header = document.createElement('div');
    header.className = 'cb-unit-card__header';

    const title = document.createElement('span');
    title.className = 'cb-unit-card__title';
    title.textContent = unitDisplayName(unit.id, unit.unitClass);

    const badge = document.createElement('span');
    badge.className = 'cb-unit-card__badge';
    badge.dataset.unitBadge = unit.id;
    header.append(title, badge);

    const hpRow = document.createElement('div');
    hpRow.className = 'cb-unit-card__metric cb-unit-card__metric--hp';
    const hpText = document.createElement('span');
    hpText.className = 'cb-unit-card__metric-text';
    hpText.dataset.unitHp = unit.id;
    const hpTrack = document.createElement('div');
    hpTrack.className = 'cb-unit-card__bar';
    const hpFill = document.createElement('div');
    hpFill.className = 'cb-unit-card__bar-fill cb-unit-card__bar-fill--hp';
    hpTrack.appendChild(hpFill);
    hpRow.append(hpText, hpTrack);

    const budgetRow = document.createElement('div');
    budgetRow.className = 'cb-unit-card__metric cb-unit-card__metric--budget';
    const budgetText = document.createElement('span');
    budgetText.className = 'cb-unit-card__metric-text';
    budgetText.dataset.unitBudget = unit.id;
    const budgetTrack = document.createElement('div');
    budgetTrack.className = 'cb-unit-card__bar';
    const budgetFill = document.createElement('div');
    budgetFill.className = 'cb-unit-card__bar-fill cb-unit-card__bar-fill--budget';
    budgetTrack.appendChild(budgetFill);
    budgetRow.append(budgetText, budgetTrack);

    const pills = document.createElement('div');
    pills.className = 'cb-unit-card__pills';

    button.append(header, hpRow, budgetRow, pills);

    // A button cannot sit inside the card, which is one itself, so the two share a slot.
    let root: HTMLElement = button;
    let overclockBtn: HTMLButtonElement | null = null;
    if (hasRadar(unit.unitClass)) {
      root = document.createElement('div');
      root.className = 'cb-unit-slot';
      overclockBtn = document.createElement('button');
      overclockBtn.type = 'button';
      overclockBtn.className = 'cb-unit-slot__overclock';
      overclockBtn.dataset.hudAction = 'overclock-card';
      overclockBtn.title = OVERCLOCK_TITLE;
      overclockBtn.textContent = OVERCLOCK_LABEL;
      overclockBtn.addEventListener('click', () => handlers.onOverclock());
      root.append(button, overclockBtn);
    }
    container.appendChild(root);

    const entry = { root, button, overclockBtn, badge, hpText, hpFill, budgetText, budgetFill, pills };
    cardEls.set(unit.id, entry);
    return entry;
  };

  return {
    element: container,

    update(hudState: HudState): void {
      const isPlayback = hudState.playbackPhase !== 'idle';
      container.dataset.playbackActive = isPlayback ? 'true' : 'false';
      const chaffCoveredIds = new Set(hudState.chaffPreviewCoveredUnitIds ?? []);

      const seen = new Set<string>();
      for (const unit of hudState.friendlyUnits) {
        seen.add(unit.id);
        const refs = getOrCreateCard(unit);
        const state = resolveCardState(unit);
        const isSelected = hudState.selectedUnitId === unit.id;
        const isChaffCovered = !unit.destroyed && chaffCoveredIds.has(unit.id);

        refs.button.dataset.unitState = state;
        refs.button.dataset.unitSelected = isSelected ? 'true' : 'false';
        refs.button.dataset.chaffPreviewCovered = isChaffCovered ? 'true' : 'false';
        refs.button.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        refs.badge.textContent = stateBadgeLabel(state);

        const hpPct = unit.maxHp > 0 ? Math.max(0, Math.min(100, (unit.hp / unit.maxHp) * 100)) : 0;
        refs.hpText.textContent = `${unit.hp} / ${unit.maxHp} HP`;
        refs.hpFill.style.width = `${hpPct}%`;

        const budgetPct =
          unit.movementBudgetMeters > 0
            ? Math.max(0, Math.min(100, (unit.remainingBudgetMeters / unit.movementBudgetMeters) * 100))
            : 0;
        // A turn starts with no Movement Budget: until a Command Pip buys some, show what it would buy.
        refs.budgetText.textContent =
          unit.remainingBudgetMeters > 1e-3
            ? `${Math.round(unit.remainingBudgetMeters)} m free`
            : `Scoot ${unit.movementBudgetMeters} m · ${formatPipCost(1)}`;
        refs.budgetFill.style.width = `${budgetPct}%`;

        if (refs.overclockBtn) {
          refs.overclockBtn.hidden = unit.destroyed;
          refs.overclockBtn.disabled = isPlayback || !hudState.canOverclock;
          refs.overclockBtn.dataset.overclocked = unit.overclocked ? 'true' : 'false';
          refs.overclockBtn.textContent = unit.overclocked ? 'Overclocked' : OVERCLOCK_LABEL;
        }

        refs.pills.replaceChildren();
        if (unit.destroyed && hudState.radarStatus === 'fallback' && hasRadar(unit.unitClass)) {
          const pill = document.createElement('span');
          pill.className = 'cb-unit-pill cb-unit-pill--danger';
          pill.dataset.unitFallback = unit.id;
          pill.textContent = 'Acoustic Fallback';
          refs.pills.appendChild(pill);
        }
        if (!unit.destroyed) {
          if (unit.needsReload) {
            const pill = document.createElement('span');
            pill.className = 'cb-unit-pill cb-unit-pill--warn';
            pill.textContent = `Needs Reload · ${formatPipCost(1)}`;
            pill.dataset.unitNeedsReload = unit.id;
            refs.pills.appendChild(pill);
          }
          if (unit.isPinned) {
            refs.pills.appendChild(createPinnedCardPill(unit.id));
          }
          if (unit.lastFiredPosition !== null) {
            const lockPill = document.createElement('span');
            const lockTone =
              unit.counterBatteryLockLevel === 3
                ? 'cb-unit-pill--danger'
                : unit.counterBatteryLockLevel === 2
                  ? 'cb-unit-pill--warn'
                  : 'cb-unit-pill--lock-l1';
            lockPill.className = `cb-unit-pill ${lockTone}`;
            lockPill.dataset.unitLock = unit.id;
            lockPill.dataset.unitLockLevel = String(unit.counterBatteryLockLevel);
            lockPill.textContent = `Lock Lvl ${unit.counterBatteryLockLevel}`;
            refs.pills.appendChild(lockPill);

            const clearancePill = document.createElement('span');
            clearancePill.dataset.unitClearance = unit.id;
            if (unit.lockResetCleared) {
              clearancePill.className = 'cb-unit-pill cb-unit-pill--success';
              clearancePill.dataset.unitLockStatus = 'reset';
              clearancePill.textContent = 'Lock Reset ✓';
            } else {
              clearancePill.className = `cb-unit-pill ${
                unit.counterBatteryLockLevel === 3 ? 'cb-unit-pill--danger' : 'cb-unit-pill--warn'
              }`;
              clearancePill.dataset.unitLockStatus = 'exposed';
              clearancePill.textContent = 'No Lock Reset';
            }
            refs.pills.appendChild(clearancePill);
          }
          const masking = hudState.radarMasking?.[unit.id];
          if (masking) refs.pills.appendChild(createCoverPill(unit.id, masking));
        }
      }

      for (const [id, refs] of cardEls.entries()) {
        if (!seen.has(id)) {
          refs.root.remove();
          cardEls.delete(id);
        }
      }
    },

    dispose(): void {
      cardEls.clear();
      container.replaceChildren();
    },
  };
}
