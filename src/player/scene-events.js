// Running event pages: pages, loops, nested pages, scripts, plugin commands and the variable and actor commands they use.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { BreakLoopSignal, ExitEventSignal, JumpSignal, prepareEventCommands } from './event-commands.js';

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
};
