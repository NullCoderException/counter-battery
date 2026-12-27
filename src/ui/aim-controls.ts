import {
  ARC_PRESET_ELEVATION_DEG,
  type ArcPreset,
  type HudHandlers,
  type HudState,
  type OrdnanceChoice,
} from '../contracts/client';
import {
  CHAFF_CONFIG,
  carriesChaff,
  unitDisplayName,
  type AimSolution,
  type ClipRiskInfo,
} from '../contracts/sim';

export interface AimControlsView {
  readonly presetsRow: HTMLElement;
  readonly fieldsRow: HTMLElement;
  readonly prevRow: HTMLElement;
  readonly chaffPreviewBanner: HTMLElement;
  readonly clipRiskBanner: HTMLElement;
  update(hudState: HudState, isPlayerIdle: boolean): void;
  dispose(): void;
}

interface AimFieldRefs {
  readonly input: HTMLInputElement;
  readonly decBtn: HTMLButtonElement;
  readonly incBtn: HTMLButtonElement;
}

const PRESET_LABELS: ReadonlyArray<{ readonly preset: ArcPreset; readonly label: string }> = [
  { preset: 'low', label: `Low ${ARC_PRESET_ELEVATION_DEG.low}°` },
  { preset: 'standard', label: `Std ${ARC_PRESET_ELEVATION_DEG.standard}°` },
  { preset: 'high', label: `High ${ARC_PRESET_ELEVATION_DEG.high}°` },
];

function formatAimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Fixed one-decimal precision for the Azimuth / Elevation / Power inputs (e.g. `215.3`,
 * `45.0`) so all three read consistently and widths are predictable (`359.9` must fit).
 */
export function formatAimFieldValue(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(1);
}

function formatPrevSolution(aim: AimSolution | null): string {
  if (!aim) return 'Prev: —';
  return `Prev: ${formatAimNumber(aim.azimuthDeg)}° · ${formatAimNumber(aim.elevationDeg)}° · ${formatAimNumber(aim.powerPct)}%`;
}

function formatClipRiskText(clipRisk: ClipRiskInfo | null): string {
  if (!clipRisk || !clipRisk.hasRisk) return '';
  switch (clipRisk.reason) {
    case 'both':
      return 'Clip Risk · Ridge + Friendly Splash';
    case 'terrain_clip':
      return 'Clip Risk · Intervening Ridge';
    case 'friendly_splash':
      return 'Clip Risk · Friendly Splash';
    case 'none':
      return '';
  }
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
  decBtn.title = 'Decrease by 1 (Shift+click for 0.2)';
  decBtn.textContent = '−';
  decBtn.addEventListener('click', (event) => {
    onStepDelta(event.shiftKey ? -0.2 : -1);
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
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === 'Escape') {
      input.blur();
    }
  });

  const incBtn = document.createElement('button');
  incBtn.type = 'button';
  incBtn.className = 'cb-aim-field__step';
  incBtn.dataset.hudStep = `${name}-inc`;
  incBtn.title = 'Increase by 1 (Shift+click for 0.2)';
  incBtn.textContent = '+';
  incBtn.addEventListener('click', (event) => {
    onStepDelta(event.shiftKey ? 0.2 : 1);
  });

  control.append(decBtn, input, incBtn);
  wrapper.append(label, control);

  return { wrapper, refs: { input, decBtn, incBtn } };
}

