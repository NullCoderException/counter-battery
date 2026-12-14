# Counter-Battery

Core domain language for the 3D turn-based modern artillery duel ruleset and simulation.

## Language

**Fog of War**:
The battlefield information rule where terrain, craters, and wind are always visible, while living opposing units and their launch origins remain hidden and are inferred only through intel.
_Avoid_: Map shroud, black fog, LOS fog

**Unit Visibility**:
An opposing unit's direct visual state—**Hidden** while alive (never directly rendered) or **Destroyed** at 0 HP (wreck permanently visible on the terrain).
_Avoid_: Spotted state, stealth status

**Battlefield Intel**:
An indirect, point-in-time clue about opposing unit location—such as a Deployment Zone, Impact Contact, or counter-battery radar ping—that never tracks live unit movement.
_Avoid_: Vision, unit tracking, spotted marker

**Deployment Zone**:
The coarse starting region shown at match start indicating roughly where an opposing battery deployed, cleared once counter-battery intel is obtained.
_Avoid_: Starting radar ping, spawn box

**Impact Contact**:
A static Battlefield Intel marker anchored to an impact point where a shot confirmed damage against a hidden opposing unit.
_Avoid_: Hit reveal, spotted unit

**Faction View**:
The symmetric, filtered snapshot of battlefield state visible to one side—full terrain, friendly units, destroyed opposing wrecks, and that side's Battlefield Intel—consumed identically by the human player and the AI.
_Avoid_: Fog state, AI view, player state
