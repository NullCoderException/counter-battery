---
status: accepted
---

# Battery Command Pips and Manual Reload

Each side gets a **Battery Command Pool** of three **Command Pips** per turn (two until issue #135), spent on any of its **Units** in any order. This replaces Single-Unit Activation (one Unit acts, the other waits) and the passive Reload Cooldown (an **MLRS** reloads by itself while something else happens).

- **Costs**: an MLRS **Salvo** costs two Pips. A Howitzer **Fire Action**, a **Manual Reload**, a **High-Gain Overclock** and a **Movement Budget** top-up cost one each. A Unit fires at most once per turn.
- **A Howitzer Fire Action is two shells**, 0.6 s apart from one aim, with a small dispersion. It is still one Fire Action: one Pip, one Origin Zone, one step of **Counter-Battery Lock**. A **Chaff** round is always a single one, for one Pip, and since #136 it leaves the gun its Fire Action ([ADR-0007](./0007-physical-counter-battery-radar.md)).
- **Scoot tops up by itself**: Units start a turn with no Movement Budget. A `move` the bought budget covers is free. Any other `move` buys one full budget on top of what is left, and never more than one, so a player never meets a separate "buy budget" step. What is not driven is lost at the end of the turn. One Pip therefore still buys the split `move, fire, move` that v1 allowed.
- **Manual Reload**: a Salvo empties the rack until a `reload` command refills it, however many turns pass. Reloading gives off no **Radar Signature** and never appears in the opponent's recap.
- **A Manual Reload before firing includes a Scoot**: if the MLRS has not fired this turn, the Pip that reloads it also buys it one Movement Budget. After it has fired, a Manual Reload only fills the rack for the next turn.
- **The turn ends only on `end_turn`**: spending the last Pip does not end it, because free budget may be left. Unspent Pips are valid and lost.
- **Constants** live in `BATTERY_COMMAND_CONFIG`, `UnitProfile.requiresManualReload`, `UnitProfile.firePipCost` and `UnitProfile.salvoCount`. `fireActionPipCost` is the one place that prices a Fire Action.

## Why

Activation made most turns the same turn: one Unit fires and scoots, the other watches. The passive cooldown then decided which Unit it was. With a shared pool a turn holds a real trade between shooting, hiding and staying loaded, and both Units can matter in it. The cooldown was also behind most long quiet runs: a Battery down to a lone MLRS could shoot only every other turn, whatever it did. It can now reload, fire and drive clear on every turn.

The Reload brings a Scoot because the first version, without one, priced the MLRS out. A Salvo cost two Pips and left none to get clear with, so the Howitzer took most of the shots and a lone MLRS still waited every other turn. The owner asked for a cheaper MLRS and picked this over the options below. With it, either gun can shoot and get clear for the whole turn's Pips, and what differs is what each is good at.

### Why three Pips and two prices (issue #135)

With one price for both guns, the MLRS was simply the better buy: keeping to it beat picking the gun that suits the target by 5 to 7 points in three measurements in a row, and nothing about its zone, blast or hit points moved that. The owner suggested a finer scale, a Salvo that costs more and a shell that costs less, and a Howitzer that fires more than once.

- With two Pips there is no room for two prices: a Salvo for both leaves none to get clear with, which is the version #111 had to repair. Three is the smallest pool in which a Salvo can cost more and still be followed by a Scoot.
- The objection to a third Pip was that `Fire + Scoot` plus a spare removes the choice. It holds for the Howitzer, whose turn now has a Pip over, and that Pip is the point: it reloads the MLRS, moves another Unit or Overclocks. The MLRS turn, `Salvo + Scoot` or `Reload + Salvo`, is as tight as it was.
- Two shells for the Howitzer, because with three Pips and one shell the MLRS still led.

## Considered Options

- **Two Pips and one price for every order** (the rule until #135): the simplest one, but the better gun is then the better buy. With the two-shell Howitzer it is close to level as well, and it is the alternative if three Pips turn out to be too much to think about.
- **Four or more Pips**: matches of 7 to 11 rounds, because both guns fire and get clear every turn.
- **Two Howitzer shots a turn, aimed one by one**: levels the guns too, but cuts matches to 11 to 14 rounds and makes the Howitzer's turn a long one to play.
- **A Salvo that costs two of two Pips**: takes away its `Fire + Scoot`, the turn its tight Origin Zone calls for.
- **A Manual Reload that always includes a Scoot**, also after firing: `Fire + Reload` would then shoot, reload and get clear, so the MLRS would fire every turn at no extra cost.
- **A rack that holds two Salvos**: the simplest rule and a cheaper MLRS, but every second reload still costs the turn's Scoot, and a smaller gain in measured use.
- **More rocket damage**: does not touch the lulls, because the MLRS still cannot fire more often.
- **Pips per Unit instead of per Battery**: every Unit then acts every turn, which again removes the choice, and it would grow with roster size.
- **Pips that carry over**: rewards idle turns, which are what the pacing targets fight.
- **An explicit `buy_movement` command**: one more thing to learn, and a way to waste a Pip.
- **A reload that takes effect next turn**: keeps the lone-MLRS lull that Manual Reload is there to end.

## Consequences

- **ADR-0002 restated**: automated reaction fire is still rejected. The argument is no longer Activation pacing but that it would shoot without spending a Command Pip and without the player aiming. **Origin Zone** tightening still has its reason: a **Howitzer** needs no Manual Reload, so without **Counter-Battery Lock** it could camp and fire for one Pip every turn.
- **Two Fire Actions in one recap (ADR-0001)**: `getIncomingTimeline` plays them one after the other in firing order, each rebased behind its own `turn_beat`, also when the second one ends the match. Neither the gap between them nor an order made in between can be read from it. `FactionView.remainingCommandPips` belongs to the viewer and is 0 outside the viewer's turn, so the opponent's Pips and rack state stay hidden.
- **The MLRS is no longer the slower gun**, so the Fair AI's `howitzerFocus` lost its reason. Veteran now goes for the MLRS first (`mlrsFocus`): it has fewer hit points and the tighter Origin Zone.
- **What an opponent can deduce**: Fresh Origin Zones of both guns mean that all three Pips went on firing, so nobody scooted. That is fair play for both sides. The Fair AI's `commandPipDeduction` uses it in place of the old cross-turn Activation deduction.
- **The Fair AI plans whole turns**: it lists every way to spend its Pips, and takes the plan worth most after what `exposureAversion` charges for each Unit left inside an Origin Zone. The post-fire Scoot probabilities are gone.
- **`MatchSnapshot` v3**: stores remaining Pips and rack state. There are no saved v2 snapshots to migrate, so v2 is refused.
- **Rejection codes**: `insufficient_command_pips`, `unit_already_fired`, `needs_reload` and `already_loaded` replace `activation_locked`, `fire_spent` and `reloading`.
- **Balance**: the numbers before and after are in [`docs/balance/command-pips-2026-12.md`](../balance/command-pips-2026-12.md), and those for three Pips in [`docs/balance/gun-balance-2026-12.md`](../balance/gun-balance-2026-12.md).
