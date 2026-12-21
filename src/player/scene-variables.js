// Control Variables (modifyVariable): every operand shape and operation.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { resolveGameDataOperand } from './event-commands.js';
import { rubyDivide, rubyModulo } from './scene-rules.js';

export const variableMethods = {
    async modifyVariable(state, command) {
      const { project } = this;
      const { mapEntry } = this.ctx;
      const spec = command.modifyVariable || {};
      const operandSpec = spec.operand;
      const resolveGameData = data => {
        const key = data?.kind === 'actor' ? 'actor' : ['event', 'unifiedItemCount'].includes(data?.kind) ? 'id' : 'index';
        if (!['actor', 'enemy', 'partyActor', 'event', 'unifiedItemCount'].includes(data?.kind) || !data[key] || typeof data[key] !== 'object') return data;
        const selector = data[key];
        let index = selector.value !== undefined ? Number(selector.value)
          : selector.variable !== undefined ? Number(state.game.variable(String(selector.variable)) || 0)
            : selector.variableVariable !== undefined ? Number(state.game.variable(String(state.game.variable(String(selector.variableVariable)))) || 0)
              : selector.switch !== undefined ? Number(selector.indirect
                ? state.game.variable(String(selector.switch)) : selector.switch) : 0;
        if (selector.switch !== undefined) index = state.game.switch(String(index)) ? 1 : 0;
        return { ...data, [key]: index };
      };
      const readLcfValue = value => {
        if (value?.value !== undefined) return Number(value.value) || 0;
        if (value?.variable !== undefined) return Number(state.game.variable(String(value.variable)) || 0);
        if (value?.variableVariable !== undefined) return Number(state.game.variable(String(state.game.variable(String(value.variableVariable)))) || 0);
        if (value?.switch !== undefined) {
          const id = value.indirect ? state.game.variable(String(value.switch)) : value.switch;
          return state.game.switch(String(id)) ? 1 : 0;
        }
        return 0;
      };
      const evaluateLcfExpression = expression => {
        if (expression?.value !== undefined) return Number(expression.value) | 0;
        if (expression?.ref !== undefined) {
          const id = evaluateLcfExpression(expression.id);
          const read = rawId => {
            const numericId = Math.trunc(Number(rawId) || 0);
            if (expression.ref === 8) return Number(state.game.variable(String(numericId)) || 0) | 0;
            if (expression.ref === 9) return state.game.switch(String(numericId)) ? 1 : 0;
            const indirectId = Math.trunc(Number(state.game.variable(String(numericId)) || 0)) | 0;
            if (expression.ref === 13) return Number(state.game.variable(String(indirectId)) || 0) | 0;
            if (expression.ref === 14) return state.game.switch(String(indirectId)) ? 1 : 0;
            return 0;
          };
          return Array.isArray(id) ? id.map(read) : read(id);
        }
        if (Array.isArray(expression?.array)) return expression.array.flatMap(item => {
          const value = evaluateLcfExpression(item);
          return Array.isArray(value) ? value : [value];
        });
        const scalar = value => Array.isArray(value) ? Number(value[0] || 0) : Number(value || 0);
        const clampInt32 = value => Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)));
        if (expression?.op >= 34 && expression.op <= 44) {
          const target = expression.args?.[0];
          if (![8, 9, 13, 14].includes(target?.ref)) {
            const rightSide = evaluateLcfExpression(expression.args?.[1]);
            console.warn('MWGP Maniac expression assignment has no supported variable/switch target; no value written', expression);
            return Array.isArray(rightSide) ? rightSide : [rightSide];
          }
          const rawIds = evaluateLcfExpression(target.id), ids = (Array.isArray(rawIds) ? rawIds : [rawIds]).map(id => {
            const numeric = Math.trunc(Number(id) || 0);
            return target.ref === 13 || target.ref === 14 ? Math.trunc(Number(state.game.variable(String(numeric)) || 0)) : numeric;
          });
          const rightSide = evaluateLcfExpression(expression.args?.[1]);
          const values = Array.isArray(rightSide) ? rightSide : [rightSide], assigned = [];
          for (let index = 0; index < ids.length; index++) {
            const id = ids[index], variableTarget = target.ref === 8 || target.ref === 13;
            const current = variableTarget ? Number(state.game.variable(String(id)) || 0) : state.game.switch(String(id)) ? 1 : 0;
            const operand = Number(expression.op === 34 ? (values[index] ?? 0) : (values[index] ?? values[values.length - 1] ?? 0));
            let value = operand;
            switch (expression.op) {
              case 35: value = clampInt32(current + operand); break;
              case 36: value = clampInt32(current - operand); break;
              case 37: value = clampInt32(current * operand); break;
              case 38: value = operand === 0 ? current : Math.trunc(current / operand); break;
              case 39: value = operand === 0 ? 0 : current % operand; break;
              case 40: value = current | operand; break;
              case 41: value = current & operand; break;
              case 42: value = current ^ operand; break;
              case 43: value = current << operand; break;
              case 44: value = (current >>> operand) | 0; break;
            }
            if (variableTarget) state.game.setVariable(String(id), value | 0);
            else state.game.setSwitch(String(id), value > 0);
            assigned.push(value | 0);
          }
          return assigned;
        }
        if (expression?.op === 66) {
          const start = scalar(evaluateLcfExpression(expression.args[0])), end = scalar(evaluateLcfExpression(expression.args[1]));
          const step = start <= end ? 1 : -1, values = [];
          for (let value = start; step > 0 ? value <= end : value >= end; value += step) values.push(value | 0);
          return values;
        }
        if (expression?.op === 67) {
          const values = evaluateLcfExpression(expression.args[0]), index = scalar(evaluateLcfExpression(expression.args[1]));
          return Array.isArray(values) && index >= 0 && index < values.length ? scalar(values[index]) : 0;
        }
        if (expression?.op === 64) {
          const first = scalar(evaluateLcfExpression(expression.args[0]));
          return first || scalar(evaluateLcfExpression(expression.args[1])) ? 1 : 0;
        }
        if (expression?.op === 65) {
          const first = scalar(evaluateLcfExpression(expression.args[0]));
          return first && scalar(evaluateLcfExpression(expression.args[1])) ? 1 : 0;
        }
        if (expression?.op === 72) {
          return scalar(evaluateLcfExpression(expression.args[0]))
            ? evaluateLcfExpression(expression.args[1]) : evaluateLcfExpression(expression.args[2]);
        }
        const evaluatedArgs = (expression?.args || []).map(evaluateLcfExpression).map(scalar);
        const [left = 0, right = 0, third = 0, fourth = 0] = evaluatedArgs;
        if (expression?.fn !== undefined) {
          const args = [left, right, third, fourth], [a, b, c, d] = args;
          switch (Number(expression.fn)) {
            case 0: { const low = Math.min(a, b), high = Math.max(a, b); return Math.floor(Math.random() * (high - low + 1)) + low; }
            case 1: {
              const itemId = String(b), kind = Number(project.itemKinds?.[itemId] || 0);
              const store = kind === 1 ? 'weapons' : kind >= 2 && kind <= 5 ? 'armors' : 'items';
              if (a === 0) return Number(this.rpgExtra?.[store]?.[itemId] || 0);
              if (a === 1) return (this.rpgExtra?.party || []).reduce((count, actorId) => {
                const equips = this.actorRecord(actorId).equips || {};
                return count + Object.values(equips).filter(equip => Number(equip?.id) === b && (store === 'items' ? equip?.kind !== 'weapon' && equip?.kind !== 'armor' : equip?.kind === (store === 'weapons' ? 'weapon' : 'armor'))).length;
              }, 0);
              console.warn('MWGP Maniac item expression uses an unsupported item query; reading 0', { operation: a, itemId: b }); return 0;
            }
            case 2: {
              const eventId = b === 10001 ? 'player' : b === 10005 || b === 0 ? 'self' : String(b);
              return Number(this.eventData(eventId, a) || 0);
            }
            case 3: return a === 15 ? b : Number(this.actorStat(b, a) || 0);
            case 4: return Number(this.partyActorStat(b, a) || 0);
            case 5: return Number(this.enemyStat(b, a) || 0);
            case 6: {
              const kinds = ['gold', 'timer', 'partySize', 'saveCount', 'battleCount', 'winCount', 'defeatCount', 'escapeCount', null, 'timer2', 'systemDate', 'systemTime', 'frameCount'];
              const kind = kinds[a];
              if (a === 8) return Number(this.audio?.midiTicksSync('bgm') || 0);
              return kind ? Number(resolveGameDataOperand(this.rpgExtra, { mapId: Number(mapEntry?.id) || 0 }, { kind }) || 0) : 0;
            }
            case 7: return Math.trunc(Math.pow(a, b)) | 0;
            case 8: return (a < 0 ? -1 : 1) * Math.trunc(Math.sqrt(Math.abs(a)) * b);
            case 9: case 10: {
              const angle = Math.fround(b === 0 ? a : Math.fround(a) / Math.fround(b));
              const radians = Math.fround(angle * Math.PI / 180);
              const trig = expression.fn === 9 ? Math.sin(radians) : Math.cos(radians);
              return Math.trunc(Math.fround(Math.fround(trig) * Math.fround(c)));
            }
            case 11: return Math.trunc(Math.atan2(a, b) * 180 / Math.PI * c);
            case 12: return Math.min(a, b);
            case 13: return Math.max(a, b);
            case 14: return Math.abs(a);
            case 15: return a < b ? b : a > c ? c : a;
            case 16: { const denominator = BigInt(Math.trunc(c)) || 1n; return Number(BigInt(Math.trunc(a)) * BigInt(Math.trunc(b)) / denominator); }
            case 17: return Math.trunc(a / (b || 1) * c);
            case 18: return a >= Math.min(b, c) && a <= Math.max(b, c) ? 1 : 0;
            case 19: {
              if (!d) return a;
              return Number(BigInt(Math.trunc(a)) + (BigInt(Math.trunc(b)) - BigInt(Math.trunc(a))) * BigInt(Math.trunc(c)) / BigInt(Math.trunc(d)));
            }
            case 20: case 21: case 22: {
              const start = Math.trunc(a), length = Math.max(0, Math.trunc(b));
              if (!length) return 0;
              let value = expression.fn === 21 ? Infinity : expression.fn === 22 ? -Infinity : 0;
              for (let offset = 0; offset < length; offset++) {
                const item = Number(state.game.variable(String(start + offset)) || 0);
                value = expression.fn === 20 ? value + item : expression.fn === 21 ? Math.min(value, item) : Math.max(value, item);
              }
              return expression.fn === 20 ? clampInt32(value) : value;
            }
            default: console.warn('MWGP Maniac expression function is unsupported; reading 0', expression); return 0;
          }
        }
        switch (Number(expression?.op)) {
          case 24: return -left | 0;
          case 25: return left ? 0 : 1;
          case 26: return ~left;
          case 48: return clampInt32(left + right);
          case 49: return clampInt32(left - right);
          case 50: return clampInt32(left * right);
          case 51: return right === 0 ? left : Math.trunc(left / right);
          case 52: return right === 0 ? 0 : left % right;
          case 53: return left | right;
          case 54: return left & right;
          case 55: return left ^ right;
          case 56: return left << right;
          case 57: return (left >>> right) | 0;
          case 58: return left === right ? 1 : 0;
          case 59: return left >= right ? 1 : 0;
          case 60: return left <= right ? 1 : 0;
          case 61: return left > right ? 1 : 0;
          case 62: return left < right ? 1 : 0;
          case 63: return left !== right ? 1 : 0;
          case 64: return left || right ? 1 : 0;
          case 65: return left && right ? 1 : 0;
          case 72: return left ? right : third;
          default: console.warn('MWGP Maniac expression opcode is unsupported; reading 0', expression); return 0;
        }
      };
      const evaluateLcfMath = math => {
        const args = (math.args || []).map(readLcfValue);
        const [first = 0, second = 0] = args;
        const multiplier = Number(math.multiplier || 0);
        const clampInt32 = value => Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)));
        switch (math.kind) {
          case 'pow': return Math.trunc(Math.pow(first, second));
          case 'sqrt': return (first < 0 ? -1 : 1) * Math.trunc(Math.sqrt(Math.abs(first)) * multiplier);
          case 'sin': case 'cos': {
            const angle = second === 0 ? Math.fround(first) : Math.fround(Math.fround(first) / Math.fround(second));
            const radians = Math.fround(angle * Math.PI / 180);
            const trig = math.kind === 'sin' ? Math.sin(radians) : Math.cos(radians);
            return Math.trunc(Math.fround(Math.fround(trig) * Math.fround(multiplier)));
          }
          case 'atan2': return Math.trunc(Math.atan2(first, second) * 180 / Math.PI * multiplier);
          case 'min': return Math.min(first, second);
          case 'max': return Math.max(first, second);
          case 'abs': return Math.abs(first);
          case 'binary': {
            let value;
            switch (Number(math.operation)) {
              case 1: value = first + second; break;
              case 2: value = first - second; break;
              case 3: value = first * second; break;
              case 4: value = second === 0 ? first : Math.trunc(first / second); break;
              case 5: value = second === 0 ? 0 : first % second; break;
              case 6: value = first | second; break;
              case 7: value = first & second; break;
              case 8: value = first ^ second; break;
              case 9: value = first << second; break;
              case 10: value = first >>> second; break;
              default: console.warn('MWGP LCF binary operand has an unsupported operation; reading 0', math); return 0;
            }
            return clampInt32(value);
          }
          case 'ternary': {
            const [third = 0, fourth = 0] = args.slice(2);
            const matches = [first === second, first >= second, first <= second, first > second, first < second, first !== second][Number(math.operation)];
            return matches ? third : fourth;
          }
          case 'lerp': {
            const [start = 0, end = 0, numerator = 0, denominator = 0] = args;
            if (!denominator) return start;
            const delta = BigInt(Math.trunc(end)) - BigInt(Math.trunc(start));
            return Number(BigInt(Math.trunc(start)) + delta * BigInt(Math.trunc(numerator)) / BigInt(Math.trunc(denominator)));
          }
          case 'arraySum': case 'arrayMin': case 'arrayMax': {
            const start = Math.trunc(first), length = Math.max(0, Math.trunc(second));
            if (!length) return 0;
            let value = math.kind === 'arrayMin' ? Infinity : math.kind === 'arrayMax' ? -Infinity : 0;
            for (let offset = 0; offset < length; offset++) {
              const item = Number(state.game.variable(String(start + offset)) || 0);
              if (math.kind === 'arraySum') value += item;
              else if (math.kind === 'arrayMin') value = Math.min(value, item);
              else value = Math.max(value, item);
            }
            return math.kind === 'arraySum' ? clampInt32(value) : value;
          }
          default: console.warn('MWGP LCF math operand is unsupported; reading 0', math); return 0;
        }
      };
      const operand = operandSpec?.lcfMath !== undefined
        ? evaluateLcfMath(operandSpec.lcfMath)
        : operandSpec?.lcfRandom !== undefined
          ? (() => {
            const [first, second] = (operandSpec.lcfRandom || []).map(readLcfValue);
            const low = Math.min(first, second), high = Math.max(first, second);
            return Math.floor(Math.random() * (high - low + 1)) + low;
          })()
        : operandSpec?.lcfExpression !== undefined
          ? evaluateLcfExpression(operandSpec.lcfExpression)
        : operandSpec?.variable !== undefined
        ? Number(state.game.variable(String(operandSpec.variable)) || 0)
        : operandSpec?.variableVariable !== undefined
          ? Number(state.game.variable(String(state.game.variable(String(operandSpec.variableVariable)))) || 0)
        : operandSpec?.switch !== undefined
          ? state.game.switch(String(operandSpec.indirect ? state.game.variable(String(operandSpec.switch)) : operandSpec.switch)) ? 1 : 0
        : operandSpec?.random
          ? Math.floor(Math.random() * (Number(operandSpec.random[1]) - Number(operandSpec.random[0]) + 1)) + Number(operandSpec.random[0])
          : operandSpec?.gameData
          ? operandSpec.gameData.kind === 'midiTicks'
            ? Number(await this.audio?.midiTicks('bgm') || 0)
            : resolveGameDataOperand(this.rpgExtra, { playerX: this.mover?.x ?? 0, playerY: this.mover?.y ?? 0, mapId: Number(mapEntry?.id) ?? 0, itemKinds: project.itemKinds, eventData: (id, sub) => this.eventData(id, sub), actorStat: (id, sub) => this.actorStat(id, sub), enemyStat: (index, sub) => this.enemyStat(index, sub), partyActorStat: (index, sub) => this.partyActorStat(index, sub) }, resolveGameData(operandSpec.gameData))
        : operandSpec?.script
          ? await this.evalScriptOperand(operandSpec.script, state)
          : Number(operandSpec?.value ?? operandSpec ?? 0);
      let range = Array.isArray(spec.targetRange) ? spec.targetRange.map(Number) : null;
      if (Array.isArray(spec.targetRangeVariables)) range = spec.targetRangeVariables
        .map(id => Number(state.game.variable(String(state.game.variable(String(id)))) || 0));
      if (range) { if (range[0] > range[1]) range.reverse(); if (range[0] < 1) return; }
      const indirectTarget = spec.targetVariable !== undefined
        ? Number(state.game.variable(String(state.game.variable(String(spec.targetVariable)))) || 0) : null;
      if (indirectTarget !== null && indirectTarget < 1) return;
      const rubySemantics = spec.semantics === 'ruby';
      const first = range ? range[0] : 0, last = range ? range[1] : 0;
      for (let id = first; id <= last; id++) {
        const target = range ? String(id) : String(indirectTarget ?? spec.target);
        const current = Number(state.game.variable(target) || 0);
        const value = spec.operation === 'set' ? operand
          : spec.operation === 'add' ? current + operand
            : spec.operation === 'subtract' ? current - operand
              : spec.operation === 'multiply' ? current * operand
                : spec.operation === 'divide' ? (rubySemantics ? rubyDivide(current, operand) : operand === 0 ? 0 : current / operand)
                : spec.operation === 'modulo' ? (rubySemantics ? rubyModulo(current, operand) : operand === 0 ? 0 : current % operand)
                  : spec.operation === 'bitOr' ? current | operand
                    : spec.operation === 'bitAnd' ? current & operand
                      : spec.operation === 'bitXor' ? current ^ operand
                        : spec.operation === 'shiftLeft' ? current << operand
                          : spec.operation === 'shiftRight' ? (current >>> operand) | 0 : current;
        state.game.setVariable(target, value);
      }
    },
};
