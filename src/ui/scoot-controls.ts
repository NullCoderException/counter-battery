import type { HudHandlers, HudState, InteractionMode } from '../contracts/client';
import {
  fireActionPipCost,
  isArmed,
  type CommandPipCost,
  type FriendlyUnitView,
  type RadarCover,
  type RadarMaskingReadout,
  type UnitId,
} from '../contracts/sim';

export const PINNED_CARD_PILL_TEXT = 'Pinned · >32°';

/** `0 ◆`, `1 ◆`, `2 ◆`: how the HUD writes what an action costs (issue #111). */
export const formatPipCost = (cost: CommandPipCost): string => `${cost} ◆`;

/** The player-facing summary of Radar Masking (issue #106). */
export const RADAR_COVER_LABELS: Readonly<Record<RadarCover, string>> = {
  exposed: 'Exposed',
  partial: 'Partial',
  masked: 'Masked',
};

/** Cover that an enemy Overclock sees past this turn. Exposed ground has none to lose. */
export const isCoverDefeated = (masking: RadarMaskingReadout): boolean =>
  masking.defeatedByOverclock && masking.cover !== 'exposed';

/**
 * What a spot's cover does for the next shot fired there, terrain and Chaff together: a short name,
 * and how much wider it makes the Origin Zone, or `null` when it does not help. An Overclock sees
 * past ridges and not past Chaff (issue #107).
 */
export function describeCover(masking: RadarMaskingReadout): {
  readonly label: string;
  readonly wider: string | null;
} {
  const ridge = RADAR_COVER_LABELS[masking.cover];
  const ridgeHelps = masking.cover !== 'exposed' && !masking.defeatedByOverclock;
  const label = !masking.inChaff ? ridge : ridgeHelps ? `Chaff + ${ridge}` : 'Chaff';
  return {
    label,
    wider: masking.inChaff || ridgeHelps ? `×${masking.totalMultiplier.toFixed(1)}` : null,
  };
}

export type SmartModeTrigger =
  | 'post_fire'
  | 'post_chaff'
  | 'select_unit'
  | 'turn_start'
  | 'post_move'
  | 'post_reload'
  | 'post_overclock';

/**
 * Pure smart mode default resolver:
 * - `aim` for a Unit that cannot Scoot: Pinned, or no bought Movement Budget and no Command Pip.
 * - `scoot` once the Unit has fired, and after a move that left bought budget to drive for free.
 * - `aim` for a Unit that can still fire this turn, a Manual Reload first included when both fit
 *   in the Command Pips left; else `scoot`. An unarmed Unit (the Radar Truck) never aims.
 */
export function resolveSmartInteractionMode(
  unit: FriendlyUnitView | null,
  remainingCommandPips: number,
  trigger: SmartModeTrigger,
): InteractionMode {
  if (!unit || unit.destroyed || unit.isPinned) {
    return 'aim';
  }
  const hasBudget = unit.remainingBudgetMeters > 1e-3;
  if (!hasBudget && remainingCommandPips < 1) return 'aim';
  if (trigger === 'post_fire' || (trigger === 'post_move' && hasBudget)) return 'scoot';
  const canStillFire =
    isArmed(unit.unitClass) &&
    !unit.fireActionSpent &&
    remainingCommandPips >= fireActionPipCost(unit.unitClass) + (unit.needsReload ? 1 : 0);
  return canStillFire ? 'aim' : 'scoot';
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
  update(hudState: HudState, isPlayerIdle: boolean): void;
  dispose(): void;
}

