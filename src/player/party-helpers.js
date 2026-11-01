// The party and its battle stand-ins: the starting equipment, the actor a new game controls, enemy records for battles, and the dialogue duel used when a project has no database.

export function findPlayerActor(project) {
  const sprite = project.playerSprite || {};
  const actors = Object.values(project.database?.actors || {});
  return Number(actors.find(actor => actor?.characterName === sprite.name && Number(actor.characterIndex) === Number(sprite.index))?.id || 1);
}

export function makeBattleEnemy(enemy) {
  const params = enemy.params || [];
  return {
    name: enemy.name || 'Ennemi',
    hp: Math.max(1, Number(params[0] || 1)),
    maxHp: Math.max(1, Number(params[0] || 1)),
    atk: Number(params[2] || 1),
    def: Number(params[3] || 0)
  };
}

export async function runBattleFallback(setup, present) {
  const { hero, enemies, canEscape, onTurn } = setup;
  await present({ text: `Un combat commence contre ${enemies.map(enemy => enemy.name).join(', ')}.` });
  for (const enemy of enemies) {
    if (enemy.appeared === false) continue;
    while (hero.hp > 0 && enemy.hp > 0) {
      const choice = await present({
        text: `${hero.name} (${hero.hp}/${hero.maxHp}) — ${enemy.name} (${enemy.hp}/${enemy.maxHp})`,
        choices: [{ text: 'Attaquer', value: 0 }, ...(canEscape ? [{ text: 'Fuir', value: 1 }] : [])]
      });
      if (Number(choice) === 1) {
        await present({ text: `${hero.name} s'enfuit.` });
        return 'escape';
      }
      const damage = Math.max(1, hero.atk - Math.floor(enemy.def / 2));
      enemy.hp = Math.max(0, enemy.hp - damage);
      await present({ text: `${hero.name} inflige ${damage} dégâts à ${enemy.name}.` });
      if (enemy.hp <= 0) {
        await present({ text: `${enemy.name} est vaincu.` });
        break;
      }
      const retaliation = Math.max(1, enemy.atk - Math.floor(hero.def / 2));
      hero.hp = Math.max(0, hero.hp - retaliation);
      if (onTurn) await onTurn();
      await present({ text: `${enemy.name} inflige ${retaliation} dégâts à ${hero.name}.` });
    }
    if (hero.hp <= 0) {
      await present({ text: `${hero.name} est vaincu.` });
      return 'lose';
    }
  }
  await present({ text: 'Victoire !' });
  return 'win';
}

// Starting equipment from a database actor row: converters store the five
// loadout ids as numbers (weapon, shield, armor, helmet, accessory), which
// become record slots 1-5; any other shape (MV objects, missing) seeds
// nothing. Pure so tests can pin it; actorRecord applies it to new records.
export function startingEquips(actor) {
  const equips = {};
  for (const [index, itemId] of (actor?.equips || []).entries()) {
    if (typeof itemId === 'number' && itemId > 0 && index < 5) equips[String(index + 1)] = { id: itemId, kind: index === 0 ? 'weapon' : 'armor' };
  }
  return equips;
}
