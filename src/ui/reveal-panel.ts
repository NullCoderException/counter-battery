import type {
  HudHandlers,
  HudRevealState,
  HudState,
  RevealClosestMiss,
  RevealDamageEntry,
  RevealOverlayModel,
  RevealPipSpends,
  RevealRadarLoss,
  RevealStep,
  RevealStepAction,
} from '../contracts/client';
import { unitDisplayName, type FactionSide, type UnitClass, type UnitId } from '../contracts/sim';
import { formatPipCost } from './scoot-controls';

/**
 * Post-match Reveal control and readout (issue #79), with the turn scrubber that steps through
 * the match (issue #85).
 *
 * The toggle and the panel exist only in Inspect Battlefield after the match: neither is in the
 * document while `HudState.reveal` is `null`, which is the case for the whole of live play
 * (ADR-0001).
 */
export interface RevealPanelView {
  /** Empty while the match is live: the toggle and panel are only attached once Reveal exists. */
  readonly element: HTMLElement;
  update(hudState: HudState): void;
  dispose(): void;
}

const unitName = (
  side: FactionSide,
  viewerSide: FactionSide,
  unitId: UnitId,
  unitClass: UnitClass,
): string => `${side === viewerSide ? 'Friendly' : 'Enemy'} ${unitDisplayName(unitId, unitClass)}`;