export function createAimControls(handlers: HudHandlers): AimControlsView {
  let latestState: HudState | null = null;

  // 1. Arc Preset Pills (Low / Std / High)
  const presetsRow = document.createElement('div');
  presetsRow.className = 'cb-aim-presets';
  presetsRow.dataset.hudArcPresets = 'true';

  const presetButtons = new Map<ArcPreset, HTMLButtonElement>();
  for (const item of PRESET_LABELS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-aim-preset-pill';
    btn.dataset.hudArcPreset = item.preset;
    btn.dataset.active = 'false';
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = item.label;
    btn.addEventListener('click', () => handlers.onSelectArcPreset(item.preset));
    presetsRow.appendChild(btn);
    presetButtons.set(item.preset, btn);
  }

  // HE / Chaff (N): what a Howitzer fires next (issue #107). Shares the preset line, because a phone
  // has no height left for another one.
  const ordnanceGroup = document.createElement('div');
  ordnanceGroup.className = 'cb-ordnance';
  ordnanceGroup.dataset.hudOrdnance = 'true';
  ordnanceGroup.setAttribute('role', 'group');
  ordnanceGroup.setAttribute('aria-label', 'Howitzer ordnance');
  const createOrdnanceButton = (ordnance: OrdnanceChoice, title: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-aim-preset-pill';
    btn.dataset.hudOrdnanceBtn = ordnance;
    btn.title = title;
    btn.addEventListener('click', () => handlers.onSelectOrdnance?.(ordnance));
    ordnanceGroup.append(btn);
    return btn;
  };
  const heBtn = createOrdnanceButton('he', 'High-explosive shell (C)');
  heBtn.textContent = 'HE';
  const chaffBtn = createOrdnanceButton(
    'chaff',
    `Chaff round (C): no damage, and the Howitzer keeps its shot for the turn. Its cloud makes the Origin Zones of shots fired inside it ×${CHAFF_CONFIG.originZoneMultiplier} wider, this turn and your next ${CHAFF_CONFIG.cloudDurationTurns}.`,
  );
  presetsRow.append(ordnanceGroup);

  // 2. Slider-free Az / El / Pow micro-steppers & click-to-type numeric inputs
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
      handlers.onChangeAim({ azimuthDeg: Math.round((latestState.draftAim.azimuthDeg + delta) * 10) / 10 });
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
      handlers.onChangeAim({
        elevationDeg: Math.round((latestState.draftAim.elevationDeg + delta) * 10) / 10,
      });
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
      handlers.onChangeAim({ powerPct: Math.round((latestState.draftAim.powerPct + delta) * 10) / 10 });
    },
  );

  fieldsRow.append(azimuthField.wrapper, elevationField.wrapper, powerField.wrapper);

  // 3. Per-Unit Previous Firing Solution bar (Prev: Az · El · Pow + Load + Ghost)
  const prevRow = document.createElement('div');
  prevRow.className = 'cb-aim-prev';
  prevRow.dataset.hudPrevBar = 'true';
  prevRow.dataset.hasPrev = 'false';

  const prevReadout = document.createElement('span');
  prevReadout.className = 'cb-aim-prev__readout';
  prevReadout.dataset.hudPrevReadout = 'true';
  prevReadout.textContent = 'Prev: —';

  const prevActions = document.createElement('div');
  prevActions.className = 'cb-aim-prev__actions';

  const loadBtn = document.createElement('button');
  loadBtn.type = 'button';
  loadBtn.className = 'cb-aim-mini-btn';
  loadBtn.dataset.hudAction = 'load-last-shot';
  loadBtn.textContent = 'Load';
  loadBtn.title = 'Load previous firing solution for this Unit [L]';
  loadBtn.addEventListener('click', () => handlers.onLoadLastShot());

  const ghostBtn = document.createElement('button');
  ghostBtn.type = 'button';
  ghostBtn.className = 'cb-aim-mini-btn';
  ghostBtn.dataset.hudAction = 'toggle-ghost-arc';
  ghostBtn.dataset.active = 'false';
  ghostBtn.setAttribute('aria-pressed', 'false');
  ghostBtn.textContent = 'Ghost';
  ghostBtn.title = 'Toggle dotted ghost arc of previous shot [G]';
  ghostBtn.addEventListener('click', () => handlers.onToggleGhostArc());

  prevActions.append(loadBtn, ghostBtn);
  prevRow.append(prevReadout, prevActions);

  // 4. Chaff Cloud coverage readout banner (visible while aiming a Chaff round)
  const chaffPreviewBanner = document.createElement('div');
  chaffPreviewBanner.className = 'cb-chaff-preview';
  chaffPreviewBanner.dataset.hudChaffPreview = 'true';
  chaffPreviewBanner.dataset.coveredCount = '0';
  chaffPreviewBanner.hidden = true;

  // 5. Clip Risk indicator banner
  const clipRiskBanner = document.createElement('div');
  clipRiskBanner.className = 'cb-clip-risk';
  clipRiskBanner.dataset.hudClipRisk = 'true';
  clipRiskBanner.dataset.clipReason = 'none';
  clipRiskBanner.hidden = true;

  const setFieldDisabled = (refs: AimFieldRefs, disabled: boolean): void => {
    refs.input.disabled = disabled;
    refs.decBtn.disabled = disabled;
    refs.incBtn.disabled = disabled;
  };

  return {
    presetsRow,
    fieldsRow,
    prevRow,
    chaffPreviewBanner,
    clipRiskBanner,

    update(hudState: HudState, isPlayerIdle: boolean): void {
      latestState = hudState;
      const aimEnabled = isPlayerIdle && hudState.mode === 'aim';

      for (const [preset, btn] of presetButtons.entries()) {
        const isActive = hudState.arcPreset === preset;
        btn.dataset.active = isActive ? 'true' : 'false';
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        btn.disabled = !aimEnabled;
      }

      const selected = hudState.friendlyUnits.find((u) => u.id === hudState.selectedUnitId);
      ordnanceGroup.hidden = !selected || !carriesChaff(selected.unitClass);
      if (selected && !ordnanceGroup.hidden) {
        const rounds = selected.remainingChaffRounds;
        const ordnance = hudState.ordnance ?? 'he';
        chaffBtn.textContent = `Chaff (${rounds})`;
        for (const btn of [heBtn, chaffBtn]) {
          const isActive = btn.dataset.hudOrdnanceBtn === ordnance;
          btn.dataset.active = isActive ? 'true' : 'false';
          btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
          btn.disabled = !aimEnabled;
        }
        chaffBtn.disabled = !aimEnabled || rounds < 1;
      }

      const syncInput = (input: HTMLInputElement, value: number): void => {
        const formatted = formatAimFieldValue(value);
        if (document.activeElement !== input && input.value !== formatted) {
          input.value = formatted;
        }
      };

      syncInput(azimuthField.refs.input, hudState.draftAim.azimuthDeg);
      syncInput(elevationField.refs.input, hudState.draftAim.elevationDeg);
      syncInput(powerField.refs.input, hudState.draftAim.powerPct);

      setFieldDisabled(azimuthField.refs, !aimEnabled);
      setFieldDisabled(elevationField.refs, !aimEnabled);
      setFieldDisabled(powerField.refs, !aimEnabled);

      const hasPrev = hudState.lastShotAim !== null;
      prevRow.dataset.hasPrev = hasPrev ? 'true' : 'false';
      prevReadout.textContent = formatPrevSolution(hudState.lastShotAim);
      loadBtn.disabled = !aimEnabled || !hasPrev;
      ghostBtn.disabled = !hasPrev;
      const ghostActive = hasPrev && hudState.showGhostArc;
      ghostBtn.dataset.active = ghostActive ? 'true' : 'false';
      ghostBtn.setAttribute('aria-pressed', ghostActive ? 'true' : 'false');

      const coveredIds = hudState.chaffPreviewCoveredUnitIds ?? null;
      const showChaffPreview =
        hudState.mode === 'aim' && hudState.ordnance === 'chaff' && coveredIds !== null;
      chaffPreviewBanner.hidden = !showChaffPreview;
      if (showChaffPreview && coveredIds !== null) {
        chaffPreviewBanner.dataset.coveredCount = String(coveredIds.length);
        const names = coveredIds.map((id) => {
          const unit = hudState.friendlyUnits.find((u) => u.id === id);
          return unit ? unitDisplayName(unit.id, unit.unitClass) : id;
        });
        chaffPreviewBanner.textContent =
          names.length > 0
            ? `Chaff ${CHAFF_CONFIG.cloudRadiusMeters} m · Covers: ${names.join(', ')}`
            : `Chaff ${CHAFF_CONFIG.cloudRadiusMeters} m · Covers: None`;
      } else {
        chaffPreviewBanner.dataset.coveredCount = '0';
        chaffPreviewBanner.textContent = '';
      }

      const hasClipRisk = Boolean(hudState.clipRisk?.hasRisk);
      clipRiskBanner.hidden = !hasClipRisk;
      clipRiskBanner.dataset.clipReason = hudState.clipRisk?.reason ?? 'none';
      clipRiskBanner.textContent = formatClipRiskText(hudState.clipRisk);
    },

    dispose(): void {
      latestState = null;
    },
  };
}
