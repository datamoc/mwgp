// Converted event commands -> the runner's commands: the commands that need a scene callback or JS-level control flow are rewritten into
// `call` closures here (see "This vocabulary is a contract" in AGENTS.md), and the signals that unwind a loop, an event or a jump.
// Pure apart from the scene it is given, so tools/test-smoke.mjs drives it in Node with a stub scene.

// Exported for tools/test-smoke.mjs: the module has no imports and no
// top-level side effects, so Node can import it and drive this function with
// a stub scene. The browser entry point is unaffected (it uses startMwgPlayer).
// A picture placed "by variables" (2000/2003): the position is read when the command runs.
export const withVariablePosition = (state, spec) => spec.xVar === undefined ? spec : { ...spec, x: Number(state.game.variable(String(spec.xVar)) ?? 0), y: Number(state.game.variable(String(spec.yVar)) ?? 0) };

// Evidence of use: when a test page sets globalThis.__MWGP_EXEC__ = {}, every command the player runs through one of its own handlers adds 1 under
// its vocabulary key (tools/exec-evidence.mjs reads it). Commands that pass straight to mwg's EventRunner are not wrapped. Without the object nothing changes.
export function countExecutions(entry, command) {
  if (!entry || entry === command || typeof entry.call !== 'function' || !command || typeof command !== 'object') return entry;
  const key = Object.keys(command)[0];
  if (!key) return entry;
  return { ...entry, call(...args) { const stats = globalThis.__MWGP_EXEC__; if (stats) stats[key] = (stats[key] || 0) + 1; return entry.call.apply(this, args); } };
}

export class BreakLoopSignal extends Error {}

export class ExitEventSignal extends Error {}

// Thrown by a prepared { goto } marker (see prepareEventCommands) and caught by
// the story driver below. A dedicated signal rather than the runner's own goto
// handling because run() throws on goto instead of running it.
export class JumpSignal extends Error {
  constructor(passage) {
    super(`jump to passage "${passage}"`);
    this.passage = passage;
  }
}

// Game-data variable operands resolved from player-held state (no engine
// needed): inventory counts, the player's live position, party membership,
// and the counters the engine's "Other" game data exposes (map, gold,
// party size, steps, playtime, timer, save/battle/win/escape count).
// Pure so tests can pin it; the scene
// method passes live mover/map context. Unknown kinds read as 0 with a loud
// warning instead of aborting the event.
export function resolveGameDataOperand(extra, context, spec) {
  const store = { itemCount: 'items', weaponCount: 'weapons', armorCount: 'armors' }[spec?.kind];
  if (store) return Number(extra?.[store]?.[String(spec.id)] || 0);
  if (spec?.kind === 'unifiedItemCount') {
    const id = Number(spec.id), itemKind = Number(context?.itemKinds?.[String(id)] || 0);
    if (spec.equipped) return (extra?.party || []).reduce((count, actorId) => count + Object.values(extra?.actors?.[String(actorId)]?.equips || {}).filter(equip => Number(equip?.id) === id).length, 0);
    const inventory = itemKind === 1 ? extra?.weapons : itemKind >= 2 && itemKind <= 5 ? extra?.armors : extra?.items;
    return Number(inventory?.[String(id)] || 0);
  }
  if (spec?.kind === 'equippedItemCount') {
    const itemId = Number(spec.id);
    return (extra?.party || []).reduce((count, actorId) => {
      const equips = extra?.actors?.[String(actorId)]?.equips || {};
      return count + Object.values(equips).filter(equip => Number(equip?.id) === itemId).length;
    }, 0);
  }
  switch (spec?.kind) {
    case 'playerX': return Number(context?.playerX ?? 0);
    case 'playerY': return Number(context?.playerY ?? 0);
    case 'event': return Number(context?.eventData?.(spec.id, spec.sub) ?? 0);
    case 'partyMember': return Number(extra?.party?.[Number(spec.index)] ?? 0);
    case 'mapId': return Number(context?.mapId ?? 0);
    case 'partySize': return (extra?.party || []).length;
    case 'gold': return Number(extra?.gold || 0);
    case 'steps': return Number(extra?.steps || 0);
    case 'playtime': return Math.floor(Number(extra?.playtime || 0));
    case 'timer': return extra?.timer ? Math.ceil(Number(extra.timer.seconds || 0)) : 0;
    case 'saveCount': return Number(extra?.saveCount || 0);
    case 'battleCount': return Number(extra?.battleCount || 0);
    case 'winCount': return Number(extra?.winCount || 0);
    case 'escapeCount': return Number(extra?.escapeCount || 0);
    case 'defeatCount': return Number(extra?.defeatCount || 0);
    case 'timer2': return extra?.timer2 ? Math.ceil(Number(extra.timer2.seconds || 0)) : 0;
    case 'frameCount': return Number(extra?.frameCount || 0);
    case 'systemDate': { const now = new Date(); return (now.getFullYear() % 100) * 10000 + (now.getMonth() + 1) * 100 + now.getDate(); }
    case 'systemTime': { const now = new Date(); return now.getHours() * 10000 + now.getMinutes() * 100 + now.getSeconds(); }
    case 'actor': { // 2000/2003 actor-stat operand: read through the scene so the database params resolve
      if (typeof context?.actorStat !== 'function') { console.warn('MWGP actor game-data operand has no resolver; reading 0', spec); return 0; }
      return Number(context.actorStat(spec.actor, spec.sub) ?? 0);
    }
    case 'enemy': {
      if (typeof context?.enemyStat !== 'function') { console.warn('MWGP enemy game-data operand has no resolver; reading 0', spec); return 0; }
      return Number(context.enemyStat(spec.index, spec.sub) ?? 0);
    }
    case 'partyActor': {
      if (typeof context?.partyActorStat !== 'function') { console.warn('MWGP party-member game-data operand has no resolver; reading 0', spec); return 0; }
      return Number(context.partyActorStat(spec.index, spec.sub) ?? 0);
    }
    default: console.warn('MWGP game-data operand is not playable without RPG Maker and read as 0', spec); return 0;
  }
}

