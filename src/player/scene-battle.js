// The scene side of a battle: troop pages, enemy changes, the stage and status panel, actor poses and effects.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { gaugePalette, SV_MOTIONS } from './battle-look.js';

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
};
