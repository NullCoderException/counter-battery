import {
  hasRadar,
  isArmed,
  type FactionView,
  type FriendlyUnitView,
  type ResolutionTimeline,
  type UnitId,
} from '../contracts/sim';

/**
 * First-match coaching hints (issue #81).
 *
 * Every trigger reads only the player's own `FactionView` and the player-projected
 * `ResolutionTimeline`, so a hint can never depend on hidden enemy state (ADR-0001). The
 * "enemy holds an Origin Zone" hint in particular is inferred from the public rule that every
 * Fire Action emits a Radar Signature, not from anything on the enemy's side.
 *
 * Each hint is shown at most once per match (`reset()` starts a new match), at most one hint
 * is returned per evaluation, and nothing fires (or is used up) while hints are off.
 */

export type CoachingHintId =
  | 'command_pips'
  | 'radar_lost'
  | 'unmoved_damage'
  | 'em_origin_zone'
  | 'overclock'
  | 'lock_level'
  | 'origin_zone'
  | 'impact_contact'
  | 'empty_rack'
  | 'strong_wind';

/** Highest priority first: when several triggers land together, the rest wait for their next trigger. */
export const COACHING_HINT_PRIORITY: readonly CoachingHintId[] = [
  'command_pips',
  'radar_lost',
  'unmoved_damage',
  'em_origin_zone',
  'overclock',
  'lock_level',
  'origin_zone',
  'impact_contact',
  'empty_rack',
  'strong_wind',
];

/** One line each, in GLOSSARY.md terms. */
export const COACHING_HINT_MESSAGES: Readonly<Record<CoachingHintId, string>> = {
  command_pips:
    'You have 2 Command Pips (◆ ◆) each turn. Fire, Scoot, Reload and Overclock cost 1 each, and each Unit can fire once.',
  radar_lost:
    'Your Radar Truck is gone. On Acoustic Fallback, enemy Origin Zones are wider and Counter-Battery Lock no longer tightens them.',
  em_origin_zone:
    'An EM Origin Zone: the enemy Radar Truck Overclocked in there, so your next shots will be traced more closely. Destroy it and their radar is gone.',
  overclock:
    "Overclock tightens the Origin Zones of the enemy's next shots, but it hands them an EM Origin Zone around your Radar Truck. Scoot the truck clear.",
  origin_zone:
    'Every Fire Action reveals roughly where you are: the enemy now holds an Origin Zone around this Unit.',
  lock_level:
    "Counter-Battery Lock rose: staying put tightens the enemy's Origin Zone. Scoot past the ring to reset it.",
  unmoved_damage:
    'That Unit had not moved since firing. Keep a Command Pip to Scoot (M) clear of return fire.',
  impact_contact:
    'An Impact Contact marks a hit that damaged a hidden Unit. It stays put and ages over time.',
  empty_rack:
    'The MLRS rack is empty after a Salvo. Reload it (R) for 1 Command Pip: before it fires, that includes a free Scoot.',
  strong_wind: 'Strong wind this turn. Check the wind compass before you fire.',
};

export const COACHING_HINT_DURATION_MS = 9000;

/** Wind speed (m/s²) from which a turn counts as strong wind; the sim clamps wind to 2.5. */
export const STRONG_WIND_MIN_SPEED_METERS_PER_SEC_SQ = 1.5;

/** A Unit closer than this to its last firing coordinate has not moved since firing. */
const UNMOVED_TOLERANCE_METERS = 0.5;

export interface CoachingHintInput {
  /** The player's Faction View before this step, or `null` at match start. */
  readonly previous: FactionView | null;
  /** The player's Faction View after this step. */
  readonly next: FactionView;
  /** The player-projected timeline that led from `previous` to `next`, if any. */
  readonly timeline: ResolutionTimeline | null;
}

export interface CoachingHints {
  /** Returns the hint to show for this step, or `null`. Marks the returned hint as shown. */
  evaluate(input: CoachingHintInput, enabled: boolean): CoachingHintId | null;
  /** Starts a new match: every hint may fire once more. */
  reset(): void;
}

function findUnit(view: FactionView, unitId: UnitId): FriendlyUnitView | null {
  return view.friendlyUnits.find((u) => u.id === unitId) ?? null;
}

function hasNotMovedSinceFiring(unit: FriendlyUnitView): boolean {
  if (unit.lastFiredPosition === null) return false;
  return (
    Math.hypot(
      unit.position.x - unit.lastFiredPosition.x,
      unit.position.z - unit.lastFiredPosition.z,
    ) <= UNMOVED_TOLERANCE_METERS
  );
}