export function prepareEventCommands(commands, scene) {
  // A malformed list (hand-edited manifest, corrupt data) must never throw
  // synchronously into the caller's frame loop: warn loudly and run nothing.
  // A missing list is the normal "no else branch" shape older manifests omit,
  // not corruption: run nothing without the warning.
  if (commands === undefined) return [];
  if (!Array.isArray(commands)) {
    console.warn('MWGP event list is not an array; skipping it', commands);
    return [];
  }
  const prepared = commands.map(command => {
    // A null/non-object entry would break EventRunner.run the same way: warn
    // loudly and replace it with a no-op instead of throwing.
    if (!command || typeof command !== 'object') {
      console.warn('MWGP event command is malformed; skipping it', command);
      return { call: () => {} };
    }
    if (command.if?.script) return { call: async state => {
      const matches = await scene.evalScriptCondition(command.if.script, state);
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.operator) return { call: async state => {
      const condition = command.if;
      const left = Number(state.game.variable(String(condition.variable)) || 0);
      const right = condition.compareVariable !== undefined
        ? Number(state.game.variable(String(condition.compareVariable)) || 0)
        : Number(condition.value || 0);
      const matches = { eq: left === right, neq: left !== right, gte: left >= right, lte: left <= right, gt: left > right, lt: left < right }[condition.operator] === true;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    // Conditions over player-held state (party, facing, gold, inventory) have no
    // upstream equivalent, so they evaluate here against scene.rpgExtra instead
    // of reaching EventRunner, which only understands switch/variable shapes.
    if (command.if?.vehicle !== undefined) return { call: async state => {
      const matches = scene.activeVehicle === command.if.vehicle;
      return scene.runBranch(matches ? command.then : command.else);
    } };
    if (command.if?.partyMember !== undefined) return { call: async state => {
      const matches = (scene.rpgExtra?.party || []).includes(Number(command.if.partyMember));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.facing !== undefined) return { call: async state => {
      const matches = scene.facing === command.if.facing;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.eventFacing !== undefined) return { call: async state => {
      const matches = (scene.currentEvent?.facing || 'down') === command.if.eventFacing;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.gold) return { call: async state => {
      const amount = Number(scene.rpgExtra?.gold || 0);
      const value = Number(command.if.gold.value || 0);
      const matches = { gte: amount >= value, lte: amount <= value, lt: amount < value }[command.if.gold.operator] === true;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.item !== undefined) return { call: async state => {
      const id = Number(command.if.item), key = String(command.if.item);
      const owned = Number(scene.rpgExtra?.items?.[key] || 0) + Number(scene.rpgExtra?.weapons?.[key] || 0) + Number(scene.rpgExtra?.armors?.[key] || 0);
      const equipped = (scene.rpgExtra?.party || []).reduce((n, member) => n + Object.values(scene.rpgExtra?.actors?.[String(member)]?.equips || {}).filter(e => Number(e?.id) === id).length, 0);
      const matches = owned + equipped > 0;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    // Actor skill/state checks read the player-held actor records without
    // creating them (actorRecord would populate); a missing record is false,
    // matching the engine's `if (actor)` guard for unknown ids.
    if (command.if?.actorName) return { call: async state => {
      const actor = scene.project?.database?.actors?.[Number(command.if.actorName.actor)];
      const matches = !!actor && String(scene.rpgExtra?.actors?.[String(command.if.actorName.actor)]?.name ?? actor.name ?? '') === String(command.if.actorName.name || '');
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorClass) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorClass.actor)];
      const actor = scene.project?.database?.actors?.[Number(command.if.actorClass.actor)];
      const matches = Number(record?.classId ?? actor?.classId ?? 0) === Number(command.if.actorClass.classId);
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorWeapon) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorWeapon.actor)];
      const matches = Object.values(record?.equips || {}).some(item => String(item?.kind || 'weapon') === 'weapon' && Number(item?.id ?? item) === Number(command.if.actorWeapon.weapon));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorArmor) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorArmor.actor)];
      const matches = Object.values(record?.equips || {}).some(item => String(item?.kind || 'armor') === 'armor' && Number(item?.id ?? item) === Number(command.if.actorArmor.armor));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.weapon) return { call: async state => {
      const spec = command.if.weapon;
      const owned = Number(scene.rpgExtra?.weapons?.[String(spec.id)] || 0) > 0;
      const equipped = spec.includeEquipped === true && Object.values(scene.rpgExtra?.actors || {}).some(record => Object.values(record?.equips || {}).some(item => String(item?.kind || 'weapon') === 'weapon' && Number(item?.id ?? item) === Number(spec.id)));
      await scene.runBranch(prepareEventCommands(owned || equipped ? command.then : command.else, scene));
    } };
    if (command.if?.armor) return { call: async state => {
      const spec = command.if.armor;
      const owned = Number(scene.rpgExtra?.armors?.[String(spec.id)] || 0) > 0;
      const equipped = spec.includeEquipped === true && Object.values(scene.rpgExtra?.actors || {}).some(record => Object.values(record?.equips || {}).some(item => String(item?.kind || 'armor') === 'armor' && Number(item?.id ?? item) === Number(spec.id)));
      await scene.runBranch(prepareEventCommands(owned || equipped ? command.then : command.else, scene));
    } };
    if (command.if?.actorStat) return { call: async state => {
      const { actor, stat, min } = command.if.actorStat;
      const record = scene.actorRecord(actor);   // the record a battle or the menu would use: level and HP of a fresh actor included
      const value = stat === 'hp' ? Number(record.hp ?? 0) : Number(record.level ?? 1);
      await scene.runBranch(prepareEventCommands(value >= Number(min) ? command.then : command.else, scene));
    } };
    if (command.if?.actorSkill) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorSkill.actor)];
      const matches = (record?.skills || []).includes(Number(command.if.actorSkill.skill));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.enemyAlive) return { call: async state => {
      const enemy = scene.battleEnemies?.[Number(command.if.enemyAlive.index)];
      await scene.runBranch(prepareEventCommands(enemy && enemy.appeared !== false && enemy.hp > 0 ? command.then : command.else, scene));
    } };
    if (command.if?.enemyState) return { call: async state => {
      const enemy = scene.battleEnemies?.[Number(command.if.enemyState.index)];
      await scene.runBranch(prepareEventCommands(enemy?.hasState?.(Number(command.if.enemyState.state)) ? command.then : command.else, scene));
    } };
    if (command.if?.timer) return { call: async () => {
      const timer = scene.rpgExtra?.[Number(command.if.timer.id) >= 1 ? 'timer2' : 'timer'];
      const seconds = timer ? Math.ceil(timer.seconds) : 0;
      const matches = command.if.timer.atLeast ? seconds >= command.if.timer.seconds : seconds <= command.if.timer.seconds;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorState) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorState.actor)];
      const matches = (record?.states || []).includes(Number(command.if.actorState.state));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    // Convert-time unsupported marker: warn loudly and take the else-branch
    // (false), matching what the upstream runner would do with an
    // unrecognized shape — but visibly, never silently.
    if (command.if?.unsupported) return { call: async state => {
      scene.unsupportedCommand('condition', command.if.unsupported);
      await scene.runBranch(prepareEventCommands(command.else, scene));
    } };
    if (command.if) return { ...command, then: prepareEventCommands(command.then, scene), ...(command.else ? { else: prepareEventCommands(command.else, scene) } : {}) };
    if (command.loop) return { call: () => scene.runLoop(prepareEventCommands(command.loop, scene)) };
    if (command.breakLoop) return { call: () => { throw new BreakLoopSignal(); } };
    if (command.exitEvent) return { call: () => { throw new ExitEventSignal(); } };
    if (command.goto !== undefined) return { call: () => { throw new JumpSignal(command.goto); } };
    if (command.copyVariable !== undefined) return { call: state => scene.copyVariable(state, command) };
    if (command.modifyVariable) return { call: async state => scene.modifyVariable(state, command) };
    if (command.inputNumber) return { call: state => scene.inputNumber(state, command) };
    if (command.inputName) return { call: state => scene.inputName(state, command) };
    if (command.messageOptions) return { call: () => scene.setMessageOptions(command.messageOptions) };
    if (command.mapSettings) return { call: () => scene.setMapSettings(command.mapSettings) };
    if (command.shop) return { call: () => scene.openShop({ ...command.shop, transaction: command.shop.transaction && prepareEventCommands(command.shop.transaction, scene), noTransaction: command.shop.noTransaction && prepareEventCommands(command.shop.noTransaction, scene) }) };
    if (command.inn) return { call: () => scene.openInn({ ...command.inn, stay: prepareEventCommands(command.inn.stay || [], scene), noStay: prepareEventCommands(command.inn.noStay || [], scene) }) };
    if (command.weather) return { call: () => scene.setWeather(command.weather) };
    if (command.gameOver) return { call: () => scene.gameOver() };
    if (command.enemyFlee) return { call: () => scene.enemyFlee(command.enemyFlee) };
    if (command.enemyAppear) return { call: () => scene.enemyAppear(command.enemyAppear) };
    if (command.changeEnemyHp) return { call: state => scene.changeEnemyStat('changeEnemyHp', command.changeEnemyHp, state) };
    if (command.changeEnemyMp) return { call: state => scene.changeEnemyStat('changeEnemyMp', command.changeEnemyMp, state) };
    if (command.changeEnemyTp) return { call: state => scene.changeEnemyStat('changeEnemyTp', command.changeEnemyTp, state) };
    if (command.changeEnemyState) return { call: () => scene.changeEnemyState(command.changeEnemyState) };
    if (command.enemyTransform) return { call: () => scene.enemyTransform(command.enemyTransform) };
    if (command.battle) return { call: async () => {
      const outcome = await scene.startBattle(command.battle);
      const branch = command.battle.branches?.[outcome];
      if (branch) await scene.runBranch(prepareEventCommands(branch, scene));
    } };
    if (Array.isArray(command.branches)) return { call: () => scene.presentChoice({ ...command, branches: command.branches.map(branch => prepareEventCommands(branch, scene)), cancelBranch: command.cancelBranch && prepareEventCommands(command.cancelBranch, scene) }) };
    if (command.transfer) return { call: state => scene.transfer(command.transfer, state) };
    if (command.systemFlag) return { call: () => scene.setSystemFlag(command.systemFlag) };
    if (command.gatherFollowers) return { call: () => scene.gatherFollowers() };
    if (command.changeActorStat) return { call: state => scene.applyActorStat(state, command.changeActorStat) };
    if (command.changeActorText) return { call: () => scene.changeActorText(command.changeActorText) };
    if (command.changeActorImages) return { call: () => scene.changeActorImages(command.changeActorImages) };
    if (command.timer) return { call: state => scene.setTimer(command.timer, state) };
    if (command.maniacZoom) return { call: state => scene.maniacZoomCommand(state, command.maniacZoom) };
    if (command.controlAtbGauge) return { call: state => scene.controlAtbGauge(state, command.controlAtbGauge) };
    if (command.controlBattleHook) return { call: state => scene.controlBattleHook(state, command.controlBattleHook) };
    if (command.controlMessageHook) return { call: () => scene.controlMessageHook(command.controlMessageHook) };
    if (command.battleOptions) return { call: () => scene.battleOptions(command.battleOptions) };
    if (command.atbGauge) return { call: state => scene.atbGauge(state, command.atbGauge) };
    if (command.getBattleInfo) return { call: state => scene.getBattleInfo(state, command.getBattleInfo) };
    if (command.editPicture) return { call: state => scene.editPicture(state, command.editPicture) };
    if (command.showStringPicture) return { call: state => scene.showStringPicture(state, command.showStringPicture) };
    if (command.controlString) return { call: state => scene.controlString(state, command.controlString) };
    if (command.rewriteMap) return { call: state => scene.rewriteMap(state, command.rewriteMap) };
    if (command.cloneMapEvent) return { call: state => scene.cloneMapEvent(state, command.cloneMapEvent) };
    if (command.pathfind) return { call: state => scene.pathfind(state, command.pathfind) };
    if (command.keyState) return { call: state => scene.keyState(state, command.keyState) };
    if (command.destroyMapEvent) return { call: state => scene.destroyMapEvent(state, command.destroyMapEvent) };
    if (command.getSaveInfo) return { call: state => scene.getSaveInfo(state, command.getSaveInfo) };
    if (command.animateVariable) return { call: state => scene.animateVariable(state, command.animateVariable) };
    if (command.waitForMovement) return { call: state => scene.waitForMovement(state, command.waitForMovement) };
    if (command.triggerEventAt) return { call: state => scene.triggerEventAt(state, command.triggerEventAt) };
    if (command.getGameInfo) return { call: state => scene.getGameInfo(state, command.getGameInfo) };
    if (command.getPictureInfo) return { call: state => scene.getPictureInfo(state, command.getPictureInfo) };
    if (command.changePictureId) return { call: () => scene.changePictureId(command.changePictureId) };
    if (command.saveSlot) return { call: state => scene.saveSlot(state, command.saveSlot) };
    if (command.loadSlot) return { call: state => scene.loadSlot(state, command.loadSlot) };
    if (command.mousePosition) return { call: state => scene.mousePosition(state, command.mousePosition) };
    if (command.substituteTile) return { call: () => scene.substituteTile(command.substituteTile) };
    if (command.drawTilePicture) return { call: () => scene.drawTilePicture(state, command.drawTilePicture) };
    if (command.setSwitchIndirect) return { call: state => scene.setSwitchIndirect(state, command.setSwitchIndirect) };
    if (command.vehicleBoard) return { call: () => scene.boardVehicle() };
    if (command.playMovie) return { call: () => scene.playMovie(command.playMovie) };
    if (command.forceAction) return { call: () => scene.forceAction(command.forceAction) };
    if (command.changeTileset) return { call: () => scene.changeTileset(command.changeTileset) };
    if (command.changeParallax) return { call: () => scene.changeParallax(command.changeParallax) };
    if (command.rotatePicture) return { call: () => scene.rotatePicture(command.rotatePicture) };
    if (command.locationInfo) return { call: state => scene.locationInfo(state, command.locationInfo) };
    if (command.selectItem) return { call: state => scene.selectItem(state, command.selectItem) };
    if (command.enemyAnimation) return { call: () => scene.enemyAnimation(command.enemyAnimation) };
    if (command.inlineStory) return { call: () => scene.runInlineStory(command.inlineStory) };
    if (command.flashSprite) return { call: state => scene.flashSprite(command.flashSprite, state) };
    if (command.cameraLock !== undefined) return { call: () => scene.setCameraLock(command.cameraLock) };
    if (command.resetPan) return { call: () => scene.resetPan(command.resetPan) };
    if (command.keyInput) return { call: state => scene.keyInput(state, command.keyInput) };
    if (command.haltMovement) return { call: () => scene.haltMovement() };
    if (command.abortBattle) return { call: () => scene.abortBattle() };
    if (command.enemyRecoverAll) return { call: () => scene.enemyRecoverAll(command.enemyRecoverAll) };
    if (command.returnToTitle) return { call: () => scene.returnToTitle() };
    if (command.vehicleLocation) return { call: state => scene.setVehicleLocation(command.vehicleLocation, state) };
    if (command.routeThrough) return { call: () => scene.setRouteThrough(command.routeThrough) };
    if (command.routeOption) return { call: () => scene.setRouteOption(command.routeOption) };
    if (command.routeImage) return { call: () => scene.setRouteImage(command.routeImage) };
    if (command.move?.repeat) return { call: () => command.move.wait ? scene.runMoveRoute(command.move.target, command.move.steps, command.move) : scene.startMoveRoute(command.move) };
    if (command.picture) return { call: state => scene.showPicture(withVariablePosition(state, command.picture)) };
    if (command.erasePicture !== undefined) return { call: () => scene.erasePicture(command.erasePicture) };
    if (command.movePicture) return { call: state => scene.movePicture(withVariablePosition(state, command.movePicture)) };
    if (command.tintPicture) return { call: () => scene.tintPicture(command.tintPicture) };
    if (command.balloon) return { call: () => scene.showBalloon(command.balloon) };
    if (command.animation) return { call: () => scene.playAnimation(command.animation) };
    if (command.animationAt) return { call: () => scene.playAnimationAt(command.animationAt) };
    if (command.commonEvent !== undefined) return { call: () => scene.runCommonEvent(command.commonEvent) };
    if (command.commonEventVar !== undefined) return { call: () => scene.runCommonEventVariable(command.commonEventVar) };
    if (command.callEventPage) return { call: () => scene.runEventPage(command.callEventPage) };
    if (command.scroll) return { call: () => scene.presentScroll(command.scroll) };
    if (command.scrollMap) return { call: () => scene.scrollMap(command.scrollMap) };
    if (command.relocate) return { call: state => scene.relocate(state, command) };
    if (command.simulatedAttack) return { call: state => scene.simulatedAttack(state, command.simulatedAttack) };
    if (command.swapEvents) return { call: () => scene.swapEvents(command.swapEvents) };
    if (command.movementAction) return { call: state => scene.movementAction(state, command.movementAction) };
    if (command.saveBgm) return { call: () => scene.saveBgm(command.saveBgm === 'both') };
    if (command.resumeBgm) return { call: () => scene.resumeBgm(command.resumeBgm === 'both') };
    if (command.me) return { call: () => scene.playMe(command.me) };
    if (command.menu === 'save') return { call: () => scene.promptSaveGame() };
    if (command.menu === 'menu') return { call: () => scene.openMenu() };
    if (command.menu === 'load') return { call: () => scene.promptLoadGame() };
    if (command.menu) return { call: () => scene.unimplementedScene(command.menu) };
    if (command.sound) return { call: () => scene.playSound(command.sound) };
    if (command.stopSound) return { call: () => scene.stopSound() };
    if (command.playBgm) return { call: () => scene.playBgm(command.playBgm) };
    if (command.fadeoutBgm) return { call: () => scene.fadeoutBgm(command.fadeoutBgm) };
    if (command.playBgs) return { call: () => scene.playBgs(command.playBgs) };
    if (command.fadeoutBgs) return { call: () => scene.fadeoutBgs(command.fadeoutBgs) };
    if (command.screenFade) return { call: () => scene.screenFade(command.screenFade) };
    if (command.screenFlash) return { call: () => scene.screenFlash(command.screenFlash) };
    if (command.screenTint) return { call: () => scene.screenTint(command.screenTint) };
    if (command.screenShake) return { call: () => scene.screenShake(command.screenShake) };
    if (command.changeGold !== undefined || command.changeItem !== undefined || command.changeWeapon !== undefined || command.changeArmor !== undefined || command.changeParty !== undefined) return { call: state => scene.applyInventory(state, command) };
    if (command.changeHp !== undefined || command.changeLevel !== undefined || command.changeClass !== undefined || command.changeState !== undefined || command.recoverAll !== undefined || command.changeSkill !== undefined || command.changeEquipment !== undefined || command.changeProfile !== undefined) return { call: state => scene.applyActor(state, command) };
    if (command.setTransparent !== undefined) return { call: () => scene.setTransparent(command.setTransparent) };
    if (command.eraseEvent) return { call: () => scene.eraseEvent() };
    // XP scripts arrive transpiled (`js`); MV/MZ scripts are JavaScript in `script` itself.
    if (command.script !== undefined && (command.js !== undefined || command.error !== undefined || command.mv === true)) return { call: async state => scene.runScript({ source: command.script, js: command.js, async: command.async === true, error: command.error }, state) };
    if (command.script !== undefined) return { call: () => scene.unsupportedCommand('script', command.script) };
    if (command.pluginCommand) return { call: state => scene.pluginCommand(command.pluginCommand, state) };
    // Convert-time unsupported marker (unmappable 122 operands, ...): warn
    // loudly and continue with the next command instead of aborting the event.
    if (command.unsupported) return { call: () => scene.unsupportedCommand('command', command.unsupported) };
    if (command.turn) return { call: () => typeof command.turn === 'object' ? scene.turnRoute(command.turn) : scene.turnPlayer(command.turn) };
    return command;
  });
  return prepared.map((entry, index) => countExecutions(entry, commands[index]));
}
