# Splitting `src/player/player-core.js`

Status: started. Moved so far, without the `ctx` step: the pure helpers (`autotile.js`, `asset-names.js`, `geometry.js`, `event-commands.js`) and seven groups of `PlayerScene` methods that use no
closure variable (`scene-pictures.js`, `-maniac`, `-battle`, `-effects`, `-movement`, `-events`, `-system`, installed with `installMethods`), plus the helpers they share (`scene-support.js`, `battle-look.js`).
`player-core.js` went from 5,945 to 3,069 lines. Methods that read only `project` (`this.project`) and `mwg` (`globalThis.mwg`) moved too, with those two names as local constants;
what is left needs the `ctx` step (methods reading `mapEntry`, `map`, `position`, `tileSize`, `game`, `wrapCell`, ...).
The measurement below is from before that work; 132 methods (1,214 lines) use no closure variable at all, 231 use at most two, and only 60 closure names are read in total
(`project` by 52 methods, `mwg` 43, `mapEntry` 36, `map` 20): the `ctx` object of step 1 is small.
Measured on 2026-11-01 (the figures move, re-measure before starting).

## What the file is

- `startMwgPlayer` is one closure of about 4,730 lines (lines 311-5040).
- Inside it, `PlayerScene` (`const PlayerScene = class extends mwg.Scene2D`) is **4,436 lines and 247 methods**, median 11 lines.
  The closure holds 238 lines of set-up before the class (the project, the map, `mwg`, asset URL tables, sprite sheets) and 56 after it.
- Two methods dominate: `modifyVariable` (304 lines) and `create` (217). Next: `update` (89), `runMoveRoute` (77), `updateCamera` (76), `applyActor` (74),
  `startTroopBattle` (68), `buildBattleStage` (65), `movementAction` (62), `troopPageActive` (61).
- The methods read the closure's variables directly (`project`, `map`, `mapEntry`, `mwg`, `game`, ...). That is why no method can simply be moved out.

## Why not just cut it

A method that uses closure variables cannot be moved to another file without giving it those variables. Doing it mechanically method by method
produces 247 small files that all take the same ten arguments. The split has to follow the *themes* of the class.

## Approach

1. **Name the shared state.** Collect what the class reads from the closure into one object (`ctx`: `project`, `map`, `mapEntry`, `mwg`, `game`, the sheet and URL tables).
   Behaviour stays identical: the closure builds `ctx` once and the class reads `ctx.x` instead of `x`. This is the only risky step; do it alone, then run the full suite.
2. **Move themes out as mixins.** Each theme becomes `src/player/scene-<theme>.js` exporting `install(PlayerScene, ctx)`, which assigns its methods to the prototype
   (`this` is unchanged, so the bodies move as written). Candidate themes, by method name and coupling:
   battle (`startTroopBattle`, `buildBattleStage`, `troopPageActive`, `runBattleTroopEvents`, the battle status), movement and routes (`runMoveRoute`, `movementAction`,
   `findRoute`, followers), event variables and operands (`modifyVariable`, `copyVariable`, `controlString`), pictures and screen effects, dialogue and messages,
   save/load and slots, audio. Order them from least to most coupled; the battle theme is the largest and goes last.
3. **Split the two giants.** `modifyVariable` (304 lines) becomes an operand resolver plus an operation table; `create` (217) becomes named build steps.
4. **Leave `startMwgPlayer` as the wiring**: build `ctx`, build the class, install the themes, start the game.

## Rules for every step

- One theme per commit; `npm test` (smoke, LCF, and the browser harness on all converted games) must pass before the next one.
- No behaviour change in the same commit as a move. A move is a pure cut and paste plus the `ctx.` prefix.
- Keep `player-core.js` re-exporting what `tools/test-smoke.mjs` and the other tests import.
- Other sessions edit this file: claim it with `coord` before starting a step, and commit between steps so their changes rebase onto small diffs.
- New modules are served as they are: `src/server.js` serves any `src/player/<name>.js` module imported relatively.

## Expected result

`player-core.js` drops to the wiring (about 500 lines); each theme file stays under about 500 lines; the largest single function drops below 100 lines.
It is a multi-session job (roughly eight to ten steps), not a clean-up pass. The gain is readability and review size, not behaviour: the user-visible player must not change.

## Not part of this plan

- `pathfind`'s breadth-first search waits on options `mwg.shortestPath` does not have (see `4MWG/MWG_IMPROVEMENT_PROPOSALS.md`).
- The other files above 500 lines (`tools/test-smoke.mjs`, `convert-*.js`, `rgss-script.js`) are long rather than duplicated; each needs its own look.
