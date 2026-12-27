# Counter-Battery

Core domain language for the 3D turn-based modern artillery duel ruleset and simulation.

## Language

**Battery**:
The roster of artillery units controlled by one side in a match—by default one Howitzer, one MLRS and one Radar Truck.
_Avoid_: Squad, team, army, platoon

**Unit**:
An individual self-propelled artillery vehicle on the battlefield, a Howitzer, an MLRS or a Radar Truck. The Howitzer and the MLRS are armed; the Radar Truck is not.
_Avoid_: Tank, piece, entity, actor, vehicle

**Howitzer**:
The slower, heavier-armored 155mm artillery unit that fires two precision shells in quick succession with low radar signature and never needs a Manual Reload.
_Avoid_: SPG, cannon, gun, mortar

**MLRS**:
The faster, lighter-armored rocket artillery unit that fires high-signature saturation salvos, each of which empties its rack until a Manual Reload.
_Avoid_: Rocket truck, launcher, HIMARS

**Radar Truck**:
The unarmed Unit that carries a Battery's Counter-Battery Radar. It drives further than any other Unit, is hidden like any other Unit, and gives off no Radar Signature unless it Overclocks.
_Avoid_: Radar unit, dish, sensor, scout, support vehicle

**Command Pips**:
The shared order allowance of a Battery—three per turn, shown as ◆ ◆ ◆—of which an MLRS Salvo spends two and any other Fire Action, a Manual Reload, a High-Gain Overclock and each Movement Budget top-up spend one, on any of its Units in any order. Unspent Command Pips are lost at the end of the turn.
_Avoid_: AP, Action Points, energy, orders, moves

**Movement Budget**:
The terrain-weighted driving distance that one Command Pip buys a Unit, or that comes with a Manual Reload before the Unit fires. It can be split freely before and after firing within the turn, tops up on its own when a path needs it (at most once per move), and never carries over.
_Avoid_: AP, Action Points, fuel, MP, stamina

**Scoot**:
Moving a Unit—particularly after firing to vacate a compromised firing position—for one Command Pip, or for none while Movement Budget already bought this turn covers the path.
_Avoid_: Dash, retreat, evade, relocate

**Fire Action**:
A Unit's weapon discharge, at most once per Unit per turn: two Howitzer shells in quick succession for one Command Pip, or one MLRS Salvo for two. A Chaff round costs one Command Pip and does not count as the Howitzer's Fire Action for the turn. A Battery with two loaded Units can fire both in one turn. It emits a Radar Signature even if shots land out of bounds.
_Avoid_: Attack, shoot action, firing charge

**Battery Silenced**:
The win condition: every armed Unit in the opposing Battery is at `0 HP`, whether or not its Radar Truck still stands (both Batteries silenced by the same shot is a Draw).
_Avoid_: Battery Annihilation (the v1 name, when every Unit had to go), wipeout, elimination, team kill

**Manual Reload**:
Refilling the empty rack of an MLRS for one Command Pip, without which it cannot fire again however many turns pass. If the MLRS has not fired this turn, the same Command Pip also buys it a Movement Budget. It gives off no Radar Signature, and an MLRS may Scoot with an empty rack.
_Avoid_: Recharge, cooldown, lockout, rearm

**Pinned**:
The state of a unit boxed in by terrain steeper than the maximum traversable slope, preventing movement while still allowing it to aim and fire.
_Avoid_: Trapped, stuck, immobilized, bogged down

**Fog of War**:
The battlefield information rule where terrain, craters, and wind are always visible, while living opposing units and their launch origins remain hidden and are inferred only through intel.
_Avoid_: Map shroud, black fog, LOS fog

**Unit Visibility**:
An opposing unit's direct visual state—**Hidden** while alive (never directly rendered) or **Destroyed** at 0 HP (wreck permanently visible on the terrain).
_Avoid_: Spotted state, stealth status

**Battlefield Intel**:
An indirect, point-in-time clue about opposing unit location—such as a Deployment Zone, Origin Zone, or Impact Contact—that never tracks live unit movement and visibly ages across opposing turns (**Fresh** `0`, **Aging** `1–2`, **Stale** `3+`).
_Avoid_: Vision, unit tracking, spotted marker

**Deployment Zone**:
The coarse starting region shown at match start indicating roughly where an opposing battery deployed, which contains every opposing Unit, the Radar Truck included, and is cleared once a Fire Action gives an Origin Zone or a hit gives an Impact Contact. An EM Origin Zone does not clear it.
_Avoid_: Starting radar ping, spawn box

**Impact Contact**:
A static Battlefield Intel marker anchored to an impact point where a shot confirmed damage against a hidden opposing unit. It gives the hit band and never the class of the Unit hit.
_Avoid_: Hit reveal, spotted unit

**Faction View**:
The symmetric, filtered snapshot of battlefield state visible to one side—full terrain, friendly units, destroyed opposing wrecks, and that side's Battlefield Intel—consumed identically by the human player and the AI.
_Avoid_: Fog state, AI view, player state

**Salvo**:
A ripple-fired burst of multiple MLRS rockets launched from a single aim solution with angular dispersion, resolving impacts and terrain deformation chronologically.
_Avoid_: Barrage, volley, burst, spread shot

