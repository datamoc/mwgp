// In-game text/number entry (RPG Maker's Scene_Name and the number-input
// window): the player picks digits and letters from lists the game itself
// draws, instead of a browser prompt() that leaves the game. Both run over
// the same dialogue seam as battles and menus (`present({ text, choices })`,
// paged by createPicker), so they are deterministic and testable.
import { createPicker } from './battle.js';

export const NAME_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ';

// Scene_NumberInput edits a fixed-width value from the most significant digit.
export async function runNumberInput({ present, digits = 1, current = 0, terms } = {}) {
  const pick = createPicker(present, terms);
  const count = Math.max(1, Math.min(8, Math.trunc(Number(digits)) || 1));
  const maximum = 10 ** count - 1;
  const initial = Math.max(0, Math.min(maximum, Math.trunc(Number(current)) || 0));
  const chosen = String(initial).padStart(count, '0').split('').map(Number);
  const rows = Array.from({ length: 10 }, (_, digit) => ({ label: String(digit), digit }));
  for (let position = 0; position < count; position++) {
    const entry = await pick(`Number: ${chosen.join('')}`, rows, { back: false, initial: chosen[position] });
    // Number input has no cancel handler in the engine; a closed dialogue
    // seam is the player's explicit dismissal, so keep the original value.
    if (!entry) return initial;
    chosen[position] = entry.digit;
  }
  return Number(chosen.join('')) || 0;
}

// Scene_Name: build the name letter by letter (Add / Delete / Done).
export async function runNameInput({ present, maxLength = 12, current = '', terms } = {}) {
  const pick = createPicker(present, terms);
  const limit = Math.max(1, Math.min(32, Math.trunc(Number(maxLength)) || 12));
  let name = String(current || '').slice(0, limit);
  const letterRows = [...NAME_LETTERS].map(ch => ({ label: ch === ' ' ? '(space)' : ch, ch }));
  for (;;) {
    const entry = await pick(`Name: ${name}_`, [
      { label: 'Add letter', action: 'add' },
      { label: 'Delete', action: 'delete' },
      { label: 'Done', action: 'done' },
    ]);
    if (!entry) return String(current || '');
    if (entry.action === 'done') return name;
    if (entry.action === 'delete') { name = name.slice(0, -1); continue; }
    if (name.length >= limit) continue;
    const letter = await pick(`Name: ${name}_`, letterRows);
    if (letter) name = (name + letter.ch).slice(0, limit);
  }
}
