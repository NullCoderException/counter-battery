import type { HudHandlers, HudState } from '../contracts/client';
import type { UnitClass } from '../contracts/sim';
import { createAimControls } from './aim-controls';
import { createMapPinPanel } from './pin-controls';
import { createScootControls } from './scoot-controls';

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

  const fireBtn = document.createElement('button');
  fireBtn.type = 'button';
  fireBtn.className = 'cb-btn cb-btn--fire';
  fireBtn.dataset.hudAction = 'fire';
  fireBtn.textContent = 'Fire';
  fireBtn.addEventListener('click', () => handlers.onFire());

  const endTurnBtn = document.createElement('button');
  endTurnBtn.type = 'button';
  endTurnBtn.className = 'cb-btn cb-btn--end-turn';
  endTurnBtn.dataset.hudAction = 'end-turn';
  endTurnBtn.textContent = 'End Turn';
  endTurnBtn.addEventListener('click', () => handlers.onEndTurn());

  actionsRow.append(fireBtn, endTurnBtn);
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
      const isStandby =
        selectedUnit !== null &&
        !selectedUnit.destroyed &&
        hudState.activatedUnitId !== null &&
        hudState.activatedUnitId !== selectedUnit.id;
      const canAdjustAim = isPlayerIdle && selectedUnit !== null && !selectedUnit.destroyed && !isStandby;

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
      } else if (isStandby) {
        statusEl.textContent = 'STANDBY';
      } else if (selectedUnit && selectedUnit.reloadCooldownTurns > 0) {
        statusEl.textContent = 'RELOADING';
      } else if (hudState.clipRisk?.hasRisk) {
        statusEl.textContent = 'CLIP RISK';
      } else {
        statusEl.textContent = hudState.canFire ? 'READY' : 'FIRED';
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

      fireBtn.disabled = !isPlayerIdle || !hudState.canFire;
      fireBtn.dataset.clipRisk = hudState.clipRisk?.hasRisk ? 'true' : 'false';
      endTurnBtn.disabled = !isPlayerIdle;
      endTurnBtn.dataset.confirmHoldFire = hudState.confirmingHoldFire ? 'true' : 'false';
      endTurnBtn.textContent = hudState.confirmingHoldFire ? 'Confirm Hold Fire?' : 'End Turn';
    },

    dispose(): void {
      aimControls.dispose();
      scootControls.dispose();
      mapPinPanel.dispose();
    },
  };
}
