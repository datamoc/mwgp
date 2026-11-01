// RM2000/2003 Control Variables / Change-operand shapes shared by the LCF
// converter (tools/convert-lcf.mjs) and its tests (tools/test-lcf.mjs).
// Kept importable on its own: this module has no filesystem side effects,
// so tests can drive controlOperand directly without running a conversion.

// RM2000/2003 stores items, weapons and armors in ONE id space (liblcf Data::items,
// Item::Type_*). The MWGP database splits them into separate tables (ids kept), so a
// command carrying a raw id classifies through this map. The converter fills it
// from the database before converting events.
export const unifiedType = new Map();
export const unifiedKind = id => {
  const type = unifiedType.get(Number(id)) || 0;
  return type === 1 ? 1 : type >= 2 && type <= 5 ? 2 : 0; // 1 weapon, 2 armor, 0 item
};
// Operands: RM2000/2003 OperateValue(operation, operandType, operand) — direct (0) or a
// variable (1). The MWGP stat commands take the same {variable} amount shape as MV.
export const amountOf = (operandType, operand) => operandType === 0 ? Number(operand || 0) : { variable: String(operand ?? 0) };

// Decode the side-effect-free scalar subset of Maniac's postfix expression
// stream. Unknown opcodes deliberately fail conversion rather than being lost.
function parseManiacExpression(words) {
  let cursor = 0;
  const read = () => {
    if (cursor >= words.length) throw new Error('truncated Maniac expression');
    return Number(words[cursor++]);
  };
  const parse = depth => {
    if (depth > 128) throw new Error('Maniac expression nesting is too deep');
    const op = read();
    if (op === 0) return { value: 0 };
    if ([1, 4].includes(op)) return { value: read() & 0xff };
    if ([2, 5].includes(op)) return { value: (read() & 0xff) | ((read() & 0xff) << 8) };
    if ([3, 6].includes(op)) {
      const bytes = [read(), read(), read(), read()].map(byte => byte & 0xff);
      return { value: bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24) };
    }
    if ([8, 9, 13, 14].includes(op)) return { ref: op, id: parse(depth + 1) };
    if (op >= 34 && op <= 44) return { op, args: [parse(depth + 1), parse(depth + 1)] };
    if (op === 19) {
      let count = read();
      if (count & 0x80) {
        const bytes = [read(), read(), read(), read()].map(byte => byte & 0xff);
        count = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24);
      }
      if (!Number.isInteger(count) || count < 0 || count > words.length - cursor) throw new Error('invalid Maniac expression array size');
      return { array: Array.from({ length: count }, () => parse(depth + 1)) };
    }
    if (op >= 24 && op <= 26) return { op, args: [parse(depth + 1)] };
    if (op >= 48 && op <= 65) return { op, args: [parse(depth + 1), parse(depth + 1)] };
    if (op === 66 || op === 67) return { op, args: [parse(depth + 1), parse(depth + 1)] };
    if (op === 72) return { op, args: [parse(depth + 1), parse(depth + 1), parse(depth + 1)] };
    if (op === 78) {
      const fn = read(), arity = read();
      const expected = { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 1, 7: 2, 8: 2, 9: 3, 10: 3, 11: 3, 12: 2, 13: 2, 14: 1, 15: 3, 16: 3, 17: 3, 18: 3, 19: 4, 20: 2, 21: 2, 22: 2 }[fn];
      if (expected === undefined || arity !== expected || (arity & 0x80) !== 0) throw new Error(`unsupported Maniac expression function ${fn}`);
      return { fn, args: Array.from({ length: arity }, () => parse(depth + 1)) };
    }
    throw new Error(`unsupported Maniac expression opcode ${op}`);
  };
  try {
    const expression = parse(0);
    return cursor === words.length ? expression : null;
  } catch { return null; }
}

