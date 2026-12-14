# Counter-Battery

Core domain language for the 3D turn-based modern artillery duel ruleset and simulation.

## Language

**Battery**:
The pair of artillery units controlled by one side in a match—one Howitzer and one MLRS.
_Avoid_: Squad, team, army, platoon

**Unit**:
An individual self-propelled artillery vehicle on the battlefield, either a Howitzer or an MLRS.
_Avoid_: Tank, piece, entity, actor, vehicle

**Howitzer**:
The slower, heavier-armored 155mm artillery unit that fires single precision shells with low radar signature and no reload cooldown.
_Avoid_: SPG, cannon, gun, mortar

**MLRS**:
The faster, lighter-armored rocket artillery unit that fires high-signature saturation salvos and enters a reload cooldown afterward.
_Avoid_: Rocket truck, launcher, HIMARS

**Activation**:
Selecting one surviving unit from the active battery to act for the turn, locked in once that unit moves or fires.
_Avoid_: Selection, focus, turn-unit

**Movement Budget**:
The terrain-weighted distance allowance an activated unit may spend during a turn, split freely before and after firing with no carryover.
_Avoid_: AP, Action Points, fuel, MP, stamina

**Scoot**:
Moving a unit using its movement budget—particularly after firing to vacate a compromised firing position.
_Avoid_: Dash, retreat, evade, relocate

**Reload Cooldown**:
The one-turn firing restriction placed on an MLRS after firing, during which it may still scoot while reloading passively.
_Avoid_: Recharge, lockout, wait turns

**Pinned**:
The state of a unit boxed in by terrain steeper than the maximum traversable slope, preventing movement while still allowing it to aim and fire.
_Avoid_: Trapped, stuck, immobilized, bogged down
