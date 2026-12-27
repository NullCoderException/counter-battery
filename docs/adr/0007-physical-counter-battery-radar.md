---
status: accepted
---

# Physical Counter-Battery Radar and Battery Silenced

A Battery's **Counter-Battery Radar** is now a Unit: the **Radar Truck**, unarmed, hidden, and part of the default **Battery** next to the **Howitzer** and the **MLRS**. What a side can detect depends on whether its truck still stands and on whether it spends a **Command Pip** on it.

- **Passive by default**: while the truck stands, every opposing **Fire Action** plots an **Origin Zone** with the usual three Lock Levels. This costs nothing and gives nothing away.
- **High-Gain Overclock** (`overclock_radar`, one Pip, once per turn): Origin Zones from the opponent's next turn are multiplied by 0.55, easing down to 0.4 as the truck stands up to 15 m above the mean playable ground. What counts is where it stands when the opponent fires, after any Scoot. In return the opponent gets an **EM Origin Zone** around the truck: 36 m, tightening to 23.4 m and 14.4 m if the truck Overclocks again without a **Scoot** of 18 m.
- **Acoustic Fallback**: once the truck is destroyed, that side's Origin Zones are 1.65 times wider and the **Counter-Battery Lock** no longer tightens them.
- **Battery Silenced** replaces Battery Annihilation: a side loses when all its armed Units are at 0 HP, whatever its truck is doing. Both at once is a Draw.
- **One radius formula** (`src/sim/origin-zone-radius.ts`): `max(6 m, signature × lock × overclock × min(2, fallback × ridge × chaff))`. `ridge` is **Radar Masking** (#106) and `chaff` a **Chaff Cloud** (#107), both below. Both kinds of zone go through it.
- **Radar Masking** (`src/sim/radar-masking.ts`): seven rays fan out 45° to each side of straight ahead from the muzzle, 2.5 m up, towards the opposing half. Each finds the steepest angle up to the terrain along it. The mean of the seven sets `ridge`: 1 up to 7°, rising smoothly to 1.5 at 15°. It reads the terrain as it is now, Craters included, and nothing else, so it leaks nothing about where the opposing truck stands. An Overclock sees past it. Under the shared cap of 2 a full ridge widens a zone by half against a radar and by a fifth against Acoustic Fallback.
- **Chaff Cloud** (`src/sim/chaff.ts`): the Howitzer carries two Chaff rounds a match. One is a `fire` command with `ordnanceType: 'howitzer_chaff_155mm'`: it costs a Pip and plots an Origin Zone like a shot, but bursts without damage, Crater or **Impact Contact**. Since #136 it does not use up the gun's **Fire Action** for the turn, whichever comes first. **Counter-Battery Lock** steps at most once per Unit per turn, so firing Chaff and HE shells from the same spot in one turn shares that turn's Lock step (staying at L1 on Turn 1 for full `×2` widening, or stepping once on a later turn if the gun stayed put), while a Scoot past the clearance ring between emissions still resets Lock to L1. The cloud (38 m) hangs for the rest of that turn and the side's next two, and sets `chaff` to 2 (1.5 until #136) for what its own side emits inside it. That is the shared cap, so a ridge or Acoustic Fallback adds nothing under a cloud. Clouds do not stack, and the round that makes one is not hidden by it. An Overclock does not see past it.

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
- **A hidden Chaff Cloud**: foil in the air is plain to see. A public cloud also gives the opponent a fair read: something is worth hiding there, or is meant to look so.
- **An Overclock that includes a Scoot of the Radar Truck** (#137): it makes the Overclock compulsory. In a prototype on Standard the player who used it won 52%, the one who never did 30%. With three Command Pips the plain Overclock already costs that player nothing there.
- **Chaff that costs the Howitzer its shot** (#107): a turn without a shot is worth more than any cloud. Two early rounds cost the player about 8 points once a shot was two shells, and wider zones did not pay that back, not even 6 times wider ([report](../balance/stronger-chaff-2026-12.md)).
- **Chaff for no Pip at all**: then there is no reason ever to hold a round back.
- **A cloud that also takes away the Origin Zones the opponent already holds**: measured in #136 and worth nothing to a Battery that Scoots.
- **Chaff that never advances Counter-Battery Lock at all (even across turns)**: considered alongside "at most one Lock step per Unit per turn". Skipping `lastFiredPosition` on Chaff-only turns (e.g., `Chaff + MLRS Salvo`) would leave the Howitzer without its friendly clearance ring or `No Lock Reset` warning even though the opponent received a fresh Origin Zone on it, and tracking a separate lock position would complicate snapshots only to let a stationary Howitzer avoid L2 on the next turn. Capping Lock escalation at once per Unit per turn solves `Chaff → HE → Scoot` on Turn 1 cleanly, keeps cross-turn Lock and HUD warnings accurate, matches the Fair AI planner, and needs no snapshot schema change.
- **Masking measured from the opposing truck's real position**: more physical, but the shooter's own cover readout would then point at a hidden Unit ([ADR-0001](./0001-symmetric-fog-of-war-and-masked-launches.md)).

## Consequences

- **Default Unit IDs grow** ([ADR-0005](./0005-side-neutral-match-engine.md)): `north-radar` and `south-radar` join the four existing ones, which do not change. Code asks `isArmed` or `hasRadar` about a Unit class and never compares with a class name to decide what it can do.
- **Fog of War ([ADR-0001](./0001-symmetric-fog-of-war-and-masked-launches.md))**: an Overclock is seen only as its EM Origin Zone. The opponent is not told that its own next zones will be tighter, by how much, or whether high ground helped. On a turn without a shot, the zone is announced next to `turn_held_fire`. An **Impact Contact** on a truck uses the same hit bands as any other and never names the class. The owner's Overclock glow and the faster dish are drawn for friendly Units only.
- **The truck is worth protecting, so it spawns in the back**: the MLRS takes the most forward pad within its range of the enemy, the Howitzer the most forward one left, and the truck what remains, so it never starts ahead of the Howitzer. Every Unit is 45 to 65 m from its nearest neighbour and inside the Deployment Zone.
- **Who learns about Radar Masking**: the shooter's side sees its own cover before it fires or Scoots. The other side only gets a wider zone and is never told why, though a player who knows the terrain can work it out, and Veteran does.
- **Who learns about Chaff**: both sides see every cloud, and its center is where the round burst, not where the gun stands. The opponent hears no incoming alarm for it. Veteran reads a wide zone next to a cloud as a shot from under it.
- **`MatchSnapshot` v4**: stores the running Overclock and the EM Origin Zone still to be announced. v5 adds the Chaff rounds left and the clouds in the air. Older versions are refused, as nothing was ever saved with them.
- **Revealed History** records each Overclock, each Chaff round with the clouds at the end of the turn, and the turn a side lost its radar.
- **New rejections**: `unit_unarmed`, `no_radar` and `already_overclocked`.
- **The Fair AI** plans an Overclock as one more use of a Pip. Its worth is a preset constant (`overclockWorth`), as is how much an EM Origin Zone attracts its fire (`emZoneFocus`).
- **Balance**: the numbers before and after, and what they say about the guns and the Overclock, are in [`docs/balance/radar-truck-2026-12.md`](../balance/radar-truck-2026-12.md), those for Radar Masking in [`docs/balance/ridge-masking-2026-12.md`](../balance/ridge-masking-2026-12.md), those for Chaff in [`docs/balance/chaff-2026-12.md`](../balance/chaff-2026-12.md), those for the stronger Chaff of #136 in [`docs/balance/stronger-chaff-2026-12.md`](../balance/stronger-chaff-2026-12.md), and those for same-turn Lock-neutral Chaff in [`docs/balance/chaff-same-turn-lock-2026-12.md`](../balance/chaff-same-turn-lock-2026-12.md). Those for the Overclock with three Pips are in [`docs/balance/overclock-2026-12.md`](../balance/overclock-2026-12.md).