// Control Variables operand (p[4] type, p[5..6] values) -> an MWGP operand shape, or
// null when no equivalent exists (Maniac-only operands/subs and event data with
// no MWGP representation).
export function controlOperand(p, context = {}) {
  const bitfieldOperand = (modeIndex, shift, valueIndex) => {
    const mode = (Number(p[modeIndex]) >>> (shift * 4)) & 0xf;
    const value = Number(p[valueIndex] || 0);
    if (mode === 0) return { value };
    if (mode === 1) return { variable: String(value) };
    if (mode === 2) return { variableVariable: String(value) };
    if (mode === 3) return { switch: String(value) };
    if (mode === 4) return { switch: String(value), indirect: true };
    return null;
  };
  const valueOperand = (modeIndex, valueIndex) => {
    const mode = Number(p[modeIndex]), value = Number(p[valueIndex] || 0);
    if (mode === 0) return { value };
    if (mode === 1) return { variable: String(value) };
    if (mode === 2) return { variableVariable: String(value) };
    if (mode === 3) return { switch: String(value) };
    if (mode === 4) return { switch: String(value), indirect: true };
    return null;
  };
  const math = (kind, selectors, multiplier, operation) => {
    const args = selectors.map(([modeIndex, shift, valueIndex]) => bitfieldOperand(modeIndex, shift, valueIndex));
    if (args.some(argument => !argument)) return null;
    return { lcfMath: { kind, args, ...(multiplier === undefined ? {} : { multiplier }), ...(operation === undefined ? {} : { operation }) } };
  };
  switch (p[4]) {
    case 0: return { value: p[5] || 0 };
    case 1: return { variable: String(p[5]) };
    case 2: return { variableVariable: String(p[5]) };
    case 3: {
      if (p.length >= 8) {
        const args = [bitfieldOperand(7, 0, 5), bitfieldOperand(7, 1, 6)];
        return args.some(argument => !argument) ? null : { lcfRandom: args };
      }
      return { random: [Math.min(p[5], p[6]), Math.max(p[5], p[6])] };
    }
    case 4: {
      if (![0, 1].includes(Number(p[6]))) return null;
      if (p.length >= 8) {
        const id = valueOperand(7, 5);
        return id ? { gameData: { kind: 'unifiedItemCount', id, equipped: p[6] === 1 } } : null;
      }
      if (p[6] === 1) return { gameData: { kind: 'equippedItemCount', id: String(p[5]) } };
      if (p[6] !== 0) return null;
      const kind = unifiedKind(p[5] || 0);
      return { gameData: { kind: kind === 1 ? 'weaponCount' : kind === 2 ? 'armorCount' : 'itemCount', id: String(p[5]) } };
    }
    case 5: { // Actor stats: Maniac also exposes id, ATB and next EXP (15-17).
      if (p[6] < 0 || p[6] > 17) return null;
      const actor = p.length >= 8 ? valueOperand(7, 5) : { value: Number(p[5] || 0) };
      return actor ? { gameData: { kind: 'actor', actor, sub: p[6] } } : null;
    }
    case 6: {
      // Event data (p[5] character, p[6] sub: 0 map id, 1 x, 2 y): only the
      // player's position exists in the vocabulary.
      // Event data: p[5] the character (10001 hero, 10005 this event, else an event id), p[6] 0 map id, 1 x, 2 y, 3 facing,
      // 4 screen x, 5 screen y. Vehicles (10002-10004) have no event record.
      if (p[6] > 5) return null;
      const selector = p.length >= 8 ? valueOperand(7, 5) : { value: Number(p[5] || 0) };
      if (!selector) return null;
      if (selector.value === undefined) return { gameData: { kind: 'event', id: selector, sub: p[6] } };
      const id = p[5] === 10001 ? 'player' : p[5] === 10005 || p[5] === 0 ? (context.eventId != null ? String(context.eventId) : 'self') : String(p[5]);
      if (id === 'player' && p[6] <= 2) return { gameData: { kind: ['mapId', 'playerX', 'playerY'][p[6]] } };
      return { gameData: { kind: 'event', id, sub: p[6] } };
    }
    case 7: {
      // "Other" reads p[5] (EasyRPG ControlVariables::Other): 0 gold, 1 first
      // timer, 2 party size, 3 saves, 4 battles, 5 wins, 6 defeats, 7 escapes,
      // 8 MIDI ticks, 9 second timer, Maniac 10/11 date/time and 12 frame count.
      // 13 (the source patch's version number) has no player equivalent.
      const kind = ['gold', 'timer', 'partySize', 'saveCount', 'battleCount', 'winCount', 'defeatCount', 'escapeCount', 'midiTicks', 'timer2', 'systemDate', 'systemTime', 'frameCount'][p[5]];
      return kind ? { gameData: { kind } } : null;
    }
    case 8: {
      // Enemy stats (RM2003): the selected troop member's live stats. The
      // RM2003 stats and Maniac-only id/ATB subs; the Maniac ValueEvalMode
      // selector for the troop index is supported too.
      if (!context.rpg2k3 || p[6] < 0 || p[6] > 9) return null;
      let index = Number(p[5] || 0);
      if (p.length >= 8) {
        const mode = Number(p[7]);
        if (mode === 1) index = { variable: String(p[5]) };
        else if (mode === 2) index = { variableVariable: String(p[5]) };
        else if (mode === 3) index = { switch: String(p[5]) };
        else if (mode === 4) index = { switch: String(p[5]), indirect: true };
        else if (mode !== 0) return null;
      }
      return { gameData: { kind: 'enemy', index, sub: p[6] } };
    }
    case 9: {
      // Maniac party member stats, indexed in the current party order. Only
      // the actor-stat surface shared with the player is represented here.
      if (p[6] < 0 || p[6] > 17) return null;
      let index = Number(p[5] || 0);
      if (p.length >= 8) {
        const mode = Number(p[7]);
        if (mode === 1) index = { variable: String(p[5]) };
        else if (mode === 2) index = { variableVariable: String(p[5]) };
        else if (mode === 3) index = { switch: String(p[5]) };
        else if (mode === 4) index = { switch: String(p[5]), indirect: true };
        else if (mode !== 0) return null;
      }
      return { gameData: { kind: 'partyActor', index, sub: p[6] } };
    }
    case 10: // Maniac Control Variables > Switch: direct id or id through a variable.
      return { switch: String(p[5] || 0), indirect: p[6] !== 0 };
    case 11: return math('pow', [[7, 0, 5], [7, 1, 6]]);
    case 12: return math('sqrt', [[7, 0, 5]], p[6] || 0);
    case 13: return math('sin', [[7, 0, 5], [7, 1, 8]], p[6] || 0);
    case 14: return math('cos', [[7, 0, 5], [7, 1, 8]], p[6] || 0);
    case 15: return math('atan2', [[8, 0, 5], [8, 1, 6]], p[7] || 0);
    case 16: return math('min', [[7, 0, 5], [7, 1, 6]]);
    case 17: return math('max', [[7, 0, 5], [7, 1, 6]]);
    case 18: return math('abs', [[6, 0, 5]]);
    case 19: return p[5] >= 1 && p[5] <= 10
      ? math('binary', [[8, 0, 6], [8, 1, 7]], undefined, p[5]) : null;
    case 20: return p[5] >= 0 && p[5] <= 5
      ? math('ternary', [[10, 0, 6], [10, 1, 7], [10, 2, 8], [10, 3, 9]], undefined, p[5]) : null;
    case 22: return math('lerp', [[5, 0, 6], [5, 1, 7], [5, 2, 8], [5, 3, 9]]);
    case 23: return math('arraySum', [[5, 0, 6], [5, 1, 7]]);
    case 24: return math('arrayMin', [[5, 0, 6], [5, 1, 7]]);
    case 25: return math('arrayMax', [[5, 0, 6], [5, 1, 7]]);
    case 21: {
      const length = Number(p[5]);
      if (!Number.isInteger(length) || length < 1 || length > p.length - 6) return null;
      const expression = parseManiacExpression(p.slice(6, 6 + length));
      return expression ? { lcfExpression: expression } : null;
    }
    default: return null;
  }
}
