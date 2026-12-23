import type { HudHandlers, HudState } from '../contracts/client';
import { unitDisplayName, type FriendlyUnitView } from '../contracts/sim';
import { createPinnedCardPill } from './scoot-controls';

export interface BatteryCardsView {
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

type CardState = 'active' | 'standby' | 'ready' | 'destroyed';

function resolveCardState(unit: FriendlyUnitView, hudState: HudState): CardState {
  if (unit.destroyed) return 'destroyed';
  if (hudState.activatedUnitId === unit.id) return 'active';
  if (hudState.activatedUnitId !== null && hudState.activatedUnitId !== unit.id) {
    return 'standby';
  }
  return 'ready';
}

function stateBadgeLabel(state: CardState): string {
  switch (state) {
    case 'active':
      return 'ACTIVATED';
    case 'standby':
      return 'Standby';
    case 'destroyed':
      return 'DESTROYED';
    case 'ready':
      return 'READY';
  }
}

export function createBatteryCards(handlers: HudHandlers): BatteryCardsView {
  const container = document.createElement('section');
  container.className = 'cb-battery-cards';
  container.dataset.hudBatteryCards = 'true';
  container.setAttribute('aria-label', 'Friendly Battery');

  const cardEls = new Map<
    string,
    {
      button: HTMLButtonElement;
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
    hpRow.className = 'cb-unit-card__metric';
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
    budgetRow.className = 'cb-unit-card__metric';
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
    container.appendChild(button);

    const entry = { button, badge, hpText, hpFill, budgetText, budgetFill, pills };
    cardEls.set(unit.id, entry);
    return entry;
  };

  return {
    element: container,

    update(hudState: HudState): void {
      const isPlayback = hudState.playbackPhase !== 'idle';
      container.dataset.playbackActive = isPlayback ? 'true' : 'false';

      const seen = new Set<string>();
      for (const unit of hudState.friendlyUnits) {
        seen.add(unit.id);
        const refs = getOrCreateCard(unit);
        const state = resolveCardState(unit, hudState);
        const isSelected = hudState.selectedUnitId === unit.id;

        refs.button.dataset.unitState = state;
        refs.button.dataset.unitSelected = isSelected ? 'true' : 'false';
        refs.button.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        refs.badge.textContent = stateBadgeLabel(state);

        const hpPct = unit.maxHp > 0 ? Math.max(0, Math.min(100, (unit.hp / unit.maxHp) * 100)) : 0;
        refs.hpText.textContent = `${unit.hp} / ${unit.maxHp} HP`;
        refs.hpFill.style.width = `${hpPct}%`;

        const budgetPct =
          unit.movementBudgetMeters > 0
            ? Math.max(0, Math.min(100, (unit.remainingBudgetMeters / unit.movementBudgetMeters) * 100))
            : 0;
        refs.budgetText.textContent = `${Math.round(unit.remainingBudgetMeters)} / ${unit.movementBudgetMeters} m`;
        refs.budgetFill.style.width = `${budgetPct}%`;

        refs.pills.replaceChildren();
        if (!unit.destroyed) {
          if (unit.fireActionSpent) {
            const pill = document.createElement('span');
            pill.className = 'cb-unit-pill cb-unit-pill--muted';
            pill.textContent = 'FIRED';
            refs.pills.appendChild(pill);
          }
          if (unit.reloadCooldownTurns > 0) {
            const pill = document.createElement('span');
            pill.className = 'cb-unit-pill cb-unit-pill--warn';
            const turns = unit.reloadCooldownTurns;
            pill.textContent = `Reloading · ${turns} ${turns === 1 ? 'turn' : 'turns'}`;
            pill.dataset.unitReloading = unit.id;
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
              clearancePill.textContent = 'Exposed';
            }
            refs.pills.appendChild(clearancePill);
          }
        }
      }

      for (const [id, refs] of cardEls.entries()) {
        if (!seen.has(id)) {
          refs.button.remove();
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
