// Running event pages: pages, loops, nested pages, scripts, plugin commands and the variable and actor commands they use.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { BreakLoopSignal, ExitEventSignal, JumpSignal, prepareEventCommands } from './event-commands.js';
import { safeCharacterCell } from './sprite-helpers.js';
import { characterCellIndex, characterDepth, characterPixelSize } from './geometry.js';

export const eventMethods = {
    // MV refreshes the map when an event finishes: an autorun page whose
    // conditions just became true (a door choice setting its switch) starts
    // now, not only at map boot. Skipped while a cross-map transfer unloads
    // the page, where queued runs would die anyway.
    refreshAutorunEvents() {
      if (this.transferring) return;
      this.runAutorunEvents();
    },

    runPage(page, event = null) {
      // Pages containing labels run as a story: passages keyed by label name,
      // following { goto } jumps until a passage runs out. GameState is mutated
      // in place, so switches/variables set mid-passage survive the jump.
      this.currentTrigger = page?.trigger;
      if (page.story) {
        const passages = Object.fromEntries(Object.entries(page.story.passages || {}).map(([name, body]) => [name, prepareEventCommands(body, this)]));
        const order = Array.isArray(page.story.order) ? page.story.order : Object.keys(passages);
        this.eventQueue = this.eventQueue.then(() => { this.eventRunning = true; this.currentEvent = event; this.lockEvent(event, page); return this.runStoryLoop(passages, page.story.start || 'main', order); })
          .catch(error => { if (!(error instanceof ExitEventSignal) && !(error instanceof BreakLoopSignal)) console.error('MWGP event failed', error); })
          .finally(() => { this.eventRunning = false; this.currentEvent = null; this.unlockEvent(event); this.refreshEventSprites(); this.refreshAutorunEvents(); });
        return this.eventQueue;
      }
      const commands = prepareEventCommands(page.commands, this);
      // The running event is tracked so Erase Event knows which event to erase;
      // like MV, the erased state lasts until the map reloads.
      this.eventQueue = this.eventQueue.then(() => { this.eventRunning = true; this.currentEvent = event; this.lockEvent(event, page); return this.runBranch(commands); })
        // Exit Event Processing / Break Loop unwind via a thrown sentinel rather than a
        // return value, since EventRunner.run() offers no other way to stop mid-list; that
        // is expected control flow, not a failure, so only a genuine error is logged.
        .catch(error => { if (!(error instanceof ExitEventSignal) && !(error instanceof BreakLoopSignal)) console.error('MWGP event failed', error); })
        .finally(() => { this.eventRunning = false; this.currentEvent = null; this.unlockEvent(event); this.refreshEventSprites(); this.refreshAutorunEvents(); });
      return this.eventQueue;
    },

    unlockEvent(event) {
      if (!event || event.lockedFacing === undefined) return;
      event.facing = event.lockedFacing || undefined;
      delete event.lockedFacing;
    },

    async runStoryLoop(passages, start, order = Object.keys(passages)) {
      // A missing passage ends the event with a warning, matching the loud
      // degradation rule: MV would hard-error, silence would be worse.
      let current = start, jumps = 0;
      while (current !== undefined && jumps++ < 1000) {
        // A malformed label cycle must not monopolize the browser thread while
        // the hard jump cap is being approached.
        if (jumps % 32 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        if (!passages[current]) { console.warn(`MWGP story has no passage "${current}"; ending event`); return; }
        try {
          await this.runBranch(passages[current]);
          const next = order.indexOf(current) + 1;
          current = next > 0 && next < order.length ? order[next] : undefined;
        } catch (error) {
          if (error instanceof JumpSignal) current = error.passage;
          else throw error;
        }
      }
      if (jumps >= 1000) console.warn('MWGP story exceeded 1000 jumps without ending; stopping it');
    },

    async runNestedPage(page, event) {
      if (!page) return;
      const previousEvent = this.currentEvent;
      this.currentEvent = event;
      try {
        if (page.story) {
          const passages = Object.fromEntries(Object.entries(page.story.passages || {}).map(([name, body]) => [name, prepareEventCommands(body, this)]));
          const order = Array.isArray(page.story.order) ? page.story.order : Object.keys(passages);
          await this.runStoryLoop(passages, page.story.start || 'main', order);
        } else {
          await this.runBranch(prepareEventCommands(page.commands, this));
        }
      } finally {
        this.currentEvent = previousEvent;
      }
    },

    async runCommonEventVariable(spec) {
      let id = Number(this.gameState.variable(String(spec?.variable)) || 0);
      if (spec?.indirect) id = Number(this.gameState.variable(String(id)) || 0);
      await this.runCommonEvent(id);
    },

    async presentChoice(command) {
      const chosen = await this.presentDialogue({ text: command.ask || '', portrait: command.portrait, choices: command.choices || [] });
      return this.runBranch((command.branches || [])[Number(chosen)]);
    },

    async runLoop(body) {
      // MV loops are unbounded unless a Break Loop fires; the cap only guards against a
      // malformed/never-breaking loop freezing the tab, it is not gameplay-visible.
      // A parallel event gets one interpreter slice per frame in the engine, so its
      // loops cannot spin five figures there — cap them low enough that an infinite
      // parallel loop costs milliseconds instead of seconds of timer churn.
      const cap = this.currentTrigger === 'parallel' ? 400 : 100000;
      for (let iteration = 0; iteration < cap; iteration++) {
        // Keep malformed or plugin-dependent loops cooperative. Without this
        // yield, even the safety cap would still freeze input/rendering first.
        if (iteration > 0 && iteration % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        try {
          await this.runBranch(body);
        } catch (error) {
          if (error instanceof BreakLoopSignal) return;
          throw error;
        }
      }
      if (cap >= 100000) console.warn('MWGP loop exceeded 100000 iterations without a Break Loop; stopping it');
    },

    copyVariable(state, command) {
      const value = command.random
        ? Math.floor(Math.random() * (command.random[1] - command.random[0] + 1)) + command.random[0]
        : state.game.variable(command.variable);
      state.game.setVariable(command.copyVariable, value);
    },

    async evalScriptOperand(script, state) {
      // Control Set > Script: the raw eval result (not a truthiness test), so
      // strings assign as strings exactly like the engine's operateVariable.
      // Failures read as 0 with a loud warning, matching the engine's catch
      // (which resets the variable to 0) instead of aborting the event.
      try {
        const value = script?.async && this.rgss.evaluateValueAsync ? await this.rgss.evaluateValueAsync(script, state, this.currentEvent) : this.rgss.evaluateValue(script, state, this.currentEvent);
        return value ?? 0;
      } catch (error) {
        console.warn('MWGP script operand failed and read as 0', script?.source ?? script, error);
        return 0;
      }
    },

    // A called common event whose list has labels: its passages run as a story of their own inside the calling event.
    runInlineStory(story) {
      return this.runNestedPage({ story }, this.currentEvent);
    },

    resolveAmount(state, amount) {
      if (typeof amount === 'number') return amount;
      const value = state.game.variable(String(amount.variable));
      return amount.op === 'sub' ? -value : value;
    },

    actorTargets(state, scope) {
      // MV's iterateActorEx scope: 0 = entire party, 1 = one actor id,
      // 2 = actor id read from a variable.
      if (scope.scope === 0) return [...this.rpgExtra.party];
      if (scope.scope === 2) return [Number(state.game.variable(String(scope.actor)))];
      return [Number(scope.actor)];
    },

    changeActorText({ actor, field, text }) { this.actorRecord(actor)[field] = text; },

    changeActorImages(spec) {
      Object.assign(this.actorRecord(spec.actor), { characterName: spec.characterName, characterIndex: spec.characterIndex, faceName: spec.faceName, faceIndex: spec.faceIndex, battlerName: spec.battlerName });
      const partyIndex = (this.rpgExtra.party || []).findIndex(id => Number(id) === Number(spec.actor));
      if (partyIndex === 0) this.refreshPartyVisuals();
      else if (partyIndex > 0) this.buildFollowers(this.world);
    },

    eraseEvent(target) {
      const event = target || this.currentEvent;
      if (!event || this.erasedEvents.has(event.id)) return;
      this.erasedEvents.add(event.id);
      const index = (this.eventSprites || []).findIndex(item => item.event === event);
      if (index >= 0) {
        const [item] = this.eventSprites.splice(index, 1);
        this.stage.removeChild(item.sprite);
        item.sprite.destroy();
      }
    },

    // Event-script Ruby (XP/VX/Ace) that the converter transpiled to JS; see rgss-script.js.
    async runScript(script, state) {
      const result = await this.rgss.run(script, state, this.currentEvent);
      await this.runGameSceneRequest();
      return result;
    },

    // A scene the game's own script asked for (`$scene = Scene_Menu.new`):
    // run its main loop with the map paused underneath (its Sprites and
    // Windows draw on the RGSS screen, its Input reads the keyboard probe).
    // Returning to a Scene_Map, or a scene that fails, lands back on the map.
    async runGameSceneRequest() {
      if (this.gameSceneRunning) return;
      const request = this.rgss.takeSceneRequest?.();
      if (!request) return;
      const name = request?.constructor?.name || '';
      if (/map/i.test(name)) return;
      this.gameSceneRunning = true;
      this.gameScene = request;
      try { await request.main(); }
      catch (error) { console.warn(`MWGP game scene ${name || '(unnamed)'} failed; returning to the map`, error); }
      finally { this.gameScene = null; this.gameSceneRunning = false; }
      return this.runGameSceneRequest();
    },

    evalScriptCondition(script, state) { return script?.async && this.rgss.evaluateAsync ? this.rgss.evaluateAsync(script, state, this.currentEvent) : this.rgss.evaluate(script, state, this.currentEvent); },

    pluginCommand(command, state) {
      // The game's own plugins: MV's `Game_Interpreter#pluginCommand` chain, or the MZ command the named plugin registered.
      if (this.rgss.pluginCommand?.(command?.name, command?.args, state, this.currentEvent, { plugin: command?.plugin, params: command?.params })) return;
      this.unsupportedCommand('pluginCommand', command?.raw || command);
    },

    unsupportedCommand(kind, detail) {
      // MV script/plugin commands execute RPG Maker's own Ruby/JS context, which
      // a converted manifest cannot carry: warn loudly instead of pretending.
      console.warn(`MWGP ${kind} is not playable without RPG Maker and was skipped`, detail);
    },

    // MV's convertEscapeCharacters, evaluated at display time so \V[n] sees live
    // variables: \V variable, \N actor name, \P party member name, \G currency
    // unit, \\ literal backslash. \C[n] colors, \I[n] icons, \. \| \^ \! waits,
    // \< \> instant toggles, \{ \} font size, and \$ gold window have no
    // MessageBox equivalent: they strip to their payload (colors/icons) or
    // nothing (timing/layout). The game's own escape chain, when its plugins loaded one, runs
    // first; unknown \PLUGIN[...] codes with no game chain stay literal — MV-faithful and loud,
    // same rule as the converter's missing text keys.
    resolveEscapeCodes(text) {
      const { project } = this;
      if (text == null) return text;
      let resolvedText = String(text);
      // Message-text filters the game's own library declares (`self.inline`
      // hooks, found by the converter) expand game-specific tokens before the
      // MV escape codes below.
      for (const filter of project.rubyLibrary?.textFilters || []) {
        if (!project.rubyLibrary.units?.[filter] || this.disabledTextFilters?.has(filter)) continue;
        const literal = JSON.stringify(resolvedText);
        const inlined = this.rgss.evaluateValue({ source: `${filter}.inline`, js: `return ${filter}.inline(${literal});` }, { game: this.gameState }, this.currentEvent);
        if (typeof inlined === 'string') resolvedText = inlined;
        else (this.disabledTextFilters ||= new Set()).add(filter);
      }
      // The game's own display conversion (a plugin-replaced TextManager chain): codes the converter
      // could only leave literal because the game computes them from live state resolve here, first,
      // through the game's plugin code; the player's own codes then handle whatever it left.
      // MV's own conversion works internally on the ESC character and returns it for the codes the
      // window draw loop strips - put them back as backslashes so the stripper below still sees them.
      const throughGame = this.rgss?.convertDisplayText?.(resolvedText, { game: this.gameState }, this.currentEvent);
      if (throughGame != null) resolvedText = throughGame.replace(/\x1b/g, '\\');
      if (!resolvedText.includes('\\')) return resolvedText;
      const escaped = resolvedText.replace(/\\\\/g, '\0');
      const actorName = id => this.rpgExtra.actors?.[String(id)]?.name ?? project.database?.actors?.[Number(id)]?.name ?? '';
      const resolved = escaped
        .replace(/\\V\[(\d+)\]/gi, (_, id) => String(this.gameState?.variable?.(String(Number(id))) ?? 0))
        .replace(/\\T\[(\d+)\]/gi, (_, id) => String(this.rpgExtra.strings?.[Number(id)] ?? ''))
        .replace(/\\N\[(\d+)\]/gi, (_, id) => actorName(id))
        .replace(/\\PN/gi, () => this.rpgExtra.playerName || actorName((this.rpgExtra.party || [])[0]))
        .replace(/\\P\[(\d+)\]/gi, (_, n) => actorName((this.rpgExtra.party || [])[Number(n) - 1]))
        .replace(/\\G/gi, project.database?.system?.currencyUnit || '')
        .replace(/\\C\[\d+\]/gi, '')
        .replace(/\\I\[\d+\]/gi, '')
        .replace(/\\[.\|^\!<>]/g, '')
        .replace(/\\[{}]/g, '')
        .replace(/\\\$/g, '')
        // RPG Maker consumes an unknown `\X` escape (a plugin code from
        // another project, like Karryn's `\#`) instead of printing it. This
        // runs while `\\` literals are still NUL-protected, so only real
        // unknown codes are dropped.
        .replace(/\\./g, '');
      return resolved.replace(/\0/g, '\\');
    },

    runBranch(commands) {
      const mwg = globalThis.mwg;
      if (!commands?.length) return Promise.resolve();
      return new mwg.Rpg.EventRunner({ game: this.gameState, move: (target, steps) => this.runMoveRoute(target, steps), present: request => this.presentDialogue(request) }).run(commands);
    },

    async runCommonEvent(id) {
      const { project } = this;
      const commands = project.commonEvents?.[String(id)];
      if (!Array.isArray(commands)) {
        this.unsupportedCommand('commonEvent', { id });
        return;
      }
      if (this.commonEventDepth >= 32) {
        console.warn(`MWGP common event ${id} recursion exceeded 32 calls; stopping this branch`);
        return;
      }
      this.commonEventDepth++;
      try {
        await this.runBranch(prepareEventCommands(commands, this));
      } finally {
        this.commonEventDepth--;
      }
    },

    refreshEventSprites() {
      const mwg = globalThis.mwg;
      const { mapEntry, eventGeoms, eventSheets, fallbackSheetUrl, tileSize } = this.ctx;
      const previous = new Map((this.eventSprites || []).map(entry => [String(entry.event.id), entry]));
      const next = [];
      for (const event of mapEntry?.mwgEvents || []) {
        const old = previous.get(String(event.id));
        if (this.erasedEvents?.has(event.id)) {
          if (old) { for (const copy of old.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } old.sprite.removeFromParent?.(); old.sprite.destroy?.(); }
          continue;
        }
        const page = mwg.Rpg.activePage(event, this.gameState);
        const image = event.routeImage || page?.image;
        const geom = image && eventGeoms.get(image.name);
        const sheet = image && eventSheets.get(image.name);
        if (!image || !geom) {
          if (old) { for (const copy of old.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } old.sprite.removeFromParent?.(); old.sprite.destroy?.(); }
          continue;
        }
        const direction = event.facing ? ({ down: 2, left: 4, right: 6, up: 8 }[event.facing] || image.direction) : image.direction;
        const key = `${image.name}|${image.index}|${direction}|${image.pattern}`;
        if (old?.visualKey === key) {
          next.push(old);
          continue;
        }
        if (old) { for (const copy of old.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } old.sprite.removeFromParent?.(); old.sprite.destroy?.(); }
        // A referenced sheet can be absent from the project archive (stale
        // authoring reference). Keep a loud, visible stand-in so the event
        // stays findable and interactable — triggers are position-based —
        // instead of silently vanishing.
        const sprite = sheet
          ? new mwg.TintedSprite({ texture: sheet.get(safeCharacterCell(sheet, characterCellIndex(geom, image.index, direction, image.pattern), image.name)) })
          : new mwg.TintedSprite({ texture: mwg.Resources.texture(fallbackSheetUrl) });
        if (!sheet) {
          console.warn(`MWGP character sheet '${image.name}' is missing; using a placeholder sprite`);
          sprite.tint = 0xff4fd8;
        }
        const size = characterPixelSize(geom, tileSize);
        sprite.width = size.w; sprite.height = size.h; sprite.alpha = this.eventAlpha.get(String(event.id)) ?? 1; sprite.zIndex = characterDepth(event.y) + this.eventLayerOffset(event);
        this.world.addChild(sprite);
        next.push({ event, sprite, visualKey: key, ...size });
      }
      this.eventSprites = next;
      this.updateCamera();
    },

    runEventAt(x, y, trigger) {
      const mwg = globalThis.mwg;
      const { mapEntry } = this.ctx;
      const event = mapEntry?.mwgEvents?.find(candidate => candidate.x === x && candidate.y === y);
      if (!event || this.erasedEvents.has(event.id)) return false;
      const page = mwg.Rpg.activePage(event, this.gameState);
      // Game_Player.startMapEvent(x, y, [1, 2]): walking into an event starts both its Player Touch and Event Touch pages.
      const matches = page && (page.trigger === trigger || (trigger === 'touch' && page.trigger === 'eventTouch'));
      if (!matches || (!page.commands?.length && !page.story)) return false;
      this.runPage(page, event);
      return true;
    },

    // Game_Event.checkEventTriggerTouch: an Event Touch page starts when its event moves onto the player's cell.
    checkEventTouch(event) {
      const mwg = globalThis.mwg;
      const { position } = this.ctx;
      if (event.x !== position.x || event.y !== position.y || this.eventRunning || this.dialogue || this.erasedEvents.has(event.id)) return;
      const page = mwg.Rpg.activePage(event, this.gameState);
      if (page?.trigger !== 'eventTouch' || (page.priorityType ?? 1) !== 1 || (!page.commands?.length && !page.story)) return;
      this.runPage(page, event);
    },

    runAutorunEvents() {
      const mwg = globalThis.mwg;
      const { mapEntry } = this.ctx;
      for (const event of mapEntry?.mwgEvents || []) {
        // One corrupt event must never kill the boot scan: warn and continue.
        try {
          if (this.erasedEvents.has(event.id)) continue;
          const page = mwg.Rpg.activePage(event, this.gameState);
          if (page?.trigger === 'autorun' && (page.commands?.length || page.story)) this.runPage(page, event);
        } catch (error) { console.warn('MWGP autorun event failed to start; skipping it', event?.id, error); }
      }
    },

    runParallelEvents() {
      const mwg = globalThis.mwg;
      const { mapEntry } = this.ctx;
      // This runs inside the frame loop: one corrupt event must never throw
      // into it and freeze the game. Warn and continue instead.
      for (const event of mapEntry?.mwgEvents || []) {
        try {
          if (this.erasedEvents.has(event.id)) continue;
          const page = mwg.Rpg.activePage(event, this.gameState);
          if (page?.trigger === 'parallel' && (page.commands?.length || page.story)) this.runPage(page, event);
        } catch (error) { console.warn('MWGP parallel event failed to start; skipping it', event?.id, error); }
      }
    },

    // Game_Event.lock / unlock: an event started by Action, Player Touch or Event Touch turns toward the player for the length of
    // its page and goes back to the direction it had (unless its page fixes the direction).
    lockEvent(event, page) {
      const { position } = this.ctx;
      if (!event || !['action', 'touch', 'eventTouch'].includes(page?.trigger) || page.movement?.directionFix || event.lockedFacing !== undefined) return;
      const sx = event.x - position.x, sy = event.y - position.y;
      const facing = Math.abs(sx) > Math.abs(sy) ? (sx > 0 ? 'left' : 'right') : sy !== 0 ? (sy > 0 ? 'up' : 'down') : null;
      if (!facing) return;
      event.lockedFacing = event.facing || null;
      event.facing = facing;
      this.refreshEventSprites();
    },

    async runEventPage(spec) {
      const { mapEntry } = this.ctx;
      const eventId = spec?.eventIdVar !== undefined
        ? Number(this.gameState.variable(String(spec.eventIdVar)) || 0)
        : spec?.eventId === 'self' ? this.currentEvent?.id : spec?.eventId;
      const resolvedEventId = Number(eventId) === 10005 ? this.currentEvent?.id : eventId;
      const event = (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === String(resolvedEventId));
      const pageNumber = Math.trunc(Number(spec?.pageVar !== undefined
        ? this.gameState.variable(String(spec.pageVar))
        : spec?.page));
      const page = pageNumber > 0 ? event?.pages?.[pageNumber - 1] : null;
      if (!page) { console.warn('MWGP called event page is unavailable on the current map', spec); return; }
      this.eventPageDepth ||= 0;
      if (this.eventPageDepth >= 32) { console.warn('MWGP called event page recursion exceeded 32 calls; stopping this branch', spec); return; }
      this.eventPageDepth++;
      try { await this.runNestedPage(page, this.currentEvent); }
      finally { this.eventPageDepth--; }
    },

    // The map's events as the scene holds them (positions change with movement).
    eventsOnMap() {
      const { mapEntry } = this.ctx; return (mapEntry?.mwgEvents || []).map(event => ({ id: event.id, x: event.x, y: event.y })); },

    // EasyRPG Clone Map Event: copies an event of this map onto a cell under a new id (an event already holding that id is
    // replaced). A source on another map is not read. The copy's pages keep the source's own-switch conditions, so they
    // answer the source event's self switches.
    cloneMapEvent(state, spec) {
      const { mapEntry } = this.ctx;
      const read = operand => Math.trunc(Number(operand.variable !== undefined ? state.game.variable(operand.variable) : operand.value) || 0);
      const mapId = read(spec.map), sourceId = read(spec.source), targetId = read(spec.target);
      if (mapId !== 0 && mapId !== Number(mapEntry?.id)) { this.unsupportedCommand('cloneMapEvent', { map: mapId }); return; }
      const events = mapEntry?.mwgEvents || [];
      const source = events.find(event => Number(event.id) === sourceId);
      if (!source || !(targetId > 0)) { console.warn(`MWGP cloneMapEvent: event ${sourceId} is not on this map or the new id ${targetId} is invalid; skipping`); return; }
      const copy = JSON.parse(JSON.stringify(source));
      copy.id = typeof source.id === 'string' ? String(targetId) : targetId;
      copy.x = read(spec.x); copy.y = read(spec.y);
      if (spec.name) copy.name = spec.name;
      const existing = events.findIndex(event => Number(event.id) === targetId);
      if (existing >= 0) {
        const index = (this.eventSprites || []).findIndex(item => item.event === events[existing]);
        if (index >= 0) { const [item] = this.eventSprites.splice(index, 1); for (const copy of item.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } item.sprite.removeFromParent?.(); item.sprite.destroy?.(); }
        events.splice(existing, 1);
      }
      this.erasedEvents.delete(copy.id);
      events.push(copy);
      this.refreshEventSprites();
    },

    swapEvents({ a, b }) {
      const { mapEntry, position } = this.ctx; // 2000/2003 Trade Event Locations: the two characters trade cells, like the engine's MoveTo pair
      if (a === b) return;
      const at = id => id === 'player' ? { x: this.mover.x, y: this.mover.y }
        : (id === 'self' && this.currentEvent ? this.currentEvent
          : (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === String(id)));
      const first = at(a), second = at(b);
      if (!first || !second) { console.warn(`MWGP swapEvents target is not on this map ("${a}", "${b}"); skipping`); return; }
      const x = first.x, y = first.y;
      if (a === 'player') { this.mover.x = second.x; this.mover.y = second.y; position.x = second.x; position.y = second.y; }
      else { first.x = second.x; first.y = second.y; }
      if (b === 'player') { this.mover.x = x; this.mover.y = y; position.x = x; position.y = y; }
      else { second.x = x; second.y = y; }
      this.updateCamera();
    },

    // EasyRPG Destroy Map Event: the same removal as Erase Event, for the event named by id (or by a variable's value).
    destroyMapEvent(state, spec) {
      const { mapEntry } = this.ctx;
      let id = spec.idVar !== undefined ? Number(state.game.variable(spec.idVar)) : Number(spec.id);
      if (id === 0 || id === 10005) id = Number(this.currentEvent?.id);
      const event = (mapEntry?.mwgEvents || []).find(candidate => Number(candidate.id) === id);
      if (!event) { console.warn(`MWGP destroyMapEvent: no event ${id} on this map; skipping`); return; }
      this.eraseEvent(event);
    },
};
