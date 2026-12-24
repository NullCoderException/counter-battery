import type { HudHandlers, HudState } from '../contracts/client';
import type { UnitClass } from '../contracts/sim';
import { createAimControls } from './aim-controls';
import { createMapPinPanel } from './pin-controls';
import { createScootControls, formatPipCost } from './scoot-controls';

const WEAPON_TITLES: Readonly<Record<UnitClass, string>> = {
  howitzer: '155mm Howitzer',
  mlrs: 'MLRS Rocket',
};

export interface FireControlDockView {
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

export function createFireControlDock(handlers: HudHandlers): FireControlDockView {
  const dock = document.createElement('section');
  dock.className = 'cb-fire-dock';
  dock.dataset.hudFireDock = 'true';

  const header = document.createElement('div');
  header.className = 'cb-fire-dock__header';
  const titleEl = document.createElement('span');
  titleEl.textContent = 'Fire Control';
  const statusEl = document.createElement('span');
  statusEl.dataset.hudFireStatus = 'true';
  header.append(titleEl, statusEl);

  const aimControls = createAimControls(handlers);
  const scootControls = createScootControls(handlers);
  const mapPinPanel = createMapPinPanel(handlers);

  const actionsRow = document.createElement('div');
  actionsRow.className = 'cb-fire-dock__actions';

  // Command Pips of the Battery (issue #111), beside the buttons that spend them.
  const pipMeter = document.createElement('div');
  pipMeter.className = 'cb-pips';
  pipMeter.dataset.hudCommandPips = 'true';
  pipMeter.setAttribute('role', 'status');
  const pipRow = document.createElement('div');
  pipRow.className = 'cb-pips__row';
  pipRow.setAttribute('aria-hidden', 'true');
  const pipLabel = document.createElement('div');
  pipLabel.className = 'cb-pips__label';
  pipLabel.textContent = 'Command';
  pipMeter.append(pipRow, pipLabel);

  const updatePips = (hudState: HudState): void => {
    const { commandPipsPerTurn: total, remainingCommandPips: left } = hudState;
    while (pipRow.childElementCount > total) pipRow.lastElementChild?.remove();
    while (pipRow.childElementCount < total) {
      const pip = document.createElement('span');
      pip.className = 'cb-pip';
      pipRow.append(pip);
    }
    Array.from(pipRow.children).forEach((pip, i) => {
      const available = i < left;
      (pip as HTMLElement).dataset.pip = available ? 'available' : 'spent';
      pip.textContent = available ? '◆' : '◇';
    });
    pipMeter.dataset.pipsLeft = String(left);
    pipMeter.setAttribute('aria-label', `${left} of ${total} Command Pips left`);
    pipMeter.title = `${left} of ${total} Command Pips left. Fire, Scoot and Reload cost ${formatPipCost(1)} each.`;
  };

  const fireBtn = document.createElement('button');
  fireBtn.type = 'button';
  fireBtn.className = 'cb-btn cb-btn--fire';
  fireBtn.dataset.hudAction = 'fire';
  fireBtn.textContent = `Fire · ${formatPipCost(1)}`;
  fireBtn.addEventListener('click', () => handlers.onFire());

  // Takes the Fire button's place while the selected Unit's rack is empty.
  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'cb-btn cb-btn--reload';
  reloadBtn.dataset.hudAction = 'reload';
  reloadBtn.hidden = true;
  reloadBtn.addEventListener('click', () => handlers.onReload());

  const endTurnBtn = document.createElement('button');
  endTurnBtn.type = 'button';
  endTurnBtn.className = 'cb-btn cb-btn--end-turn';
  endTurnBtn.dataset.hudAction = 'end-turn';
  endTurnBtn.textContent = 'End Turn';
  endTurnBtn.addEventListener('click', () => handlers.onEndTurn());

  actionsRow.append(pipMeter, fireBtn, reloadBtn, endTurnBtn);
  dock.append(
    header,
    scootControls.modeToggleRow,
    scootControls.panelEl,
    mapPinPanel.element,
    aimControls.presetsRow,
    aimControls.fieldsRow,
    aimControls.prevRow,
    aimControls.clipRiskBanner,
    actionsRow,
  );

  return {
    element: dock,

    update(hudState: HudState): void {
      const isPlayback = hudState.playbackPhase !== 'idle';
      const isMatchOver = hudState.matchOutcome !== null;
      const isPlayerIdle =
        !isPlayback && !isMatchOver && hudState.activeSide === hudState.viewerSide;
      const selectedUnit =
        hudState.friendlyUnits.find((u) => u.id === hudState.selectedUnitId) ?? null;
      const canAdjustAim = isPlayerIdle && selectedUnit !== null && !selectedUnit.destroyed;
      const needsReload = selectedUnit !== null && !selectedUnit.destroyed && selectedUnit.needsReload;

      titleEl.textContent = selectedUnit
        ? `Fire Control · ${WEAPON_TITLES[selectedUnit.unitClass]}`
        : 'Fire Control';

      dock.dataset.playbackActive = isPlayback ? 'true' : 'false';
      if (isMatchOver) {
        statusEl.textContent = 'MATCH OVER';
      } else if (isPlayback) {
        statusEl.textContent = 'RESOLVING';
      } else if (selectedUnit?.destroyed) {
        statusEl.textContent = 'DESTROYED';
      } else if (selectedUnit?.fireActionSpent) {
        statusEl.textContent = 'FIRED';
      } else if (needsReload) {
        statusEl.textContent = 'RACK EMPTY';
      } else if (isPlayerIdle && hudState.remainingCommandPips < 1) {
        statusEl.textContent = 'NO PIPS LEFT';
      } else if (hudState.clipRisk?.hasRisk) {
        statusEl.textContent = 'CLIP RISK';
      } else {
        statusEl.textContent = 'READY';
      }

      const isAimMode = hudState.mode === 'aim';
      dock.dataset.interactionMode = hudState.mode;
      aimControls.presetsRow.hidden = !isAimMode;
      aimControls.fieldsRow.hidden = !isAimMode;
      aimControls.prevRow.hidden = !isAimMode;
      aimControls.update(hudState, canAdjustAim);
      if (!isAimMode) {
        aimControls.clipRiskBanner.hidden = true;
      }
      scootControls.update(hudState, isPlayerIdle);
      mapPinPanel.update(hudState, isPlayerIdle);

      updatePips(hudState);
      fireBtn.hidden = needsReload;
      reloadBtn.hidden = !needsReload;
      reloadBtn.disabled = !isPlayerIdle || !hudState.canReload;
      const bringsScoot = needsReload && !selectedUnit.fireActionSpent && !selectedUnit.isPinned;
      reloadBtn.textContent = `${bringsScoot ? 'Reload + Scoot' : 'Reload'} · ${formatPipCost(1)}`;
      reloadBtn.title = bringsScoot
        ? `Manual Reload (R). Before firing it includes ${selectedUnit.movementBudgetMeters} m of free Scoot.`
        : 'Manual Reload (R)';
      fireBtn.disabled = !isPlayerIdle || !hudState.canFire;
      fireBtn.dataset.clipRisk = hudState.clipRisk?.hasRisk ? 'true' : 'false';
      endTurnBtn.disabled = !isPlayerIdle;
      endTurnBtn.dataset.confirmEndTurn = hudState.confirmingEndTurn ? 'true' : 'false';
      endTurnBtn.textContent = hudState.confirmingEndTurn
        ? hudState.friendlyUnits.some((u) => u.fireActionSpent)
          ? `Leave ${hudState.remainingCommandPips} ◆ unspent?`
          : 'Confirm Hold Fire?'
        : 'End Turn';
    },

    dispose(): void {
      aimControls.dispose();
      scootControls.dispose();
      mapPinPanel.dispose();
    },
  };
}
