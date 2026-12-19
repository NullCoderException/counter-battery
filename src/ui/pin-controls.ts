import { MAX_MAP_PINS, type HudHandlers, type HudState } from '../contracts/client';

export interface MapPinPanelView {
  readonly element: HTMLDivElement;
  update(hudState: HudState, isPlayerIdle: boolean): void;
  dispose(): void;
}

/**
 * Contextual Map Pin mode panel inside the Fire Control Dock (#80):
 * shows the current chalk pin count (`N / 12`), placement hint, and Clear All button.
 */
export function createMapPinPanel(handlers: HudHandlers): MapPinPanelView {
  const element = document.createElement('div');
  element.className = 'cb-pin-panel';
  element.dataset.hudPinPanel = 'true';
  element.hidden = true;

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

  element.append(pinRow, pinHint);

  return {
    element,

    update(hudState: HudState, isPlayerIdle: boolean): void {
      const isPinMode = hudState.mode === 'pin';
      const pinCount = hudState.mapPins?.length ?? 0;

      element.hidden = !isPinMode;
      pinCountValue.textContent = `${pinCount} / ${MAX_MAP_PINS}`;
      clearPinsBtn.disabled = !isPlayerIdle || pinCount === 0;
    },

    dispose(): void {
      element.remove();
    },
  };
}
