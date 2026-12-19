import { MAX_MAP_PINS, type HudHandlers, type HudState, type InteractionMode } from '../contracts/client';
import type { FriendlyUnitView, UnitId } from '../contracts/sim';

export const PINNED_CARD_PILL_TEXT = 'Pinned · >32°';

export type SmartModeTrigger = 'post_fire' | 'select_unit' | 'turn_start' | 'post_move';

/**
 * Pure smart mode default resolver:
 * - Auto-enters `scoot` post-fire if remaining Movement Budget > 0 and Unit is not Pinned.
 * - Auto-enters `scoot` when previewing an MLRS on Reload Cooldown (or an already-fired Unit
 *   with budget left) unless Pinned, Standby, or out of budget.
 * - Returns to `aim` for Pinned Units (so Aim & Fire remain accessible), Standby Units,
 *   exhausted Movement Budget, or ready-to-fire Units.
 */
export function resolveSmartInteractionMode(
  unit: FriendlyUnitView | null,
  activatedUnitId: UnitId | null,
  trigger: SmartModeTrigger,
): InteractionMode {
  if (!unit || unit.destroyed || unit.isPinned) {
    return 'aim';
  }
  const isStandby = activatedUnitId !== null && activatedUnitId !== unit.id;
  const hasBudget = unit.remainingBudgetMeters > 1e-3;
  if (isStandby || !hasBudget) {
    return 'aim';
  }

  switch (trigger) {
    case 'post_fire':
    case 'post_move':
      return 'scoot';
    case 'select_unit':
    case 'turn_start':
      return unit.reloadCooldownTurns > 0 || unit.fireActionSpent ? 'scoot' : 'aim';
  }
}

export function createPinnedCardPill(unitId: UnitId): HTMLSpanElement {
  const pill = document.createElement('span');
  pill.className = 'cb-unit-pill cb-unit-pill--danger';
  pill.dataset.unitPinned = unitId;
  pill.textContent = PINNED_CARD_PILL_TEXT;
  return pill;
}

export interface ScootControlsView {
  readonly modeToggleRow: HTMLDivElement;
  readonly panelEl: HTMLDivElement;
  readonly pinPanelEl: HTMLDivElement;
  update(hudState: HudState, isPlayerIdle: boolean): void;
  dispose(): void;
}

