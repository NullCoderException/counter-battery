import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type HudHandlers,
  type HudState,
} from '../contracts/client';

const VOLUME_STEP_PCT = 10;
const SVG_NS = 'http://www.w3.org/2000/svg';

function createSpeakerIcon(muted: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('cb-settings__icon');
  svg.dataset.soundIcon = muted ? 'muted' : 'unmuted';

  const body = document.createElementNS(SVG_NS, 'path');
  body.setAttribute('d', 'M11 5L6 9H2v6h4l5 4V5z');
  svg.appendChild(body);

  if (muted) {
    const slash1 = document.createElementNS(SVG_NS, 'path');
    slash1.setAttribute('d', 'M22 9l-6 6');
    const slash2 = document.createElementNS(SVG_NS, 'path');
    slash2.setAttribute('d', 'M16 9l6 6');
    svg.append(slash1, slash2);
  } else {
    const waveInner = document.createElementNS(SVG_NS, 'path');
    waveInner.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
    const waveOuter = document.createElementNS(SVG_NS, 'path');
    waveOuter.setAttribute('d', 'M19.07 4.93a10 10 0 0 1 0 14.14');
    svg.append(waveInner, waveOuter);
  }

  return svg;
}

export interface SettingsControlView {
  /** Wrapper holding the top-bar trigger button and its popover panel. */
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

/**
 * Top-bar settings control (issue #77): mute, volume and reduced motion, plus the coaching
 * Hints switch (issue #81).
 *
 * The values come from `hudState.settings` (owned and persisted by the `src/app/` settings
 * store); this control only emits `onChangeSettings` patches. No hotkey is bound: `M` is the
 * Aim / Scoot toggle.
 */
export function createSettingsControl(handlers: HudHandlers): SettingsControlView {
  let settings: ClientSettings = DEFAULT_CLIENT_SETTINGS;
  let open = false;

  const element = document.createElement('div');
  element.className = 'cb-settings';
  element.dataset.hudSettings = 'true';

  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'cb-hotkey-btn cb-settings__trigger';
  triggerBtn.dataset.hudAction = 'toggle-settings';
  triggerBtn.title = 'Sound, motion & hints settings';
  triggerBtn.setAttribute('aria-label', 'Sound, motion and hints settings');
  triggerBtn.setAttribute('aria-haspopup', 'true');
  triggerBtn.setAttribute('aria-expanded', 'false');

  const panel = document.createElement('div');
  panel.className = 'cb-settings__panel';
  panel.dataset.settingsPanel = 'true';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', 'Sound, motion and hints settings');
  panel.hidden = true;

  const makeToggle = (action: string, label: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-settings__toggle';
    btn.dataset.hudAction = action;
    btn.setAttribute('aria-pressed', 'false');
    const text = document.createElement('span');
    text.textContent = label;
    const state = document.createElement('span');
    state.className = 'cb-settings__toggle-state';
    btn.append(text, state);
    return btn;
  };

  const muteBtn = makeToggle('toggle-mute', 'Mute sound');

  // Stepper buttons instead of a slider: the HUD stays free of range inputs, and a focused
  // <input> would suspend the game hotkeys.
  const volumeRow = document.createElement('div');
  volumeRow.className = 'cb-settings__row';
  volumeRow.dataset.settingsVolume = 'true';
  const volumeLabel = document.createElement('span');
  volumeLabel.textContent = 'Volume';
  const makeStep = (action: string, text: string, label: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-settings__step';
    btn.dataset.hudAction = action;
    btn.textContent = text;
    btn.setAttribute('aria-label', label);
    return btn;
  };
  const volumeDownBtn = makeStep('volume-down', '−', 'Volume down');
  const volumeUpBtn = makeStep('volume-up', '+', 'Volume up');
  const volumeValue = document.createElement('span');
  volumeValue.className = 'cb-settings__volume-value';
  volumeValue.dataset.settingsVolumeValue = 'true';
  volumeValue.setAttribute('aria-live', 'polite');
  const volumeStepper = document.createElement('span');
  volumeStepper.className = 'cb-settings__stepper';
  volumeStepper.append(volumeDownBtn, volumeValue, volumeUpBtn);
  volumeRow.append(volumeLabel, volumeStepper);

  const motionBtn = makeToggle('toggle-reduced-motion', 'Reduced motion');

  const hintsBtn = makeToggle('toggle-hints', 'Hints');
  hintsBtn.title = 'One-line coaching hints, each shown at most once per match';

  panel.append(muteBtn, volumeRow, motionBtn, hintsBtn);
  element.append(triggerBtn, panel);

  const unmutedIcon = createSpeakerIcon(false);
  const mutedIcon = createSpeakerIcon(true);

  const render = (): void => {
    const desiredIcon = settings.muted ? mutedIcon : unmutedIcon;
    if (triggerBtn.firstElementChild !== desiredIcon) {
      triggerBtn.replaceChildren(desiredIcon);
    }
    triggerBtn.dataset.muted = settings.muted ? 'true' : 'false';
    triggerBtn.dataset.active = open ? 'true' : 'false';
    triggerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    panel.hidden = !open;

    muteBtn.setAttribute('aria-pressed', settings.muted ? 'true' : 'false');
    muteBtn.lastElementChild!.textContent = settings.muted ? 'On' : 'Off';
    motionBtn.setAttribute('aria-pressed', settings.reducedMotion ? 'true' : 'false');
    motionBtn.lastElementChild!.textContent = settings.reducedMotion ? 'On' : 'Off';
    hintsBtn.setAttribute('aria-pressed', settings.hints ? 'true' : 'false');
    hintsBtn.lastElementChild!.textContent = settings.hints ? 'On' : 'Off';

    const pct = Math.round(settings.volume * 100);
    volumeDownBtn.disabled = settings.muted || pct <= 0;
    volumeUpBtn.disabled = settings.muted || pct >= 100;
    volumeValue.textContent = `${pct}%`;
  };

  const setOpen = (next: boolean): void => {
    open = next;
    render();
  };

  const emit = (patch: Partial<ClientSettings>): void => {
    // Reflect immediately so the control also works without a settings-aware host.
    settings = { ...settings, ...patch };
    render();
    handlers.onChangeSettings?.(patch);
  };

  const onTriggerClick = (): void => setOpen(!open);
  const onMuteClick = (): void => emit({ muted: !settings.muted });
  const onMotionClick = (): void => emit({ reducedMotion: !settings.reducedMotion });
  const onHintsClick = (): void => emit({ hints: !settings.hints });
  const stepVolume = (deltaPct: number): void => {
    const pct = Math.round(settings.volume * 100) + deltaPct;
    emit({ volume: Math.max(0, Math.min(100, pct)) / 100 });
  };
  const onVolumeDown = (): void => stepVolume(-VOLUME_STEP_PCT);
  const onVolumeUp = (): void => stepVolume(VOLUME_STEP_PCT);
  const onDocumentPointerDown = (event: Event): void => {
    if (open && event.target instanceof Node && !element.contains(event.target)) setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
      triggerBtn.focus();
    }
  };

  triggerBtn.addEventListener('click', onTriggerClick);
  muteBtn.addEventListener('click', onMuteClick);
  motionBtn.addEventListener('click', onMotionClick);
  hintsBtn.addEventListener('click', onHintsClick);
  volumeDownBtn.addEventListener('click', onVolumeDown);
  volumeUpBtn.addEventListener('click', onVolumeUp);
  element.addEventListener('keydown', onKeyDown);
  document.addEventListener('pointerdown', onDocumentPointerDown);

  render();

  return {
    element,

    update(hudState: HudState): void {
      settings = hudState.settings ?? settings;
      render();
    },

    dispose(): void {
      triggerBtn.removeEventListener('click', onTriggerClick);
      muteBtn.removeEventListener('click', onMuteClick);
      motionBtn.removeEventListener('click', onMotionClick);
      hintsBtn.removeEventListener('click', onHintsClick);
      volumeDownBtn.removeEventListener('click', onVolumeDown);
      volumeUpBtn.removeEventListener('click', onVolumeUp);
      element.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onDocumentPointerDown);
    },
  };
}
