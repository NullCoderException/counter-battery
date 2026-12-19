import type {
  HudHandlers,
  HudState,
  RevealClosestMiss,
  RevealDamageEntry,
  RevealOverlayModel,
} from '../contracts/client';
import type { FactionSide, UnitClass } from '../contracts/sim';

/**
 * Post-match Reveal control and readout (issue #79).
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

const className = (unitClass: UnitClass): string => (unitClass === 'howitzer' ? 'Howitzer' : 'MLRS');

const unitName = (side: FactionSide, unitClass: UnitClass): string =>
  `${side === 'ai' ? 'Enemy' : 'Friendly'} ${className(unitClass)}`;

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
  row.append(el('span', 'cb-reveal__row-label', unitName('ai', unitClass)));
  const value = el(
    'span',
    'cb-reveal__row-value',
    miss ? `${formatRevealDistance(miss.distanceMeters)} · Turn ${miss.turnNumber}` : 'No misses',
  );
  if (miss) value.dataset.revealDistance = formatRevealDistance(miss.distanceMeters);
  row.append(value);
  return row;
}

function damageRow(entry: RevealDamageEntry): HTMLElement {
  const row = el('li', 'cb-reveal__row');
  row.dataset.revealDamage = entry.unitId;
  row.dataset.unitSide = entry.unitSide;
  row.append(el('span', 'cb-reveal__row-label', unitName(entry.unitSide, entry.unitClass)));
  row.append(
    el(
      'span',
      'cb-reveal__row-value',
      entry.destroyed ? `-${entry.damage} HP · Destroyed` : `-${entry.damage} HP · ${entry.remainingHp} left`,
    ),
  );
  return row;
}

function renderModel(bodyEl: HTMLElement, model: RevealOverlayModel): void {
  bodyEl.replaceChildren();

  const legend = el('ul', 'cb-reveal__legend');
  legend.append(
    legendRow('enemy', 'Enemy positions, Scoots and impacts'),
    legendRow('player', 'Your Scoots and impacts'),
    legendRow('closest-miss', 'Your closest miss'),
  );
  bodyEl.append(legend);

  bodyEl.append(el('h4', 'cb-reveal__heading', 'Closest miss'));
  const missList = el('ul', 'cb-reveal__list');
  missList.dataset.revealClosestMisses = 'true';
  for (const unit of model.enemyUnits) {
    const miss = model.closestMisses.find((m) => m.targetUnitId === unit.unitId);
    missList.append(closestMissRow(unit.unitId, unit.unitClass, miss));
  }
  bodyEl.append(missList);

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
        `Turn ${entry.turnNumber} · ${entry.actingSide === 'player' ? 'Your fire' : 'Enemy fire'}`,
      );
      header.dataset.revealTurn = key;
      damageList.append(header);
    }
    damageList.append(damageRow(entry));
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
  panelEl.append(titleEl, bodyEl);

  let renderedModel: RevealOverlayModel | null = null;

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
        return;
      }
      toggleEl.setAttribute('aria-pressed', reveal.active ? 'true' : 'false');
      toggleEl.textContent = reveal.active ? 'Hide Reveal' : 'Reveal';
      if (!toggleEl.isConnected) element.append(toggleEl);
      if (!reveal.active) {
        panelEl.remove();
        return;
      }
      if (renderedModel !== reveal.model) {
        renderModel(bodyEl, reveal.model);
        renderedModel = reveal.model;
      }
      if (!panelEl.isConnected) element.append(panelEl);
    },

    dispose(): void {
      element.remove();
    },
  };
}
