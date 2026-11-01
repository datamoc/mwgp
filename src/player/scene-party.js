// The party: actor records and stats, the menu, shops and inns, name and number entry, save file slots.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { runNameInput, runNumberInput } from './entry.js';
import { runShop } from './shop.js';
import { actorParamBase, createPicker, expForLevel } from './battle.js';
import { findPlayerActor, startingEquips } from './party-helpers.js';
import { runMenu } from './menu.js';
import { SLOT_COUNT } from './scene-support.js';

export const partyMethods = {
    // 103 Input Number: the game's own digit entry (entry.js), not a browser prompt.
    async inputNumber(state, command) {
      const { project } = this;
      const variable = String(command.inputNumber.variable);
      const digits = Math.max(1, Math.min(8, Number(command.inputNumber.digits) || 1));
      const current = Number(state.game.variable(variable) || 0);
      const value = await runNumberInput({ present: request => this.presentDialogue(request), digits, current, terms: project.database?.system?.terms });
      if (value === null || value === undefined) return;
      const clamped = Math.max(0, Math.min(10 ** digits - 1, Math.trunc(Number(value))));
      if (Number.isFinite(clamped)) state.game.setVariable(variable, clamped);
    },

    // 303 Name Input Processing: names the target actor (menus, battles and \N follow the record name).
    async inputName(state, command) {
      const { project } = this;
      const { target = "player", actorId: rawActorId, maxLength: rawMaxLength } = command.inputName || {};
      const maxLength = Math.max(1, Math.min(32, Number(rawMaxLength) || 12));
      const actorId = Number(rawActorId || 0);
      const record = actorId > 0 ? this.actorRecord(actorId) : null;
      const current = String(record?.name || (actorId > 0 ? project.database?.actors?.[actorId]?.name : '') || this.rpgExtra.playerName || '');
      const entered = await runNameInput({ present: request => this.presentDialogue(request), maxLength, current, terms: project.database?.system?.terms });
      const value = entered === null || entered === undefined ? current : String(entered).trim().slice(0, maxLength);
      if (record && value) record.name = value;
      if ((!actorId || (this.rpgExtra.party || [])[0] === actorId) && value) this.rpgExtra.playerName = value;
      this.rpgExtra.playerName = value || current || 'Player';
    },

    // 302 Shop Processing: Buy / Sell / Leave with quantities (shop.js).
    async openShop(spec) {
      const { project } = this;
      const goods = (spec?.goods || []).filter(entry => Number(entry?.id) > 0);
      if (!goods.length) return;
      const state = { gold: Number(this.rpgExtra.gold || 0) };
      const traded = await runShop({ database: project.database || {}, state, items: this.rpgExtra.items ||= {}, weapons: this.rpgExtra.weapons ||= {}, armors: this.rpgExtra.armors ||= {}, goods, present: request => this.presentDialogue(request) });
      this.rpgExtra.gold = state.gold;
      // RM2000/2003 shops carry arms that run depending on whether anything was bought or sold.
      await this.runBranch(traded ? spec.transaction : spec.noTransaction);
    },

    // RM2000/2003 Inn: offers a night for the price; staying pays, restores the whole party and runs the Stay arm.
    async openInn(spec) {
      const { project } = this;
      const price = Number(spec?.price || 0);
      const currency = project.database?.system?.currencyUnit || 'G';
      let stay = false;
      if (Number(this.rpgExtra.gold || 0) >= price) {
        const chosen = await this.presentDialogue({ text: `Stay for ${price}${currency}?`, choices: [{ text: 'Stay', value: 0 }, { text: 'Cancel', value: 1 }] });
        stay = Number(chosen) === 0;
      }
      if (stay) {
        this.rpgExtra.gold = Number(this.rpgExtra.gold || 0) - price;
        for (const id of this.rpgExtra.party || []) {
          const record = this.actorRecord(id);
          record.states = []; record.hp = record.maxHp; record.mp = record.maxMp; record.dead = false;
        }
      }
      await this.runBranch(stay ? spec.stay : spec.noStay);
    },

    // MZ's autosave (Scene_Base.executeAutosave): file 0, after a map transfer and after a battle, while the database option
    // is on and saving is allowed.
    autosave() {
      const { project } = this;
      if (!/rpg-maker-mz/.test(String(project.source?.engine || '')) || project.database?.system?.optAutosave !== true) return;
      if (this.rpgExtra.system?.saveAccess === false || this.dialogue || this.eventRunning || !this.mover || this.mover.isMoving) return;
      this.saveGame(0);
    },

    // 2000/2003 Control Variables > Hero (kind 5): level, exp, current/max HP/MP,
    // parameters and equipment ids — like the engine's ControlVariables::Actor.
    actorStat(id, sub) {
      const { project } = this;
      const actor = project.database?.actors?.[Number(id)];
      if (!actor) { console.warn(`MWGP actor operand names unknown actor ${id}; reading 0`); return 0; }
      const record = this.actorRecord(id);
      const klass = project.database?.classes?.[Number(actor?.classId)];
      const level = Math.max(1, Number(record.level || 1));
      switch (Number(sub)) {
        case 0: return level;
        case 1: return Number(record.exp ?? expForLevel(klass, level));
        case 2: return Number(record.hp ?? 0);
        case 3: return Number(record.mp ?? 0);
        case 4: return Number(record.maxHp ?? 0);
        case 5: return Number(record.maxMp ?? 0);
        case 6: case 7: case 8: case 9: return Number(actorParamBase(actor, klass, { 6: 2, 7: 3, 8: 4, 9: 6 }[Number(sub)], level) || 0);
        case 10: case 11: case 12: case 13: case 14: return Number(record.equips?.[String(Number(sub) - 9)]?.id || 0);
        case 15: return Number(id);
        case 16: return Number(this.battleActors?.find(battler => Number(battler.actorId) === Number(id))?.atbGauge || 0);
        case 17: return level >= Number(actor.maxLevel || 99) ? -1 : Number(expForLevel(klass, level));
        default: console.warn(`MWGP actor operand sub ${sub} has no player equivalent; reading 0`); return 0;
      }
    },

    async openMenu() {
      const { project } = this;
      this.hideMapName();
      const database = project.database || {};
      if (!(database.actors && database.classes && database.items && database.skills)) return this.openSimpleMenu();
      if (this.menuOpen) return undefined;
      this.menuOpen = true;
      const menuCommonEvents = [];
      try {
        if (!this.rpgExtra.party?.length) { const fallbackActor = findPlayerActor(project); if (fallbackActor) this.rpgExtra.party = [fallbackActor]; }
        const party = [...(this.rpgExtra.party || [])];
        const records = Object.fromEntries(party.map(id => [id, this.actorRecord(id)]));
        const present = request => this.presentDialogue(request);
        const menuState = { gold: this.rpgExtra.gold || 0 };
        await runMenu({
          database, records, party, items: this.rpgExtra.items, weapons: this.rpgExtra.weapons ||= {}, armors: this.rpgExtra.armors ||= {}, gold: menuState.gold, present,
          variable: key => this.gameState.variable(String(key)),
          hooks: {
            listOrder: (className, entries) => this.rgss?.listHook?.(className, entries),
            commonEvent: eventId => menuCommonEvents.push(Number(eventId)),
            maxBattleMembers: this.maxBattleMembers(),
            formation: this.rpgExtra.system?.formationAccess === false ? null : { get: () => this.rpgExtra.formation || 'default', set: name => { this.rpgExtra.formation = name; } },
            save: this.rpgExtra.system?.saveAccess === false ? null : async () => { const slot = await this.pickSlot(present, { forSave: true }); if (slot) this.saveGame(slot); return Boolean(slot); },
            load: this.savedSlots().size ? async () => { const slot = await this.pickSlot(present, { forSave: false }); if (slot) this.loadGame(slot); } : null,
            options: () => this.optionsMenu(present),
            toTitle: () => { try { this.saves.delete('runtime-transition'); } catch { /* headless */ } const url = new URL(globalThis.location.href); url.search = ''; url.searchParams.set('id', new URLSearchParams(globalThis.location.search).get('id') || ''); globalThis.location.href = url.toString(); }
          }
        });
        this.rpgExtra.party = party;   // the Formation screen reorders it in place
      } finally { this.menuOpen = false; this.confirmLock = true; this.confirmLockUntil = performance.now() + 180; }
      for (const eventId of menuCommonEvents) await this.runCommonEvent(eventId);
      return 'close';
    },

    // Options: the audio mixer (master / BGM / BGS / ME / SE, cycling 0-100 %, plus mute) and Always Dash.
    async optionsMenu(present) {
      const { project } = this;
      if (!this.audio) {
        const pickDash = createPicker(present, project.database?.system?.terms);
        for (;;) { const entry = await pickDash('Options', [{ kind: 'alwaysDash', label: `Always Dash: ${this.playerOptions().alwaysDash ? 'on' : 'off'}` }]); if (!entry) return; this.setPlayerOption('alwaysDash', !this.playerOptions().alwaysDash); }
      }
      const pick = createPicker(present, project.database?.system?.terms);
      const rows = [['master', 'Master'], ['bgm', project.database?.system?.terms?.messages?.bgmVolume || 'BGM Volume'], ['bgs', project.database?.system?.terms?.messages?.bgsVolume || 'BGS Volume'], ['me', project.database?.system?.terms?.messages?.meVolume || 'ME Volume'], ['se', project.database?.system?.terms?.messages?.seVolume || 'SE Volume']];
      for (;;) {
        const entry = await pick('Options', [...rows.map(([kind, label]) => ({ kind, label: `${label}: ${Math.round(this.audio.volumes[kind] * 100)}%` })), { kind: 'mute', label: `Mute: ${this.audio.volumes.muted ? 'on' : 'off'}` }, { kind: 'alwaysDash', label: `Always Dash: ${this.playerOptions().alwaysDash ? 'on' : 'off'}` }, { kind: 'commandRemember', label: `Command Remember: ${this.playerOptions().commandRemember ? 'on' : 'off'}` }]);
        if (!entry) return;
        if (entry.kind === 'alwaysDash') { this.setPlayerOption('alwaysDash', !this.playerOptions().alwaysDash); continue; }
        if (entry.kind === 'commandRemember') { this.setPlayerOption('commandRemember', !this.playerOptions().commandRemember); continue; }
        if (entry.kind === 'mute') this.audio.toggleMute();
        else { const next = (Math.round(this.audio.volumes[entry.kind] * 4) + 1) % 5; this.audio.setVolume(entry.kind, next / 4); }
      }
    },

    applyInventory(state, command) {
      const { project } = this;
      const extra = this.rpgExtra;
      if (command.changeGold !== undefined) extra.gold = Math.max(0, extra.gold + this.resolveAmount(state, command.changeGold));
      for (const [key, store] of [['changeItem', 'items'], ['changeWeapon', 'weapons'], ['changeArmor', 'armors']]) {
        const change = command[key];
        if (change === undefined) continue;
        // An id named by a variable (2000/2003): the shared id space says which store holds it.
        const named = change.idVariable !== undefined ? Number(state.game.variable(String(change.idVariable)) ?? 0) : null;
        const kindOfId = named === null ? null : Number(project.itemKinds?.[named] || 0);
        if (named !== null && key === 'changeItem' && kindOfId) { this.applyInventory(state, { [kindOfId === 1 ? 'changeWeapon' : 'changeArmor']: { id: named, amount: change.amount } }); continue; }
        const id = String(named ?? change.id);
        extra[store][id] = Math.max(0, (extra[store][id] || 0) + this.resolveAmount(state, change.amount));
        if (extra[store][id] === 0) delete extra[store][id];
      }
      if (command.changeParty) {
        const id = command.changeParty.actorVariable !== undefined ? Number(state.game.variable(String(command.changeParty.actorVariable)) ?? 0) : Number(command.changeParty.actorId);
        const party = command.changeParty.add
          ? (extra.party.includes(id) ? extra.party : [...extra.party, id])
          : extra.party.filter(member => member !== id);
        if (party.length !== extra.party.length || party.some((member, index) => member !== extra.party[index])) {
          extra.party = party;
          // Game_Followers.refresh runs whenever the party changes. Rebuild now so
          // added/removed members and a new leader are reflected immediately.
          this.refreshPartyVisuals();
        }
      }
    },

    actorRecord(id) {
      const { project } = this;
      const key = String(id);
      if (!this.rpgExtra.actors[key]) {
        const actor = project.database?.actors?.[Number(id)];
        const klass = project.database?.classes?.[Number(actor?.classId)];
        const level = Math.max(1, Number(actor?.initialLevel || 1));
        // Parameters resolve through the one rule the battle uses too (battle.js actorParamBase):
        // XP's per-actor tables, MV's class curves, a Studio scalar edit, plus the MV `bparams` bonus.
        const maxHp = Math.max(1, actorParamBase(actor, klass, 0, level) || 100);
        const maxMp = Math.max(0, actorParamBase(actor, klass, 1, level));
        // The database profile is the actor's starting profile text (Game_Actor#initialize); Change
        // Actor Text events overwrite the record, and the Status screen shows it.
        this.rpgExtra.actors[key] = { states: [], skills: [], equips: startingEquips(actor), profile: String(actor?.profile || ''), level, classId: Number(actor?.classId || 0), hp: maxHp, maxHp, mp: maxMp, maxMp };
      }
      return this.rpgExtra.actors[key];
    },

    refreshActorStats(id, record) {
      const { project } = this;
      const actor = project.database?.actors?.[Number(id)];
      const classId = Number(record.classId || actor?.classId || 0);
      const klass = project.database?.classes?.[classId];
      const level = Math.max(1, Number(record.level || actor?.initialLevel || 1));
      record.maxHp = Math.max(1, actorParamBase(actor, klass, 0, level) || record.maxHp || 100);
      record.maxMp = Math.max(0, actorParamBase(actor, klass, 1, level) || record.maxMp || 0);
      record.hp = Math.max(0, Math.min(record.maxHp, Number(record.hp ?? record.maxHp)));
      record.mp = Math.max(0, Math.min(record.maxMp, Number(record.mp ?? record.maxMp)));
      record.dead = record.hp <= 0;
    },

    applyActor(state, command) {
      const { project } = this;
      // Only states/skills/equipment/profile are modeled: the corpus never
      // touches HP/MP/EXP/levels through these codes, and Recover All's HP/MP
      // half has no model — it clears states, which is the observable part.
      if (command.changeHp) {
        const spec = command.changeHp;
        for (const id of this.actorTargets(state, spec)) {
          const record = this.actorRecord(id);
          let amount = this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1);
          if (amount < 0 && spec.allowDeath !== true && record.hp <= -amount) amount = 1 - record.hp;
          record.hp = Math.max(0, Math.min(record.maxHp, record.hp + amount));
          record.dead = record.hp <= 0;
        }
      }
      if (command.changeLevel) {
        const spec = command.changeLevel;
        for (const id of this.actorTargets(state, spec)) {
          const record = this.actorRecord(id);
          record.level = Math.max(1, Number(record.level || 1) + this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1));
          this.refreshActorStats(id, record);
        }
      }
      if (command.changeClass) {
        const spec = command.changeClass;
        const ids = spec.party ? [...(this.rpgExtra.party || [])] : [spec.actorVariable !== undefined ? Number(state.game.variable(String(spec.actorVariable)) ?? 0) : spec.actor];
        for (const id of ids) { const record = this.actorRecord(id);
          record.classId = Number(spec.classId);
          if (project.database?.classes?.[record.classId]?.battleCommands) record.battleCommands = [...project.database.classes[record.classId].battleCommands];
          this.refreshActorStats(id, record); }
      }
      if (command.changeState) {
        for (const id of this.actorTargets(state, command.changeState)) {
          const record = this.actorRecord(id);
          record.states = command.changeState.add
            ? (record.states.includes(command.changeState.state) ? record.states : [...record.states, command.changeState.state])
            : record.states.filter(stateId => stateId !== command.changeState.state);
        }
      }
      if (command.recoverAll) for (const id of this.actorTargets(state, command.recoverAll)) {
        const record = this.actorRecord(id);
        record.states = []; record.hp = record.maxHp; record.mp = record.maxMp; record.dead = false;
      }
      if (command.changeSkill) {
        for (const id of this.actorTargets(state, command.changeSkill)) {
          const skill = command.changeSkill.skillVariable !== undefined ? Number(state.game.variable(String(command.changeSkill.skillVariable)) ?? 0) : command.changeSkill.skill;
          if (!Number.isInteger(skill) || skill <= 0) { console.warn(`MWGP changeSkill names an invalid skill id ${skill}; skipping`); continue; }
          const record = this.actorRecord(id);
          record.skills = command.changeSkill.learn
            ? (record.skills.includes(skill) ? record.skills : [...record.skills, skill])
            : record.skills.filter(skillId => skillId !== skill);
        }
      }
      if (command.changeEquipment) {
        let { actor, slot, item } = command.changeEquipment;
        if (command.changeEquipment.itemVariable !== undefined) {
          item = Number(state.game.variable(String(command.changeEquipment.itemVariable)) ?? 0);
          const itemKind = Number(project.itemKinds?.[item] || 0);
          slot = itemKind === 1 ? 1 : itemKind;
          if (!itemKind) { console.warn('MWGP equipment variable names an id that is not a weapon or armor', item); return; }
        }
        const { party, actorVariable } = command.changeEquipment;
        const ids = party ? [...(this.rpgExtra.party || [])] : [actorVariable !== undefined ? Number(state.game.variable(String(actorVariable)) ?? 0) : actor];
        for (const id of ids) {
          const record = this.actorRecord(id);
          if (Number(slot) === 6) record.equips = {};   // take off everything
          else if (item) record.equips[String(slot)] = { id: Number(item), kind: Number(slot) === 1 ? 'weapon' : 'armor' };
          else delete record.equips[String(slot)];
        }
      }
      if (command.changeProfile) this.actorRecord(command.changeProfile.actor).profile = command.changeProfile.profile;
    },

    // 312 MP, 315 EXP, 317 parameter, 326 TP. TP has no battle model, so it is only recorded on the actor.
    applyActorStat(state, spec) {
      const { project } = this;
      for (const id of this.actorTargets(state, spec)) {
        const record = this.actorRecord(id);
        const amount = this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1);
        if (spec.stat === 'mp') record.mp = Math.max(0, Math.min(record.maxMp, Number(record.mp ?? record.maxMp) + amount));
        else if (spec.stat === 'tp') record.tp = Math.max(0, Math.min(100, Number(record.tp || 0) + amount));
        else if (spec.stat === 'param') { const bonus = (record.paramPlus ||= {}); bonus[spec.param] = Number(bonus[spec.param] || 0) + amount; }
        else if (spec.stat === 'exp') {
          // Game_Actor.changeExp(currentExp + value): the level follows the experience table.
          const klass = project.database?.classes?.[Number(record.classId || 0)];
          const before = Number(record.level || 1);
          record.exp = Math.max(0, Number(record.exp ?? expForLevel(klass, before)) + amount);
          const max = Number(project.database?.actors?.[Number(id)]?.maxLevel || 99);
          while (record.level < max && record.exp >= expForLevel(klass, record.level + 1)) record.level++;
          while (record.level > 1 && record.exp < expForLevel(klass, record.level)) record.level--;
          if (record.level !== before) this.refreshActorStats(id, record);
        }
      }
    },

    // 104 Select Item: picks from the inventory items of one item type (1 regular, 2 key, 3 hidden A, 4 hidden B)
    // and stores the item id in the variable, 0 when cancelled.
    async selectItem(state, spec) {
      const { project } = this;
      const items = project.database?.items || {};
      const owned = Object.entries(this.rpgExtra.items || {}).filter(([id, count]) => count > 0 && Number(items[id]?.itypeId ?? 1) === Number(spec.itemType));
      if (!owned.length) { state.game.setVariable(String(spec.variable), 0); return; }
      const pick = createPicker(request => this.presentDialogue(request), project.database?.system?.terms);
      const chosen = await pick('', owned.map(([id, count]) => ({ label: `${items[id]?.name || `#${id}`} ×${count}`, id: Number(id) })));
      state.game.setVariable(String(spec.variable), chosen?.id ?? 0);
    },

    // ---- save files: SLOT_COUNT numbered slots, each with a one-line summary ---------------------------------
    slotLeader() {
      const { project } = this;
      const id = Number((this.rpgExtra.party || [])[0]);
      const actor = project.database?.actors?.[id];
      return actor ? { name: actor.name, level: Number(this.rpgExtra.actors?.[String(id)]?.level || actor.initialLevel || 1), hp: Number(this.rpgExtra.actors?.[String(id)]?.hp || 0) } : null;
    },

    slotLabel(slot, item) {
      const { project } = this;
      if (!item) return `File ${slot}: —`;
      if (slot === 0) slot = 'Autosave';
      const preview = item.meta?.preview || {};
      const where = (project.maps || []).find(map => Number(map.id) === Number(preview.mapId))?.info?.name || `Map ${preview.mapId}`;
      const who = preview.leader ? `${preview.leader.name} Lv${preview.leader.level}  ` : '';
      return `File ${slot}: ${who}${where}  ${new Date(item.meta.savedAt).toLocaleString()}`;
    },

    // Asks which file (paged); `forSave` lists empty slots too. Resolves to the slot number or null.
    async pickSlot(present, { forSave }) {
      const { project } = this;
      const slots = this.savedSlots();
      const rows = [];
      for (let slot = forSave ? 1 : 0; slot <= SLOT_COUNT; slot++) if (forSave || slots.has(slot)) rows.push({ slot, label: this.slotLabel(slot, slots.get(slot)) });
      if (!rows.length) { await present({ text: 'No saved games yet.' }); return null; }
      const pick = createPicker(present, project.database?.system?.terms);
      const chosen = await pick(forSave ? (project.database?.system?.terms?.messages?.saveMessage || 'Which file would you like to save to?') : (project.database?.system?.terms?.messages?.loadMessage || 'Which file would you like to load?'), rows);
      return chosen?.slot ?? null;
    },
};
