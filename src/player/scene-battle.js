// The scene side of a battle: troop pages, enemy changes, the stage and status panel, actor poses and effects.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { SV_MOTIONS, gaugePalette, svActionMotion, svCell, svIdleMotion, svPattern } from './battle-look.js';
import { ActorBattler, actorParamBase, partyAbilities, runBattle } from './battle.js';
import { canEncounter, encounterProgress } from './map-rules.js';
import { findPlayerActor, makeBattleEnemy, runBattleFallback } from './party-helpers.js';
import { createBattleEngine } from './battle-engine.js';

export const battleMethods = {
    troopPageActive(conditions, phase = 'start', activity = {}) {
      if (!conditions || typeof conditions !== 'object') return true;
      if (conditions.engine === 'lcf') {
        if (conditions.noCondition) return false;
        if (conditions.unsupportedCondition) {
          const key = `${activity.troopId}:${activity.pageId}:lcf-condition`;
          this.warnedLcfTroopConditions ||= new Set();
          if (!this.warnedLcfTroopConditions.has(key)) { this.warnedLcfTroopConditions.add(key); console.warn('MWGP troop event condition is not supported', { troopId: activity.troopId, pageId: activity.pageId }); }
          return false;
        }
        const beforeAction = conditions.turnValid || conditions.turnActor || conditions.turnEnemy || conditions.commandActor;
        const afterAction = conditions.switchA !== undefined || conditions.switchB !== undefined || conditions.variable !== undefined || conditions.enemyHp || conditions.actorHp;
        if (phase === 'beforeAction' && !beforeAction) return false;
        if (phase === 'afterAction' && !afterAction) return false;
        if (conditions.switchA !== undefined && !this.gameState.switch(String(conditions.switchA))) return false;
        if (conditions.switchB !== undefined && !this.gameState.switch(String(conditions.switchB))) return false;
        if (conditions.variable !== undefined && Number(this.gameState.variable(String(conditions.variable)) || 0) < Number(conditions.variableAtLeast || 0)) return false;
        if (conditions.turnValid) {
          const turn = Number(activity.turn ?? this.battleTurn ?? 0), first = Number(conditions.turnA || 0), interval = Number(conditions.turnB || 0);
          if (turn < first || (interval > 0 && turn % interval !== first % interval)) return false;
        }
        if (conditions.commandActor && (Number(activity.actorId) !== Number(conditions.commandActor.actorId) || Number(activity.commandId) !== Number(conditions.commandActor.commandId))) return false;
        const matchesTurns = (count, first, interval) => count >= Number(first || 0) && (!(Number(interval) > 0) || count % Number(interval) === Number(first || 0) % Number(interval));
        if (conditions.turnActor && (Number(activity.actorId) !== Number(conditions.turnActor.actorId) || !matchesTurns(Number(activity.battlerTurn ?? activity.turn), conditions.turnActor.first, conditions.turnActor.interval))) return false;
        if (conditions.turnEnemy && (activity.sourceKind !== 'enemy' || Number(activity.enemyIndex) !== Number(conditions.turnEnemy.index) || !matchesTurns(Number(activity.battlerTurn ?? activity.turn), conditions.turnEnemy.first, conditions.turnEnemy.interval))) return false;
        if (conditions.enemyHp) {
          const enemy = this.battleEnemies?.[Number(conditions.enemyHp.index)];
          const percent = enemy && enemy.maxHp > 0 ? enemy.hp / enemy.maxHp * 100 : -1;
          if (!enemy || enemy.appeared === false || percent < Number(conditions.enemyHp.min) || percent > Number(conditions.enemyHp.max)) return false;
        }
        if (conditions.actorHp) {
          const actor = this.battleActors?.find(entry => Number(entry.actorId) === Number(conditions.actorHp.actorId));
          const percent = actor && actor.maxHp > 0 ? actor.hp / actor.maxHp * 100 : -1;
          if (!actor || percent < Number(conditions.actorHp.min) || percent > Number(conditions.actorHp.max)) return false;
        }
        return true;
      }
      if (conditions.switchValid && !this.gameState.switch(String(conditions.switchId))) return false;
      if (conditions.actorValid && !(this.rpgExtra.party || []).includes(Number(conditions.actorId))) return false;
      if (conditions.enemyValid) {
        const enemy = this.battleEnemies?.[Number(conditions.enemyIndex)];
        if (!enemy || enemy.appeared === false || enemy.hp <= 0) return false;
      }
      if (conditions.actorHp && conditions.actorValid) {
        const actor = this.battleHero;
        if (!actor || actor.maxHp <= 0 || actor.hp / actor.maxHp * 100 > Number(conditions.actorHp)) return false;
      }
      if (conditions.enemyHp && conditions.enemyValid) {
        const enemy = this.battleEnemies?.[Number(conditions.enemyIndex)];
        if (!enemy || enemy.appeared === false || enemy.hp / Math.max(1, enemy.maxHp) * 100 > Number(conditions.enemyHp)) return false;
      }
      if (conditions.turnValid) {
        if (phase !== 'turn') return false;
        const turn = Number(this.battleTurn || 0);
        const first = Number(conditions.turnA || 0);
        const interval = Number(conditions.turnB || 0);
        if (turn < first || (interval > 0 && turn % interval !== first % interval)) return false;
      }
      if (conditions.turnEnding && phase !== 'turn') return false;
      return true;
    },

    // Troop-event commands on the running battle's enemies (index -1 = all of them); outside a battle they warn.
    battleEnemyTargets(spec, command) {
      if (!this.battleEnemies) { this.unsupportedCommand(command, spec); return []; }
      const index = Number(spec?.index);
      return index < 0 ? this.battleEnemies : [this.battleEnemies[index]].filter(Boolean);
    },

    changeEnemyStat(kind, spec, state) {
      const amount = this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1);
      for (const enemy of this.battleEnemyTargets(spec, kind)) {
        if (kind === 'changeEnemyHp') { const floor = spec.allowDeath === true ? 0 : 1; enemy.gainHp(amount < 0 ? Math.max(floor - enemy.hp, amount) : amount); }
        else if (kind === 'changeEnemyMp') enemy.gainMp(amount);
        else enemy.tp = Math.max(0, Math.min(100, Number(enemy.tp || 0) + amount));
      }
    },

    changeEnemyState(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'changeEnemyState')) { if (spec.add) enemy.addState(spec.state, 1); else enemy.removeState(spec.state); }
    },

    // 2003 Force Flee on enemies: they leave the fight (the runner counts an escaped enemy as gone).
    enemyFlee(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'enemyFlee')) enemy.escaped = true;
    },

    enemyAppear(spec) {
      const index = Number(spec?.index);
      const enemy = this.battleEnemies?.[index];
      if (!this.battleEnemies) { this.unsupportedCommand('enemyAppear', spec); return; }
      if (!enemy) return;
      enemy.appeared = true;
    },

    refreshBattleStage() {
      for (const { sprite, enemy } of this.battleSprites || []) {
        sprite.visible = enemy.appeared !== false;
        sprite.alpha = enemy.hp > 0 ? 1 : 0.15;
      }
      for (const { sprite, actor, sheet } of this.battleActorSprites || []) sprite.alpha = actor.hp > 0 || sheet ? 1 : 0.35;   // a posed actor lies down instead of fading
      this.refreshBattleStatus();
    },

    destroyBattleStage() {
      this.battleStage?.destroy({ children: true });
      this.battleFx = null;
      this.battleStatus = null;
      this.battleStage = null; this.battleSprites = null; this.battleActorSprites = null;
    },

    // RM2003 Control Variables > Enemy (kind 8), from the active troop runner.
    enemyStat(index, sub) {
      const enemy = this.battleEnemies?.[Number(index)];
      if (!enemy) { console.warn(`MWGP enemy operand names unknown troop member ${index}; reading 0`); return 0; }
      switch (Number(sub)) {
        case 0: return Number(enemy.hp || 0);
        case 1: return Number(enemy.mp || 0);
        case 2: return Number(enemy.mhp || 0);
        case 3: return Number(enemy.mmp || 0);
        case 4: return Number(enemy.atk || 0);
        case 5: return Number(enemy.def || 0);
        case 6: return Number(enemy.mat || 0);
        case 7: return Number(enemy.agi || 0);
        case 8: return Number(enemy.member?.enemyId ?? enemy.source?.id ?? 0);
        case 9: return Number(enemy.atbGauge || 0);
        default: return 0;
      }
    },

    partyActorStat(index, sub) {
      const actorId = this.rpgExtra.party?.[Number(index)];
      if (actorId === undefined) { console.warn(`MWGP party-member operand names unknown member ${index}; reading 0`); return 0; }
      return this.actorStat(actorId, sub);
    },

    // 339 Force Action (only inside a troop event; elsewhere the engine has no battler to act).
    async forceAction(spec) {
      if (!this.battleControls?.forceAction) { this.unsupportedCommand('forceAction', spec); return; }
      await this.battleControls.forceAction(spec);
      this.refreshBattleStage();
    },

    refreshBattleStatus() {
      const palette = gaugePalette();
      for (const row of this.battleStatus?.rows || []) {
        const { actor } = row;
        const set = (part, value, max) => {
          if (!part) return;
          part.bar.setValue(max > 0 ? Math.max(0, Math.min(1, value / max)) : 0, 1);
          part.value.setText(max > 0 ? `${Math.max(0, Math.round(value))}/${Math.round(max)}` : `${Math.round(value)}`);
        };
        set(row.hp, actor.hp, actor.mhp); set(row.mp, actor.mp, actor.mmp);
        if (row.tp) { row.tp.bar.setValue(Math.max(0, Math.min(1, actor.tp / 100)), 1); row.tp.value.setText(String(Math.round(actor.tp))); }
        // Window_Base.hpColor: knockout when dead, crisis under a quarter, else normal.
        row.name.setColor(actor.dead ? palette.knockout : actor.isDying ? palette.crisis : palette.text);
      }
    },

    // ---- actor poses (Sprite_Actor motions) -----------------------------------------------------------------------
    svEntry(actor) { return this.battleActorSprites?.find(entry => entry.actor === actor && entry.sheet) || null; },

    svMotion(actor, name) {
      const entry = this.svEntry(actor);
      if (entry) entry.motion = { name, elapsed: 0, oneShot: !SV_MOTIONS[name]?.loop };
    },

    // ---- battle effects: damage popups, hit shakes, attack steps, skill animations ---------------------------------
    // Popups use mwg' FloatingTextStack (stacked, rising, fading numbers). Motions are small offsets applied to
    // a sprite's stored home position and always return to it. None of this changes the battle's outcome: the runner
    // reports what happened through hooks.onUse / hooks.onEffect and this only draws it.
    battleSpriteFor(battler) {
      return (battler.isActor ? this.battleActorSprites : this.battleSprites)?.find(entry => (entry.actor || entry.enemy) === battler)?.sprite || null;
    },

    battleMotion(sprite, motion) {
      if (!sprite) return;
      sprite.fxBase ||= { x: sprite.x, y: sprite.y };
      this.battleFx.motions = this.battleFx.motions.filter(entry => entry.sprite !== sprite);   // a new motion replaces a running one
      this.battleFx.motions.push({ sprite, t: 0, ...motion });
    },

    battleEffect(effect) {
      if (!this.battleFx) return;
      const { target, kind } = effect;
      const point = this.battlePointFor(target);
      const push = (text, color, size = 22) => this.battleFx.stack.push({ text, color, size, x: point.x, y: point.y, key: target.isActor ? `a${target.index}` : `e${target.index}` });
      if (target.isActor) { if (kind === 'miss') this.svMotion(target, 'evade'); else if (effect.hp < 0) this.svMotion(target, 'damage'); }
      if (kind === 'miss') { push('Miss', 0xb0b0b0, 18); return; }
      if (effect.hp) {
        const amount = Math.abs(effect.hp);
        if (effect.hp < 0) { push(String(amount), target.isActor ? 0xff7070 : 0xffffff, effect.critical ? 30 : 22); this.battleMotion(point.sprite, { kind: 'shake', amp: 6 * (point.sprite?.scale?.x || 1), dur: 0.3 }); }
        else push(String(amount), 0x90ee90);
      }
      if (effect.mp) push(String(Math.abs(effect.mp)), effect.mp < 0 ? 0xc090ff : 0x80c8ff, 18);
      if (effect.animationId > 0) this.playBattleAnimation(effect.animationId, point).catch(error => console.warn('MWGP battle animation failed', error));
    },

    updateBattleFx(dt) {
      const fx = this.battleFx;
      if (!fx) return;
      fx.stack.update(dt);
      fx.motions = fx.motions.filter(motion => {
        motion.t += dt;
        const base = motion.sprite.fxBase || { x: motion.sprite.x, y: motion.sprite.y };
        const done = motion.t >= motion.dur;
        const k = Math.min(1, motion.t / motion.dur);
        if (done) { motion.sprite.x = base.x; motion.sprite.y = base.y; return false; }
        if (motion.kind === 'shake') motion.sprite.x = base.x + Math.sin(motion.t * 70) * motion.amp * (1 - k);
        else motion.sprite.x = base.x + motion.dx * Math.sin(Math.PI * k);
        return true;
      });
    },

    // 340 Abort Battle and 334 Enemy Recover All (troop events only).
    abortBattle() {
      if (!this.battleControls?.abort) { this.unsupportedCommand('abortBattle', {}); return; }
      this.battleControls.abort();
    },

    // 337 Show Battle Animation: drawn on each targeted enemy's sprite; the troop event does not wait for it.
    enemyAnimation(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'enemyAnimation')) {
        const point = this.battlePointFor(enemy);
        if (point && spec.animation > 0) this.playBattleAnimation(spec.animation, point).catch(error => console.warn('MWGP battle animation failed', error));
      }
    },

    enemyRecoverAll(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'enemyRecoverAll')) {
        for (const state of [...(enemy.states || [])]) enemy.removeState?.(state.id);
        enemy.hp = enemy.mhp; enemy.mp = enemy.mmp;
      }
    },

    // Game_Player.updateEncounterCount: a completed step counts down while encounters are on.
    countEncounterStep(x, y) {
      const { project } = this;
      const disabled = this.rpgExtra.system?.encounterAccess === false;
      const engine = this.gameMapRules();
      const state = { x, y, vehicle: this.activeVehicle || 'walk', disabled };
      // A plugin that overrides the rule runs the game's own method; otherwise, or when that fails, the stock rule.
      // The party's encounter abilities (no encounters, half encounters), read from the battle members' traits.
      const abilities = partyAbilities(project.database || {}, this.rpgExtra.actors || {}, (this.rpgExtra.party || []).slice(0, this.maxBattleMembers()));
      const enabled = engine?.canEncounter(state) ?? canEncounter({ disabled, noEncounters: abilities.has(1), inAirship: this.activeVehicle === 'airship' });
      if (!enabled) return;
      const progress = engine?.encounterProgressValue(state) ?? encounterProgress({ bush: this.tileFlagAt(x, y, 0x40, [0, 1, 2, 3]), halfRate: abilities.has(0), inShip: this.activeVehicle === 'ship' });
      this.encounterCount -= progress;
    },

    async gameOver() {
      const { project } = this;
      const present = request => this.presentDialogue(request);
      for (;;) {
        const continues = this.savedSlots().size > 0;
        const choice = await present({ text: 'Game Over', choices: [...(continues ? [{ text: project.database?.system?.terms?.commands?.[19] || 'Continue', value: 'continue' }] : []), { text: 'Restart', value: 'restart' }, { text: project.database?.system?.terms?.commands?.[21] || 'To Title', value: 'title' }] });
        if (choice === 'continue') { const slot = await this.pickSlot(present, { forSave: false }); if (slot) { this.loadGame(slot); return; } continue; }
        if (choice === 'title') { try { this.saves.delete('runtime-transition'); } catch { /* headless */ } const url = new URL(globalThis.location.href); url.search = ''; url.searchParams.set('id', new URLSearchParams(globalThis.location.search).get('id') || ''); globalThis.location.href = url.toString(); return; }
        try { this.saves.delete('runtime-transition'); } catch { /* headless */ }
        const url = new URL(globalThis.location.href);
        url.searchParams.set('map', String(Number(project.initialMapId)));
        url.searchParams.set('x', String(Number(project.player?.x || 0)));
        url.searchParams.set('y', String(Number(project.player?.y || 0)));
        url.searchParams.set('newGame', '1');
        globalThis.location.href = url.toString();
        return;
      }
    },

    async runBattleTroopEvents(troopId, phase = 'start', activity = {}) {
      const { project } = this;
      const pages = this.projectTroopEvents?.[String(troopId)] || project.database?.troopEvents?.[String(troopId)] || [];
      for (const [pageIndex, page] of pages.entries()) {
        const span = Number(page.span || 0);
        const lcf = page.engine === 'lcf';
        if (!lcf && span === 0 && phase !== 'start') continue;
        if (!lcf && span === 1 && phase !== 'turn') continue;
        if (!lcf && span === 2 && phase !== 'turn') continue;
        const key = String(troopId) + ':' + String(pageIndex);
        if ((lcf || span === 0 || span === 2) && this.battleTriggeredPages?.has(key)) continue;
        if (!this.troopPageActive({ ...page.conditions, ...(lcf ? { engine: 'lcf' } : {}) }, phase, { ...activity, troopId, pageId: pageIndex })) continue;
        try { await this.runNestedPage(page, lcf ? null : this.currentEvent);
          if (lcf || span === 0 || span === 2) this.battleTriggeredPages.add(key);
        } catch (error) { console.warn('MWGP troop event failed; continuing battle', error); }
      }
    },

    enemyTransform(spec) {
      const { project } = this;
      const target = project.database?.enemies?.[Number(spec.enemyId)];
      for (const enemy of this.battleEnemyTargets(spec, 'enemyTransform')) { if (target) { enemy.source = target; enemy.hp = enemy.mhp; enemy.mp = enemy.mmp; } }
    },

    // Full troop battle (src/player/battle.js) when the project has the MV/MZ database; the dialogue
    // duel below stays for manifests without one (XP conversions carry no database yet).
    // The troop battle needs a complete database; a partial one keeps the dialogue duel.
    hasTroopDatabase() {
      const { project } = this;
      const database = project.database || {};
      return Boolean(database.troops && database.enemies && database.actors && database.classes && database.skills);
    },

    async startBattle(spec) {
      const { project } = this;
      this.hideMapName();
      this.rearmEncounter();
      const outcome = this.hasTroopDatabase() ? await this.startTroopBattle(spec, project.database || {}) : await this.startDuelBattle(spec, project.database || {});
      if (outcome?.outcome !== 'lose') this.autosave();   // Scene_Battle.terminate: back to the map after a win or an escape
      return outcome;
    },

    async startTroopBattle(spec, database) {
      const { project } = this;
      const troopId = spec.troopVariable ? Number(this.gameState.variable(String(spec.troopVariable)) || 0) : Number(spec.troopId || 0);
      if (!database.troops?.[troopId]) { this.unsupportedCommand('battle', spec); return 'lose'; }
      if (!this.rpgExtra.party?.length) { const fallbackActor = findPlayerActor(project); if (fallbackActor) this.rpgExtra.party = [fallbackActor]; }
      const party = [...(this.rpgExtra.party || [])].slice(0, this.maxBattleMembers());   // Game_Party.battleMembers
      const records = Object.fromEntries(party.map(id => [id, this.actorRecord(id)]));
      this.battleTurn = 0;
      this.battleTriggeredPages = new Set();
      this.activeBattleOptions = null;
      // BattleManager.playBattleBgm: the battle BGM (System.json, or Change Battle BGM) replaces the map music, which
      // resumes afterwards. Victory and defeat jingles follow Change Victory/Defeat ME.
      const audioSystem = project.audio?.system || {};
      const battleBgm = this.rpgExtra.system?.battleBgm !== undefined ? this.rpgExtra.system.battleBgm : audioSystem.battleBgm;
      if (this.audio) { this.saveBgm(true); if (battleBgm) this.playBgm(battleBgm); }
      const stores = { 1: 'items', 2: 'weapons', 3: 'armors' };
      // Engine Game_System#battleStart counts the battle; win/escape follow with
      // the outcome (Game_System#battleWin / #onEscape), read back by the
      // "Other" game-data operands.
      this.rpgExtra.battleCount = (this.rpgExtra.battleCount || 0) + 1;
      // A project that ships its plugin library lets the game's own engine decide what its skills cost and do (battle-engine.js).
      const engine = project.pluginLibrary?.order?.length && this.rgss ? createBattleEngine(this.rgss, this.gameState) : null;
      let result;
      try {
        result = await runBattle({
          database, troopId, party, records, items: this.rpgExtra.items, canEscape: spec.canEscape === true && this.rpgExtra.system?.battleEscape !== false, canLose: spec.canLose === true, encounter: spec.encounter === true, commandRemember: this.playerOptions().commandRemember === true, atbMode: this.project.source?.engine === 'rpg-maker-2003' && this.rpgExtra.system?.atbMode === true,
          present: request => { this.refreshBattleStage(); return this.presentDialogue(request); },
          variable: key => (String(key).startsWith('switch:') ? this.gameState.switch(String(key).slice(7)) : this.gameState.variable(String(key))),
          hooks: {
            listOrder: (className, entries) => this.rgss?.listHook?.(className, entries),
            getActorBattleCommands: actor => actor.record.battleCommands ?? actor.source.battleCommands,
            onSetup: ({ actors, enemies }) => { engine?.begin({ troopId }); this.battleEnemies = enemies; this.battleActors = actors; this.battleHero = actors[0]; return this.buildBattleStage(enemies, actors).catch(error => console.warn('MWGP battle stage unavailable', error)); },
            onControls: controls => { this.battleControls = controls; },
            getBattleOptions: () => this.activeBattleOptions,
            onBeforeAction: ({ action, turn }) => {
              for (const [index, page] of (this.projectTroopEvents?.[String(troopId)] || project.database?.troopEvents?.[String(troopId)] || []).entries()) {
                if (page.engine === 'lcf') this.battleTriggeredPages.delete(`${troopId}:${index}`);
              }
              return this.runBattleTroopEvents(troopId, 'beforeAction', { actorId: action?.subject?.actorId, enemyIndex: action?.subject?.isActor ? undefined : action?.subject?.index, sourceKind: action?.subject?.isActor ? 'actor' : 'enemy', commandId: action?.commandId, turn, battlerTurn: action?.subject?.battleTurn });
            },
            skillCost: engine ? use => engine.skillCost(use) : undefined,
            applyAction: engine ? use => engine.applyAction(use) : undefined,
            counterRates: engine ? use => engine.counterRates(use) : undefined,
            onUse: use => this.battleUse(use),
            commonEvent: eventId => this.runCommonEvent(eventId),
            maniacHook: (type, values) => this.runManiacHook(type, values),
            onVictory: () => { for (const entry of this.battleActorSprites || []) if (entry.actor.alive) { entry.hold = 'victory'; this.svMotion(entry.actor, 'victory'); entry.motion.oneShot = false; } },
            onEffect: effect => { this.battleEffect(effect); this.refreshBattleStage(); },
            onStart: () => this.runBattleTroopEvents(troopId, 'start'),
            onTurn: () => { this.battleTurn++; return this.runBattleTroopEvents(troopId, 'turn'); },
            onAction: ({ action, turn }) => this.runBattleTroopEvents(troopId, 'afterAction', { actorId: action?.subject?.actorId, enemyIndex: action?.subject?.isActor ? undefined : action?.subject?.index, sourceKind: action?.subject?.isActor ? 'actor' : 'enemy', turn, battlerTurn: action?.subject?.battleTurn }),
            gainGold: amount => { this.rpgExtra.gold = Math.max(0, (this.rpgExtra.gold || 0) + amount); },
            gainItem: (kind, id, count) => { const store = this.rpgExtra[stores[kind]] ||= {}; store[String(id)] = (store[String(id)] || 0) + count; }
          }
        });
      } finally { engine?.end(); this.battleEnemies = null; this.battleActors = null; this.battleHero = null; this.battleControls = null; this.activeBattleOptions = null; this.destroyBattleStage(); }
      if (result.outcome === 'win') this.rpgExtra.winCount = (this.rpgExtra.winCount || 0) + 1;
      else if (result.outcome === 'escape') this.rpgExtra.escapeCount = (this.rpgExtra.escapeCount || 0) + 1;
      else if (result.outcome === 'lose') this.rpgExtra.defeatCount = (this.rpgExtra.defeatCount || 0) + 1;
      if (this.audio) {
        const me = result.outcome === 'win' ? (this.rpgExtra.system?.victoryMe !== undefined ? this.rpgExtra.system.victoryMe : audioSystem.victoryMe)
          : result.outcome === 'lose' ? (this.rpgExtra.system?.defeatMe !== undefined ? this.rpgExtra.system.defeatMe : audioSystem.defeatMe) : null;
        if (me) this.playMe(me);
        this.resumeBgm(true);
      }
      // MV: losing without "can lose" ends the game; with it, the event's defeat branch runs.
      if (result.outcome === 'lose' && spec.canLose !== true) await this.gameOver();
      return result.outcome;
    },

    async startDuelBattle(spec, database) {
      const { project } = this;
      const troopId = spec.troopVariable
        ? Number(this.gameState.variable(String(spec.troopVariable)) || 0)
        : Number(spec.troopId || 0);
      const troop = database.troops?.[troopId];
      const enemies = (troop?.members || [])
        .map((member, index) => {
          const enemy = database.enemies?.[Number(member.enemyId)];
          return enemy ? { ...makeBattleEnemy(enemy), appeared: member.hidden !== true, index } : null;
        })
        .filter(Boolean);
      if (!enemies.some(enemy => enemy.appeared)) {
        await this.presentDialogue({ text: `Combat ${troopId} impossible : le groupe d'ennemis est introuvable.` });
        this.unsupportedCommand('battle', spec);
        return 'lose';
      }
      const actorId = Number(this.rpgExtra.party?.[0]) || findPlayerActor(project);
      const actor = database.actors?.[actorId];
      const klass = database.classes?.[Number(actor?.classId)];
      const level = Math.max(1, Number(actor?.initialLevel || 1));
      // The same rule as the battle runner (actorParamBase): XP tables, MV class curves, editor scalars/bparams.
      const params = [0, 1, 2, 3].map(id => actorParamBase(actor, klass, id, level));
      const hero = {
        name: actor?.name || 'Hero',
        hp: Number(params[0] || 100),
        maxHp: Number(params[0] || 100),
        atk: Number(params[2] || 20),
        def: Number(params[3] || 10)
      };
      this.battleEnemies = enemies;
      this.battleHero = hero;
      this.battleTurn = 0;
      this.battleTriggeredPages = new Set();
      await this.runBattleTroopEvents(troopId, 'start');
      try { return await runBattleFallback({ hero, enemies, canEscape: spec.canEscape === true, onTurn: () => { this.battleTurn++; return this.runBattleTroopEvents(troopId, 'turn'); } }, request => this.presentDialogue(request)); }
      finally { this.battleEnemies = null; this.battleHero = null; }
    },

    // 2000/2003 Simulated Attack: the engine uses the actor's current DEF/SPI,
    // including equipment and states, then applies its single integer variance roll.
    simulatedAttack(state, spec) {
      const { project } = this;
      for (const id of this.actorTargets(state, { scope: spec.scope, actor: spec.actor })) {
        const record = this.actorRecord(id);
        const battle = { database: project.database || {}, rng: Math.random, variable: key => state.game.variable(String(key)), terms: project.database?.system?.terms || {}, items: this.rpgExtra.items || {} };
        const battler = new ActorBattler(battle, Number(id), record, 0);
        let damage = Math.max(0, Number(spec.atk || 0)
          - Math.trunc(battler.param(3) * Number(spec.def || 0) / 400)
          - Math.trunc(battler.param(5) * Number(spec.spi || 0) / 800));
        const variance = Number(spec.variance || 0);
        if (variance > 0 && damage > 0) {
          const adjustment = Math.max(1, Math.trunc(variance * damage / 10));
          damage += Math.floor(Math.random() * (adjustment + 1)) - Math.floor(adjustment / 2);
        }
        damage = Math.max(0, damage);
        record.hp = Math.max(0, record.hp - damage);
        record.dead = record.hp <= 0;
        if (spec.variable !== undefined) state.game.setVariable?.(String(spec.variable), damage);
      }
    },

    updateBattlePoses(dt) {
      const { project } = this;
      const database = project.database;
      for (const entry of this.battleActorSprites || []) {
        if (!entry.sheet) continue;
        entry.motion ||= { name: 'wait', elapsed: 0, oneShot: false };
        const current = entry.motion;
        if (!current.oneShot && !entry.hold) {
          // An idle pose follows the battler: dead, asleep, guarding, dying...
          const idle = svIdleMotion(entry.actor, database);
          if (current.name !== idle) { current.name = idle; current.elapsed = 0; }
        }
        current.elapsed += dt;
        const { pattern, done } = svPattern(current.name, current.elapsed);
        if (done) { entry.motion = { name: entry.hold || svIdleMotion(entry.actor, database), elapsed: 0, oneShot: false }; continue; }
        const texture = entry.sheet.get(svCell(current.name, pattern));
        if (texture && entry.sprite.texture !== texture) entry.sprite.texture = texture;
      }
    },

    battleUse({ subject, item, isItem }) {
      const { project } = this;
      if (subject.isActor) this.svMotion(subject, svActionMotion(subject, item, isItem, project.database));
      // The attacker steps toward the enemy (actors move left, enemies right) and back.
      const sprite = this.battleSpriteFor(subject);
      if (sprite) this.battleMotion(sprite, { kind: 'step', dx: (subject.isActor ? -1 : 1) * 24 * (sprite.scale?.x || 1), dur: 0.35 });
    },

    // Game_Party.maxBattleMembers: 4 in the engine; a project or plugin setting (`system.maxBattleMembers`) may raise it.
    maxBattleMembers() {
      const { project } = this; return Math.max(1, Number(this.rpgExtra.system?.maxBattleMembers ?? project.database?.system?.maxBattleMembers ?? 4)); },
};
