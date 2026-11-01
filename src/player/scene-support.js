// Small pure helpers shared by the player scene and its method groups (scene-*.js); tools/test-player-functions.mjs pins formatTimer.

// Sprite_Timer's text: minutes unpadded, seconds zero-padded (the engine
// floors the remaining time to whole seconds). Pure so tests can pin it.
export function formatTimer(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export const SLOT_COUNT = 5;
// The browser key codes (KeyboardEvent.code) behind a Windows virtual-key code, for the keys a game plausibly reads.
export function virtualKeyCodes(vk) {
  if (vk >= 65 && vk <= 90) return [`Key${String.fromCharCode(vk)}`];
  if (vk >= 48 && vk <= 57) return [`Digit${vk - 48}`];
  if (vk >= 96 && vk <= 105) return [`Numpad${vk - 96}`];
  if (vk >= 112 && vk <= 123) return [`F${vk - 111}`];
  return ({ 8: ['Backspace'], 9: ['Tab'], 13: ['Enter', 'NumpadEnter'], 16: ['ShiftLeft', 'ShiftRight'], 17: ['ControlLeft', 'ControlRight'], 18: ['AltLeft', 'AltRight'], 27: ['Escape'], 32: ['Space'], 33: ['PageUp'], 34: ['PageDown'], 35: ['End'], 36: ['Home'], 37: ['ArrowLeft'], 38: ['ArrowUp'], 39: ['ArrowRight'], 40: ['ArrowDown'], 45: ['Insert'], 46: ['Delete'] })[vk] || [];
}

// Copies the methods of each source object onto a class prototype, as non-enumerable properties like class methods are.
export function installMethods(prototype, ...sources) {
  for (const source of sources) {
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
      Object.defineProperty(prototype, name, { ...descriptor, enumerable: false });
    }
  }
}