function formatMeters(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

/**
 * Renders the Aim / Scoot (`M`) / Pin (`P`) mode segmented toggle and contextual
 * Scoot-mode Movement Budget + live hover path readout inside the Fire Control Dock.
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
  pinBtn.title = 'Map Pin mode (P)';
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

  // Radar Masking where the hovered Scoot ends (issue #106).
  const coverReadout = document.createElement('div');
  coverReadout.className = 'cb-scoot-panel__cover';
  coverReadout.dataset.hudScootCover = 'true';
  coverReadout.hidden = true;

  panelEl.append(budgetRow, barTrack, hoverReadout, coverReadout);

  return {
    modeToggleRow,
    panelEl,

    update(hudState: HudState, isPlayerIdle: boolean): void {
      const selectedUnit =
        hudState.friendlyUnits.find((u) => u.id === hudState.selectedUnitId) ?? null;
      const isAimMode = hudState.mode === 'aim';
      const isScootMode = hudState.mode === 'scoot';
      const isPinMode = hudState.mode === 'pin';
      const pinCount = hudState.mapPins?.length ?? 0;

      aimBtn.dataset.active = isAimMode ? 'true' : 'false';
      aimBtn.setAttribute('aria-pressed', isAimMode ? 'true' : 'false');
      aimBtn.disabled =
        !isPlayerIdle ||
        !selectedUnit ||
        selectedUnit.destroyed ||
        !isArmed(selectedUnit.unitClass);

      scootBtn.dataset.active = isScootMode ? 'true' : 'false';
      scootBtn.setAttribute('aria-pressed', isScootMode ? 'true' : 'false');
      scootBtn.disabled = !isPlayerIdle || !hudState.canScoot;

      pinBtn.dataset.active = isPinMode ? 'true' : 'false';
      pinBtn.setAttribute('aria-pressed', isPinMode ? 'true' : 'false');
      pinBtn.disabled = !isPlayerIdle;
      pinBtn.textContent = pinCount > 0 ? `Pin [P] · ${pinCount}` : 'Pin [P]';

      if (selectedUnit?.isPinned) {
        scootBtn.title = 'Pinned by >32° slopes — Aim & Fire still available';
      } else if (
        selectedUnit &&
        selectedUnit.remainingBudgetMeters <= 1e-3 &&
        hudState.remainingCommandPips < 1
      ) {
        scootBtn.title = 'No Command Pips left for a Scoot this turn';
      } else {
        scootBtn.title = 'Toggle Scoot mode (M)';
      }

      panelEl.hidden = !isScootMode;
      if (!selectedUnit) {
        coverReadout.hidden = true;
        budgetValue.textContent = '0 / 0 m';
        barFill.style.width = '0%';
        hoverReadout.textContent = '';
        return;
      }

      const remaining = Math.max(0, selectedUnit.remainingBudgetMeters);
      const total = selectedUnit.movementBudgetMeters;
      const pct = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
      const canTopUp = hudState.remainingCommandPips >= 1;
      budgetValue.textContent = canTopUp
        ? `${formatMeters(remaining)} m free · +${total} m for ${formatPipCost(1)}`
        : `${formatMeters(remaining)} m free · no ◆ left`;
      barFill.style.width = `${pct}%`;

      if (selectedUnit.isPinned) {
        coverReadout.hidden = true;
        delete hoverReadout.dataset.pipCost;
        hoverReadout.dataset.state = 'pinned';
        hoverReadout.textContent = `${PINNED_CARD_PILL_TEXT} · Aim & Fire still available`;
        return;
      }

      if (remaining <= 1e-3 && !canTopUp) {
        coverReadout.hidden = true;
        delete hoverReadout.dataset.pipCost;
        hoverReadout.dataset.state = 'depleted';
        hoverReadout.textContent = 'No Movement Budget or Command Pips left this turn';
        return;
      }

      const hover = hudState.hoveredScootPath;
      coverReadout.hidden = true;
      delete hoverReadout.dataset.pipCost;
      if (hover && hover.valid) {
        hoverReadout.dataset.state = hover.clearsScootLock ? 'lock-clear' : 'valid';
        const costText = formatMeters(hover.costMeters);
        const leftText = formatMeters(hover.remainingBudgetMeters);
        const pipText = formatPipCost(hover.commandPipCost);
        hoverReadout.dataset.pipCost = String(hover.commandPipCost);
        hoverReadout.textContent = hover.clearsScootLock
          ? `${pipText} · Path ${costText} m · ${leftText} m left · Lock Reset ✓`
          : `${pipText} · Path ${costText} m · ${leftText} m left`;
        const masking = hudState.hoveredRadarMasking;
        if (masking) {
          coverReadout.hidden = false;
          coverReadout.dataset.cover = masking.cover;
          const { label, wider } = describeCover(masking);
          coverReadout.dataset.chaff = masking.inChaff ? 'true' : 'false';
          coverReadout.dataset.defeated = !wider && isCoverDefeated(masking) ? 'true' : 'false';
          coverReadout.textContent = wider
            ? `Cover: ${label} · Origin Zone ${wider} wider`
            : isCoverDefeated(masking)
              ? `Cover: ${label} · no help this turn, enemy radar Overclocked`
              : `Cover: ${label}`;
        }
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
    },
  };
}
