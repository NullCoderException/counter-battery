import type { HudState } from '../contracts/client';
import { DEFAULT_BATTERY_ROSTER, UNIT_PROFILES, isArmed, type WindVector } from '../contracts/sim';

export interface WindCompassView {
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

const RAD_TO_DEG = 180 / Math.PI;
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

function normalizeDeg(deg: number): number {
  const wrapped = deg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped === 0 ? 0 : wrapped;
}

function shortestSignedDeltaDeg(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff === -180) diff = 180;
  return diff;
}

function headingToCardinal(headingDeg: number): string {
  const idx = Math.round(normalizeDeg(headingDeg) / 45) % 8;
  return CARDINALS[idx] ?? 'N';
}

export function computeRelativeWindAngleDeg(windHeadingDeg: number, cameraYawRad: number): number {
  const cameraYawDeg = cameraYawRad * RAD_TO_DEG;
  return normalizeDeg(windHeadingDeg - cameraYawDeg);
}

function formatWindDelta(current: WindVector, previous: WindVector | null): string {
  if (!previous) return 'Turn 1 · Initial';
  const dSpeed = current.speed - previous.speed;
  const dHeading = Math.round(shortestSignedDeltaDeg(previous.headingDeg, current.headingDeg));
  const speedSign = dSpeed >= 0 ? '+' : '';
  const headingSign = dHeading >= 0 ? '+' : '';
  return `Δ ${speedSign}${dSpeed.toFixed(2)} · ${headingSign}${dHeading}°`;
}

export function createWindCompass(): WindCompassView {
  const root = document.createElement('section');
  root.className = 'cb-wind-compass';
  root.dataset.windCompass = 'true';
  root.setAttribute('aria-label', 'Battlefield Wind Compass');

  const dial = document.createElement('div');
  dial.className = 'cb-wind-compass__dial';

  const northRing = document.createElement('div');
  northRing.className = 'cb-wind-compass__north-ring';
  northRing.dataset.windNorth = 'true';
  const northLabel = document.createElement('span');
  northLabel.className = 'cb-wind-compass__north-label';
  northLabel.textContent = 'N';
  northRing.appendChild(northLabel);

  const arrow = document.createElement('div');
  arrow.className = 'cb-wind-compass__arrow';
  arrow.dataset.windArrow = 'true';
  const shaft = document.createElement('span');
  shaft.className = 'cb-wind-compass__arrow-shaft';
  const head = document.createElement('span');
  head.className = 'cb-wind-compass__arrow-head';
  arrow.append(shaft, head);

  dial.append(northRing, arrow);

  const telemetry = document.createElement('div');
  telemetry.className = 'cb-wind-compass__telemetry';

  const topLine = document.createElement('div');
  topLine.className = 'cb-wind-compass__top-line';

  const speedEl = document.createElement('span');
  speedEl.className = 'cb-wind-compass__speed';
  speedEl.dataset.windSpeed = 'true';

  const sensitivityBadge = document.createElement('span');
  sensitivityBadge.className = 'cb-wind-compass__badge';
  sensitivityBadge.dataset.windSensitivityBadge = 'true';

  topLine.append(speedEl, sensitivityBadge);

  const deltaEl = document.createElement('div');
  deltaEl.className = 'cb-wind-compass__delta';
  deltaEl.dataset.windDelta = 'true';

  telemetry.append(topLine, deltaEl);
  root.append(dial, telemetry);

  return {
    element: root,

    update(hudState: HudState): void {
      const { wind, previousWind, cameraYawRad } = hudState;
      const relativeWindDeg = computeRelativeWindAngleDeg(wind.headingDeg, cameraYawRad);
      const relativeNorthDeg = normalizeDeg(-cameraYawRad * RAD_TO_DEG);

      arrow.dataset.windRelativeDeg = relativeWindDeg.toFixed(2);
      arrow.style.transform = `rotate(${relativeWindDeg.toFixed(2)}deg)`;
      arrow.style.opacity = wind.speed < 0.05 ? '0.3' : '1';

      northRing.dataset.northRelativeDeg = relativeNorthDeg.toFixed(2);
      northRing.style.transform = `rotate(${relativeNorthDeg.toFixed(2)}deg)`;

      const cardinal = headingToCardinal(wind.headingDeg);
      speedEl.textContent = `${wind.speed.toFixed(2)} m/s² ${cardinal}`;
      deltaEl.textContent = formatWindDelta(wind, previousWind);

      // Only weapons drift, so with an unarmed Unit selected the compass shows the first gun's.
      const armedUnits = hudState.friendlyUnits.filter((u) => isArmed(u.unitClass));
      const selectedUnit =
        armedUnits.find((u) => u.id === hudState.selectedUnitId) ?? armedUnits[0] ?? null;
      const profile = UNIT_PROFILES[selectedUnit?.unitClass ?? DEFAULT_BATTERY_ROSTER[0]!];
      const sensitivity = profile.windSensitivity;
      const isHighlighted = sensitivity > 1.05;

      root.dataset.windSensitivity = `${sensitivity.toFixed(1)}x`;
      sensitivityBadge.textContent = `${sensitivity.toFixed(1)}×`;
      sensitivityBadge.dataset.highlighted = isHighlighted ? 'true' : 'false';
      sensitivityBadge.title = `${profile.displayName} ${isHighlighted ? 'high' : 'standard'} wind sensitivity (${sensitivity.toFixed(1)}× drift)`;
    },

    dispose(): void {},
  };
}