**Crater**:
A permanent terrain depression with a raised rim carved by an impact, increasing Movement Budget cost across disturbed ground and capable of making slopes steep enough to leave a Unit Pinned.
_Avoid_: Hole, pit, blast mark, terrain dent

**Splash**:
Area-of-effect blast damage radiating outward from an impact point with radial distance falloff, distinct from a direct hull hit.
_Avoid_: AoE, blast radius, shrapnel

**Lighting Mood**:
The cosmetic light and backdrop preset of a match—Clear day, Overcast morning or Golden dusk—fixed by the match seed, which changes the sun, shadows and backdrop but never the simulation, Battlefield Intel colours or match outcome.
_Avoid_: Weather, time of day, theme, biome

**Radar Signature**:
The weapon-specific detectability emitted when a Unit fires—low for a Howitzer and high for an MLRS—which sets the base radius of the resulting Origin Zone.
_Avoid_: Noise, loudness, heat, detection level

**Radar Masking**:
Cover from the opposing Counter-Battery Radar: high ground between a Unit and the opposing half that makes the Origin Zone of anything it emits there wider, never tighter. The HUD grades a spot **Exposed**, **Partial** or **Masked** for the Unit's own side only. A High-Gain Overclock sees past it.
_Avoid_: Stealth, invisibility, hull-down, radar shadow, defilade

**Chaff Cloud**:
The area over which a Howitzer's Chaff round has spread its foil. For the rest of that turn and its side's next two, whatever its own side emits from inside it gives an Origin Zone twice as wide. It deals no damage and leaves no Crater, and both sides see where it hangs but not what is under it. Chaff rounds are few and are not replaced. Each gives off a Radar Signature like a shot, and shares the turn's single Counter-Battery Lock step with any other shot the Howitzer fires that turn.
_Avoid_: Smoke, smokescreen, jammer, decoy, stealth field

**Origin Zone**:
The circular, randomly offset Battlefield Intel area plotted on the opposing Faction View when a Unit fires, guaranteed to contain its true launch coordinate and tagged by firing Unit class. How tight it is depends on the Radar Signature, the Counter-Battery Lock, the shooter's Radar Masking and Chaff Clouds and the viewer's Counter-Battery Radar. A High-Gain Overclock plots one of its own kind, the EM Origin Zone.
_Avoid_: Radar ping, radar blip, blast circle, enemy marker

**Counter-Battery Radar**:
What turns an opposing Fire Action into an Origin Zone, carried by the Radar Truck. It works passively, for no Command Pips and without giving anything away, for as long as the truck stands.
_Avoid_: Radar ping, active radar, sweep, scan

**High-Gain Overclock**:
Running the Counter-Battery Radar at full power for one Command Pip, at most once per turn: every Origin Zone from the opponent's next turn comes out tighter, and tighter still when the Radar Truck stands on high ground. It gives the opponent an EM Origin Zone around the truck.
_Avoid_: Boost, active ping, scan, power-up, jamming

**EM Origin Zone**:
The Origin Zone that a High-Gain Overclock plots around the Radar Truck on the opposing Faction View. It ages, tightens through the Lock Levels and resets on a Scoot like any other, but marks an emission and not a shot, so it does not clear the Deployment Zone.
_Avoid_: Radar blip, jam zone, EMP, radar contact

**Acoustic Fallback**:
What a Battery detects with once its Radar Truck is destroyed: sound ranging, which still plots an Origin Zone for every opposing Fire Action, but a wide one that never tightens with the Counter-Battery Lock.
_Avoid_: Blind, radar offline, no radar, sound radar

**Counter-Battery Lock**:
The progressive tightening of a Unit's Origin Zone radius across three Lock Levels (`L1` 100%, `L2` 65%, `L3` 40%) on consecutive turns when it emits again without scooting past its friendly scoot-clearance ring (`≥ 50%` of its Movement Budget from its prior firing coordinate, indicated as `Lock Reset ✓`). Lock escalates at most once per Unit per turn, so firing Chaff and shells in the same turn does not double-step Lock.
_Avoid_: Lock-on, triangulation stack, camping penalty, Scoot Clear

**Revealed History**:
The true, unmasked record of a finished match—every Unit position and HP per turn, every Scoot path, every Manual Reload, High-Gain Overclock and Command Pip spent, the turn a Battery lost its Counter-Battery Radar, every Fire Action with its real launch point, flight and impacts, and the Battlefield Intel each side was issued—which the simulation hands out only once the match is decided.
_Avoid_: Replay data, match log, debug view, truth view

**Reveal**:
The post-match overlay a player can switch on in Inspect Battlefield, drawn only from the Revealed History: every enemy Unit's final position, both sides' Scoot tracks and impact points, the per-turn damage list, and the Closest Miss to each enemy Unit.
_Avoid_: Cheat view, x-ray, replay, live intel

**Reveal Step**:
One stop on the Reveal's turn scrubber: the match start, or the Battlefield as it truly stood when one side's turn ended, with both sides' Units, the terrain as cratered up to then, and only that turn's Scoots, shots, damage and newly issued Battlefield Intel. Leaving the scrubber on Whole Match shows the Reveal of the entire match instead.
_Avoid_: Replay frame, playback, rewind state

**Closest Miss**:
The player's nearest impact to an enemy Unit that landed outside its weapon's splash radius and so could not have damaged it, measured over the ground to where the Unit stood when the shot landed.
_Avoid_: Near hit, best shot, miss distance
