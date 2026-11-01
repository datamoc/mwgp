// EasyRPG and Maniac Patch commands that need the scene (save slots, key state, ATB gauges, message hooks, string variables, indirect switches).
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { SLOT_COUNT, virtualKeyCodes } from './scene-support.js';

export const maniacMethods = {
    // Maniac Key Input Proc Ex, one key: stores 1 in the variable while the key named by its Windows virtual-key code is down,
    // else 0. Codes with no browser key (a mouse button, an unmapped OEM key) read as not pressed.
    keyState(state, spec) {
      const vk = Math.trunc(Number(spec.keyVar !== undefined ? state.game.variable(spec.keyVar) : spec.key) || 0);
      const codes = virtualKeyCodes(vk);
      state.game.setVariable(spec.variable, codes.some(code => this.rawKeys?.has(code)) ? 1 : 0);
    },

    // EasyRPG Animate Variable (2052). Its easing string may name one curve for
    // the whole transition or a start/end pair separated by `/`.
    async animateVariable(state, spec) {
      const read = operand => Number(operand?.variable !== undefined ? state.game.variable(operand.variable) : operand?.value) || 0;
      const target = Math.trunc(read(spec.target));
      if (target <= 0) return;
      const from = read(spec.start), to = read(spec.end);
      const frames = Math.max(0, Math.min(36000, Math.trunc(read(spec.duration))));
      const pause = Math.max(0, Math.min(3600, Math.trunc(read(spec.pause))));
      const startEase = spec.easingStart || 'linear', endEase = spec.easingEnd || startEase;
      const curve = (name, t) => {
        const curves = {
          linear: [.25,.25,.75,.75], ease: [.25,.1,.25,1], easeIn: [.42,0,1,1], easeOut: [0,0,.58,1], easeInOut: [.42,0,.58,1],
          quadIn: [.55,.085,.68,.53], quadOut: [.25,.46,.45,.94], quadInOut: [.455,.03,.515,.955],
          cubicIn: [.55,.055,.675,.19], cubicOut: [.215,.61,.355,1], cubicInOut: [.645,.045,.355,1],
          quartIn: [.895,.03,.685,.22], quartOut: [.165,.84,.44,1], quartInOut: [.77,0,.175,1],
          quintIn: [.755,.05,.855,.06], quintOut: [.23,1,.32,1], quintInOut: [.86,0,.07,1],
          sineIn: [.47,0,.745,.715], sineOut: [.39,.575,.565,1], sineInOut: [.445,.05,.55,.95],
          expoIn: [.95,.05,.795,.035], expoOut: [.19,1,.22,1], expoInOut: [1,0,0,1],
          circIn: [.6,.04,.98,.335], circOut: [.075,.82,.165,1], circInOut: [.785,.135,.15,.86],
          backIn: [.6,-.28,.735,.045], backOut: [.175,.885,.32,1.275], backInOut: [.68,-.55,.265,1.55]
        };
        name = name.toLowerCase();
        const match = name.match(/^(elastic|bounce)(in|out|inout)$/);
        if (match?.[1] === 'bounce') {
          const out = x => x < 1/2.75 ? 7.5625*x*x : x < 2/2.75 ? 7.5625*(x-=1.5/2.75)*x+.75 : x < 2.5/2.75 ? 7.5625*(x-=2.25/2.75)*x+.9375 : 7.5625*(x-=2.625/2.75)*x+.984375;
          if (match[2] === 'out') return out(t);
          if (match[2] === 'in') return 1 - out(1 - t);
          return t < .5 ? (1 - out(1 - 2*t))/2 : (1 + out(2*t - 1))/2;
        }
        if (match?.[1] === 'elastic') {
          if (t === 0 || t === 1) return t;
          const phase = (t - .075) * 2 * Math.PI / .3;
          if (match[2] === 'in') return -(2 ** (10 * (t - 1))) * Math.sin(phase);
          if (match[2] === 'out') return 2 ** (-10 * t) * Math.sin(phase) + 1;
          return t < .5 ? -(2 ** (20*t - 10)) * Math.sin((2*t - 1.075) * 2 * Math.PI / .3) / 2 : 2 ** (-20*t + 10) * Math.sin((2*t - 1.075) * 2 * Math.PI / .3) / 2 + 1;
        }
        const bezier = name.match(/^bezier\(([^)]+)\)$/);
        const points = bezier ? bezier[1].split(',').map(Number) : curves[name] || curves.linear;
        const [x1,y1,x2,y2] = points;
        const sample = (a, b, u) => 3*(1-u)**2*u*a + 3*(1-u)*u**2*b + u**3;
        const slope = u => 3*(1-u)**2*x1 + 6*(1-u)*u*(x2-x1) + 3*u*u*(1-x2);
        let u = t;
        for (let i = 0; i < 5; i++) {
          const error = sample(x1, x2, u) - t, dx = slope(u);
          if (Math.abs(error) < .001 || Math.abs(dx) < .0001) break;
          u -= error / dx;
        }
        return sample(y1, y2, u);
      };
      const set = value => state.game.setVariable(String(target), Math.round(value));
      if (!frames) { set(to); return; }
      set(from);
      for (let frame = 1; frame <= frames; frame++) {
        const t = frame / frames;
        const amount = t < .5 ? curve(startEase, t * 2) * .5 : .5 + curve(endEase, (t - .5) * 2) * .5;
        set(from + (to - from) * amount);
        if (frame < frames) await new Promise(resolve => setTimeout(resolve, Math.max(1, pause) * 1000 / 60));
      }
    },

    // Maniac Get Save Info: the date (YYMMDD) and time (HHMMSS, UTC like the engine's gmtime) a file was saved, its leader's level
    // and HP, in four variables; zeros for an empty or invalid file. The save's face pictures are not shown.
    getSaveInfo(state, spec) {
      const slot = this.slotFromSpec(state, spec);
      const item = slot >= 1 && slot <= SLOT_COUNT ? this.savedSlots().get(slot) : null;
      const values = [0, 0, 0, 0];
      if (item) {
        const when = new Date(item.meta?.savedAt);
        if (!Number.isNaN(when.getTime())) {
          values[0] = (when.getUTCFullYear() % 100) * 10000 + (when.getUTCMonth() + 1) * 100 + when.getUTCDate();
          values[1] = when.getUTCHours() * 10000 + when.getUTCMinutes() * 100 + when.getUTCSeconds();
        }
        const leader = item.meta?.preview?.leader ?? item.meta?.leader;
        values[2] = Number(leader?.level || 0); values[3] = Number(leader?.hp || 0);
      }
      values.forEach((value, index) => state.game.setVariable(spec.vars[index], value));
    },

    // EasyRPG Wait For Single Movement: the event waits until the character has no move route running, then stores 1 in the
    // result variable. The engine's failure limit (cancel a route that keeps bumping) has no counterpart here: a route is
    // simply waited out.
    waitForMovement(state, spec) {
      const raw = spec.targetVar !== undefined ? Number(state.game.variable(spec.targetVar)) : null;
      const key = raw === null ? (spec.target === 'self' && this.currentEvent ? `event:${this.currentEvent.id}` : spec.target)
        : raw === 0 || raw === 10001 ? 'player' : raw === 10005 && this.currentEvent ? `event:${this.currentEvent.id}` : `event:${raw}`;
      const running = () => [...this.activeRoutes].some(route => route.key === key);
      return new Promise(resolve => {
        const finish = () => { if (spec.resultVar !== undefined) state.game.setVariable(spec.resultVar, 1); resolve(); };
        if (!running()) { finish(); return; }
        const timer = setInterval(() => { if (!running()) { clearInterval(timer); finish(); } }, 33);
      });
    },

    // EasyRPG Trigger Event At: starts the Action page of the event standing on a cell, as if the decision key had been pressed
    // in front of it (nothing happens on an empty cell or an event whose active page is not an Action page).
    triggerEventAt(state, spec) {
      const x = Math.trunc(Number(spec.xVar !== undefined ? state.game.variable(spec.xVar) : spec.x) || 0);
      const y = Math.trunc(Number(spec.yVar !== undefined ? state.game.variable(spec.yVar) : spec.y) || 0);
      this.runEventAt(x, y, 'action');
    },

    // Maniac Save / Load into a numbered file: this player keeps SLOT_COUNT files, so a slot outside 1..SLOT_COUNT is refused
    // (a save stores 0 in its result variable, a load does nothing); a load of an empty file does nothing too.
    slotFromSpec(state, spec) { return Math.trunc(Number(spec.slotVar !== undefined ? state.game.variable(spec.slotVar) : spec.slot) || 0); },

    saveSlot(state, spec) {
      const slot = this.slotFromSpec(state, spec);
      let saved = false;
      if (slot >= 1 && slot <= SLOT_COUNT) { this.saveGame(slot); saved = this.savedSlots().has(slot); }
      else console.warn(`MWGP Maniac save: slot ${slot} is outside 1..${SLOT_COUNT}`);
      if (spec.resultVar !== undefined) state.game.setVariable(spec.resultVar, saved ? 1 : 0);
    },

    loadSlot(state, spec) {
      const slot = this.slotFromSpec(state, spec);
      if (slot >= 1 && slot <= SLOT_COUNT && this.savedSlots().has(slot)) this.loadGame(slot);
    },

    // Maniac Get Mouse Position: the pointer's last position over the canvas (0, 0 until it has moved over it).
    mousePosition(state, spec) {
      const point = this.pointerPosition || { x: 0, y: 0 };
      state.game.setVariable(spec.xVar, point.x);
      state.game.setVariable(spec.yVar, point.y);
    },

    // Maniac Control ATB Gauge. This player's battle is turn based, but each battler carries a gauge (0..300000) that orders the actions
    // of a turn (the fullest acts first, speed breaks ties): the command sets, adds to or subtracts from it, as a value or as a percentage
    // of the full gauge. No gauge is drawn and nothing fills it during a turn.
    controlAtbGauge(state, spec) {
      const actors = this.battleActors, enemies = this.battleEnemies;
      if (!actors || !enemies) { this.unsupportedCommand('controlAtbGauge', spec); return; }
      const read = operand => Math.trunc(Number(operand.variable !== undefined ? state.game.variable(operand.variable) : operand.value) || 0);
      const reference = read(spec.ref), full = 300000;
      const raw = read(spec.amount), amount = spec.percent ? Math.trunc(raw / 100 * full) : raw;
      const apply = battler => {
        if (!battler) { console.warn(`MWGP controlAtbGauge: no battler for target ${spec.target} reference ${reference}; skipping`); return; }
        const current = Number(battler.atbGauge) || 0;
        const next = spec.operation === 'set' ? amount : spec.operation === 'add' ? current + amount : current - amount;
        battler.atbGauge = Math.max(0, Math.min(full, next));
      };
      if (spec.target === 0) apply(actors.find(candidate => Number(candidate.source?.id) === reference));
      else if (spec.target === 1) apply(actors[reference]);
      else if (spec.target === 2) actors.forEach(apply);
      else if (spec.target === 3) apply(enemies[reference]);
      else enemies.forEach(apply);
    },

    // Maniac Control Battle: registers (or clears, with common event 0) the common event a battle hook runs. Only the "state added"
    // hook is fired by this player's battle; the others are stored but never run (no ATB gauge, no damage pop or targeting stage).
    controlBattleHook(state, spec) {
      const common = spec.commonEvent !== undefined ? spec.commonEvent : Math.trunc(Number(state.game.variable(spec.commonEventVar)) || 0);
      ((this.rpgExtra.system ||= {}).maniacHooks ||= {})[spec.hook] = { commonEvent: common, variable: spec.variable };
    },

    controlMessageHook(spec) {
      const system = this.rpgExtra.system ||= {};
      if (spec.reset) { delete system.maniacMessageHook; return; }
      const hook = system.maniacMessageHook ||= { flags: 0 };
      if (spec.flag && spec.commonEvent === undefined) { hook.flags |= Number(spec.flag); return; }
      Object.assign(hook, { commonEvent: Number(spec.commonEvent) || 0, systemVariable: Number(spec.systemVariable) || 0,
        systemString: Number(spec.systemString) || 0, userVariable: Number(spec.userVariable) || 0, userString: Number(spec.userString) || 0 });
      if (spec.flag) hook.flags |= Number(spec.flag);
    },

    async runManiacMessageHook(flag) {
      const hook = this.rpgExtra.system?.maniacMessageHook;
      if (this.maniacMessageHookDepth || !(Number(hook?.flags) & flag) || !(Number(hook?.commonEvent) > 0)) return;
      this.maniacMessageHookDepth = 1;
      try { await this.runCommonEvent(hook.commonEvent); }
      finally { this.maniacMessageHookDepth = 0; }
    },

    async runManiacHook(type, values) {
      const hook = this.rpgExtra.system?.maniacHooks?.[type];
      if (!hook || !(hook.commonEvent > 0)) return;
      values.forEach((value, index) => this.gameState.setVariable(String(hook.variable + index), value));
      await this.runCommonEvent(hook.commonEvent);
    },

    // Maniac Change Battle Command Ex is a battle-only override. Older manifests
    // carry only `escape`, which remains supported as a legacy setting.
    battleOptions(spec) {
      if (spec.commands) {
        if (!this.battleControls) return;
        this.activeBattleOptions = { rowCommand: spec.rowCommand === true, commands: { ...spec.commands } };
        this.battleControls.setEscape?.(spec.commands.escape !== false);
      } else {
        (this.rpgExtra.system ||= {}).battleEscape = spec.escape !== false;
        this.battleControls?.setEscape?.(spec.escape !== false);
      }
    },

    // Maniac Control ATB Gauge (3010). The event command is intentionally battle-only;
    // target selectors mirror EasyRPG: actor id, party member index, party, enemy index, troop.
    atbGauge(state, spec) {
      if (!this.battleActors || !this.battleEnemies) { this.unsupportedCommand('atbGauge', spec); return; }
      const operand = item => item.variableNumber !== undefined
        ? Number(state.game.variable(String(state.game.variable(String(item.variableNumber)) || 0)) || 0)
        : item.variable !== undefined ? Number(state.game.variable(String(item.variable)) || 0) : Number(item.value || 0);
      const selector = Math.trunc(operand(spec.target));
      const targets = spec.targetType === 0 ? [this.battleActors.find(actor => Number(actor.source?.id) === selector)].filter(Boolean)
        : spec.targetType === 1 ? [this.battleActors[selector]].filter(Boolean)
          : spec.targetType === 2 ? this.battleActors
            : spec.targetType === 3 ? [this.battleEnemies[selector]].filter(Boolean) : this.battleEnemies;
      const raw = operand(spec.value);
      const amount = Math.round(spec.valueType === 1 ? raw * 3000 : raw);
      if (!targets.length) { console.warn(`MWGP Maniac ATB gauge: no target for type ${spec.targetType}, selector ${selector}`); return; }
      for (const battler of targets) {
        const next = spec.operation === 0 ? amount : spec.operation === 1 ? battler.atbGauge + amount : battler.atbGauge - amount;
        battler.atbGauge = Math.max(0, Math.min(300000, next));
      }
      this.refreshBattleStage();
    },

    // Maniac Get Battle Info, during a battle: stat modifiers, states or flags of one battler, or a head count of a side, written to
    // variables (a battler that is not there leaves them untouched, like EasyRPG's warning path). Battle positions are not modelled
    // (x and y read 0) and element resistance shifts are not read; a modifier is the buff level, -2..2.
    getBattleInfo(state, spec) {
      const actors = this.battleActors, enemies = this.battleEnemies;
      if (!actors || !enemies) { this.unsupportedCommand('getBattleInfo', spec); return; }
      const reference = Math.trunc(Number(spec.ref.variable !== undefined ? state.game.variable(spec.ref.variable) : spec.ref.value) || 0);
      const first = Number(spec.variable), set = (offset, value) => state.game.setVariable(String(first + offset), Number(value));
      const canAct = battler => battler.alive && battler.canMove !== false;
      if (spec.target === 2 || spec.target === 4) {
        const side = spec.target === 2 ? actors : enemies;
        set(0, side.filter(battler => spec.info === 0 ? true : spec.info === 1 ? !battler.dead : canAct(battler)).length);
        return;
      }
      const battler = spec.target === 0 ? actors.find(candidate => Number(candidate.source?.id) === reference)
        : spec.target === 1 ? actors[reference] : enemies[reference];
      if (!battler) { console.warn(`MWGP getBattleInfo: no battler for target ${spec.target} reference ${reference}; skipping`); return; }
      if (spec.info === 0) [2, 3, 4, 6].forEach((param, index) => set(index, battler.buffs?.[param] || 0));
      else if (spec.info === 1) {
        const total = Math.max(0, (this.project?.database?.states?.length ?? 1) - 1);
        set(0, total);
        for (let id = 1; id <= total; id++) set(id, battler.states?.some(entry => Number(entry.id) === id) ? 1 : 0);
      } else [0, 0, canAct(battler) ? 1 : 0, battler.guarding ? 1 : 0, 0, battler.appeared === false ? 0 : 1].forEach((value, index) => set(index, value));
    },

    // Maniac string variables t[n] (Control Strings): kept in rpgExtra.strings so a save carries them; \T[n] in a message
    // prints one. Supported here: assign or append text, numbers, switch states and three-piece concatenations, string to
    // number, string length. Ranges, searching, splitting, files and the other functions are not read.
    controlString(state, spec) {
      const strings = this.rpgExtra.strings ||= {};
      const intOf = operand => operand.value !== undefined ? Number(operand.value)
        : operand.variable !== undefined ? Number(state.game.variable(operand.variable))
          : Number(state.game.variable(String(Number(state.game.variable(operand.variableVariable)))));
      const target = spec.target.id !== undefined ? Number(spec.target.id) : Math.trunc(Number(state.game.variable(spec.target.idVar)));
      if (!(target > 0)) return;
      if (spec.op === 'toNum' || spec.op === 'length') {
        const text = String(strings[target] ?? '');
        const value = spec.op === 'length' ? [...text].length : (Number.parseInt(text, spec.hex ? 16 : 10) || 0);
        state.game.setVariable(spec.variable, value);
        return;
      }
      const textOf = part => part.text !== undefined ? part.text
        : part.ref !== undefined ? String(strings[Number(part.ref)] ?? '')
          : part.refVar !== undefined ? String(strings[Math.trunc(Number(state.game.variable(part.refVar)))] ?? '')
            : part.number !== undefined ? String(Math.trunc(intOf(part.number)))
              : state.game.switch(String(Math.trunc(intOf(part.switchState)))) ? 'ON' : 'OFF';
      let result = spec.parts.map(textOf).join('');
      if (spec.pad) {   // PrependMin: a negative size pads on the right, a positive one on the left
        const size = Math.trunc(intOf(spec.pad.size)), width = Math.abs(size), have = [...result].length;
        if (have < width) result = size < 0 ? result + spec.pad.char.repeat(width - have) : spec.pad.char.repeat(width - have) + result;
      }
      strings[target] = spec.op === 'cat' ? String(strings[target] ?? '') + result : result;
    },

    // 2000/2003 Control Switches whose target id is held in a variable.
    setSwitchIndirect(state, spec) {
      const id = String(state.game.variable(String(spec.variable)) ?? 0);
      if (!(Number(id) > 0)) { console.warn(`MWGP setSwitchIndirect: variable ${spec.variable} holds ${id}, not a switch id; skipping`); return; }
      state.game.setSwitch(id, spec.mode === 'toggle' ? !state.game.switch(id) : spec.mode === 'on');
    },
};