/** One decimal, the same figure the label over the Battlefield shows. */
export function formatRevealDistance(distanceMeters: number): string {
  return `${distanceMeters.toFixed(1)} m`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function legendRow(key: string, text: string): HTMLElement {
  const row = el('li', 'cb-reveal__legend-row');
  const swatch = el('span', 'cb-reveal__swatch');
  swatch.dataset.revealSwatch = key;
  row.append(swatch, el('span', 'cb-reveal__legend-text', text));
  return row;
}

function closestMissRow(
  unitId: string,
  unitClass: UnitClass,
  miss: RevealClosestMiss | undefined,
): HTMLElement {
  const row = el('li', 'cb-reveal__row');
  row.dataset.revealClosestMiss = unitId;
  row.append(el('span', 'cb-reveal__row-label', `Enemy ${unitDisplayName(unitId, unitClass)}`));
  const value = el(
    'span',
    'cb-reveal__row-value',
    miss ? `${formatRevealDistance(miss.distanceMeters)} · Turn ${miss.turnNumber}` : 'No misses',
  );
  if (miss) value.dataset.revealDistance = formatRevealDistance(miss.distanceMeters);
  row.append(value);
  return row;
}

function damageRow(entry: RevealDamageEntry, viewerSide: FactionSide): HTMLElement {
  const row = el('li', 'cb-reveal__row');
  row.dataset.revealDamage = entry.unitId;
  row.dataset.unitSide = entry.unitSide;
  row.dataset.unitRelation = entry.unitSide === viewerSide ? 'friendly' : 'enemy';
  row.append(
    el(
      'span',
      'cb-reveal__row-label',
      unitName(entry.unitSide, viewerSide, entry.unitId, entry.unitClass),
    ),
  );
  row.append(
    el(
      'span',
      'cb-reveal__row-value',
      entry.destroyed ? `-${entry.damage} HP · Destroyed` : `-${entry.damage} HP · ${entry.remainingHp} left`,
    ),
  );
  return row;
}

const ACTION_NAMES: Readonly<Record<RevealStepAction['type'], string>> = {
  fire: 'Fire',
  chaff: 'Chaff',
  scoot: 'Scoot',
  reload: 'Reload',
  overclock: 'Overclock',
};

function actionRow(action: RevealStepAction): HTMLElement {
  const row = el('li', 'cb-reveal__row');
  row.dataset.revealAction = action.type;
  row.append(
    el(
      'span',
      'cb-reveal__row-label',
      `${ACTION_NAMES[action.type]} ${unitDisplayName(action.unitId, action.unitClass)}`,
    ),
    el('span', 'cb-reveal__row-value', formatPipCost(action.commandPipCost)),
  );
  return row;
}

function pipSpendRow(spends: RevealPipSpends, viewerSide: FactionSide): HTMLElement {
  const row = el('li', 'cb-reveal__row');
  row.dataset.revealPipSpends = spends.side;
  row.append(
    el('span', 'cb-reveal__row-label', spends.side === viewerSide ? 'You' : 'Enemy'),
    el(
      'span',
      'cb-reveal__row-value',
      `Fire ${spends.fire} · ${spends.chaff > 0 ? `Chaff ${spends.chaff} · ` : ''}Scoot ${spends.scoot} · Reload ${spends.reload} · Overclock ${spends.overclock}`,
    ),
  );
  return row;
}

/** The switch to Acoustic Fallback (issue #112). */
function radarLossRow(loss: RevealRadarLoss, viewerSide: FactionSide): HTMLElement {
  const row = el('li', 'cb-reveal__row');
  row.dataset.revealRadarLoss = loss.side;
  row.append(
    el('span', 'cb-reveal__row-label', loss.side === viewerSide ? 'Your radar' : 'Enemy radar'),
    el('span', 'cb-reveal__row-value', `Lost on turn ${loss.turnNumber} · Acoustic Fallback`),
  );
  return row;
}

/** Label of a Reveal Step, as the scrubber shows it. */
export function formatRevealStepLabel(
  step: RevealStep,
  viewerSide: FactionSide = 'north',
): string {
  if (step.side === null) return 'Match start';
  return `Turn ${step.turnNumber} · ${step.side === viewerSide ? 'Your turn' : 'Enemy turn'}`;
}

/** One Reveal Step: where every Unit stood, and what happened during that turn. */
function renderRevealStep(
  bodyEl: HTMLElement,
  model: RevealOverlayModel,
  step: RevealStep,
  viewerSide: FactionSide,
): void {
  bodyEl.append(el('h4', 'cb-reveal__heading', 'Units'));
  const unitList = el('ul', 'cb-reveal__list');
  unitList.dataset.revealStepUnits = 'true';
  for (const unit of step.units) {
    const row = el('li', 'cb-reveal__row');
    row.dataset.revealStepUnit = unit.unitId;
    row.dataset.unitSide = unit.side;
    row.dataset.unitRelation = unit.side === viewerSide ? 'friendly' : 'enemy';
    row.append(
      el('span', 'cb-reveal__row-label', unitName(unit.side, viewerSide, unit.unitId, unit.unitClass)),
      el('span', 'cb-reveal__row-value', unit.destroyed ? 'Wreck' : `${unit.hp}/${unit.maxHp} HP`),
    );
    unitList.append(row);
  }
  bodyEl.append(unitList);

  if (step.side === null) return;

  // In the order they were made, so a turn reads as it was played (issue #111).
  bodyEl.append(el('h4', 'cb-reveal__heading', `Command Pips · ${step.commandPipsSpent} ◆ spent`));
  const actionList = el('ul', 'cb-reveal__list');
  actionList.dataset.revealStepActions = 'true';
  if (step.actions.length === 0) actionList.append(el('li', 'cb-reveal__empty', 'No actions.'));
  for (const action of step.actions) actionList.append(actionRow(action));
  for (const loss of model.radarLosses) actionList.append(radarLossRow(loss, viewerSide));
  bodyEl.append(actionList);

  // One line, so the damage below stays in view without scrolling the panel.
  const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  const parts = [
    count(model.scootTracks.length, 'Scoot', 'Scoots'),
    count(step.shotArcs.length, 'shot', 'shots'),
    `${step.issuedOriginZones.length + step.issuedImpactContacts.length} intel issued`,
  ];
  if (step.wind) parts.unshift(`Wind ${step.wind.speed.toFixed(1)} m/s`);
  const summary = el('p', 'cb-reveal__step-summary', parts.join(' · '));
  summary.dataset.revealStepSummary = 'true';
  bodyEl.append(summary);

  bodyEl.append(el('h4', 'cb-reveal__heading', 'Damage'));
  const damageList = el('ul', 'cb-reveal__list');
  damageList.dataset.revealDamageLog = 'true';
  if (model.damageLog.length === 0) {
    damageList.append(el('li', 'cb-reveal__empty', 'No damage this turn.'));
  }
  for (const entry of model.damageLog) damageList.append(damageRow(entry, viewerSide));
  bodyEl.append(damageList);
}

function renderModel(
  bodyEl: HTMLElement,
  model: RevealOverlayModel,
  viewerSide: FactionSide,
): void {
  bodyEl.replaceChildren();

  const legend = el('ul', 'cb-reveal__legend');
  legend.append(
    legendRow('enemy', 'Enemy positions, Scoots and impacts'),
    legendRow('friendly', 'Your Scoots and impacts'),
    legendRow('closest-miss', 'Your closest miss'),
  );
  bodyEl.append(legend);

  if (model.step) {
    renderRevealStep(bodyEl, model, model.step, viewerSide);
    return;
  }

  bodyEl.append(el('h4', 'cb-reveal__heading', 'Closest miss'));
  const missList = el('ul', 'cb-reveal__list');
  missList.dataset.revealClosestMisses = 'true';
  for (const unit of model.enemyUnits) {
    const miss = model.closestMisses.find((m) => m.targetUnitId === unit.unitId);
    missList.append(closestMissRow(unit.unitId, unit.unitClass, miss));
  }
  bodyEl.append(missList);

  bodyEl.append(el('h4', 'cb-reveal__heading', 'Command Pips spent'));
  const pipList = el('ul', 'cb-reveal__list');
  for (const spends of model.pipSpends) pipList.append(pipSpendRow(spends, viewerSide));
  bodyEl.append(pipList);

  bodyEl.append(el('h4', 'cb-reveal__heading', 'Damage by turn'));
  const damageList = el('ul', 'cb-reveal__list');
  damageList.dataset.revealDamageLog = 'true';
  if (model.damageLog.length === 0) {
    damageList.append(el('li', 'cb-reveal__empty', 'No damage was dealt.'));
  }
  let groupKey = '';
  for (const entry of model.damageLog) {
    const key = `${entry.turnNumber}:${entry.actingSide}`;
    if (key !== groupKey) {
      groupKey = key;
      const header = el(
        'li',
        'cb-reveal__turn',
        `Turn ${entry.turnNumber} · ${entry.actingSide === viewerSide ? 'Your fire' : 'Enemy fire'}`,
      );
      header.dataset.revealTurn = key;
      damageList.append(header);
    }
    damageList.append(damageRow(entry, viewerSide));
  }
  bodyEl.append(damageList);
}

export function createRevealPanel(handlers: HudHandlers): RevealPanelView {
  const element = el('div', 'cb-reveal-root');
  element.dataset.revealRoot = 'true';

  const toggleEl = document.createElement('button');
  toggleEl.type = 'button';
  toggleEl.className = 'cb-reveal-toggle';
  toggleEl.dataset.hudAction = 'toggle-reveal';
  toggleEl.textContent = 'Reveal';
  toggleEl.setAttribute('aria-pressed', 'false');
  toggleEl.addEventListener('click', () => handlers.onToggleReveal?.());

  const panelEl = el('section', 'cb-reveal-panel');
  panelEl.dataset.revealPanel = 'true';
  panelEl.setAttribute('aria-label', 'Post-match reveal');
  const titleEl = el('h3', 'cb-reveal__title', 'Reveal');
  const bodyEl = el('div', 'cb-reveal__body');

  // Turn scrubber (issue #85): step 0 is the match start, then one step per recorded turn.
  const scrubberEl = el('div', 'cb-reveal__scrubber');
  scrubberEl.dataset.revealScrubber = 'true';
  const stepLabelEl = el('div', 'cb-reveal__step-label');
  stepLabelEl.dataset.revealStepLabel = 'true';
  stepLabelEl.setAttribute('aria-live', 'polite');
  const stepButton = (action: string, text: string, label: string): HTMLButtonElement => {
    const button = el('button', 'cb-reveal__step-button', text);
    button.type = 'button';
    button.dataset.hudAction = action;
    button.setAttribute('aria-label', label);
    return button;
  };
  const prevEl = stepButton('reveal-step-prev', '◀', 'Previous turn');
  const nextEl = stepButton('reveal-step-next', '▶', 'Next turn');
  const sliderEl = el('input', 'cb-reveal__slider');
  sliderEl.type = 'range';
  sliderEl.min = '0';
  sliderEl.step = '1';
  sliderEl.dataset.revealStepSlider = 'true';
  sliderEl.setAttribute('aria-label', 'Reveal turn');
  const wholeEl = el('button', 'cb-reveal__whole-match', 'Whole match');
  wholeEl.type = 'button';
  wholeEl.dataset.hudAction = 'reveal-whole-match';
  const controlsEl = el('div', 'cb-reveal__scrubber-row');
  controlsEl.append(prevEl, sliderEl, nextEl);
  scrubberEl.append(stepLabelEl, controlsEl, wholeEl);

  let stepCount = 0;
  let stepIndex: number | null = null;
  // From the whole-match view, "previous" lands on the last turn.
  prevEl.addEventListener('click', () =>
    handlers.onSetRevealStep?.(stepIndex === null ? stepCount : stepIndex - 1),
  );
  nextEl.addEventListener('click', () => {
    if (stepIndex !== null) handlers.onSetRevealStep?.(stepIndex + 1);
  });
  sliderEl.addEventListener('input', () => handlers.onSetRevealStep?.(Number(sliderEl.value)));
  wholeEl.addEventListener('click', () => handlers.onSetRevealStep?.(null));

  panelEl.append(titleEl, scrubberEl, bodyEl);

  const updateScrubber = (reveal: HudRevealState, viewerSide: FactionSide): void => {
    const scrubber = reveal.scrubber ?? null;
    scrubberEl.hidden = scrubber === null;
    if (scrubber === null) return;
    stepCount = scrubber.stepCount;
    stepIndex = scrubber.stepIndex;
    sliderEl.max = String(stepCount);
    const value = String(stepIndex ?? stepCount);
    if (sliderEl.value !== value) sliderEl.value = value;
    const step = reveal.model.step ?? null;
    stepLabelEl.textContent =
      stepIndex === null || step === null
        ? 'Whole match'
        : `${formatRevealStepLabel(step, viewerSide)} (${stepIndex} of ${stepCount})`;
    sliderEl.setAttribute('aria-valuetext', stepLabelEl.textContent);
    prevEl.disabled = stepIndex === 0;
    nextEl.disabled = stepIndex === null || stepIndex >= stepCount;
    wholeEl.setAttribute('aria-pressed', stepIndex === null ? 'true' : 'false');
  };

  let renderedModel: RevealOverlayModel | null = null;
  let renderedViewerSide: FactionSide | null = null;

  return {
    element,

    update(hudState: HudState): void {
      const reveal = hudState.reveal ?? null;
      const available =
        reveal !== null && hudState.matchOutcome !== null && hudState.inspectingBattlefield;
      if (!available) {
        element.replaceChildren();
        bodyEl.replaceChildren();
        renderedModel = null;
        renderedViewerSide = null;
        return;
      }
      toggleEl.setAttribute('aria-pressed', reveal.active ? 'true' : 'false');
      toggleEl.textContent = reveal.active ? 'Hide Reveal' : 'Reveal';
      if (!toggleEl.isConnected) element.append(toggleEl);
      if (!reveal.active) {
        panelEl.remove();
        return;
      }
      updateScrubber(reveal, hudState.viewerSide);
      if (renderedModel !== reveal.model || renderedViewerSide !== hudState.viewerSide) {
        renderModel(bodyEl, reveal.model, hudState.viewerSide);
        renderedModel = reveal.model;
        renderedViewerSide = hudState.viewerSide;
      }
      if (!panelEl.isConnected) element.append(panelEl);
    },

    dispose(): void {
      element.remove();
    },
  };
}
