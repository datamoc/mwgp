// Which assets a list of converted commands refers to, so a map can preload exactly what its events and the common events use.
// Pure functions over the command vocabulary (tools/validate-mwgp.js); nothing here touches the scene.

// Every place a command can contain nested command arrays — if/else branches, a loop body,
// or a Show Choices command's per-choice/cancel branches — so asset collectors and
// prepareEventCommands only need to know this shape once.
export function childBlocks(command) {
  return [command.then, command.else, command.loop, ...(command.branches || []), command.cancelBranch,
    ...Object.values(command.battle?.branches || {}), ...Object.values(command.inlineStory?.passages || {}), command.shop?.transaction, command.shop?.noTransaction, command.inn?.stay, command.inn?.noStay].filter(Boolean);
}

export function collectRouteImageNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.routeImage?.image?.name) names.push(command.routeImage.image.name);
    for (const block of childBlocks(command)) names.push(...collectRouteImageNames(block));
  }
  return names;
}
export function collectActorImageNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.changeActorImages?.characterName) names.push(command.changeActorImages.characterName);
    for (const block of childBlocks(command)) names.push(...collectActorImageNames(block));
  }
  return names;
}
export function collectVehicleImageNames(commands) {
  const names = [];
  for (const command of commands || []) {
    const flag = command.systemFlag;
    if (/^vehicleImage:[012]$/.test(String(flag?.key || '')) && flag.value?.name) names.push(flag.value.name);
    for (const block of childBlocks(command)) names.push(...collectVehicleImageNames(block));
  }
  return names;
}
export function collectPortraitNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.portrait?.name) names.push(command.portrait.name);
    for (const block of childBlocks(command)) names.push(...collectPortraitNames(block));
  }
  return names;
}

export function collectPictureNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.picture?.name) names.push(command.picture.name);
    for (const block of childBlocks(command)) names.push(...collectPictureNames(block));
  }
  return names;
}

export function collectSoundNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.sound?.name) names.push(command.sound.name);
    for (const block of childBlocks(command)) names.push(...collectSoundNames(block));
  }
  return names;
}

export function collectMusicNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.playBgm?.name) names.push({ dir: 'bgm', name: command.playBgm.name });
    if (command.playBgs?.name) names.push({ dir: 'bgs', name: command.playBgs.name });
    for (const block of childBlocks(command)) names.push(...collectMusicNames(block));
  }
  return names;
}

export function collectAnimationSheetNames(commands, animations) {
  const names = [];
  for (const command of commands || []) {
    const animation = animations?.[command.animation?.animation];
    if (animation?.animation1Name) names.push(animation.animation1Name);
    if (animation?.animation2Name) names.push(animation.animation2Name);
    for (const block of childBlocks(command)) names.push(...collectAnimationSheetNames(block, animations));
  }
  return names;
}

export function collectMeNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.me?.name) names.push(command.me.name);
    for (const block of childBlocks(command)) names.push(...collectMeNames(block));
  }
  return names;
}