function formatMeters(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

/**
 * Renders the Aim / Scoot (`M`) mode segmented toggle and contextual Scoot-mode
 * Movement Budget + live hover path readout inside the Fire Control Dock.
 */
export function createScootControls(handlers: HudHandlers): ScootControlsView {
  const modeToggleRow = document.createElement('div');
  modeToggleRow.className = 'cb-mode-toggle';
  modeToggleRow.dataset.hudModeToggle = 'true';
  modeToggleRow.setAttribute('role', 'group');
  modeToggleRow.setAttribute('aria-label', 'Interaction Mode');

  const aimBtn = document.createElement('button');
  aimBtn.type = 'button';
  aimBtn.className = 'cb-mode-btn';
  aimBtn.dataset.hudModeBtn = 'aim';
  aimBtn.textContent = 'Aim';
  aimBtn.addEventListener('click', () => handlers.onSetMode('aim'));

  const scootBtn = document.createElement('button');
  scootBtn.type = 'button';
  scootBtn.className = 'cb-mode-btn';
  scootBtn.dataset.hudModeBtn = 'scoot';
  scootBtn.textContent = 'Scoot [M]';
  scootBtn.addEventListener('click', () => handlers.onSetMode('scoot'));

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'cb-mode-btn';
  pinBtn.dataset.hudModeBtn = 'pin';
  pinBtn.textContent = 'Pin [P]';
  pinBtn.title = 'Toggle Map Pin mode (P)';
  pinBtn.addEventListener('click', () => handlers.onSetMode('pin'));

  modeToggleRow.append(aimBtn, scootBtn, pinBtn);

  const panelEl = document.createElement('div');
  panelEl.className = 'cb-scoot-panel';
  panelEl.dataset.hudScootPanel = 'true';
  panelEl.hidden = true;

  const budgetRow = document.createElement('div');
  budgetRow.className = 'cb-scoot-panel__row';

  const budgetLabel = document.createElement('span');
  budgetLabel.className = 'cb-scoot-panel__label';
  budgetLabel.textContent = 'Movement Budget';

  const budgetValue = document.createElement('span');
  budgetValue.className = 'cb-scoot-panel__value';
  budgetValue.dataset.hudScootBudget = 'true';
  budgetRow.append(budgetLabel, budgetValue);

  const barTrack = document.createElement('div');
  barTrack.className = 'cb-scoot-panel__bar';
  const barFill = document.createElement('div');
  barFill.className = 'cb-scoot-panel__bar-fill';
  barTrack.appendChild(barFill);

  const hoverReadout = document.createElement('div');
  hoverReadout.className = 'cb-scoot-panel__hover';
  hoverReadout.dataset.hudScootHover = 'true';

  panelEl.append(budgetRow, barTrack, hoverReadout);

  const pinPanelEl = document.createElement('div');
  pinPanelEl.className = 'cb-pin-panel';
  pinPanelEl.dataset.hudPinPanel = 'true';
  pinPanelEl.hidden = true;

  const pinRow = document.createElement('div');
  pinRow.className = 'cb-pin-panel__row';

  const pinMeta = document.createElement('div');
  pinMeta.className = 'cb-pin-panel__meta';

  const pinLabel = document.createElement('span');
  pinLabel.className = 'cb-pin-panel__label';
  pinLabel.textContent = 'Chalk Pins';

  const pinCountValue = document.createElement('span');
  pinCountValue.className = 'cb-pin-panel__value';
  pinCountValue.dataset.hudPinCount = 'true';
  pinCountValue.textContent = `0 / ${MAX_MAP_PINS}`;

  pinMeta.append(pinLabel, pinCountValue);

  const clearPinsBtn = document.createElement('button');
  clearPinsBtn.type = 'button';
  clearPinsBtn.className = 'cb-pin-panel__clear';
  clearPinsBtn.dataset.hudAction = 'clear-pins';
  clearPinsBtn.textContent = 'Clear All';
  clearPinsBtn.disabled = true;
  clearPinsBtn.addEventListener('click', () => handlers.onClearMapPins?.());

  pinRow.append(pinMeta, clearPinsBtn);

  const pinHint = document.createElement('div');
  pinHint.className = 'cb-pin-panel__hint';
  pinHint.textContent = 'Click terrain to place pin · Click existing pin to remove';

  pinPanelEl.append(pinRow, pinHint);

  return {
    modeToggleRow,
    panelEl,
    pinPanelEl,

    update(hudState: HudState, isPlayerIdle: boolean): void {
      const selectedUnit =
        hudState.friendlyUnits.find((u) => u.id === hudState.selectedUnitId) ?? null;
      const isAim = hudState.mode === 'aim';
      const isScoot = hudState.mode === 'scoot';
      const isPin = hudState.mode === 'pin';
      const pinCount = hudState.mapPins?.length ?? 0;

      aimBtn.dataset.active = isAim ? 'true' : 'false';
      aimBtn.setAttribute('aria-pressed', isAim ? 'true' : 'false');
      aimBtn.disabled = !isPlayerIdle || !selectedUnit || selectedUnit.destroyed;

      scootBtn.dataset.active = isScoot ? 'true' : 'false';
      scootBtn.setAttribute('aria-pressed', isScoot ? 'true' : 'false');
      scootBtn.disabled = !isPlayerIdle || !hudState.canScoot;

      pinBtn.dataset.active = isPin ? 'true' : 'false';
      pinBtn.setAttribute('aria-pressed', isPin ? 'true' : 'false');
      pinBtn.disabled = !isPlayerIdle;
      pinBtn.textContent = pinCount > 0 ? `Pin [P] · ${pinCount}` : 'Pin [P]';

      pinPanelEl.hidden = !isPin;
      pinCountValue.textContent = `${pinCount} / ${MAX_MAP_PINS}`;
      clearPinsBtn.disabled = !isPlayerIdle || pinCount === 0;

      if (selectedUnit?.isPinned) {
        scootBtn.title = 'Pinned by >32° slopes — Aim & Fire still available';
      } else if (selectedUnit && selectedUnit.remainingBudgetMeters <= 1e-3) {
        scootBtn.title = 'Movement Budget exhausted for this turn';
      } else {
        scootBtn.title = 'Toggle Scoot mode (M)';
      }

      panelEl.hidden = !isScoot;
      if (!selectedUnit) {
        budgetValue.textContent = '0 / 0 m';
        barFill.style.width = '0%';
        hoverReadout.textContent = '';
        return;
      }

      const remaining = Math.max(0, selectedUnit.remainingBudgetMeters);
      const total = selectedUnit.movementBudgetMeters;
      const pct = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
      budgetValue.textContent = `${formatMeters(remaining)} / ${total} m`;
      barFill.style.width = `${pct}%`;

      if (selectedUnit.isPinned) {
        hoverReadout.dataset.state = 'pinned';
        hoverReadout.textContent = `${PINNED_CARD_PILL_TEXT} · Aim & Fire still available`;
        return;
      }

      const hover = hudState.hoveredScootPath;
      if (hover && hover.valid) {
        hoverReadout.dataset.state = hover.clearsScootLock ? 'lock-clear' : 'valid';
        const costText = formatMeters(hover.costMeters);
        const leftText = formatMeters(hover.remainingBudgetMeters);
        hoverReadout.textContent = hover.clearsScootLock
          ? `Path ${costText} m · ${leftText} m left · Lock Reset ✓`
          : `Path ${costText} m · ${leftText} m left`;
      } else if (hover && !hover.valid) {
        hoverReadout.dataset.state = 'invalid';
        hoverReadout.textContent = 'Unreachable · Over budget or >32° slope';
      } else {
        hoverReadout.dataset.state = 'idle';
        hoverReadout.textContent = 'Click inside footprint to Scoot · Crater 1.75× · >32° blocked';
      }
    },

    dispose(): void {
      modeToggleRow.remove();
      panelEl.remove();
      pinPanelEl.remove();
    },
  };
}
