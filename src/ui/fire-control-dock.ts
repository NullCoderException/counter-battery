import type { HudHandlers, HudState } from '../contracts/client';

export interface FireControlDockView {
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

interface AimFieldRefs {
  readonly input: HTMLInputElement;
  readonly decBtn: HTMLButtonElement;
  readonly incBtn: HTMLButtonElement;
}

function createAimField(
  name: 'azimuth' | 'elevation' | 'power',
  labelText: string,
  min: number,
  max: number,
  onNumericValue: (value: number) => void,
  onStepDelta: (delta: number) => void,
): { wrapper: HTMLElement; refs: AimFieldRefs } {
  const wrapper = document.createElement('label');
  wrapper.className = 'cb-aim-field';

  const label = document.createElement('span');
  label.className = 'cb-aim-field__label';
  label.textContent = labelText;

  const control = document.createElement('div');
  control.className = 'cb-aim-field__control';

  const decBtn = document.createElement('button');
  decBtn.type = 'button';
  decBtn.className = 'cb-aim-field__step';
  decBtn.dataset.hudStep = `${name}-dec`;
  decBtn.textContent = '−';
  decBtn.addEventListener('click', (event) => {
    onStepDelta(event.shiftKey ? -0.5 : -1);
  });

  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'cb-aim-field__input';
  input.dataset.hudInput = name;
  input.min = String(min);
  input.max = String(max);
  input.step = 'any';
  const emitValue = (): void => {
    const parsed = Number(input.value);
    if (Number.isFinite(parsed)) {
      onNumericValue(parsed);
    }
  };
  input.addEventListener('change', emitValue);
  input.addEventListener('input', emitValue);

  const incBtn = document.createElement('button');
  incBtn.type = 'button';
  incBtn.className = 'cb-aim-field__step';
  incBtn.dataset.hudStep = `${name}-inc`;
  incBtn.textContent = '+';
  incBtn.addEventListener('click', (event) => {
    onStepDelta(event.shiftKey ? 0.5 : 1);
  });

  control.append(decBtn, input, incBtn);
  wrapper.append(label, control);

  return { wrapper, refs: { input, decBtn, incBtn } };
}

function formatAimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function createFireControlDock(handlers: HudHandlers): FireControlDockView {
  const dock = document.createElement('section');
  dock.className = 'cb-fire-dock';
  dock.dataset.hudFireDock = 'true';

  let latestState: HudState | null = null;

  const header = document.createElement('div');
  header.className = 'cb-fire-dock__header';
  const titleEl = document.createElement('span');
  titleEl.textContent = 'Fire Control · 155mm Howitzer';
  const statusEl = document.createElement('span');
  statusEl.dataset.hudFireStatus = 'true';
  header.append(titleEl, statusEl);

  const fieldsRow = document.createElement('div');
  fieldsRow.className = 'cb-fire-dock__fields';

  const azimuthField = createAimField(
    'azimuth',
    'Azimuth (°)',
    0,
    359,
    (value) => handlers.onChangeAim({ azimuthDeg: value }),
    (delta) => {
      if (!latestState) return;
      handlers.onChangeAim({ azimuthDeg: latestState.draftAim.azimuthDeg + delta });
    },
  );

  const elevationField = createAimField(
    'elevation',
    'Elev (°)',
    15,
    80,
    (value) => handlers.onChangeAim({ elevationDeg: value }),
    (delta) => {
      if (!latestState) return;
      handlers.onChangeAim({ elevationDeg: latestState.draftAim.elevationDeg + delta });
    },
  );

  const powerField = createAimField(
    'power',
    'Power (%)',
    0,
    100,
    (value) => handlers.onChangeAim({ powerPct: value }),
    (delta) => {
      if (!latestState) return;
      handlers.onChangeAim({ powerPct: latestState.draftAim.powerPct + delta });
    },
  );

  fieldsRow.append(azimuthField.wrapper, elevationField.wrapper, powerField.wrapper);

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
  dock.append(header, fieldsRow, actionsRow);

  const setFieldDisabled = (refs: AimFieldRefs, disabled: boolean): void => {
    refs.input.disabled = disabled;
    refs.decBtn.disabled = disabled;
    refs.incBtn.disabled = disabled;
  };

  return {
    element: dock,

    update(hudState: HudState): void {
      latestState = hudState;
      const isPlayback = hudState.playbackPhase !== 'idle';
      const isMatchOver = hudState.matchOutcome !== null;
      const isPlayerIdle = !isPlayback && !isMatchOver && hudState.activeSide === 'player';
      const selectedUnit =
        hudState.friendlyUnits.find((u) => u.id === hudState.selectedUnitId) ?? null;
      const isStandby =
        selectedUnit !== null &&
        !selectedUnit.destroyed &&
        hudState.activatedUnitId !== null &&
        hudState.activatedUnitId !== selectedUnit.id;
      const canAdjustAim = isPlayerIdle && selectedUnit !== null && !selectedUnit.destroyed && !isStandby;

      titleEl.textContent = selectedUnit
        ? selectedUnit.unitClass === 'mlrs'
          ? 'Fire Control · MLRS Rocket'
          : 'Fire Control · 155mm Howitzer'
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

      const syncInput = (input: HTMLInputElement, value: number): void => {
        const formatted = formatAimNumber(value);
        if (document.activeElement !== input && input.value !== formatted) {
          input.value = formatted;
        }
      };

      syncInput(azimuthField.refs.input, hudState.draftAim.azimuthDeg);
      syncInput(elevationField.refs.input, hudState.draftAim.elevationDeg);
      syncInput(powerField.refs.input, hudState.draftAim.powerPct);

      setFieldDisabled(azimuthField.refs, !canAdjustAim);
      setFieldDisabled(elevationField.refs, !canAdjustAim);
      setFieldDisabled(powerField.refs, !canAdjustAim);

      fireBtn.disabled = !isPlayerIdle || !hudState.canFire;
      endTurnBtn.disabled = !isPlayerIdle;
      endTurnBtn.dataset.confirmHoldFire = hudState.confirmingHoldFire ? 'true' : 'false';
      endTurnBtn.textContent = hudState.confirmingHoldFire ? 'Confirm Hold Fire?' : 'End Turn';
    },

    dispose(): void {
      latestState = null;
    },
  };
}
