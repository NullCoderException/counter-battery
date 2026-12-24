---
status: accepted
---

# Physical Counter-Battery Radar and Battery Silenced

A Battery's **Counter-Battery Radar** is now a Unit: the **Radar Truck**, unarmed, hidden, and part of the default **Battery** next to the **Howitzer** and the **MLRS**. What a side can detect depends on whether its truck still stands and on whether it spends a **Command Pip** on it.

- **Passive by default**: while the truck stands, every opposing **Fire Action** plots an **Origin Zone** with the usual three Lock Levels. This costs nothing and gives nothing away.
- **High-Gain Overclock** (`overclock_radar`, one Pip, once per turn): Origin Zones from the opponent's next turn are multiplied by 0.55, easing down to 0.4 as the truck stands up to 15 m above the mean playable ground. What counts is where it stands when the opponent fires, after any Scoot. In return the opponent gets an **EM Origin Zone** around the truck: 36 m, tightening to 23.4 m and 14.4 m if the truck Overclocks again without a **Scoot** of 18 m.
- **Acoustic Fallback**: once the truck is destroyed, that side's Origin Zones are 1.65 times wider and the **Counter-Battery Lock** no longer tightens them.
- **Battery Silenced** replaces Battery Annihilation: a side loses when all its armed Units are at 0 HP, whatever its truck is doing. Both at once is a Draw.
- **One radius formula** (`src/sim/origin-zone-radius.ts`): `max(6 m, signature × lock × overclock × min(2, fallback × ridge × chaff))`. #106 (ridge masking) and #107 (Chaff) fill the last two factors, which are 1 until then. An Overclock sees past ridges. Both kinds of zone go through it.

## Why

In v1 detection was a rule of the world. Nobody could protect it, attack it or invest in it, so every turn was about guns. A truck gives the opponent something worth hitting that is not a gun, and gives its owner a Pip to spend that is neither a shot nor a Scoot.

The Overclock is the Electronic Warfare stance that [ADR-0002](./0002-manual-intel-counter-battery.md) deferred. It fits that ADR because it fires nothing: it only makes the player's own aiming on the next turn better.

Silencing the guns ends the match because a lone unarmed truck can neither win nor lose. Hunting it down would be the kind of quiet endgame that the pacing targets fight.

## Considered Options

- **Radar as a Battery ability without a Unit**: cheaper to build, but there is nothing to find, hide or lose.
- **No Origin Zones at all without the truck**: losing the cheapest Unit would decide the match. Sound ranging keeps the hunt alive.
- **An Overclock that also gives a zone now**: rewards spending the Pip on whatever just happened and makes the opponent's reaction pointless. Working on the next turn gives both sides a decision.
- **An Overclock that clears the Deployment Zone**: on Turn 1 the opponent would swap a 60 m circle holding the whole Battery for a 36 m one holding the Unit that matters least.
- **Keeping Battery Annihilation**: see above.

## Consequences

- **Default Unit IDs grow** ([ADR-0005](./0005-side-neutral-match-engine.md)): `north-radar` and `south-radar` join the four existing ones, which do not change. Code asks `isArmed` or `hasRadar` about a Unit class and never compares with a class name to decide what it can do.
- **Fog of War ([ADR-0001](./0001-symmetric-fog-of-war-and-masked-launches.md))**: an Overclock is seen only as its EM Origin Zone. The opponent is not told that its own next zones will be tighter, by how much, or whether high ground helped. On a turn without a shot, the zone is announced next to `turn_held_fire`. An **Impact Contact** on a truck uses the same hit bands as any other and never names the class. The owner's Overclock glow and the faster dish are drawn for friendly Units only.
- **The truck is worth protecting, so it spawns in the back**: the MLRS takes the most forward pad within its range of the enemy, the Howitzer the most forward one left, and the truck what remains, so it never starts ahead of the Howitzer. Every Unit is 45 to 65 m from its nearest neighbour and inside the Deployment Zone.
- **`MatchSnapshot` v4**: stores the running Overclock and the EM Origin Zone still to be announced. v3 is refused, as nothing was ever saved with it.
- **Revealed History** records each Overclock and the turn a side lost its radar.
- **New rejections**: `unit_unarmed`, `no_radar` and `already_overclocked`.
- **The Fair AI** plans an Overclock as one more use of a Pip. Its worth is a preset constant (`overclockWorth`), as is how much an EM Origin Zone attracts its fire (`emZoneFocus`).
- **Balance**: the numbers before and after, and what they say about the guns and the Overclock, are in [`docs/balance/radar-truck-2026-12.md`](../balance/radar-truck-2026-12.md).
