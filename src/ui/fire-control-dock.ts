import type { HudHandlers, HudState } from '../contracts/client';
import { fireActionPipCost, hasRadar, isArmed, type UnitClass } from '../contracts/sim';
import { createAimControls } from './aim-controls';
import { createMapPinPanel } from './pin-controls';
import { createScootControls, formatPipCost } from './scoot-controls';
import { OVERCLOCK_LABEL, OVERCLOCK_TITLE } from './battery-cards';

const WEAPON_TITLES: Readonly<Record<UnitClass, string>> = {
  howitzer: '155mm Howitzer',
  mlrs: 'MLRS Rocket',
  radar: 'Radar Truck',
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
    pipMeter.title = `${left} of ${total} Command Pips left. An MLRS Salvo costs ${formatPipCost(fireActionPipCost('mlrs'))}. Howitzer fire, Scoot, Reload and Overclock cost ${formatPipCost(1)} each.`;
  };

  const fireBtn = document.createElement('button');
  fireBtn.type = 'button';
  fireBtn.className = 'cb-btn cb-btn--fire';
  fireBtn.dataset.hudAction = 'fire';
  fireBtn.textContent = 'Fire';
  fireBtn.addEventListener('click', () => handlers.onFire());

  // Takes the Fire button's place while the selected Unit's rack is empty.
  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'cb-btn cb-btn--reload';
  reloadBtn.dataset.hudAction = 'reload';
  reloadBtn.hidden = true;
  reloadBtn.addEventListener('click', () => handlers.onReload());

  // Takes the Fire button's place while a Radar Truck is selected (issue #112).
  const overclockBtn = document.createElement('button');
  overclockBtn.type = 'button';
  overclockBtn.className = 'cb-btn cb-btn--overclock';
  overclockBtn.dataset.hudAction = 'overclock';
  overclockBtn.textContent = OVERCLOCK_LABEL;
  overclockBtn.title = OVERCLOCK_TITLE;
  overclockBtn.hidden = true;
  overclockBtn.addEventListener('click', () => handlers.onOverclock());

  const endTurnBtn = document.createElement('button');
  endTurnBtn.type = 'button';
  endTurnBtn.className = 'cb-btn cb-btn--end-turn';
  endTurnBtn.dataset.hudAction = 'end-turn';
  endTurnBtn.textContent = 'End Turn';
  endTurnBtn.addEventListener('click', () => handlers.onEndTurn());

  actionsRow.append(pipMeter, fireBtn, reloadBtn, overclockBtn, endTurnBtn);
  dock.append(
    header,
    scootControls.modeToggleRow,
    scootControls.panelEl,
    mapPinPanel.element,
    aimControls.presetsRow,
    aimControls.fieldsRow,
    aimControls.prevRow,
    aimControls.chaffPreviewBanner,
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
      const isRadar = selectedUnit !== null && hasRadar(selectedUnit.unitClass);
      const isGun = selectedUnit !== null && isArmed(selectedUnit.unitClass);
      const canAdjustAim =
        isPlayerIdle && selectedUnit !== null && !selectedUnit.destroyed && !isRadar;
      const needsReload = selectedUnit !== null && !selectedUnit.destroyed && selectedUnit.needsReload;

      titleEl.textContent = selectedUnit
        ? `${isRadar ? 'Radar Control' : 'Fire Control'} · ${WEAPON_TITLES[selectedUnit.unitClass]}`
        : 'Fire Control';

      dock.dataset.playbackActive = isPlayback ? 'true' : 'false';
      if (isMatchOver) {
        statusEl.textContent = 'MATCH OVER';
      } else if (isPlayback) {
        statusEl.textContent = 'RESOLVING';
      } else if (selectedUnit?.destroyed) {
        statusEl.textContent = 'DESTROYED';
      } else if (selectedUnit?.overclocked) {
        statusEl.textContent = 'OVERCLOCKED';
      } else if (selectedUnit?.fireActionSpent && !hudState.canFire) {
        statusEl.textContent = 'FIRED';
      } else if (needsReload) {
        statusEl.textContent = 'RACK EMPTY';
      } else if (isPlayerIdle && hudState.remainingCommandPips < 1) {
        statusEl.textContent = 'NO PIPS LEFT';
      } else if (isPlayerIdle && isGun && hudState.remainingCommandPips < hudState.firePipCost) {
        statusEl.textContent = `NEEDS ${formatPipCost(hudState.firePipCost)}`;
      } else if (hudState.clipRisk?.hasRisk) {
        statusEl.textContent = 'CLIP RISK';
      } else {
        statusEl.textContent = 'READY';
      }

      const isAimMode = hudState.mode === 'aim';
      const showAimControls = isAimMode && !isRadar;
      dock.dataset.interactionMode = hudState.mode;
      aimControls.presetsRow.hidden = !showAimControls;
      aimControls.fieldsRow.hidden = !showAimControls;
      aimControls.prevRow.hidden = !showAimControls;
      aimControls.update(hudState, canAdjustAim);
      if (!showAimControls) {
        aimControls.chaffPreviewBanner.hidden = true;
        aimControls.clipRiskBanner.hidden = true;
      }
      scootControls.update(hudState, isPlayerIdle);
      mapPinPanel.update(hudState, isPlayerIdle);

      updatePips(hudState);
      fireBtn.hidden = needsReload || isRadar;
      overclockBtn.hidden = !isRadar;
      overclockBtn.disabled = !isPlayerIdle || !hudState.canOverclock;
      overclockBtn.dataset.overclocked = selectedUnit?.overclocked ? 'true' : 'false';
      overclockBtn.textContent = selectedUnit?.overclocked ? 'Overclocked' : OVERCLOCK_LABEL;
      reloadBtn.hidden = !needsReload;
      reloadBtn.disabled = !isPlayerIdle || !hudState.canReload;
      const bringsScoot = needsReload && !selectedUnit.fireActionSpent && !selectedUnit.isPinned;
      reloadBtn.textContent = `${bringsScoot ? 'Reload + Scoot' : 'Reload'} · ${formatPipCost(1)}`;
      reloadBtn.title = bringsScoot
        ? `Manual Reload (R). Before firing it includes ${selectedUnit.movementBudgetMeters} m of free Scoot.`
        : 'Manual Reload (R)';
      fireBtn.textContent = `${hudState.ordnance === 'chaff' ? 'Chaff' : 'Fire'} · ${formatPipCost(hudState.firePipCost)}`;
      fireBtn.disabled = !isPlayerIdle || !hudState.canFire;
      fireBtn.dataset.ordnance = hudState.ordnance ?? 'he';
      fireBtn.dataset.clipRisk = hudState.clipRisk?.hasRisk ? 'true' : 'false';
      endTurnBtn.disabled = !isPlayerIdle;
      const endTurnReady =
        isPlayerIdle &&
        !hudState.confirmingEndTurn &&
        !hudState.hasUnspentCommandPips &&
        !hudState.hasUnspentFreeScoot;
      endTurnBtn.dataset.endTurnReady = endTurnReady ? 'true' : 'false';
      endTurnBtn.dataset.confirmEndTurn = hudState.confirmingEndTurn ? 'true' : 'false';
      endTurnBtn.textContent = hudState.confirmingEndTurn
        ? hudState.remainingCommandPips < 1 && hudState.hasUnspentFreeScoot
          ? 'Leave free Scoot?'
          : hudState.friendlyUnits.some((u) => u.fireActionSpent)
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