/** A friendly Unit completed a Fire Action in this step (its firing coordinate changed). */
function friendlyUnitFired(previous: FactionView, next: FactionView): boolean {
  return next.friendlyUnits.some((unit) => {
    // A Radar Truck's `lastFiredPosition` is where it last Overclocked.
    if (!isArmed(unit.unitClass) || unit.lastFiredPosition === null) return false;
    const before = findUnit(previous, unit.id);
    if (!before) return false;
    if (before.lastFiredPosition === null) return true;
    if (
      before.lastFiredPosition.x !== unit.lastFiredPosition.x ||
      before.lastFiredPosition.z !== unit.lastFiredPosition.z
    ) {
      return true;
    }
    // Fired again from the very same spot.
    return !before.fireActionSpent && unit.fireActionSpent;
  });
}

function lockLevelRose(previous: FactionView, next: FactionView): boolean {
  return next.friendlyUnits.some((unit) => {
    const before = findUnit(previous, unit.id);
    return before !== null && unit.counterBatteryLockLevel > before.counterBatteryLockLevel;
  });
}

/** Enemy fire damaged a surviving, mobile friendly Unit that still sits where it last fired. */
function unmovedUnitTookDamage(next: FactionView, timeline: ResolutionTimeline | null): boolean {
  if (!timeline) return false;
  for (const event of timeline.events) {
    if (event.type !== 'projectile_impacted' || event.shooterSide === next.viewerSide) continue;
    for (const report of event.friendlyDamage) {
      if (report.damage <= 0) continue;
      const unit = findUnit(next, report.unitId);
      if (!unit || !isArmed(unit.unitClass)) continue;
      if (!unit.destroyed && !unit.isPinned && hasNotMovedSinceFiring(unit)) return true;
    }
  }
  return false;
}

function gainedImpactContact(previous: FactionView, next: FactionView): boolean {
  const known = new Set(previous.intel.impactContacts.map((contact) => contact.id));
  return next.intel.impactContacts.some((contact) => !known.has(contact.id));
}

function gainedEmOriginZone(previous: FactionView, next: FactionView): boolean {
  const known = new Set(previous.intel.originZones.map((zone) => zone.id));
  return next.intel.originZones.some((zone) => hasRadar(zone.unitClass) && !known.has(zone.id));
}

function overclockedNow(previous: FactionView, next: FactionView): boolean {
  return (
    next.friendlyUnits.some((u) => u.overclocked) &&
    !previous.friendlyUnits.some((u) => u.overclocked)
  );
}

const hasLivingRadar = (view: FactionView): boolean =>
  view.friendlyUnits.some((u) => !u.destroyed && hasRadar(u.unitClass));

const hasEmptyRack = (unit: FriendlyUnitView): boolean => !unit.destroyed && unit.needsReload;

/** The player's turn has just started, or the match has. */
function playerTurnStarted(previous: FactionView | null, next: FactionView): boolean {
  if (next.activeSide !== next.viewerSide) return false;
  return (
    previous === null ||
    previous.turnNumber !== next.turnNumber ||
    previous.activeSide !== next.activeSide
  );
}

function strongWindTurnStarted(previous: FactionView | null, next: FactionView): boolean {
  return (
    playerTurnStarted(previous, next) && next.wind.speed >= STRONG_WIND_MIN_SPEED_METERS_PER_SEC_SQ
  );
}

function isTriggered(id: CoachingHintId, input: CoachingHintInput): boolean {
  const { previous, next, timeline } = input;
  switch (id) {
    case 'command_pips':
      return previous === null && next.activeSide === next.viewerSide;
    case 'unmoved_damage':
      return unmovedUnitTookDamage(next, timeline);
    case 'radar_lost':
      return previous !== null && hasLivingRadar(previous) && !hasLivingRadar(next);
    case 'em_origin_zone':
      return previous !== null && gainedEmOriginZone(previous, next);
    case 'overclock':
      return previous !== null && overclockedNow(previous, next);
    case 'lock_level':
      return previous !== null && lockLevelRose(previous, next);
    case 'origin_zone':
      return previous !== null && friendlyUnitFired(previous, next);
    case 'impact_contact':
      return previous !== null && gainedImpactContact(previous, next);
    case 'empty_rack':
      return playerTurnStarted(previous, next) && next.friendlyUnits.some(hasEmptyRack);
    case 'strong_wind':
      return strongWindTurnStarted(previous, next);
  }
}

export function createCoachingHints(): CoachingHints {
  const shown = new Set<CoachingHintId>();

  return {
    evaluate(input: CoachingHintInput, enabled: boolean): CoachingHintId | null {
      if (!enabled || input.next.matchOutcome !== null) return null;
      for (const id of COACHING_HINT_PRIORITY) {
        if (shown.has(id) || !isTriggered(id, input)) continue;
        shown.add(id);
        return id;
      }
      return null;
    },

    reset(): void {
      shown.clear();
    },
  };
}
