// (Also runs MV/MZ event scripts, which are JavaScript already: `dialect: 'mv'` swaps the
// built-ins for the MV globals ($gameSwitches, $gameMap, ...); see the end of the built-ins.)
//
// Runs the JavaScript that tools/rgss-snippet.mjs produced from the Ruby in XP/VX/Ace
// event scripts (Call Script, Conditional Branch > Script), together with the slice of
// the game's OWN Ruby library those scripts reach (manifest `rubyLibrary`, built by
// tools/rgss-library.mjs). Nothing here knows any particular game: it implements the
// standard RGSS globals and lets the game's code run on top of them.
//
// Name resolution for every free identifier in a snippet or library unit, in order:
//   1. the RGSS built-ins below ($game_switches, $game_party, Audio, rand, ...);
//   2. a unit of the game's library, transpiled and evaluated lazily on first use
//      (classes, modules, constants and top-level `def`s, including the game's
//      Interpreter class, which snippets run "inside" as `this`);
//   3. a stub that warns loudly, once per name, and evaluates to undefined.
// Never silent success, never a crashed event.
//
// Snippets run synchronously; built-ins that take time (dialogue, balloons, animations)
// are queued and awaited in order once the snippet returns, which keeps visible effects
// in call order. Library code that needs a real blocking wait (`Graphics.update` loops,
// message windows) cannot run here and degrades to the warning path.
//
// The transpiled JS comes from the game's own files at conversion time, i.e. it is the
// same trust level as the game itself. It evaluates through `new Function` + `with`
// because free identifiers must resolve against the scope above.
// State lives where the player already keeps it: switches/variables in GameState (self
// switches under the converter's `self:<map>:<event>:<ch>` key) and everything else in
// `scene.rpgExtra`, which rides through transfers and saves.

import { createRgssScreen } from './rgss-screen.js';
import { createRgssClasses, createKeyProbe } from './rgss-classes.js';

const JS_BUILTINS = new Set([
  'undefined', 'NaN', 'Infinity', 'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON',
  'Date', 'RegExp', 'Error', 'Map', 'Set', 'Symbol', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'console', 'globalThis', 'arguments', '__result', 'Promise', 'TypeError', 'RangeError'
]);
// MV's own class naming convention (Window_Base, Scene_Map, Game_Actor, ...).
const ENGINE_CLASS_NAME = /^(?:Window|Scene|Sprite|Spriteset|Game|Tilemap|Bitmap)_\w+$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

// One keyboard probe per page: RGSS `Input` reads it (see rgss-classes.js).
let keyProbe = null;
let lastMatch = null;   // Ruby's `$~`, set by String#test

// The few Ruby core methods that Ruby2JS leaves as plain method calls and that game code
// leans on everywhere. Installed once, non-enumerable, so nothing that iterates keys
// (including the rest of the player) notices them. Only defined where absent.
function installRubyCore() {
  const define = (target, name, value) => {
    if (!Object.hasOwn(target, name)) Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
  };
  const dup = function () {
    const value = this?.valueOf?.();
    if (value !== this || typeof this !== 'object') return value;
    if (Array.isArray(this)) return [...this];
    if (this instanceof Map) return new Map(this);
    if (this instanceof Set) return new Set(this);
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this);
  };
  // `Klass.singleton_class.prototype.foo = ...` aliases/defines class-level (singleton) methods; those live on the class
  // object itself here, so the singleton's prototype is the object.
  if (!Object.getOwnPropertyDescriptor(Object.prototype, 'singleton_class')) Object.defineProperty(Object.prototype, 'singleton_class', { configurable: true, enumerable: false, get() { return { prototype: this }; } });
  // Ruby Array methods with no JS counterpart (defined only when absent, so Ruby2JS's own lowerings win).
  define(Array.prototype, 'each_index', function (block) { for (let index = 0; index < this.length; index++) block(index); return this; });
  define(Array.prototype, 'each_slice', function (size, block) { const slices = []; for (let index = 0; index < this.length; index += size) slices.push(this.slice(index, index + size)); if (block) { slices.forEach(slice => block(slice)); return this; } return slices; });
  define(Array.prototype, 'each_cons', function (size, block) { const groups = []; for (let index = 0; index + size <= this.length; index++) groups.push(this.slice(index, index + size)); if (block) { groups.forEach(group => block(group)); return this; } return groups; });
  define(Array.prototype, 'compact', function () { return this.filter(value => value != null); });
  define(Array.prototype, 'uniq', function () { return [...new Set(this)]; });
  define(Array.prototype, 'take', function (count) { return this.slice(0, count); });
  define(Array.prototype, 'drop', function (count) { return this.slice(count); });
  define(Array.prototype, 'rotate', function (count = 1) { const length = this.length; if (!length) return []; const shift = ((count % length) + length) % length; return [...this.slice(shift), ...this.slice(0, shift)]; });
  define(Array.prototype, 'sample', function () { return this[Math.floor(Math.random() * this.length)]; });
  define(Array.prototype, 'shuffle', function () { const copy = [...this]; for (let index = copy.length - 1; index > 0; index--) { const other = Math.floor(Math.random() * (index + 1)); [copy[index], copy[other]] = [copy[other], copy[index]]; } return copy; });
  // Object reflection. Ruby2JS lowers `@name` to `this._name` and strips a trailing `?`/`!`, so `respond_to?` arrives as
  // `respond_to` and `instance_variable_defined?` as `instance_variable_defined`.
  const ivar = name => `_${String(name).replace(/^@/, '')}`;
  define(Object.prototype, 'instance_variable_get', function (name) { return this[ivar(name)]; });
  define(Object.prototype, 'instance_variable_set', function (name, value) { this[ivar(name)] = value; return value; });
  define(Object.prototype, 'instance_variable_defined', function (name) { return this[ivar(name)] !== undefined; });
  define(Object.prototype, 'instance_variables', function () { return Object.keys(this).filter(key => key.startsWith('_')).map(key => `@${key.slice(1)}`); });
  define(Object.prototype, 'respond_to', function (name) { const key = String(name); return this != null && (key in Object(this)); });
  define(Object.prototype, 'send', function (name, ...args) { const target = this[String(name)]; return typeof target === 'function' ? target.apply(this, args) : target; });
  define(Object.prototype, 'public_send', function (name, ...args) { return this.send(name, ...args); });
  define(Object.prototype, 'tap', function (block) { block(this); return this; });
  // `str =~ /re/` is emitted as `str.test(/re/)`.
  // It also records the match for `$~` (`$MATCH`: pre_match, post_match, groups), which the game's loops read.
  define(String.prototype, 'test', function (pattern) {
    const text = String(this);
    if (!(pattern instanceof RegExp)) { const at = text.indexOf(String(pattern)); lastMatch = at < 0 ? null : { text, index: at, groups: [String(pattern)] }; return at >= 0; }
    const flags = pattern.flags.replace('g', '').replace('y', '');
    const found = new RegExp(pattern.source, flags).exec(text);
    lastMatch = found ? { text, index: found.index, groups: [...found] } : null;
    return Boolean(found);
  });
  // `str[/re/]` (Ruby: the matched text, or nil) arrives as a property read whose key is the regexp's text ("/source/flags"): answered from the
  // String prototype's own prototype, so it runs the search and records the match for `$~`.
  if (!Object.getPrototypeOf(String.prototype)?.__mwgpRegexpIndex) {
    const parent = Object.getPrototypeOf(String.prototype);
    const hook = new Proxy(parent, {
      get(target, key, receiver) {
        if (key === '__mwgpRegexpIndex') return true;
        if (typeof key === 'string' && key.length > 2 && key.charCodeAt(0) === 47) {
          const end = key.lastIndexOf('/');
          if (end > 0 && /^[a-z]*$/.test(key.slice(end + 1))) {
            try {
              const text = String(receiver);
              const found = new RegExp(key.slice(1, end), key.slice(end + 1).replace(/[gy]/g, '')).exec(text);
              lastMatch = found ? { text, index: found.index, groups: [...found] } : null;
              return found ? found[0] : undefined;
            } catch { /* not a regexp after all */ }
          }
        }
        return Reflect.get(target, key, receiver);
      }
    });
    Object.setPrototypeOf(String.prototype, hook);
  }
  // Ruby String methods with no JS counterpart that game scripts call directly.
  define(String.prototype, 'reverse', function () { return [...String(this)].reverse().join(''); });
  define(String.prototype, 'swapcase', function () { return [...String(this)].map(char => char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()).join(''); });
  define(String.prototype, 'chomp', function (suffix) { const text = String(this); return suffix === undefined ? text.replace(/\r?\n$/, '') : text.endsWith(suffix) ? text.slice(0, text.length - suffix.length) : text; });
  define(String.prototype, 'chop', function () { return String(this).slice(0, -1); });
  define(String.prototype, 'ord', function () { return String(this).codePointAt(0) ?? 0; });
  define(String.prototype, 'each_char', function (block) { const chars = [...String(this)]; if (block) { chars.forEach(char => block(char)); return this; } return chars; });
  // Ruby String/Numeric conversions that Ruby2JS leaves as method calls.
  define(String.prototype, 'to_i', function (base = 10) { const value = parseInt(String(this).replace(/_/g, ''), base); return Number.isNaN(value) ? 0 : value; });
  define(String.prototype, 'to_f', function () { const value = parseFloat(String(this)); return Number.isNaN(value) ? 0 : value; });
  define(String.prototype, 'to_s', function () { return String(this); });
  define(String.prototype, 'to_sym', function () { return String(this); });
  define(Number.prototype, 'to_i', function () { return Math.trunc(this); });
  define(Number.prototype, 'to_f', function () { return Number(this); });
  define(Number.prototype, 'to_s', function (base = 10) { return this.toString(base); });
  define(Number.prototype, 'clamp', function (min, max) { return Math.min(Math.max(Number(this), min), max); });
  // Integer#even? / odd? / zero? / positive? / negative?: Ruby2JS strips the `?` and reads the name as a property (`n.even`), which is
  // undefined on a JS number and so always falsy. Accessors give the predicates their value.
  for (const [name, test] of [['even', n => n % 2 === 0], ['odd', n => Math.abs(n % 2) === 1], ['zero', n => n === 0], ['positive', n => n > 0], ['negative', n => n < 0]]) {
    if (!Object.getOwnPropertyDescriptor(Number.prototype, name)) Object.defineProperty(Number.prototype, name, { configurable: true, enumerable: false, get() { return test(Number(this)); } });
  }
  // Integer#digits(base = 10): the digits, least significant first. A paren-less `n.digits` is a property read, `n.digits(2)` a call: the
  // accessor hands back a list that can also be called with the base.
  if (!Object.getOwnPropertyDescriptor(Number.prototype, 'digits')) {
    const integerDigits = (value, base = 10) => { let rest = Math.abs(Math.trunc(Number(value))); if (rest === 0) return [0]; const out = []; while (rest > 0) { out.push(rest % base); rest = Math.floor(rest / base); } return out; };
    Object.defineProperty(Number.prototype, 'digits', {
      configurable: true, enumerable: false,
      get() {
        const value = Number(this), list = integerDigits(value);
        return new Proxy(base => integerDigits(value, base), {
          get: (target, key) => key === 'call' || key === 'apply' || key === 'bind' ? Reflect.get(target, key) : typeof list[key] === 'function' ? list[key].bind(list) : list[key],
          has: (_, key) => key in list,
          getPrototypeOf: () => Array.prototype
        });
      }
    });
  }
  // `disposed?` on an object that never had a disposable resource (a game wrapper around the inert display layer).
  define(Object.prototype, 'disposed', function () { return false; });
  // Hash#keys / #values as properties (Ruby2JS reads a Hash's `.keys` without a call): accessors on Object.prototype, so
  // Array and Map keep their own `keys()`/`values()` methods; assigning an own `keys`/`values` field still works.
  for (const name of ['keys', 'values']) {
    if (!Object.getOwnPropertyDescriptor(Object.prototype, name)) {
      Object.defineProperty(Object.prototype, name, {
        configurable: true, enumerable: false,
        get() { return callableList(name === 'keys' ? Object.keys(this) : Object.values(this)); },
        set(value) { Object.defineProperty(this, name, { value, writable: true, configurable: true, enumerable: true }); }
      });
    }
  }
  // Hash#include? (key membership); Array and String keep their own `includes`.
  define(Object.prototype, 'includes', function (key) { return Object.prototype.hasOwnProperty.call(this, key); });
  // Hash#map / #each_pair over a plain object (a Ruby Hash): the block receives [key, value] pairs. Arrays, Maps and Sets
  // keep their own `map`.
  define(Object.prototype, 'map', function (block) { return Object.entries(this).map(block); });
  define(Object.prototype, 'each_pair', function (block) { Object.entries(this).forEach(([key, value]) => block(key, value)); return this; });
  // Object#method(:name): a callable bound to the receiver (Ruby's Method object), `name` read as a symbol.
  define(Object.prototype, 'method', function (name) {
    const key = String(name);
    const fn = this[key] ?? this[key.replace(/[?!]$/, '')];
    if (typeof fn !== 'function') throw new Error(`NameError: undefined method '${key}' for ${this?.constructor?.name ?? typeof this}`);
    return fn.bind(this);
  });
  // Object#equal?(other) (identity, `?` stripped from names).
  define(Object.prototype, 'equal', function (other) { return this === other; });
  // String#squeeze: runs of the same character collapse to one (only the characters given, when there are some).
  define(String.prototype, 'squeeze', function (...sets) { const chars = sets.join(''); return String(this).replace(/(.)+/gs, (run, char) => (!chars || chars.includes(char) ? char : run)); });
  // Hash#select / #filter / #reject over a plain object: the block receives (key, value) and the result is a Hash again.
  const pickEntries = (hash, block, keep) => Array.isArray(hash) ? hash.filter((item, index) => Boolean(block(item, index)) === keep) : Object.fromEntries(Object.entries(hash).filter(([key, value]) => Boolean(block(key, value)) === keep));
  define(Object.prototype, 'select', function (block) { return pickEntries(this, block, true); });
  define(Object.prototype, 'filter', function (block) { return pickEntries(this, block, true); });
  define(Object.prototype, 'reject', function (block) { return pickEntries(this, block, false); });
  // Hash#clear (a Ruby Hash is a plain object here; Array/Map/Set keep their own clear).
  define(Object.prototype, 'clear', function () { for (const key of Object.keys(this)) delete this[key]; return this; });
  define(Array.prototype, 'clear', function () { this.length = 0; return this; });
  define(Array.prototype, 'replace', function (other) { this.length = 0; this.push(...other); return this; });
  define(Array.prototype, 'delete', function (value) { let found = null; for (let index = this.length - 1; index >= 0; index--) if (this[index] === value) { found = this.splice(index, 1)[0]; } return found; });
  define(Array.prototype, 'insert', function (index, ...values) { this.splice(index < 0 ? this.length + index + 1 : index, 0, ...values); return this; });
  define(Array.prototype, 'flatten', function (depth = Infinity) { return this.flat(depth); });
  define(Array.prototype, 'sum', function (start = 0) { return this.reduce((total, value) => total + value, start); });
  define(Array.prototype, 'first', function (count) { return count === undefined ? this[0] : this.slice(0, count); });
  define(Array.prototype, 'last', function (count) { return count === undefined ? this[this.length - 1] : this.slice(Math.max(0, this.length - count)); });
  define(Array.prototype, 'min', function () { return this.length ? this.reduce((low, value) => (value < low ? value : low)) : null; });
  define(Array.prototype, 'max', function () { return this.length ? this.reduce((high, value) => (value > high ? value : high)) : null; });
  define(Array.prototype, 'count', function (match) { return match === undefined ? this.length : typeof match === 'function' ? this.filter(match).length : this.filter(value => value === match).length; });
  define(Array.prototype, 'delete_at', function (index) { const at = index < 0 ? this.length + index : index; if (at < 0 || at >= this.length) return null; return this.splice(at, 1)[0]; });
  define(Array.prototype, 'delete_if', function (block) { for (let index = this.length - 1; index >= 0; index--) if (block(this[index])) this.splice(index, 1); return this; });
  define(Object.prototype, 'dup', dup);
  define(Object.prototype, 'clone', dup);
  // Ruby code uses Object#defined? to probe optional methods and properties.
  // Ruby2JS lowers that probe to .defined(name); keep it side-effect-light
  // and compatible with the module/object proxies used by the browser shim.
  define(Object.prototype, 'defined', function (name) {
    if (name == null) return false;
    const key = String(name).replace(/^:/, '');
    if (key in Object(this)) return true;
    try { return this?.[key] !== undefined; } catch { return false; }
  });
  define(String.prototype, 'tr', function (from, to) {
    const source = String(from ?? ''), target = String(to ?? '');
    if (!source) return String(this);
    const chars = [...source], replacements = [...target];
    const table = new Map(chars.map((char, index) => [char, replacements[Math.min(index, Math.max(0, replacements.length - 1))] ?? '']));
    return [...String(this)].map(char => table.has(char) ? table.get(char) : char).join('');
  });
  define(String.prototype, 'capitalize', function () {
    const value = String(this);
    return value.length ? value[0].toUpperCase() + value.slice(1).toLowerCase() : value;
  });
  const nativeReplaceAll = String.prototype.replaceAll;
  const rubyReplaceAll = function (search, replacement) {
    // Ruby's gsub is global even when the source regex has no `g` flag;
    // Ruby2JS commonly lowers it to JavaScript replaceAll, which otherwise
    // throws for a non-global RegExp.
    if (search instanceof RegExp && !search.global) search = new RegExp(search.source, `${search.flags}g`);
    return nativeReplaceAll.call(String(this), search, replacement);
  };
  Object.defineProperty(String.prototype, 'replaceAll', { configurable: true, writable: true, value: rubyReplaceAll });
  // Ruby libraries sometimes receive path-like values from engine-owned records
  // whose JS representation is not a primitive string. Ruby2JS lowers gsub to
  // replaceAll, so retain the string conversion Ruby's path helpers expect.
  define(Object.prototype, 'replaceAll', rubyReplaceAll);
  // Module reflection used by "define only if missing" hotfix idioms.
  define(Function.prototype, 'method_defined', function (name) { return typeof this.prototype?.[name] === 'function'; });
  define(Function.prototype, 'private_method_defined', () => false);
  define(Function.prototype, 'instance_method', function (name) { return this.prototype?.[name]; });
  // Ruby Module#const_defined? is used by libraries to probe optional engine
  // constants before selecting an implementation. Modules are plain objects or
  // classes in the transpiled runtime; honour own/inherited lookup accordingly.
  define(Object.prototype, 'const_defined', function (name, inherit = true) {
    const key = String(name).replace(/^:/, '');
    // Top-level snippets execute with a Proxy scope whose `has` trap resolves
    // every free identifier. Constant presence must inspect actual bindings,
    // or every guarded constant appears to exist and remove_const then fails.
    if (Object.prototype.hasOwnProperty.call(this, key)) return true;
    if (!inherit) return false;
    let parent = Object.getPrototypeOf(this);
    while (parent && parent !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(parent, key)) return true;
      parent = Object.getPrototypeOf(parent);
    }
    return false;
  });
  define(Object.prototype, 'remove_const', function (name) {
    const key = String(name).replace(/^:/, '');
    if (!Object.prototype.hasOwnProperty.call(this, key)) throw new ReferenceError(`constant ${key} is not defined`);
    const value = this[key];
    delete this[key];
    return value;
  });
  // Ruby2JS emits frozen Hash literals as Object.freeze({...}) and later
  // lowers Hash#each to `for ... of`. Install the iterator before freezing so
  // the resulting constant remains immutable but iterable.
  const nativeFreeze = Object.freeze;
  if (!nativeFreeze.__mwgpRubyHashFreeze) {
    const freeze = value => nativeFreeze(installRubyHashIterator(value));
    Object.defineProperty(freeze, '__mwgpRubyHashFreeze', { value: true });
    Object.freeze = freeze;
  }
}

function installRubyHashIterator(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.hasOwn(value, Symbol.iterator)) return value;
  // Ruby2JS lowers `hash.keys` to a property access in a few generated
  // library units (e.g. constant token tables). Read live, not snapshotted:
  // registry hashes (GameData::X::DATA) are empty at load and fill later from
  // boot statements; frozen Hash literals never mutate, so both read the same.
  if (!Object.hasOwn(value, 'keys')) Object.defineProperty(value, 'keys', {
    configurable: true,
    get() { return callableList(Object.keys(this)); },
    enumerable: false
  });
  for (const name of ['length', 'size']) {
    if (!Object.hasOwn(value, name)) Object.defineProperty(value, name, { configurable: true, enumerable: false, get() { return Object.keys(this).length; } });
  }
  Object.defineProperty(value, Symbol.iterator, {
    configurable: true,
    value: function* () {
      for (const [key, entry] of Object.entries(this)) {
        let rubyKey = key;
        if (key.startsWith('/') && key.lastIndexOf('/') > 0) {
          const slash = key.lastIndexOf('/');
          try { rubyKey = new RegExp(key.slice(1, slash), key.slice(slash + 1)); } catch { /* ordinary string key */ }
        }
        yield [rubyKey, entry];
      }
    }
  });
  return value;
}

// Ruby Hash literals are emitted by the vendored Ruby2JS build as plain
// objects, while Hash#each is emitted as `for ... of hash`. Add the iterator
// lazily to plain objects exported by a library unit so both ordinary hashes
// and hashes whose keys were Ruby regular expressions behave like Ruby.
function adaptRubyHash(value, seen = new Set()) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return value;
  seen.add(value);
  if (typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype) installRubyHashIterator(value);
  // Module/class exports contain getters (Ruby2JS represents paren-less
  // methods as accessors). Inspect descriptors instead of reading them: eager
  // getter evaluation would execute game code while merely loading a unit and
  // can create initialization cycles or throw on missing shim state.
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ('value' in descriptor) adaptRubyHash(descriptor.value, seen);
  }
  return value;
}

// The MV core (rpg_core.js) extends native prototypes; plugins call these freely.
// Installed once, non-enumerable, only where absent.
function installMvCore() {
  const define = (target, name, value) => {
    if (!Object.hasOwn(target, name)) Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
  };
  define(Number.prototype, 'clamp', function (min, max) { return Math.min(Math.max(this, min), max); });
  define(Number.prototype, 'mod', function (n) { return ((this % n) + n) % n; });
  define(Number.prototype, 'padZero', function (length) { return String(this).padZero(length); });
  define(String.prototype, 'padZero', function (length) { let text = String(this); while (text.length < length) text = '0' + text; return text; });
  define(String.prototype, 'contains', function (text) { return this.includes(text); });
  define(String.prototype, 'format', function (...args) { return this.replace(/%([0-9]+)/g, (_, index) => args[Number(index) - 1]); });
  define(Array.prototype, 'contains', function (element) { return this.includes(element); });
  define(Array.prototype, 'equals', function (array) { return Array.isArray(array) && this.length === array.length && this.every((value, index) => value === array[index]); });
  define(Array.prototype, 'clone', function () { return this.slice(0); });
  define(Math, 'randomInt', max => Math.floor(max * Math.random()));
}

// The list a Hash's `keys` / `values` answers: Ruby2JS emits both `h.keys` and `h.keys()`, so it reads as the array and can also be called.
function callableList(list) {
  return new Proxy(() => list, {
    get: (target, key) => key === 'call' || key === 'apply' || key === 'bind' ? Reflect.get(target, key) : typeof list[key] === 'function' ? list[key].bind(list) : list[key],
    has: (_, key) => key in list,
    getPrototypeOf: () => Array.prototype
  });
}

// Ruby's Kernel#format: %[flags -+ 0#][width][.precision]type, type in s d i u f e g x X o b B c p, %% literal, and the hash forms
// %<name>d / %{name}. Ruby rounds %d of a float down (floor), unlike JS toFixed.
// Ruby2JS emits a `module M` nested in `class C` as a sibling `const M = (() => { ... })()` after the class, while the
// game reaches it as `C.M` (`SpriteWindow::CompatBits`). Where the unit uses `C.M` and never assigns it, attach it.
export function attachNestedModules(js) {
  const classes = [...js.matchAll(/^class ([A-Z]\w*)\b/gm)].map(match => match[1]);
  let out = js;
  for (const [, name] of js.matchAll(/^const ([A-Z]\w*) = \(\(\) => \{/gm))
    for (const owner of classes)
      if (owner !== name && new RegExp(`\\b${owner}\\.${name}\\b`).test(js) && !new RegExp(`\\b${owner}\\.${name}\\s*=[^=]`).test(js)) out += `;\n${owner}.${name} = ${name};`;
  return out;
}

export function rubyFormat(template, args) {
  const named = args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] : null;
  let next = 0;
  return String(template ?? '').replace(/%(?:\{(\w+)\}|(?:<(\w+)>)?([-+ 0#]*)(\*|\d+)?(?:\.(\d+))?([sdiufeEgGxXobBcp%]))/g, (match, braced, key, flags = '', width, precision, type) => {
    if (type === '%') return '%';
    let value = braced !== undefined ? named?.[braced] : key !== undefined ? named?.[key] : args[next++];
    if (braced !== undefined) return String(value ?? '');
    let text;
    switch (type) {
      case 'd': case 'i': case 'u': { const number = Math.floor(Number(value ?? 0)); text = String(Math.abs(number)); if (precision) text = text.padStart(Number(precision), '0'); text = (number < 0 ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') + text; break; }
      case 'f': { const number = Number(value ?? 0); text = Math.abs(number).toFixed(precision === undefined ? 6 : Number(precision)); text = (number < 0 ? '-' : flags.includes('+') ? '+' : '') + text; break; }
      case 'e': case 'E': { text = Number(value ?? 0).toExponential(precision === undefined ? 6 : Number(precision)).replace(/e([+-])(\d)$/, 'e$10$2'); if (type === 'E') text = text.toUpperCase(); break; }
      case 'g': case 'G': text = String(Number(value ?? 0)); break;
      case 'x': text = Math.floor(Number(value ?? 0)).toString(16); if (flags.includes('#')) text = '0x' + text; break;
      case 'X': text = Math.floor(Number(value ?? 0)).toString(16).toUpperCase(); if (flags.includes('#')) text = '0X' + text; break;
      case 'o': text = Math.floor(Number(value ?? 0)).toString(8); break;
      case 'b': case 'B': text = Math.floor(Number(value ?? 0)).toString(2); break;
      case 'c': text = typeof value === 'number' ? String.fromCodePoint(value) : String(value ?? '')[0] ?? ''; break;
      case 'p': text = JSON.stringify(value); break;
      default: text = String(value ?? ''); if (precision !== undefined) text = text.slice(0, Number(precision));
    }
    const size = width === '*' ? Number(args[next++] ?? 0) : Number(width || 0);
    if (text.length >= size) return text;
    if (flags.includes('-')) return text.padEnd(size);
    if (flags.includes('0') && 'diufeEgGxXobB'.includes(type)) { const sign = /^[-+ ]/.test(text) ? text[0] : ''; return sign + text.slice(sign.length).padStart(size - sign.length, '0'); }
    return text.padStart(size);
  });
}

// Ruby's `slice!` on a String (emitted as `.splice`, rewritten to `__splice`): the removed
// piece is returned and the variable reassigned; an Array is spliced in place. Besides the
// start/length pair the game's word-wrap loop passes a regexp with a capture index
// (`slice!(/re/, 1)`), which deletes the whole leftmost match and returns the capture.
export function rubySliceBang(target, assign, ...args) {
  if (Array.isArray(target)) return target.splice(...args);
  const text = String(target ?? '');
  const cut = (at, length, out) => { assign(text.slice(0, at) + text.slice(at + length)); return out; };
  const [first, second] = args;
  if (first instanceof RegExp) {
    const plain = first.global || first.sticky ? new RegExp(first.source, [...first.flags].filter(flag => flag !== 'g' && flag !== 'y').join('')) : first;
    const match = text.match(plain);
    if (!match) return null;
    const at = match.index ?? 0, whole = match[0] ?? '';
    const out = typeof second === 'number' ? (match[second] ?? null) : typeof second === 'string' ? (match.groups?.[second] ?? null) : whole;
    return cut(at, whole.length, out);
  }
  if (typeof first === 'string') {
    const at = text.indexOf(first);
    return at < 0 ? null : cut(at, first.length, first);
  }
  const from = first < 0 ? Math.max(0, text.length + first) : first;
  const count = second === undefined ? 1 : second;
  return cut(from, count, text.slice(from, from + count));
}

// Something the game can run as a scene: an object with a main loop.
export function isGameSceneInstance(value) {
  return Boolean(value && typeof value === 'object' && typeof value.main === 'function');
}

export function createRgssRuntime(scene, { mapId, mapEvents = [], mapSize = {}, library = null, pluginLibrary = null, rubyData = null, fileIndex = null, textFiles = null, dialect = 'rgss' } = {}) {
  const debugRuby = typeof location !== 'undefined' && new URLSearchParams(location.search).get('debugRuby') === '1';
  if (dialect === 'rgss') installRubyCore();
  if (dialect === 'mv') installMvCore();
  const warned = new Set();
  const deferredMixins = [];
  const applyMixin = (target, descriptors) => {
    if (!target || !descriptors) return false;
    for (const key of Reflect.ownKeys(descriptors)) {
      if (Object.prototype.hasOwnProperty.call(target, key)) continue;
      let descriptor = descriptors[key];
      // A module that defines only `def x=(v)` leaves `x` readable through the including class's ancestors in Ruby; a JS accessor with
      // just a setter would shadow the inherited getter and make every read `undefined`, so the inherited reader is carried over.
      if (descriptor.set && !descriptor.get) {
        for (let up = Object.getPrototypeOf(target); up; up = Object.getPrototypeOf(up)) {
          const inherited = Object.getOwnPropertyDescriptor(up, key);
          if (inherited) { if (inherited.get) descriptor = { ...descriptor, get: inherited.get }; break; }
        }
      }
      Object.defineProperty(target, key, descriptor);
    }
    return true;
  };
  const flushDeferredMixins = () => {
    for (let index = deferredMixins.length - 1; index >= 0; index--) {
      const [target, resolve] = deferredMixins[index];
      let descriptors;
      try { descriptors = resolve(); } catch { /* the referenced Ruby module may still be loading */ }
      if (applyMixin(target, descriptors)) deferredMixins.splice(index, 1);
    }
  };
  const warnOnce = (name, detail) => {
    if (warned.has(name)) return;
    warned.add(name);
    console.warn(`MWGP RGSS script call "${name}" is not implemented and was skipped`, detail ?? '');
  };
  const rgss = () => (scene.rpgExtra.rgss ||= { data: {} });

  let queue = null;
  let current = { state: null, event: null };
  const later = (name, thunk) => {
    if (!queue) return warnOnce(`${name} (needs a wait; unavailable inside a condition)`);
    queue.push(thunk);
  };

  // Callable placeholder: `Thing.method(args)` and deeper chains all funnel into one warning.
  const stub = path => new Proxy(function () {}, {
    get: (_, key) => key === Symbol.toPrimitive ? () => 0 : typeof key === 'symbol' ? undefined : stub(`${path}.${key}`),
    // An unknown helper handed a block (`with_forced_z { ... }`, `each_x { ... }`) is far more often a wrapper than a
    // no-op: skipping the block would silently drop its body, so it runs once, still warning that the helper is unknown.
    apply: (_, __, args) => { warnOnce(path, debugRuby ? new Error(`unsupported Ruby call ${path}`).stack : undefined); const block = args.find(argument => typeof argument === 'function'); return block ? block() : undefined; },
    construct: () => { warnOnce(`new ${path}`, debugRuby ? new Error(`unsupported Ruby constructor ${path}`).stack : undefined); return {}; },
    set: () => { warnOnce(`${path}=`); return true; }
  });

  // Free-form RGSS object ($game_temp, $game_system, ...): reads and writes just
  // persist under the object's name, so game code that stashes flags there works.
  // Methods the game's own class defines but this shim does not are borrowed from that class's
  // prototype (`className`), bound to the shim object, so game helpers such as
  // Game_Event#setTempSwitchOn run against the shim's state.
  // A shim object that borrows the game's methods never ran the game's `initialize`, so the instance variables those
  // methods read (`@tone`, `@pictures`, ...) would be missing: run the constructor once on a scratch instance and copy
  // the values it set (only the ones not stored yet).
  const seeded = new Set();
  const seedInstanceVariables = (name, Class, receiver, target) => {
    if (seeded.has(name)) return;
    seeded.add(name);
    try {
      const instance = new Class();
      for (const [key, value] of Object.entries(instance)) if (!(key in target) && rgss().data[`${name}.${key}`] === undefined) receiver[key] = value;
    } catch { /* a constructor that needs the engine: the methods that need its variables fail loudly as before */ }
  };
  const openObject = (name, extras = {}, className = null, unknownMethods = false) => new Proxy(extras, {
    get: (target, key, receiver) => {
      if (typeof key === 'symbol') return undefined;
      if (key in target) return target[key];
      const stored = rgss().data[`${name}.${key}`];
      if (stored !== undefined) {
        // A stored value under a name the game calls as a method (the
        // converter forces parens for known method names, including plain
        // value readers like `memorized_bgm`): the stored value shadows the
        // borrowed reader, so answer as a callable reader like game
        // instances do and `x()` keeps working after `x = value`.
        if (typeof stored !== 'function' && typeof key === 'string' && !key.startsWith('_') && callableMethods.has(key)) return () => stored;
        return stored;
      }
      const Class = className ? unit(className) : null;
      const descriptor = Class?.prototype ? Object.getOwnPropertyDescriptor(Class.prototype, key) : undefined;
      if (descriptor) {
        seedInstanceVariables(name, Class, receiver, target);
        if (typeof descriptor.get === 'function') return descriptor.get.call(receiver);
        if (typeof descriptor.value === 'function') return descriptor.value.bind(receiver);
      }
      const borrowed = Class?.prototype?.[key];
      if (typeof borrowed === 'function') { seedInstanceVariables(name, Class, receiver, target); return borrowed.bind(receiver); }
      return unknownMethods && !key.startsWith('_') ? stub(`${name}.${key}`) : undefined;
    },
    set: (target, key, value) => {
      if (key in target && Object.getOwnPropertyDescriptor(target, key)?.set) target[key] = value;
      else rgss().data[`${name}.${key}`] = value;
      return true;
    }
  });

  // A paren-less zero-arg read compiles to a call when the game `def`s that name and to a
  // property read otherwise (see tools/rgss-library.mjs); expose the same shape.
  const definedMethods = new Set(library?.methods || []);
  // Names the converter always reads as properties (JS-native members: `keys`, `length`, `map`, ...), even when the game defines a
  // method of that name: never wrapped as callable readers.
  const NATIVE_PROPERTY_NAMES = new Set(['length', 'size', 'map', 'filter', 'find', 'findIndex', 'includes', 'indexOf', 'lastIndexOf', 'slice', 'join', 'concat', 'reverse', 'sort', 'forEach', 'keys', 'values', 'entries', 'toString', 'valueOf', 'state']);
  // Ruby's `[]`/`[]=` operator names: some unrelated class in the game defines them for real (a hash-like class), which
  // put them in the global `definedMethods` set. But that set answers "does *some* class define this name", not "does
  // *this* object" — and `[]='s own dedicated redirect (below) already checks the actual receiver. Treating `[]`/`[]=`
  // as ordinary callable-reader names on top of that made ANY plain field write on ANY unrelated object look, from the
  // generic "does this look like a method" checks, like it had a real `[]=` to redirect through, corrupting the write.
  const OPERATOR_NAMES = new Set(['[]', '[]=']);
  const callableMethods = new Set([...definedMethods].filter(name => !NATIVE_PROPERTY_NAMES.has(name) && !OPERATOR_NAMES.has(name)));
  // One browser frame: resolves on the next animation frame. A loop that never awaits it (an unlifted sync spin)
  // trips the counter, which only a real frame boundary resets.
  let framesSpun = 0;
  // Graphics.frame_count: the frames the browser has shown since the page began (a script may reset it by assigning).
  let graphicsFrames = 0, graphicsFrameOffset = 0;
  // System.delta: the seconds the last frame took (what the game's own animations and text speed scale by).
  let frameDelta = 1 / 60, lastFrameStamp = 0;
  const stampFrame = () => { const now = typeof performance !== 'undefined' ? performance.now() : Date.now(); if (lastFrameStamp) frameDelta = Math.min(0.1, Math.max(0, (now - lastFrameStamp) / 1000)); lastFrameStamp = now; };
  const nextFrame = who => {
    if (++framesSpun > 4000) { framesSpun = 0; throw new Error(`MWGP: this script spins on ${who} without yielding a frame (it could not be made async); skipped`); }
    return resumeAfter(new Promise(resolve => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => { framesSpun = 0; graphicsFrames++; stampFrame(); resolve(); }) : setTimeout(() => { framesSpun = 0; graphicsFrames++; resolve(); }, 16))));
  };
  // Scripts that wait interleave, and `current`/`queue` are shared: a wait remembers the caller's context (taken when the
  // wait starts, while that script is the one running) and puts it back when the script resumes.
  const resumeAfter = promise => {
    const context = { current, queue };
    return promise.then(value => { current = context.current; queue = context.queue; return value; });
  };
  const reader = (name, read) => definedMethods.has(name) ? read : read();

  const eventById = id => mapEvents.find(event => String(event.id) === String(id));
  const character = id => {
    const numeric = Number(id);
    const isPlayer = numeric === -1 || id === 'player';
    const position = () => isPlayer ? { x: scene.mover?.x ?? 0, y: scene.mover?.y ?? 0 } : (eventById(id) || { x: 0, y: 0 });
    const target = isPlayer ? -1 : numeric;
    const direction = () => ({ up: 8, right: 6, down: 2, left: 4 }[isPlayer ? scene.facing : (eventById(id)?.facing || 'down')] || 2);
    return openObject(`character:${target}`, {
      _target: isPlayer ? 'player' : `event:${id}`,
      get id() { return reader('id', () => target); },
      get x() { return reader('x', () => position().x); },
      get y() { return reader('y', () => position().y); },
      get direction() { return reader('direction', direction); },
      // The ivars the game's Game_Character/Game_Event methods read.
      get _id() { return target; }, get _map_id() { return mapId; }, get map_id() { return reader('map_id', () => mapId); },
      get _x() { return position().x; }, get _y() { return position().y; }, get _direction() { return direction(); },
      // Game_Character#map: the map the character is on, the game's `$game_map` here (`terrain_tag`, `passable?`, ... run on it).
      get map() { return dialectBuiltins().$game_map; },
      // Balloon/animation ids are how VX/Ace scripts trigger those effects.
      // The graphic a game assigns to its player (`$game_player.character_name = "walk"`): the scene redraws the player from it.
      get character_name() { return reader('character_name', () => isPlayer ? (scene.playerCharacterName ?? '') : (eventById(id)?.image?.name ?? '')); },
      set character_name(value) { if (isPlayer) later('character_name=', () => scene.setPlayerCharacter?.(String(value ?? ''))); },
      set balloon_id(value) { if (value) later('balloon_id=', () => scene.showBalloon({ target, balloon: Number(value), wait: true })); },
      set animation_id(value) { if (value) later('animation_id=', () => scene.playAnimation({ target, animation: Number(value), wait: false })); }
    }, isPlayer ? 'Game_Player' : 'Game_Event');
  };
  const currentEventId = () => current.event?.id;

  const keyed = (get, set) => new Proxy({}, {
    get: (_, key) => typeof key === 'symbol' ? undefined : get(String(key)),
    set: (_, key, value) => { set(String(key), value); return true; }
  });
  // Ruby `$game_self_switches[[map, event, 'A']]` stringifies its array key to "map,event,A".
  const selfKey = key => { const [map, event, ch] = key.split(','); return `self:${map}:${event}:${ch}`; };

  const inventory = kind => keyed(
    id => scene.rpgExtra[kind][id] || 0,
    (id, value) => { if (value > 0) scene.rpgExtra[kind][id] = value; else delete scene.rpgExtra[kind][id]; }
  );
  const party = {
    get gold() { return reader('gold', () => scene.rpgExtra.gold); },
    gain_gold: amount => { scene.rpgExtra.gold = Math.max(0, scene.rpgExtra.gold + Number(amount)); },
    lose_gold: amount => { scene.rpgExtra.gold = Math.max(0, scene.rpgExtra.gold - Number(amount)); },
    gain_item: (id, amount = 1) => { const items = scene.rpgExtra.items; items[id] = Math.max(0, (items[id] || 0) + Number(amount)); if (!items[id]) delete items[id]; },
    lose_item: (id, amount = 1) => party.gain_item(id, -Number(amount)),
    item_number: id => scene.rpgExtra.items[id] || 0,
    get actors() { return reader('actors', () => scene.rpgExtra.party.map(id => ({ id }))); }
  };

  // RGSS `Audio` module (XP/VX/Ace; volume and pitch default to 100, fades are in milliseconds).
  const rgssAudio = {
    bgm_play: (name, volume = 100, pitch = 100, pos = 0) => scene.audio?.playBgm({ name, volume, pitch, pos }),
    bgs_play: (name, volume = 100, pitch = 100, pos = 0) => scene.audio?.playBgs({ name, volume, pitch, pos }),
    me_play: (name, volume = 100, pitch = 100) => scene.audio?.playMe({ name, volume, pitch }),
    se_play: (name, volume = 100, pitch = 100) => scene.audio?.playSe({ name, volume, pitch }),
    bgm_stop: () => scene.audio?.stopBgm(), bgs_stop: () => scene.audio?.stopBgs(), me_stop: () => scene.audio?.stopMe(), se_stop: () => scene.audio?.stopSe(),
    bgm_fade: ms => scene.audio?.fadeOutBgm(Number(ms) / 1000), bgs_fade: ms => scene.audio?.fadeOutBgs(Number(ms) / 1000), me_fade: () => scene.audio?.stopMe(),
    bgm_pos: () => scene.audio?.currentTrack('bgm')?.pos ?? 0, bgs_pos: () => scene.audio?.currentTrack('bgs')?.pos ?? 0
  };

  // The current map as RGSS objects: a `Table` of tile ids (z-major like the manifest) and the tileset's passage,
  // priority and terrain-tag tables, built once on first use.
  let mapModelCache = null;
  const mapModel = () => {
    if (mapModelCache) return mapModelCache;
    const entry = (scene.project?.maps || []).find(candidate => Number(candidate.id) === Number(mapId));
    const data = entry?.data || {};
    const tileset = scene.project?.tilesets?.[Number(data.tilesetId)] || {};
    const table = (values, xsize) => { const out = new rgssClasses.Table(xsize || (values?.length ?? 1), 1, 1); (values || []).forEach((value, index) => { out.data[index] = value; }); return out; };
    const tiles = new rgssClasses.Table(data.width || 1, data.height || 1, 3);
    (data.data || []).slice(0, tiles.data.length).forEach((value, index) => { tiles.data[index] = value; });
    mapModelCache = {
      map: { width: data.width || 0, height: data.height || 0, data: tiles, tileset_id: data.tilesetId, autoplay_bgm: data.autoplayBgm, bgm: data.bgm, autoplay_bgs: data.autoplayBgs, bgs: data.bgs, events: eventsObject },
      tilesetId: data.tilesetId, passages: table(tileset.flags), priorities: table(tileset.priorities), terrainTags: table(tileset.terrainTags)
    };
    return mapModelCache;
  };
  const eventsObject = {};
  // `for (event of $game_map.events)` in transpiled game code walks the events themselves (Ruby's `events.values`).
  Object.defineProperty(eventsObject, Symbol.iterator, { value: function* () { for (const key of Object.keys(this)) yield this[key]; } });
  for (const event of mapEvents) Object.defineProperty(eventsObject, String(event.id), { enumerable: true, get: () => character(event.id) });
  const mapWidth = mapSize.width ?? 0, mapHeight = mapSize.height ?? 0;

  // RGSS objects the coverage report ranked (Input, System, Marshal, load_data/save_data, Color/Tone/Rect/Font,
  // Bitmap and the display classes): src/player/rgss-classes.js. The virtual file store behind
  // save_data/load_data lives for this map's runtime only (values keep their prototypes and may be cyclic).
  const virtualFiles = new Map();
  const startedAt = typeof performance !== 'undefined' ? performance.now() : 0;
  // The game's Marshal data (`Data/*.dat`, exported by the converter): decoded once, with objects rebuilt as instances of
  // the game's own transpiled classes (`{ class: 'GameData::Species', ivars }`) and a Hash as a plain object.
  // A read-only file system over the converter's `fileIndex` (the project's own Graphics/Audio/Data/... paths): the game
  // probes its folders (`File.exist?`, `Dir.exist?`, `Dir.glob`, `Dir.entries`) to find assets. Case-insensitive.
  const slash = String.fromCharCode(92);
  const fsPath = path => String(path ?? '').split(slash).join('/').replace(/^[.]\//, '').replace(/[/]+$/, '');
  const fsText = new Map(Object.entries(textFiles || {}).map(([path, text]) => [path.toLowerCase(), text]));
  const fsFiles = new Map((Array.isArray(fileIndex) ? fileIndex : []).map(path => [path.toLowerCase(), path]));
  const fsDirs = new Map([['', ''], ['.', '']]);
  for (const path of fsFiles.values()) { const parts = path.split('/'); for (let length = 1; length < parts.length; length++) { const dir = parts.slice(0, length).join('/'); fsDirs.set(dir.toLowerCase(), dir); } }
  const fsChildren = dir => {
    const prefix = fsPath(dir).toLowerCase();
    const base = prefix === '' || prefix === '.' ? '' : `${prefix}/`;
    const names = new Set();
    for (const [lower, original] of [...fsFiles, ...fsDirs]) {
      if (!lower.startsWith(base) || lower === prefix || lower === '' || lower === '.') continue;
      names.add(original.slice(base.length).split('/')[0]);
    }
    return [...names];
  };
  const globMatch = (pattern, text) => {
    const match = (pi, ti) => {
      while (pi < pattern.length) {
        const c = pattern[pi];
        if (c === '*' && pattern[pi + 1] === '*') { let next = pi + 2; if (pattern[next] === '/') next++; for (let skip = ti; skip <= text.length; skip++) if (match(next, skip)) return true; return false; }
        if (c === '*') { for (let skip = ti; skip <= text.length; skip++) { if (match(pi + 1, skip)) return true; if (text[skip] === '/') break; } return false; }
        if (c === '?') { if (ti >= text.length || text[ti] === '/') return false; pi++; ti++; continue; }
        if (c === '{') { const close = pattern.indexOf('}', pi); if (close < 0) return false; return pattern.slice(pi + 1, close).split(',').some(option => globMatch(option + pattern.slice(close + 1), text.slice(ti))); }
        if (ti >= text.length || text[ti] !== c) return false;
        pi++; ti++;
      }
      return ti === text.length;
    };
    return match(0, 0);
  };
  const fsGlob = pattern => [...(Array.isArray(pattern) ? pattern : [pattern])].flatMap(one => {
    const lowered = fsPath(one).toLowerCase();
    return [...fsFiles, ...[...fsDirs].filter(([lower]) => lower)].filter(([lower]) => globMatch(lowered, lower)).map(([, original]) => original);
  }).sort();
  const fsExists = path => { const lower = fsPath(path).toLowerCase(); return lower !== '' && (fsFiles.has(lower) || fsDirs.has(lower)); };

  // A built-in module the game also reopens (`module FileTest; def self.audio_exist?`): the built-in answers first, and
  // names it lacks come from the game's own module.
  // Like reopenedBuiltin, for the display classes: only a plain method name the shim lacks reaches the game's unit.
  const gameStatics = (name, base) => new Proxy(base, {
    get: (target, key, receiver) => {
      if (typeof key === 'symbol' || key in target || key === 'then' || key === 'toJSON' || key.startsWith('_') || !definedMethods.has(key)) return Reflect.get(target, key, receiver);
      const own = unit(name);
      return (own && typeof own === 'object') || typeof own === 'function' ? own[key] : undefined;
    }
  });
  const reopenedBuiltin = (name, base) => new Proxy(base, {
    get: (target, key, receiver) => {
      if (typeof key === 'symbol' || key in target) return Reflect.get(target, key, receiver);
      const own = unit(name);
      return own && typeof own === 'object' || typeof own === 'function' ? own[key] : undefined;
    }
  });
  // The game's own classes: a name the game `def`s anywhere makes every paren-less `x.name` compile to a call, while an
  // `attr_reader :name` on a class is a getter (`x.name` is the value). Instances (constructed or rehydrated) answer
  // such names with a function returning the value, and keep `this` as the instance, since the class's own code
  // reads them as calls too.
  // RGSS builds display objects with engine defaults (a new Window is visible at 0,0 with z 100 and full
  // openness); a game class that reimplements Window in Ruby (Essentials' SpriteWindow) reads those through
  // `@x`-style ivars that nothing ever assigns. Answer the engine default for those instead of undefined, but
  // only on instances carrying the window-children registry, so unrelated game state keeps Ruby nil semantics.
  const RGSS_DISPLAY_DEFAULTS = { _visible: true, _x: 0, _y: 0, _z: 100, _ox: 0, _oy: 0, _opacity: 255, _width: 0, _height: 0, _openness: 255, _back_opacity: 255, _contents_opacity: 255, _active: true };
  const gameInstance = instance => (definedMethods.size ? new Proxy(instance, {
    set: (target, key, value, receiver) => {
      if (typeof key === 'string' && !(key in target) && typeof target['[]='] === 'function') { target['[]='](key, value); return true; }
      return Reflect.set(target, key, value, receiver);
    },
    get: (target, key, receiver) => {
      const value = Reflect.get(target, key, receiver);
      // `obj.keys` / `obj.values` on a game hash-like class: Ruby2JS reads them as properties, but the class defines methods.
      if ((key === 'keys' || key === 'values') && typeof value === 'function') return arrayLikeCallable(() => value.call(receiver));
      // Index syntax on a class that defines Ruby's `[]` / `[]=`: `options[name]` calls the method.
      if (value === undefined && typeof key === 'string' && typeof target['[]'] === 'function' && !(key in target)) return target['[]'](key);
      if (value === undefined && typeof key === 'string' && key in RGSS_DISPLAY_DEFAULTS && Object.hasOwn(target, '_sprites')) return RGSS_DISPLAY_DEFAULTS[key];
      // Never for an underscore-prefixed key: that's a plain ivar field, never a method call, even if some unrelated
      // class in the game happens to define a method of that literal (underscored) name.
      return typeof key === 'string' && !key.startsWith('_') && typeof value !== 'function' && callableMethods.has(key) && Reflect.has(target, key) ? () => value : value;
    }
  }) : instance);
  // `Klass.keys` is a static method here but Ruby2JS reads it as a property (`Klass.keys[0]`, `.keys.first`): the method
  // answers as a callable that also behaves like the array it returns.
  const arrayLikeCallable = produce => new Proxy(produce, {
    get: (target, key) => {
      if (key === 'call' || key === 'apply' || key === 'bind' || typeof key === 'symbol') return Reflect.get(target, key);
      const result = produce();
      const value = result?.[key];
      return typeof value === 'function' ? value.bind(result) : value;
    }
  });
  const gameClass = Class => (typeof Class === 'function' && Class.prototype && definedMethods.size ? new Proxy(Class, {
    construct: (target, args, newTarget) => gameInstance(Reflect.construct(target, args, newTarget)),
    get: (target, key, receiver) => {
      const value = Reflect.get(target, key, receiver);
      return key === 'keys' && typeof value === 'function' && target.DATA ? arrayLikeCallable(() => value.call(receiver)) : value;
    }
  }) : Class);
  const shippedTables = new Map(Object.entries(rubyData || {}).map(([name, value]) => [name.toLowerCase(), value]));
  const shippedDecoded = new Map();
  const resolveClass = (qualified, lookup) => {
    let target;
    for (const [index, part] of String(qualified).split('::').entries()) {
      target = index === 0 ? (lookup?.(part) ?? unit(part) ?? rgssClasses?.[part]) : target?.[part];
      if (!target) return undefined;
    }
    return typeof target === 'function' ? target : undefined;
  };
  const decodeRuby = (value, lookup) => {
    if (value?.$rubySubclass && typeof value.$rubySubclass === 'object') {
      const { class: className, value: raw, ivars = {} } = value.$rubySubclass;
      const instance = Array.isArray(raw) ? raw.map(item => decodeRuby(item, lookup)) : decodeRuby(raw, lookup);
      const Klass = resolveClass(className, lookup);
      if (Array.isArray(instance) && Klass?.prototype && Klass.prototype instanceof Array) Object.setPrototypeOf(instance, Klass.prototype);
      if (instance && typeof instance === 'object') {
        for (const [name, item] of Object.entries(ivars)) instance[String(name).replace(/^@/, '_')] = decodeRuby(item, lookup);
        return gameInstance(instance);
      }
      return instance;
    }
    if (Array.isArray(value)) return value.map(item => decodeRuby(item, lookup));
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value.$map)) return Object.fromEntries(value.$map.map(([key, item]) => [String(key), decodeRuby(item, lookup)]));
    if (typeof value.class === 'string' && value.ivars && typeof value.ivars === 'object') {
      const Class = resolveClass(value.class, lookup);
      const instance = Object.create(Class?.prototype ?? Object.prototype);
      for (const [name, item] of Object.entries(value.ivars)) instance[String(name).replace(/^@/, '_')] = decodeRuby(item, lookup);
      const adapted = gameInstance(instance);
      // Core RGSS Marshal classes such as RPG::System/RPG::AudioFile are often
      // supplied by the engine rather than the game's Ruby scripts. Their data
      // records still have Ruby attr_reader semantics when no class body exists.
      if (Class) return adapted;
      return new Proxy(adapted, {
        get: (target, key, receiver) => {
          if (Reflect.has(target, key)) return Reflect.get(target, key, receiver);
          if (typeof key !== 'string' || key.startsWith('_') || !Object.hasOwn(target, `_${key}`)) return undefined;
          const item = Reflect.get(target, `_${key}`, receiver);
          return callableMethods.has(key) ? () => item : item;
        },
        set: (target, key, item, receiver) => {
          if (typeof key === 'string' && !Reflect.has(target, key) && Object.hasOwn(target, `_${key}`)) return Reflect.set(target, `_${key}`, item, receiver);
          return Reflect.set(target, key, item, receiver);
        }
      });
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeRuby(item, lookup)]));
  };
  const shippedData = (path, lookup) => {
    const key = String(path).split('/').pop().toLowerCase();
    if (shippedDecoded.has(key)) return shippedDecoded.get(key);
    if (!shippedTables.has(key)) return undefined;
    const value = adaptRubyHash(decodeRuby(shippedTables.get(key), lookup));
    shippedDecoded.set(key, value);
    return value;
  };
  const shippedDataGlobal = name => {
    const wanted = String(name).slice('$data_'.length).replace(/[^a-z0-9]/gi, '').toLowerCase();
    const file = [...shippedTables.keys()].find(candidate => candidate.replace(/\.(?:rxdata|rvdata2?)$/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase() === wanted);
    return file ? shippedData(file) : undefined;
  };
  // RGSS display objects (Sprites, Planes) are composited onto an overlay canvas; without a DOM (Node tests) there is none.
  const screen = dialect === 'rgss' && typeof document !== 'undefined' ? createRgssScreen({ width: Number(scene.project?.display?.width) || 640, height: Number(scene.project?.display?.height) || 480 }) : null;
  // Images the game writes itself (`bitmap.save_to_png("Graphics/Characters/x.png")`, how some games compose a player sprite from parts)
  // become files of the in-memory file system: they exist for File/Dir, load synchronously into a Bitmap, and the scene can draw them.
  // Shared by every map's runtime of the page: a sprite the game composed once must still exist after a transfer to the next map.
  const writtenImages = (globalThis.__mwgpWrittenImages ??= new Map());
  const registerWritten = named => {
    fsFiles.set(named.toLowerCase(), named);
    const parts = named.split('/');
    for (let length = 1; length < parts.length; length++) { const dir = parts.slice(0, length).join('/'); fsDirs.set(dir.toLowerCase(), dir); }
  };
  for (const canvas of writtenImages.values()) registerWritten(canvas.__named);
  const writeImage = (path, canvas) => {
    const normal = fsPath(path);
    if (!normal || !canvas?.width) return false;
    const named = /[.][a-z0-9]+$/i.test(normal) ? normal : normal + '.png';
    const copy = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(canvas.width, canvas.height);
    copy.width = canvas.width; copy.height = canvas.height;
    copy.getContext('2d').drawImage(canvas, 0, 0);
    copy.__named = named;
    writtenImages.set(named.toLowerCase(), copy);
    console.info(`MWGP wrote image ${named} (${copy.width}x${copy.height})`);
    registerWritten(named);
    return true;
  };
  const imageCanvas = name => { const base = fsPath(name).toLowerCase(); return writtenImages.get(base) ?? writtenImages.get(base + '.png') ?? null; };
  const rgssClasses = createRgssClasses({
    onConstruct: (instance, target) => builtins.__RUBY_PRE?.apply(instance, target),
    delta: () => frameDelta,
    decoded: url => scene.project?.decodedImages?.get(url),
    screen, imageCanvas, writeImage,
    callableNames: callableMethods,
    rawFile: path => { const key = fsPath(path).toLowerCase(); return fsFiles.has(key) ? (fsText.get(key) ?? String.fromCharCode(0)) : undefined; },
    warnOnce, files: virtualFiles,
    uptime: () => ((typeof performance !== 'undefined' ? performance.now() : startedAt) - startedAt) / 1000 + (scene.rpgExtra?.rgss?.data?.uptimeBase || 0),
    keys: typeof window !== 'undefined' ? (keyProbe ||= createKeyProbe(window)) : null,
    reopened: name => library?.units?.[name],
    shipped: path => shippedData(path),
    // `Bitmap.new("Graphics/Pictures/x")`: the served URL of that image (the converter copies Graphics/ to assets/graphics/).
    imageUrl: name => {
      const root = scene.project?.assets?.root;
      const base = fsPath(name).toLowerCase();
      if (!root || !base) return null;
      for (const extension of ['', '.png', '.gif', '.jpg', '.jpeg', '.bmp']) {
        const original = fsFiles.get(base + extension);
        if (original) { const [top, ...rest] = original.split('/'); return `${root}/${top.toLowerCase()}/${rest.map(encodeURIComponent).join('/')}`; }
      }
      return null;
    }
  });
  // A paren-less `obj.name` compiled as a call when the game defines a method `name` anywhere (`definedMethods`), even
  // on the shim's own display/value classes (`sprite.bitmap` -> `sprite.bitmap()`): instances of those classes answer
  // such names with a function returning the value. Methods are bound to the raw instance so the class's own
  // `this.width` reads stay plain.
  const callableAttributes = Class => typeof Class !== 'function' || !definedMethods.size ? Class : new Proxy(Class, {
    construct: (target, args, newTarget) => new Proxy(Reflect.construct(target, args, newTarget), {
      get: (object, key, receiver) => {
        // A getter the game defines on a subclass (`get commands()` made for a `def commands` + `def commands=` pair) reads the
        // instance's ivars, which live behind this proxy: it runs on the proxy, not on the raw object where they do not exist.
        let value;
        for (let owner = object; owner && owner !== target.prototype; owner = Object.getPrototypeOf(owner)) {
          const descriptor = Object.getOwnPropertyDescriptor(owner, key);
          if (descriptor) { if (descriptor.get) value = descriptor.get.call(receiver); else value = Reflect.get(object, key, object); break; }
          if (owner === Object.prototype) break;
        }
        if (value === undefined) value = Reflect.get(object, key, object);
        if (typeof value === 'function') return typeof key === 'string' && key !== 'constructor' ? value.bind(object) : value;
        // Never for an underscore-prefixed key: that's a plain ivar field, never a method call. `value === undefined`
        // still wraps (call-style access on a field that is genuinely unset, e.g. `sprite.bitmap()` before a bitmap is
        // assigned, must keep working) - `callableMethods` (not the raw library-wide `definedMethods`) is what actually
        // matters: it already excludes Ruby's `[]`/`[]=` operator names, which is what stops a name some *unrelated*
        // class defines from making a plain field write elsewhere be misidentified as a real `[]=` to redirect through.
        return typeof key === 'string' && !key.startsWith('_') && callableMethods.has(key) ? () => value : value;
      }
    })
  });
  // The game's own synchronous `each` on a class or a non-plain, non-iterable object, as a collector; null when there is none.
  const ownEach = value => {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return null;
    // A plain object is a Ruby Hash, unless it carries an `each` of its own (a module object that defines one).
    const plain = typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
    if (plain ? typeof Object.getOwnPropertyDescriptor(value, 'each')?.value !== 'function' : typeof value[Symbol.iterator] === 'function') return null;
    let each;
    try { each = value.each; } catch { return null; }
    if (typeof each !== 'function') return null;
    return pick => { const out = []; each.call(value, (...args) => { out.push(pick(args)); }); return out; };
  };
  // RGSS1 scene switching: the game assigns `$scene = SomeScene.new`; this
  // marker stands for the player's own map scene, so an assignment the game
  // makes is visible as a change (see takeSceneRequest in the runtime API).
  // It also answers the `$scene.spriteset` reads animation code makes while
  // the map scene is showing; a second `$scene` key would shadow the marker
  // and every boot would warn about a request nobody made.
  const mapSceneMarker = { __mwgpMapScene: true, spriteset: () => ({ addUserAnimation: () => ({ disposed: () => true }) }) };
  const builtins = {
    $scene: mapSceneMarker,
    $game_switches: keyed(key => current.state.game.switch(key), (key, value) => current.state.game.setSwitch(key, Boolean(value))),
    // Variables store raw values like MV/XP (a script can keep a string: Ruby's
    // `slice!` returns one). Readers coerce to Number where they do arithmetic.
    $game_variables: keyed(key => current.state.game.variable(key), (key, value) => current.state.game.setVariable(key, value)),
    $game_self_switches: keyed(key => current.state.game.switch(selfKey(key)), (key, value) => current.state.game.setSwitch(selfKey(key), Boolean(value))),
    $game_map: openObject('map', {
      get map_id() { return reader('map_id', () => mapId); },
      get _map_id() { return mapId; },
      get width() { return reader('width', () => mapWidth); },
      get height() { return reader('height', () => mapHeight); },
      // A plain object (not a Proxy) so `events.values`/iteration behave like Ruby's Hash.
      get events() { return reader('events', () => eventsObject); },
      // The instance data the game's own Game_Map methods read (`@map.data`, `@passages`, ...), from the manifest.
      get _map() { return mapModel().map; }, get map() { return mapModel().map; },
      get _tileset_id() { return mapModel().tilesetId; }, get tileset_id() { return mapModel().tilesetId; },
      get _passages() { return mapModel().passages; }, get _priorities() { return mapModel().priorities; }, get _terrain_tags() { return mapModel().terrainTags; }
    }, 'Game_Map'),
    $game_player: character(-1),
    $game_party: openObject('party', party, 'Game_Party', true),
    $game_temp: openObject('temp', {
      // XP's classic way to show a message from a script.
      set message_text(text) { later('message_text=', () => scene.presentDialogue({ text: String(text) })); }
    }, 'Game_Temp'),
    $game_system: openObject('system', {}, 'Game_System'),
    $game_screen: openObject('screen', {}, 'Game_Screen'),
    // Ruby's Time over a JS Date: the clock readers games use (Pokémon-style clocks, save stamps) and strftime.
    Time: (() => {
      const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const pad = (value, size = 2, fill = '0') => String(value).padStart(size, fill);
      class RubyTime {
        constructor(...parts) { this._date = parts.length ? new Date(...parts) : new Date(); }
        get year() { return this._date.getFullYear(); } get month() { return this._date.getMonth() + 1; } get mon() { return this.month; }
        get day() { return this._date.getDate(); } get mday() { return this.day; } get hour() { return this._date.getHours(); }
        get min() { return this._date.getMinutes(); } get sec() { return this._date.getSeconds(); } get wday() { return this._date.getDay(); }
        get usec() { return this._date.getMilliseconds() * 1000; } get nsec() { return this._date.getMilliseconds() * 1e6; }
        get yday() { return Math.floor((this._date - new Date(this.year, 0, 0)) / 864e5); }
        to_i() { return Math.floor(this._date.getTime() / 1000); } to_f() { return this._date.getTime() / 1000; } to_r() { return this.to_f(); }
        valueOf() { return this._date.getTime() / 1000; }
        plus(seconds) { return RubyTime.at(this.to_f() + Number(seconds)); }
        minus(other) { return other instanceof RubyTime ? this.to_f() - other.to_f() : RubyTime.at(this.to_f() - Number(other)); }
        to_s() { return this.strftime('%Y-%m-%d %H:%M:%S %z'); }
        strftime(format) {
          const date = this._date, hour12 = date.getHours() % 12 || 12, offset = -date.getTimezoneOffset();
          const table = {
            Y: this.year, C: Math.floor(this.year / 100), y: pad(this.year % 100), m: pad(this.month), B: MONTHS[date.getMonth()], b: MONTHS[date.getMonth()].slice(0, 3), h: MONTHS[date.getMonth()].slice(0, 3),
            d: pad(this.day), e: pad(this.day, 2, ' '), j: pad(this.yday, 3), H: pad(this.hour), k: pad(this.hour, 2, ' '), I: pad(hour12), l: pad(hour12, 2, ' '),
            M: pad(this.min), S: pad(this.sec), L: pad(date.getMilliseconds(), 3), N: pad(date.getMilliseconds() * 1e6, 9), P: this.hour < 12 ? 'am' : 'pm', p: this.hour < 12 ? 'AM' : 'PM',
            A: DAYS[this.wday], a: DAYS[this.wday].slice(0, 3), u: this.wday || 7, w: this.wday, s: this.to_i(),
            z: (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + pad(Math.abs(offset) % 60), Z: '', '%': '%'
          };
          table.F = `${table.Y}-${table.m}-${table.d}`; table.T = table.X = `${table.H}:${table.M}:${table.S}`; table.D = table.x = `${table.m}/${table.d}/${table.y}`; table.R = `${table.H}:${table.M}`;
          return String(format).replace(/%([-0^#_]?)(d*)([a-zA-Z%])/g, (whole, flag, width, key) => {
            if (!(key in table)) return whole;
            let text = String(table[key]);
            if (flag === '-') text = text.replace(/^[0 ]+(?=.)/, ''); else if (flag === '^') text = text.toUpperCase(); else if (flag === '_') text = text.replace(/^0+(?=.)/, match => ' '.repeat(match.length));
            return width ? text.padStart(Number(width), flag === '_' ? ' ' : '0') : text;
          });
        }
        // `Time.now` reads as a property when the game defines no `now`, and as a call when it does: the value answers both.
        static get now() { const time = new RubyTime(); return new Proxy(function () { return time; }, { get: (_, key) => { const value = time[key]; return typeof value === 'function' ? value.bind(time) : value; }, apply: () => time }); }
        static at(seconds) { const time = new RubyTime(); time._date = new Date(Number(seconds) * 1000); return time; }
        static mktime(...parts) { const [year, month = 1, day = 1, hour = 0, min = 0, sec = 0] = parts; return new RubyTime(year, month - 1, day, hour, min, sec); }
        static local(...parts) { return RubyTime.mktime(...parts); }
        static utc(...parts) { return RubyTime.mktime(...parts); }
        static gm(...parts) { return RubyTime.mktime(...parts); }
      }
      return RubyTime;
    })(),
    Graphics: {
      // The converter lifts code that waits on frames to async (tools/rgss-async.mjs), so a blocking screen awaits the
      // browser's next frame here. Code that could not be lifted and spins on it synchronously gets a loud error
      // instead of a frozen page.
      update: () => nextFrame('Graphics.update'),
      // Frame-pacing and presentation calls: the browser owns the frame loop, so these are the no-ops
      // they mean here; the fades and transitions map onto the player's own screen effects.
      frame_reset() {}, freeze() {}, delta: () => 0, wait: async frames => { for (let index = 0; index < Math.max(1, Number(frames) || 1); index++) await nextFrame('Graphics.wait'); }, fullscreen: false, brightness: 255,
      transition: (duration = 8) => later('Graphics.transition', () => scene.screenFade?.({ direction: 'in', duration: Number(duration) / 20, wait: false })),
      fadeout: frames => later('Graphics.fadeout', () => scene.screenFade?.({ direction: 'out', duration: Number(frames) / 60, wait: true })),
      fadein: frames => later('Graphics.fadein', () => scene.screenFade?.({ direction: 'in', duration: Number(frames) / 60, wait: true })),
      // The game canvas copied into a bitmap (the menus of the game's own Ruby blur or dim it as a backdrop).
      snap_to_bitmap: () => {
        const width = Number(scene.project?.display?.width) || 640, height = Number(scene.project?.display?.height) || 480;
        const bitmap = new rgssClasses.Bitmap(width, height);
        try {
          // A WebGL canvas is cleared once presented, so read the stage back through the renderer, not the DOM canvas.
          const app = globalThis.__MWG__?.app;
          let source = null;
          try { source = app?.renderer?.extract?.canvas?.(app.stage) ?? null; } catch { /* fall through to the DOM canvas */ }
          if (!source && typeof document !== 'undefined') source = document.querySelector('#game');
          if (source && bitmap.canvas) bitmap.canvas.getContext('2d').drawImage(source, 0, 0, width, height);
        } catch { /* a canvas that cannot be read leaves the bitmap blank */ }
        return bitmap;
      }, screenshot() { warnOnce('Graphics.screenshot', 'needs the RGSS display layer'); }, scale: 1, resize_screen() {}, resize_window() {}, center() {},
      get frame_count() { return reader('frame_count', () => graphicsFrames + graphicsFrameOffset); },
      set frame_count(value) { graphicsFrameOffset = Number(value) - graphicsFrames; },
      get frame_rate() { return reader('frame_rate', () => 60); },
      // The game's own screen size (the manifest's display), which its UI lays itself out against (`Graphics.height - 96`).
      get width() { return reader('width', () => Number(scene.project?.display?.width) || 640); },
      get height() { return reader('height', () => Number(scene.project?.display?.height) || 480); }
    },
    Audio: rgssAudio,
    // Ruby's modulo takes the divisor's sign (the converter rewrites every `a % b` to `__mod(a, b)`).
    // Ruby's `a |= b` / `a &= b`: union / intersection of arrays, logical or/and of booleans, bitwise on integers.
    __bor: (left, right) => (Array.isArray(left) ? [...new Set([...left, ...(Array.isArray(right) ? right : [right])])] : typeof left === 'boolean' ? left || Boolean(right) : left == null ? right : left | right),
    __band: (left, right) => (Array.isArray(left) ? [...new Set(left.filter(item => (Array.isArray(right) ? right : [right]).includes(item)))] : typeof left === 'boolean' ? left && Boolean(right) : left == null ? left : left & right),
    __mod: (left, right) => (typeof left === 'number' && typeof right === 'number' ? ((left % right) + right) % right : left % right),
    // Ruby's extend/include: the module's methods fill in what the class does not define itself (the converter rewrites
    // `Object.defineProperties(X, Object.getOwnPropertyDescriptors(M))` to this).
    // `::Name` from inside a namespace: the sandbox's own global lookup (builtins, then the game's units).
    get __global() { return scope; },
    // Ruby `slice!` on a String (emitted as `.splice`): see `rubySliceBang` above.
    __splice: (target, assign, ...args) => rubySliceBang(target, assign, ...args),
    // Ruby's `$~` (English: `$MATCH`): the last `str =~ /re/` match.
    get $MATCH() { return lastMatch ? { pre_match: lastMatch.text.slice(0, lastMatch.index), post_match: lastMatch.text.slice(lastMatch.index + lastMatch.groups[0].length), to_a: lastMatch.groups, ...lastMatch.groups } : null; },
    __mixin: (target, descriptors) => {
      if (typeof descriptors === 'function') {
        let resolved;
        try { resolved = descriptors(); } catch { /* forward reference: resolve after the unit finishes loading */ }
        if (!applyMixin(target, resolved)) deferredMixins.push([target, descriptors]);
      } else applyMixin(target, descriptors);
      return target;
    },
    // Ruby's respond_to? is total (nil, strings and numbers answer false);
    // the transpiler lowers a literal check to `"lit" in obj`, which throws
    // on a primitive, so literal checks are rewritten to this at conversion.
    __respond_to: (obj, name) => {
      if ((typeof obj !== 'object' && typeof obj !== 'function') || obj === null) return false;
      const method = String(name);
      if (method.endsWith('=')) {
        const property = method.slice(0, -1);
        for (let target = Object(obj); target; target = Object.getPrototypeOf(target)) {
          if (typeof Object.getOwnPropertyDescriptor(target, property)?.set === 'function') return true;
        }
        return false;
      }
      return method in Object(obj);
    },
    // Ruby strings and symbols are represented as primitive JS strings.
    // Preserve Ruby's `is_a?`/validation behavior when the transpiled code
    // checks one against String or Symbol with `instanceof`.
    __ruby_is_a: (value, klass) => {
      if ((klass === String || klass === Symbol) && typeof value === 'string') return true;
      // `case x when Processes::XY` names a constant, not a class: Ruby's `===` is plain equality there.
      if (typeof klass !== 'function') return value === klass;
      return value instanceof klass;
    },
    // Ruby's `!x`: only nil/false are falsy (the converter rewrites `!x` to `__falsy(x)` for a bare value read).
    __falsy: value => value === null || value === undefined || value === false,
    // Raised around the implicit `super()` of a derived constructor whose Ruby `initialize` never calls super: the transpiled constructors
    // above it return at once, as Ruby skips those `initialize` methods (see constructorOrderEdits in tools/rgss-async.mjs).
    __RUBY_SKIP: { on: false },
    // Fields a derived constructor sets before `super()` (Ruby allows it, JS does not touch `this` yet): kept per `new.target`, applied by the
    // root constructor of the chain so a parent's initialize that reads them sees them (see constructorOrderEdits in tools/rgss-async.mjs).
    __RUBY_PRE: {
      target: null, fields: null,
      set(target, key, value) { if (this.target !== target) { this.target = target; this.fields = {}; } this.fields[key] = value; },
      // The fields stored so far for this construction (a later `@x = @y.f` before `super` reads them).
      self(target) { return this.target === target && this.fields ? this.fields : {}; },
      apply(object, target) { if (this.fields && this.target === target) { const fields = this.fields; this.target = null; this.fields = null; Object.assign(object, fields); } }
    },
    // A values context (`DATA.each_value`, `.values.each`): plain-prototype objects are Ruby hashes even when
    // `installRubyHashIterator` gave them a pair-yielding iterator for `for...of` loops, so they still read as values.
    // `for x in obj` / `obj.each`: a class or object that is not iterable but defines its own Ruby `each` (a data registry such as a
    // `GameData` class, which extends the game's `each`) is walked through it, collecting what it yields.
    __values: value => {
      const own = ownEach(value);
      if (own) return own(args => args[0]);
      return value != null && typeof value === 'object' && (typeof value[Symbol.iterator] !== 'function' || Object.getPrototypeOf(value) === Object.prototype) ? Object.values(value) : value;
    },
    __each: value => {
      const own = ownEach(value);
      if (own) return own(args => (args.length > 1 ? args : args[0]));
      return value != null && typeof value[Symbol.iterator] !== 'function' && typeof value === 'object' ? Object.entries(value) : value;
    },
    // A class method the game adds to one of these (`Color.black` on a reopened `Color`) is borrowed from the game's own unit of that name,
    // which builds the shim's instances (a bare `Color` inside it is this one).
    ...Object.fromEntries(Object.entries(rgssClasses).map(([name, Class]) => [name, gameStatics(name, callableAttributes(Class))])),
    // Class-body macros that Ruby2JS leaves as calls when they sit in a module body; nothing to do
    // in JS (accessors compile to properties, visibility does not exist).
    attr_accessor() {}, attr_reader() {}, attr_writer() {}, module_function() {}, private() {}, public() {}, protected() {},
    require() {}, require_relative() {},
    File: reopenedBuiltin('File', {
      extname: path => { const match = String(path ?? '').match(/(\.[^./\\]+)$/); return match ? match[1] : ''; },
      exist: fsExists, exists: fsExists, file: path => fsFiles.has(fsPath(path).toLowerCase()), directory: path => fsDirs.has(fsPath(path).toLowerCase()), readable: fsExists,
      // Embedded text files only (bitmap-font descriptors, tables); anything else reads as empty.
      read: path => fsText.get(fsPath(path).toLowerCase()) ?? '',
      // Read-only: a file in the index opens (its text, when embedded; otherwise a single NUL byte per read), anything else is ENOENT.
      open: (path, mode, block) => {
        // A write or append mode (a game's debug log, a saved table) gets an in-memory file for this page: later reads see it, and
        // it is capped, so a chatty log cannot grow without bound. Nothing reaches a disk.
        if (/[wa]/.test(String(mode ?? 'r'))) {
          const key = fsPath(path).toLowerCase();
          if (!fsFiles.has(key)) fsFiles.set(key, fsPath(path));
          if (/w/.test(String(mode)) || !fsText.has(key)) fsText.set(key, '');
          const append = chunk => { const current = fsText.get(key) ?? ''; if (current.length < 1_000_000) fsText.set(key, current + chunk); return chunk.length; };
          const newline = String.fromCharCode(10);
          const out = {
            write: (...parts) => append(parts.map(String).join('')), print: (...parts) => append(parts.map(String).join('')),
            puts: (...lines) => append((lines.length ? lines.flat() : ['']).map(line => String(line ?? '')).join(newline) + newline),
            flush() { return out; }, close() {}, sync: true, path: String(path)
          };
          out['<<'] = text => { append(String(text)); return out; };
          return typeof block === 'function' ? block(out) : out;
        }
        if (!fsFiles.has(fsPath(path).toLowerCase())) throw Object.assign(new Error(`No such file or directory - ${path}`), { name: 'Errno::ENOENT', code: 'ENOENT' });
        const text = fsText.get(fsPath(path).toLowerCase());
        const file = { read: length => (text !== undefined ? (length === undefined ? text : text.slice(0, length)) : String.fromCharCode(0).repeat(length === undefined ? 0 : length)), readlines: () => (text ?? '').split(String.fromCharCode(10)), close() {}, eof: () => true, each_line() {}, path: String(path) };
        return typeof block === 'function' ? block(file) : file;
      },
      readlines: path => (fsText.get(fsPath(path).toLowerCase()) ?? '').split(String.fromCharCode(10)).map(line => line + String.fromCharCode(10)),
      // Path helpers (pure string work; there is no file system here).
      join: (...parts) => parts.flat().map(String).map(part => part.split(String.fromCharCode(92)).join('/')).filter((part, index) => part !== '' || index === 0).join('/').split('//').join('/'),
      basename: (path, suffix) => { const name = String(path ?? '').split(String.fromCharCode(92)).join('/').split('/').filter(Boolean).pop() || ''; return suffix === '.*' ? name.replace(/[.][^.]*$/, '') : suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name; },
      dirname: path => { const parts = String(path ?? '').split(String.fromCharCode(92)).join('/').split('/'); parts.pop(); return parts.join('/') || '.'; },
      expand_path: path => String(path ?? '')
    }),
    Dir: reopenedBuiltin('Dir', { mkdir: path => { const normal = fsPath(path); if (normal) fsDirs.set(normal.toLowerCase(), normal); return 0; }, glob: fsGlob, exist: path => fsDirs.has(fsPath(path).toLowerCase()), exists: path => fsDirs.has(fsPath(path).toLowerCase()), entries: dir => ['.', '..', ...fsChildren(dir)], children: fsChildren, each_child: (dir, block) => fsChildren(dir).forEach(block), pwd: () => '.' }),
    FileTest: reopenedBuiltin('FileTest', { exist: fsExists, exists: fsExists, file: path => fsFiles.has(fsPath(path).toLowerCase()), directory: path => fsDirs.has(fsPath(path).toLowerCase()), readable: fsExists }),
    // Kernel#sprintf / format: %[flags][width][.precision]type for s d i f x X o b e c and %%, plus %<name>s / %{name} for a hash argument.
    sprintf: (template, ...args) => rubyFormat(template, args), format: (template, ...args) => rubyFormat(template, args),
    // Kernel#printf writes to standard output, which a browser page has no use for: the debug console takes it.
    printf: (template, ...args) => { console.debug(rubyFormat(template, args)); },
    // `Kernel.pbShowCommands(...)`: the game's global functions called through their module; each resolves to the game's own unit.
    Kernel: new Proxy({}, { get: (_, key) => typeof key === 'string' ? (...args) => scope[key](...args) : undefined }),
    // Reflection used by "define only if missing" idioms at module/class top level: nothing is defined.
    method_defined: () => false, private_method_defined: () => false,
    rand: (max = 0) => max ? Math.floor(Math.random() * Number(max)) : Math.random(),
    print: (...args) => console.log('MWGP RGSS print', ...args),
    p: (...args) => { console.log('MWGP RGSS p', ...args); return args[0]; },
    puts: (...args) => console.log('MWGP RGSS puts', ...args),
    // VX/Ace Interpreter helper; XP scripts index $game_map.events themselves.
    get_character: id => character(Number(id) === 0 ? currentEventId() ?? 0 : id)
  };

  // MV/MZ flavour of the same built-ins. Scripts are JavaScript, so free names that exist in
  // the browser (window, Math, ...) are left alone; everything else that is not modelled here
  // (plugin globals, SceneManager, ...) is a warning stub like above.
  const mvCharacter = id => {
    const base = character(id);
    return openObject(`mvcharacter:${base.id ?? id}`, {
      get x() { return base._x; }, get y() { return base._y; },
      direction: () => base._direction, eventId: () => base._id, event: () => ({ id: base._id }),
      set _balloon(value) {}, refresh() {}
    }, null, true);
  };
  const mvItems = keyed(id => ({ id: Number(id) }), () => {});
  const idOf = item => Number(item?.id ?? item);
  // Methods plugins add to an engine class (`Game_Variables.prototype.SetFire = ...`) run against the shim object.
  const borrowing = (target, className) => new Proxy(target, {
    get: (object, key, receiver) => {
      if (typeof key === 'symbol' || key in object) return Reflect.get(object, key, receiver);
      const borrowed = unit(className)?.prototype?.[key];
      return typeof borrowed === 'function' ? borrowed.bind(receiver) : undefined;
    }
  });
  const mvBuiltins = {
    // `_data` mirrors the engine's private tables, which plugins read and write directly.
    $gameSwitches: borrowing({ value: id => current.state.game.switch(String(id)), setValue: (id, value) => current.state.game.setSwitch(String(id), Boolean(value)), onChange() {}, clear() {},
      _data: keyed(id => current.state.game.switch(id), (id, value) => current.state.game.setSwitch(id, Boolean(value))) }, 'Game_Switches'),
    $gameVariables: borrowing({ value: id => current.state.game.variable(String(id)), setValue: (id, value) => current.state.game.setVariable(String(id), Number(value)), onChange() {}, clear() {},
      _data: keyed(id => current.state.game.variable(id), (id, value) => current.state.game.setVariable(id, Number(value))) }, 'Game_Variables'),
    $gameSelfSwitches: borrowing({ value: key => current.state.game.switch(selfKey(String(key))), setValue: (key, value) => current.state.game.setSwitch(selfKey(String(key)), Boolean(value)), onChange() {}, clear() {},
      _data: keyed(key => current.state.game.switch(selfKey(key)), (key, value) => current.state.game.setSwitch(selfKey(key), Boolean(value))) }, 'Game_SelfSwitches'),
    $gameMap: openObject('map', {
      mapId: () => mapId, width: () => mapSize.width ?? 0, height: () => mapSize.height ?? 0,
      event: id => mvCharacter(Number(id) === 0 ? currentEventId() ?? 0 : id), requestRefresh() {}, refresh() {}
    }, 'Game_Map', true),
    $gamePlayer: mvCharacter(-1),
    $gameParty: openObject('party', {
      gold: () => scene.rpgExtra.gold, gainGold: party.gain_gold, loseGold: party.lose_gold,
      gainItem: (item, amount = 1) => party.gain_item(idOf(item), amount), loseItem: (item, amount = 1) => party.lose_item(idOf(item), amount),
      numItems: item => party.item_number(idOf(item)), hasItem: item => party.item_number(idOf(item)) > 0,
      members: () => scene.rpgExtra.party.map(id => ({ actorId: () => id }))
    }, 'Game_Party', true),
    $gameActors: openObject('actors', { actor: id => openObject(`actor.${id}`, { actorId: () => Number(id) }, 'Game_Actor', true) }),
    $dataItems: mvItems, $dataWeapons: mvItems, $dataArmors: mvItems,
    $gameSystem: openObject('system', {}, 'Game_System'), $gameTemp: openObject('temp', {}, 'Game_Temp'), $gameScreen: openObject('screen', {}, 'Game_Screen')
  };
  const dialectBuiltins = () => dialect === 'mv' ? mvBuiltins : builtins;


  // ---- MV/MZ: the project's own plugin code, run against engine stubs ------------------
  // The converter ships the plugins that define names event scripts reach (manifest
  // `pluginLibrary`, tools/mv-plugins.mjs). They were written against the MV engine
  // (rpg_*.js), which this player does not embed, so they run here against
  // auto-created engine classes: every engine name a plugin touches is an empty class
  // whose prototype the plugin can extend, and absent statics are inert during load
  // and loud stubs afterwards. Plugin-defined top-level names become script globals and
  // plugin-added methods on engine classes are borrowed by the matching shim objects
  // (`openObject(..., 'Game_Party')`). Engine behaviour itself is not emulated.
  const pluginGlobals = Object.create(null);
  const engineClasses = new Map();
  const engineNames = new Set(pluginLibrary?.engine || []);
  // Function/class names the file being evaluated declares itself: those must resolve to
  // its own declarations, never to a same-named engine class stub.
  let ownDeclarations = new Set();
  let pluginsLoading = false, pluginsLoaded = false, engineLoading = false;
  const lenient = path => new Proxy(function () {}, {
    get: (_, key) => key === Symbol.toPrimitive ? () => 0 : typeof key === 'symbol' ? undefined : lenient(`${path}.${key}`),
    apply: () => undefined,
    construct: () => ({})
  });
  const engineClass = name => {
    if (!engineClasses.has(name)) {
      const target = function () {};
      Object.defineProperty(target, 'name', { value: name });
      // Classes the sandbox does not load (windows, scenes, sprites) answer every method
      // name with an inert function: core-version probes (`if (!Window_Base.prototype.x)`)
      // pass and `_alias = X.prototype.y; ... _alias.call(this)` stays callable.
      const noop = function () {};
      target.prototype = new Proxy({}, {
        get: (base, key, receiver) => key in base || typeof key === 'symbol' || key.startsWith('_') || key === 'then' ? Reflect.get(base, key, receiver) : noop
      });
      engineClasses.set(name, new Proxy(target, {
        get: (base, key, receiver) => {
          if (typeof key === 'symbol' || key in base) return Reflect.get(base, key, receiver);
          return pluginsLoading ? lenient(`${name}.${key}`) : undefined;
        }
      }));
    }
    return engineClasses.get(name);
  };
  const pluginScope = () => new Proxy({}, {
    // Only names that exist somewhere are intercepted: earlier plugins' globals, the shim's
    // built-ins and the engine's own class names. Anything else stays a plain free
    // identifier, so `var Ns = Ns || {}` namespace idioms still create a fresh object.
    has: (_, key) => typeof key === 'string' && key !== '__export' && !JS_BUILTINS.has(key) && !ownDeclarations.has(key)
      && (key in pluginGlobals || key in mvBuiltins || (!(key in globalThis) && (engineLoading || key in mvBuiltins || engineNames.has(key) || (pluginsLoading && ENGINE_CLASS_NAME.test(key))))),
    get: (_, key) => {
      if (typeof key === 'symbol') return undefined;
      // The shim's built-ins outrank the engine's own (null) `var $gameSwitches` style globals.
      if (key in mvBuiltins) return mvBuiltins[key];
      if (key in pluginGlobals) return pluginGlobals[key];
      // Engine files lean on helper libraries that live outside rpg_*.js (loggers, pixi, ...).
      return engineLoading && !engineNames.has(key) && !ENGINE_CLASS_NAME.test(key) ? lenient(key) : engineClass(key);
    },
    set: (_, key, value) => { pluginGlobals[key] = value; return true; }
  });
  // The game's own engine logic (rpg_core/managers/objects: Game_* objects, DataManager,
  // JsonEx, ...) is evaluated first, in the same sandbox, so plugins extend real classes and
  // engine methods such as Game_Actor#learnSkill exist. Scenes, sprites and windows are not
  // loaded. The player's own state stays authoritative: the real Game_Party is bridged onto
  // `rpgExtra` (gold, items, weapons, armors, members) and switches/variables/map/player
  // keep going through GameState via the shim built-ins.
  // First engine/plugin frame of an error, for diagnostics: `Class.method:line`.
  const describeThrow = error => String(error?.stack || '').split('\n').slice(1, 3).map(line => line.trim().replace(/\(eval at .*?\), /, '')).join(' <- ');
  let currentScriptSrc = '';
  const evalInSandbox = (name, source, scope, src = '') => {
    currentScriptSrc = src;
    const exports = [...new Set([...source.matchAll(/^(?:var|let|const|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)].map(match => match[1]))]
      .map(id => `try { __export(${JSON.stringify(id)}, ${id}); } catch (e) {}`).join('\n');
    // Top-level const/let become var so they hoist out of the try block and are still
    // exported (as assigned so far) when a file throws part-way.
    const body = source.replace(/^(?:const|let)(\s)/gm, 'var$1');
    ownDeclarations = new Set([...source.matchAll(/^(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)].map(match => match[1]));
    try {
      new Function('scope', '__export', `with (scope) {\ntry {\n${body}\n} finally {\n${exports}\n}\n}`).call(scope, scope, (id, value) => { pluginGlobals[id] = value; });
      return true;
    } catch (error) {
      console.warn(`MWGP ${name} did not finish loading: ${String(error?.message || error).slice(0, 160)} ${String(error?.stack || '').split('\n')[1]?.match(/<anonymous>:(\d+)/)?.[0] || ''}`);
      return false;
    } finally { ownDeclarations = new Set(); }
  };
  const loadEngine = scope => {
    if (!('PIXI' in globalThis)) pluginGlobals.PIXI = lenient('PIXI');
    engineLoading = true;
    try { for (const [name, source] of Object.entries(pluginLibrary.engineSources)) evalInSandbox(`engine ${name}`, source, scope, `js/${name}.js`); } finally { engineLoading = false; }
    // The engine assigns its helpers onto native prototypes as enumerable properties;
    // keep them out of for..in for everything else on the page.
    for (const target of [Array.prototype, String.prototype, Number.prototype, Object.prototype, Math]) {
      for (const key of Object.keys(target)) if (typeof target[key] === 'function') Object.defineProperty(target, key, { enumerable: false });
    }
    // No media I/O from inside the script sandbox: the player owns images and audio. Plugins
    // that preload or play through the engine's managers get inert objects instead of requests.
    const G0 = pluginGlobals;
    if (G0.Bitmap?.prototype) G0.Bitmap.prototype._requestImage = function () { this._loadingState = 'loaded'; };
    // Display/input/media singletons keep their data (sizes, flags) but every method is inert.
    for (const singleton of ['Graphics', 'Input', 'TouchInput', 'WebAudio', 'Html5Audio', 'Decrypter', 'ImageManager']) {
      const target = G0[singleton];
      if (target && typeof target === 'object' || typeof target === 'function') {
        G0[singleton] = new Proxy(target, { get: (base, key, receiver) => { const value = Reflect.get(base, key, receiver); return typeof value === 'function' && typeof key === 'string' && !/^[A-Z]/.test(key) ? () => undefined : value; } });
      }
    }
    // The engine's AudioManager (used directly by plugins) drives the player's real audio.
    if (G0.AudioManager) {
      const manager = () => scene.audio;
      Object.assign(G0.AudioManager, {
        audioFileExt: () => '.ogg', createBuffer: () => lenient('AudioBuffer'),
        playBgm: (bgm, pos) => manager()?.playBgm({ ...bgm, pos }), playBgs: (bgs, pos) => manager()?.playBgs({ ...bgs, pos }),
        playMe: me => manager()?.playMe(me), playSe: se => manager()?.playSe(se), playStaticSe: se => manager()?.playSe(se),
        stopBgm: () => manager()?.stopBgm(), stopBgs: () => manager()?.stopBgs(), stopMe: () => manager()?.stopMe(), stopSe: () => manager()?.stopSe(),
        stopAll() { manager()?.stopAll(); },
        fadeOutBgm: seconds => manager()?.fadeOutBgm(seconds), fadeOutBgs: seconds => manager()?.fadeOutBgs(seconds), fadeOutMe: () => manager()?.stopMe(),
        saveBgm: () => manager()?.saveBgm() ?? { name: '', volume: 90, pitch: 100, pan: 0, pos: 0 }, saveBgs: () => manager()?.saveBgs() ?? { name: '', volume: 90, pitch: 100, pan: 0, pos: 0 },
        replayBgm: bgm => manager()?.playBgm(bgm), replayBgs: bgs => manager()?.playBgs(bgs)
      });
    }
    const db = scene.project?.database || {};
    const tables = { Actors: 'actors', Classes: 'classes', Skills: 'skills', Items: 'items', Weapons: 'weapons', Armors: 'armors', Enemies: 'enemies', Troops: 'troops', States: 'states', Animations: 'animations', Tilesets: 'tilesets', CommonEvents: 'commonevents', System: 'system' };
    for (const [name, key] of Object.entries(tables)) if (db[key]) { pluginGlobals[`$data${name}`] = db[key]; if (name !== 'System' && name !== 'CommonEvents') mvBuiltins[`$data${name}`] = db[key]; }
  };
  // Second phase, after the plugins have wrapped the engine: database post-processing hook and
  // the game objects themselves.
  // Engine objects are rebuilt on every page load (a map transfer builds a new scene, and its runtime with it), so their
  // own state rides in `rpgExtra.mvEngine`, serialized with the engine's JsonEx. Gold, items
  // and members already live in rpgExtra through the party bridge and are left out.
  const BRIDGED_PARTY_KEYS = new Set(['_gold', '_items', '_weapons', '_armors', '_actors']);
  let engineReady = false;
  // ---- Save-data registrations (the game's `SaveData.register(:x) { save_value..; load_value..; new_game_value.. }`) ----
  // The converter turned each into an object of methods (`library.boot`, units `BootValue_<id>`). At first use every
  // registered value is created (`new_game_value`) or rebuilt from the saved state, then handed to its `load_value` (which
  // assigns the game's global: `$player`, `$bag`, ...). Every map change reloads the page, so after each script the values
  // are written back (`save_value`) as plain data: class name + fields, with shared/cyclic references kept by id.
  const bootIds = library?.boot || [];
  let bootReady = !(library?.boot?.length || library?.bootStatements?.length) || dialect !== 'rgss';
  const encodeState = (value, seen = new Map()) => {
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return value ?? null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'function' || typeof value === 'symbol') return null;
    if (seen.has(value)) return { $ref: seen.get(value) };
    const id = seen.size;
    seen.set(value, id);
    if (Array.isArray(value)) return { $id: id, $a: value.map(item => encodeState(item, seen)) };
    if (value instanceof Date) return { $id: id, $date: value.getTime() };
    if (value instanceof Set) return { $id: id, $set: [...value].map(item => encodeState(item, seen)) };
    if (value instanceof Map) return { $id: id, $map: [...value].map(([key, item]) => [encodeState(key, seen), encodeState(item, seen)]) };
    const fields = {};
    for (const key of Object.keys(value)) fields[key] = encodeState(value[key], seen);
    const constructorName = Object.getPrototypeOf(value)?.constructor?.name;
    return constructorName && constructorName !== 'Object' ? { $id: id, $c: constructorName, $p: fields } : { $id: id, $o: fields };
  };
  const decodeState = (data, refs = new Map()) => {
    if (data === null || typeof data !== 'object') return data;
    if ('$ref' in data) return refs.get(data.$ref);
    if (data.$a) { const out = []; refs.set(data.$id, out); for (const item of data.$a) out.push(decodeState(item, refs)); return out; }
    if ('$date' in data) { const out = new Date(data.$date); refs.set(data.$id, out); return out; }
    if (data.$set) { const out = new Set(); refs.set(data.$id, out); for (const item of data.$set) out.add(decodeState(item, refs)); return out; }
    if (data.$map) { const out = new Map(); refs.set(data.$id, out); for (const [key, item] of data.$map) out.set(decodeState(key, refs), decodeState(item, refs)); return out; }
    const Class = data.$c ? resolveClass(data.$c) : null;
    const raw = data.$c ? Object.create(Class?.prototype ?? Object.prototype) : {};
    const out = data.$c ? gameInstance(raw) : raw;
    refs.set(data.$id, out);
    for (const [key, item] of Object.entries(data.$p ?? data.$o ?? {})) raw[key] = decodeState(item, refs);
    return out;
  };
  const bootStatementNames = library?.bootStatements || [];
  const ensureBoot = () => {
    if (bootReady) return;
    bootReady = true;
    // A game reopens Ruby's own classes (`class Numeric; def to_s_formatted`). Ruby2JS emits those as classes of the same name, but
    // JS numbers, strings and arrays never see them, so each method is installed on the matching JS prototype. A method the JS
    // built-in or this shim already has is left alone: the built-in wins, as the library only fills in what Ruby adds.
    for (const name of VALUE_CLASSES) { try { if (Object.hasOwn(units, name)) unit(name); } catch (error) { console.warn(`MWGP reopened value class ${name} could not be loaded`, error); } }
    const builtinTargets = { Numeric: Number.prototype, Integer: Number.prototype, Float: Number.prototype, String: String.prototype, Array: Array.prototype };
    for (const [name, target] of Object.entries(builtinTargets)) {
      try {
        const reopened = unit(name);
        if (typeof reopened !== 'function' || !reopened.prototype) continue;
        for (const method of Object.getOwnPropertyNames(reopened.prototype)) {
          if (method === 'constructor' || method in target) continue;
          const descriptor = Object.getOwnPropertyDescriptor(reopened.prototype, method);
          if (typeof descriptor.value === 'function') Object.defineProperty(target, method, { value: descriptor.value, writable: true, configurable: true, enumerable: false });
        }
      } catch (error) { console.warn(`MWGP reopened built-in ${name} could not be installed`, error); }
    }
    const saved = (rgss().boot ||= {});
    // Save-data constructors may query registries filled by top-level
    // registrations (for example a Player constructor asks for the first
    // trainer type). Populate those before creating new-game values.
    runBootStatements();
    for (const name of bootIds) {
      const id = name.replace(/^BootValue_/, '');
      try {
        const record = unit(name);
        if (!record || typeof record.load_value !== 'function') continue;
        const source = String(record.load_value);
        const target = /[$]([A-Za-z_0-9]+)\s*=/.exec(source)?.[1];
        // Values the runtime already stands in for with its own objects (switches, variables, map, ...) keep those.
        if (target && `$${target}` in builtins) continue;
        if (saved[id] !== undefined) record.load_value(decodeState(saved[id]));
        else if (Object.hasOwn(record, 'new_game_value') && typeof record.new_game_value === 'function') record.load_value(record.new_game_value());
      } catch (error) { console.warn(`MWGP save-data value "${id}" could not be set up: ${String(error?.message || error).slice(0, 160)}`); }
    }
  };
  // Registrations on handler registries (`MenuHandlers.add`, `GameData::X.register`, ...): each statement is a unit whose code
  // runs when loaded. They run in script order, once, quietly: a statement that cannot run is counted, not logged one by one.
  const runBootStatements = () => {
    if (!bootStatementNames.length || dialect !== 'rgss') return;
    let failed = 0;
    for (const name of bootStatementNames) {
      try { compile(attachNestedModules(fixExportedGetters(units[name]))).call(scope, scope); }
      catch (error) { failed++; if (failed <= 3) warnOnce(`registration ${name}`, String(error?.message || error).slice(0, 100)); }
    }
    if (failed) console.warn(`MWGP ${failed} of ${bootStatementNames.length} handler registrations could not run`);
  };
  const snapshotBoot = () => {
    if (!bootIds.length || dialect !== 'rgss') return;
    const saved = (rgss().boot ||= {});
    for (const name of bootIds) {
      const id = name.replace(/^BootValue_/, '');
      try {
        const record = loaded.get(name);
        if (!record || typeof record.save_value !== 'function' || saved[id] === undefined && !bootTouched.has(name)) continue;
        saved[id] = encodeState(record.save_value());
      } catch (error) { warnOnce(`save-data ${id}`, String(error?.message || error).slice(0, 120)); }
    }
  };
  const bootTouched = new Set(bootIds);
  const snapshotEngine = () => {
    const G = pluginGlobals;
    if (!engineReady || !G.JsonEx?.stringify) return;
    try {
      const partyData = {};
      for (const key of Object.keys(G.$gameParty)) if (!BRIDGED_PARTY_KEYS.has(key)) partyData[key] = G.$gameParty[key];
      scene.rpgExtra.mvEngine = { system: G.JsonEx.stringify(G.$gameSystem), actors: G.JsonEx.stringify(G.$gameActors), party: G.JsonEx.stringify(partyData) };
      // Screen tint/pictures and the timer are objects plugins commonly mutate; carried when the engine has them.
      for (const [key, global] of [['screen', '$gameScreen'], ['timer', '$gameTimer']]) if (G[global]) scene.rpgExtra.mvEngine[key] = G.JsonEx.stringify(G[global]);
    } catch (error) { warnOnce('engine state snapshot', String(error?.message || error)); }
  };
  const restoreEngine = publish => {
    const G = pluginGlobals, saved = scene.rpgExtra.mvEngine;
    if (!saved || !G.JsonEx?.parse) return;
    try {
      if (saved.system) publish('$gameSystem', G.JsonEx.parse(saved.system));
      if (saved.party) { const data = G.JsonEx.parse(saved.party); for (const key of Object.keys(data)) if (!BRIDGED_PARTY_KEYS.has(key)) G.$gameParty[key] = data[key]; }
      if (saved.actors) publish('$gameActors', G.JsonEx.parse(saved.actors));
      if (saved.screen && G.$gameScreen) publish('$gameScreen', G.JsonEx.parse(saved.screen));
      if (saved.timer && G.$gameTimer) publish('$gameTimer', G.JsonEx.parse(saved.timer));
    } catch (error) { warnOnce('engine state restore', String(error?.message || error)); }
  };
  const bootEngineObjects = () => {
    const G = pluginGlobals;
    if (typeof G.Game_Party !== 'function') return;
    if (!G.$dataSystem) { console.warn('MWGP engine objects unavailable: plugins run against stubs'); return; }
    try {
      // Each object is published the moment it exists: plugin constructors reach for the
      // globals created before them (`$gameSystem` inside `Game_Party`, ...).
      const publish = (global, value) => { G[global] = value; mvBuiltins[global] = value; return value; };
      for (const [global, Class] of [['$gameTemp', 'Game_Temp'], ['$gameSystem', 'Game_System'], ['$gameScreen', 'Game_Screen'], ['$gameTimer', 'Game_Timer'], ['$gameMessage', 'Game_Message']]) {
        if (typeof G[Class] === 'function') publish(global, new G[Class]());
      }
      const party = new G.Game_Party();
      const bridge = (key, get, set) => Object.defineProperty(party, key, { configurable: true, enumerable: true, get, set: set || (() => {}) });
      bridge('_gold', () => scene.rpgExtra.gold, value => { scene.rpgExtra.gold = value; });
      bridge('_items', () => scene.rpgExtra.items);
      bridge('_weapons', () => scene.rpgExtra.weapons ||= {});
      bridge('_armors', () => scene.rpgExtra.armors ||= {});
      bridge('_actors', () => scene.rpgExtra.party, value => { scene.rpgExtra.party = value; });
      publish('$gameParty', party);
      if (typeof G.Game_Actors === 'function') publish('$gameActors', new G.Game_Actors());
      if (typeof G.Game_Troop === 'function') publish('$gameTroop', new G.Game_Troop());
      // During map play the engine always has a current scene; plugins reach through it (`SceneManager._scene._windowLayer`).
      // The scene layer is not loaded, so it is an inert map scene with an empty window layer.
      if (G.SceneManager && !G.SceneManager._scene) G.SceneManager._scene = { _windowLayer: { children: [] }, _active: true, isActive: () => true };
      restoreEngine(publish);
    } catch (error) {
      console.warn(`MWGP engine object setup failed: ${String(error?.message || error).slice(0, 200)} ${describeThrow(error)}`);
    }
    // DataManager.isDatabaseLoaded() is the hook plugins use to post-process the database
    // (notetags, derived fields). The engine reads the tables off `window`, so expose them
    // there for the call, empty where the manifest has no table.
    try {
      for (const file of G.DataManager?._databaseFiles || []) {
        globalThis[file.name] = G[file.name] || globalThis[file.name] || [];
        G[file.name] ||= globalThis[file.name];
      }
      // The engine's loader runs `DataManager.onLoad(table)` on every database file (note metadata: `<tag:value>` -> `meta`).
      for (const file of G.DataManager?._databaseFiles || []) { try { G.DataManager?.onLoad?.(G[file.name]); } catch (error) { console.warn(`MWGP DataManager.onLoad(${file.name}) failed: ${String(error?.message || error).slice(0, 160)}`); } }
      G.DataManager?.isDatabaseLoaded?.();
      // Plugins also finish their database setup when the engine's boot scene ends (tags, derived fields); no scene runs here, so end it on an inert one.
      const Boot = unit('Scene_Boot');
      if (typeof Boot === 'function') Boot.prototype.terminate?.call(Object.create(Boot.prototype));
    } catch (error) {
      console.warn(`MWGP database post-processing failed: ${String(error?.message || error).slice(0, 200)} ${describeThrow(error)}`);
    }
    engineReady = !!pluginGlobals.$gameParty;
  };
  const ensurePlugins = () => {
    if (pluginsLoaded || dialect !== 'mv' || !pluginLibrary?.order?.length) { pluginsLoaded = true; return; }
    pluginsLoaded = true;
    pluginsLoading = true;
    pluginGlobals.$plugins = pluginLibrary.order.map(name => ({ name, status: true, description: pluginLibrary.descriptions?.[name] || '', parameters: { ...(pluginLibrary.parameters?.[name] || {}) } }));
    // nw.js host shim: MV games are packaged as nw.js apps, so plugins call Node's `require`,
    // `process` and friends. The browser has no disk: reads of files throw ENOENT like a
    // missing file would (plugins probe optional files that way), writes are dropped.
    const enoent = path => Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' });
    const nodeModules = {
      fs: {
        readFileSync: path => { throw enoent(path); }, existsSync: () => false, readdirSync: () => [],
        statSync: path => { throw enoent(path); }, writeFileSync() {}, mkdirSync() {}, unlinkSync() {},
        readFile: (path, ...args) => { const callback = args.pop(); if (typeof callback === 'function') callback(enoent(path)); }
      },
      path: {
        sep: '/', join: (...parts) => parts.join('/').replace(/\/+/g, '/'), resolve: (...parts) => parts.join('/').replace(/\/+/g, '/'),
        dirname: path => String(path).replace(/\/[^/]*$/, '') || '/', basename: path => String(path).split('/').pop(),
        extname: path => (String(path).match(/(\.[^./]+)$/) || [''])[0]
      }
    };
    pluginGlobals.require = name => nodeModules[String(name).replace(/^node:/, '')] || lenient(`require(${name})`);
    // Plugins locate themselves through their <script> tag (file-name checks, base paths).
    const scriptTag = () => ({ src: currentScriptSrc, type: 'text/javascript', getAttribute: attribute => attribute === 'src' ? currentScriptSrc : null });
    if (typeof document !== 'undefined') {
      pluginGlobals.document = new Proxy(document, {
        get: (target, key) => {
          if (key === 'currentScript') return scriptTag();
          if (key === 'getElementsByTagName') return tag => String(tag).toLowerCase() === 'script' ? [scriptTag()] : target.getElementsByTagName(tag);
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        set: (target, key, value) => { target[key] = value; return true; }
      });
    }
    pluginGlobals.process = { mainModule: { filename: '/index.html' }, platform: 'browser', env: {}, versions: {}, argv: [], cwd: () => '/', nextTick: callback => Promise.resolve().then(callback), on() {} };
    // Host-provided helper the engine core assumes (nw.js logger); inert here.
    const makeLogger = tag => ({
      trace() {}, debug() {}, info() {},
      warn: (...args) => warnOnce(`log:${tag}:${String(args[1] ?? args[0]?.message ?? args[0]).slice(0, 80)}`, args[0]?.err?.message || ''),
      error: (...args) => warnOnce(`log:${tag}:${String(args[1] ?? args[0]?.message ?? args[0]).slice(0, 80)}`, args[0]?.err?.message || ''),
      fatal() {}, child: () => makeLogger(tag)
    });
    pluginGlobals.Logger = { createDefaultLogger: makeLogger, createLogger: makeLogger };
    const scope = pluginScope();
    let failed = 0;
    // Plugins compile notetag/eval strings with `new Function(...)`; those run in the real global
    // scope, which cannot see the sandbox's globals. Route `Function` through the sandbox scope.
    const ScopedFunction = function (...args) {
      const body = String(args.pop() ?? '');
      return new Function('__scope', `with (__scope) { return function anonymous(${args.join(',')}\n) {\n${body}\n}; }`)(scope);
    };
    ScopedFunction.prototype = Function.prototype;
    pluginGlobals.Function = ScopedFunction;
    // `window[name]` is how the engine (JsonEx, plugins) looks classes and shared state up:
    // sandbox globals first, then the real window. Writes stay inside the sandbox.
    if (typeof window !== 'undefined') {
      pluginGlobals.window = new Proxy(window, {
        get: (target, key) => {
          if (typeof key === 'string' && key in pluginGlobals) return pluginGlobals[key];
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' && !/^[A-Z]/.test(String(key)) ? value.bind(target) : value;
        },
        has: (target, key) => (typeof key === 'string' && key in pluginGlobals) || key in target,
        set: (target, key, value) => { pluginGlobals[key] = value; return true; }
      });
    }
    if (pluginLibrary.engineSources) loadEngine(scope);
    // The engine's own PluginManager is kept (plugins call its statics); its parameter table is
    // seeded from the manifest instead of `setup()`, which would load script tags.
    const engineManager = pluginGlobals.PluginManager;
    if (engineManager && typeof engineManager.setParameters === 'function') {
      for (const name of pluginLibrary.order) engineManager.setParameters(name, { ...(pluginLibrary.parameters?.[name] || {}) });
      engineManager.registerCommand ||= () => {};
    } else {
      pluginGlobals.PluginManager = {
        parameters: name => ({ ...(pluginLibrary.parameters?.[name] || {}) }),
        registerCommand() {}, callCommand() {}
      };
      // Stubs for critical plugins
      pluginGlobals.Saba = {
        Tachie: { initialize() {}, update() {}, show() {}, hide() {}, move() {}, erase() {} },
        BattleTachie: { initialize() {}, update() {}, show() {}, hide() {} }
      };
      pluginGlobals.AKUNOU = { MapScrollDisable: { isDisabled: () => false } };
      pluginGlobals.TkoolMV = { PluginCommandBook: { findCommand: () => null } };
      pluginGlobals.TE = { CALL_MAP_EVENT: { call: () => {} } };
    }
    for (const name of pluginLibrary.order) {
      const source = pluginLibrary.sources?.[name];
      if (!source) continue;
      if (!evalInSandbox(`plugin "${name}"`, source, scope, `js/plugins/${name}.js`)) failed++;
    }
    if (pluginLibrary.engineSources) bootEngineObjects();
    pluginsLoading = false;
    console.info(`MWGP plugin library: ${pluginLibrary.order.length - failed}/${pluginLibrary.order.length} plugins evaluated`);
  };

  // ---- the game's own library, loaded lazily -------------------------------------
  const units = library?.units || {};
  const loaded = new Map();
  const loading = new Set();
  // Ruby2JS exports a module's private helpers as `get name() { return name.call(this) }`; for a helper that takes
  // parameters the getter would run it with none at load time, so those are exported as the function itself.
  const hasParameters = (js, fn) => { const at = js.indexOf(`function ${fn}(`); return at >= 0 && js.slice(at + fn.length + 10).trimStart()[0] !== ")"; };
  // No line-start anchor: several such getters commonly share one line in an object-literal return statement
  // (`{register, get, try_get, keys, get exists() {...}}`), which a `^`-anchored match would silently never see.
  const fixExportedGetters = js => js.replace(/\bget (\w+)\(\) \{\s*return \1\.call\(this\)\s*\}/g, (whole, fn) =>
    hasParameters(js, fn) ? fn : whole);
  // Ruby's `hash.each { |pair| ... }` is emitted as `for (x of hash)`, and a plain object is not iterable: loops over a
  // simple expression go through `__each`, which yields [key, value] pairs for a plain object and passes anything
  // iterable (arrays, Maps, Sets, ranges) through untouched.
  const FOR_OF = /for [(](let|const|var) ([^;]*?) of ([A-Za-z_$][\w$.]*(?:[[][^\]]*[\]])*)[)]/g;
  const iterableLoops = js => dialect !== 'rgss' ? js : js.replace(FOR_OF, (whole, kind, target, subject) => `for (${kind} ${target} of __each(${subject}))`);
  const compile = (js, tail = '') => new Function('scope', `with (scope) {\n${iterableLoops(js)}\n${tail}\n}`);
  // A game that reopens one of the runtime's value classes (`class Color`) and rebuilds its constructor around the engine's
  // (`alias init_original initialize`, rewritten by the converter into `this.set(...)`) gets instances of the runtime's class: the
  // unit's class extends it, so `new Color(...)` inside the game's own code builds something the runtime's classes accept.
  const extendBuiltinValueClass = (name, source) => {
    if (dialect !== 'rgss' || typeof rgssClasses?.[name] !== 'function' || typeof source !== 'string') return source;
    const header = new RegExp(`\\bclass ${name} \\{`);
    if (!header.test(source) || !source.includes('this.set(') || !/constructor\([^)]*\) \{/.test(source)) return source;
    builtins[`__shim_${name}`] = rgssClasses[name];
    return source.replace(header, `class ${name} extends __shim_${name} {`).replace(/constructor\(([^)]*)\) \{/, 'constructor($1) { super();');
  };
  const unit = name => {
    if (dialect === 'mv') { ensurePlugins(); return typeof pluginGlobals[name] === 'function' ? pluginGlobals[name] : engineClasses.get(name); }
    if (loaded.has(name)) return loaded.get(name);
    if (!Object.hasOwn(units, name) || loading.has(name) || !IDENTIFIER.test(name)) return undefined;
    loading.add(name);
    try {
      // `this` is the scope so top-level reflection calls (`method_defined`) resolve to built-ins.
      const exported = compile(attachNestedModules(fixExportedGetters(extendBuiltinValueClass(name, units[name]))), `return typeof ${name} !== 'undefined' ? ${name} : undefined;`).call(scope, scope);
      flushDeferredMixins();
      const adapted = adaptRubyHash(exported);
      // Data classes whose registry the game loads from a shipped file (`static DATA_FILENAME = "types.dat"`): fill `DATA`
      // from the exported Marshal data, rebuilt as instances of these very classes.
      if (exported && typeof exported === 'object' && shippedTables.size) {
        const lookup = part => (part === name ? exported : undefined);
        for (const cls of Object.values(exported)) {
          if (typeof cls !== 'function' || typeof cls.DATA_FILENAME !== 'string') continue;
          const table = shippedData(`data/${cls.DATA_FILENAME}`, lookup);
          if (table && typeof table === 'object') cls.DATA = table;
        }
      }
      // Registry lookups raise a bare string (`raise "Unknown ID #{x}"`): rethrow as an Error so the failure carries a stack.
      if (exported && typeof exported === 'object') {
        for (const cls of Object.values(exported)) {
          if (typeof cls !== 'function' || typeof cls.get !== 'function' || !cls.DATA) continue;
          const original = cls.get;
          cls.get = function (...args) { try { return original.apply(this, args); } catch (error) { throw typeof error === 'string' ? new Error(`${cls.name}.get: ${error}`) : error; } };
        }
      }
      // The game's registry entries (`GameData::TerrainTag.register(...)`) are top-level calls outside any unit, so a
      // registry that comes up empty answers `try_get` with a permissive record (every flag false) instead of nil.
      if (exported && typeof exported === 'object') {
        for (const cls of Object.values(exported)) {
          if (typeof cls !== 'function' || typeof cls.try_get !== 'function' || !cls.DATA || Object.keys(cls.DATA).length) continue;
          const original = cls.try_get;
          const blank = new Proxy({}, { get: (_, key) => (key === "then" || typeof key === "symbol" ? undefined : key === "id" ? "None" : false) });
          cls.try_get = function (other) { return original.call(this, other) ?? blank; };
        }
      }
      // A reachable class/module can be only partially transpiled (for
      // example, a Ruby reopening whose method body was outside the selected
      // library slice). Keep the event alive: calls to known game-defined but
      // absent methods become the same loud callable stub used for free names,
      // rather than a fatal `undefined is not a function`.
      // RGSS engine built-ins the game's scripts extend but never create: `RPG::Cache` keeps its bitmaps in `@cache`.
      // ... and the small RPG data classes the engine defines (audio file descriptors carry name, volume and pitch).
      if (name === 'RPG' && adapted && typeof adapted === 'object' && !adapted.AudioFile) {
        adapted.AudioFile = class AudioFile { constructor(name = '', volume = 100, pitch = 100) { this._name = name; this._volume = volume; this._pitch = pitch; } get name() { return this._name; } set name(value) { this._name = value; } get volume() { return this._volume; } set volume(value) { this._volume = value; } get pitch() { return this._pitch; } set pitch(value) { this._pitch = value; } };
      }
      if (name === 'RPG' && adapted?.Cache && typeof adapted.Cache === 'object' && adapted.Cache._cache === undefined) adapted.Cache._cache = {};
      // `RPG::Cache.clear` is RGSS's own (it empties the bitmap cache) and the game only extends the module. Without it the call lands on
      // the generic Hash#clear, which deleted every function of the module.
      if (name === 'RPG' && adapted?.Cache && typeof adapted.Cache === 'object' && !Object.hasOwn(adapted.Cache, 'clear')) {
        Object.defineProperty(adapted.Cache, 'clear', { configurable: true, enumerable: false, value: () => { adapted.Cache._cache = {}; } });
      }
      // The game's classes construct instances that honour the call-vs-property rule (see `gameInstance`).
      let exposed = adapted;
      if (dialect === 'rgss' && typeof adapted === 'function') exposed = gameClass(adapted);
      else if (dialect === 'rgss' && adapted && typeof adapted === 'object') {
        for (const member of Object.keys(adapted)) {
          try { const value = adapted[member]; if (typeof value === 'function' && /^[A-Z]/.test(member) && value.prototype) adapted[member] = gameClass(value); } catch { /* frozen or a getter that needs the engine: left as is */ }
        }
      }
      const safeExport = exposed && (typeof exposed === 'object' || typeof exposed === 'function')
        ? new Proxy(exposed, { get: (target, key, receiver) => {
          if (Reflect.has(target, key)) {
            // A constant the unit exports that is a built-in with internal slots (a RegExp) must be read on itself, not on the proxy.
            const builtin = target instanceof RegExp || target instanceof Map || target instanceof Set || target instanceof Date;
            const value = Reflect.get(target, key, builtin ? target : receiver);
            if (builtin) return typeof value === 'function' ? value.bind(target) : value;
            if (typeof key === 'string' && !key.startsWith('_') && typeof value !== 'function' && callableMethods.has(key)) return () => value;
            return value;
          }
          return typeof key === 'string' && definedMethods.has(key) ? stub(`${name}.${key}`) : undefined;
        } })
        : exposed;
      // Methods the game adds to one of the runtime's own classes (`class Color; def to_rgb32`): the runtime's instances answer them too.
      if (dialect === 'rgss' && VALUE_CLASSES.has(name) && typeof exported === 'function' && exported.prototype && typeof rgssClasses?.[name] === 'function') {
        const target = rgssClasses[name].prototype;
        for (const member of Object.getOwnPropertyNames(exported.prototype)) {
          if (member === 'constructor' || member in target) continue;
          const descriptor = Object.getOwnPropertyDescriptor(exported.prototype, member);
          if (descriptor) Object.defineProperty(target, member, { ...descriptor, enumerable: false, configurable: true });
        }
      }
      loaded.set(name, safeExport);
    } catch (error) {
      console.error(`MWGP RGSS library unit "${name}" failed to load`, error);
      loaded.set(name, undefined);
    } finally { loading.delete(name); }
    return loaded.get(name);
  };

  const startupGlobalTried = new Set();
  // The runtime's plain value classes: a game that reopens one adds methods its instances must answer; the unit is loaded up front because the
  // name `Color` resolves to the runtime's class and would never ask for it.
  const VALUE_CLASSES = new Set(['Color', 'Tone', 'Rect', 'Font']);
  const scope = new Proxy({}, {
    has: (_, key) => typeof key === 'string' && !JS_BUILTINS.has(key) && (dialect !== 'mv' || key in mvBuiltins || !(key in globalThis)),
    get: (_, key) => {
      if (typeof key === 'symbol') return undefined;
      // MV: the plugin/engine layer replaces some built-ins, so it must be up before any lookup.
      if (dialect === 'mv') ensurePlugins();
      if (key in dialectBuiltins()) return dialectBuiltins()[key];
      if (typeof key === 'string' && /^\$game[A-Z]/.test(key)) {
        const rubyName = key.replace(/^\$game([A-Z])/, (_, letter) => `$game_${letter.toLowerCase()}`).replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
        if (rubyName in dialectBuiltins()) return dialectBuiltins()[rubyName];
      }
      if (dialect === 'mv') {
        if (key in pluginGlobals) return pluginGlobals[key];
        if (engineClasses.has(key) || engineNames.has(key)) return engineClass(key);
      }
      if (typeof key === 'string' && key.startsWith('$data_')) {
        const data = shippedDataGlobal(key);
        if (data !== undefined) return data;
      }
      const found = unit(key);
      if (found !== undefined) return found;
      // Ruby resolves a bare constant through the enclosing classes (`Owner` inside `class Pokemon` is `Pokemon::Owner`). The output
      // names it bare, so a capitalised name no unit answers is looked up among the classes nested in the units already loaded.
      if (typeof key === 'string' && /^[A-Z]/.test(key)) {
        for (const host of loaded.values()) {
          if ((typeof host === 'function' || (host && typeof host === 'object')) && Object.hasOwn(host, key) && typeof host[key] === 'function') return host[key];
        }
      }
      // A start-up global (`$Name`) the game's own boot builds with `$Name = Name.new` (then `.setup(map_id)`) and no
      // save-data value restores: the runtime does not run that boot, so it constructs the game's class of that name once,
      // the way the boot would, instead of answering a stub that swallows every call. Anything that fails stays a stub.
      if (typeof key === 'string' && /^\$[A-Z]/.test(key) && !startupGlobalTried.has(key)) {
        startupGlobalTried.add(key);
        const Class = unit(key.slice(1));
        if (typeof Class === 'function') {
          try {
            const instance = new Class();
            dialectBuiltins()[key] = instance;
            const mapId = dialectBuiltins().$game_map?.map_id;
            if (typeof instance.setup === 'function') instance.setup(typeof mapId === 'function' ? mapId.call(dialectBuiltins().$game_map) : mapId);
            return instance;
          } catch (error) { delete dialectBuiltins()[key]; console.warn(`MWGP RGSS start-up global ${key} could not be built`, error); }
        }
      }
      return stub(key);
    },
    set: (_, key, value) => {
      const rubyName = typeof key === 'string' && /^\$game[A-Z]/.test(key)
        ? key.replace(/^\$game([A-Z])/, (_, letter) => `$game_${letter.toLowerCase()}`).replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
        : key;
      dialectBuiltins()[rubyName] = value;
      return true;
    }
  });

  // The Interpreter a snippet runs inside: the game's class when it has one (so its
  // helper methods exist as `this.<name>`), else a bare object.
  let interpreter = null;
  const interpreterFor = event => {
    if (dialect === 'mv') return { _mapId: mapId, _eventId: event?.id ?? 0, eventId: () => event?.id ?? 0, character: id => mvBuiltins.$gameMap.event(id) };
    const Class = library?.interpreter ? unit(library.interpreter) : null;
    interpreter = Class?.prototype ? Object.create(Class.prototype) : {};
    Object.assign(interpreter, { _map_id: mapId, _event_id: event?.id ?? 0, _list: [], _index: 0, _params: [] });
    return interpreter;
  };

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const compiledAsync = new Map();
  // Snippets the converter lifted to async (they await frame waits) compile as async function bodies.
  const asyncBody = js => {
    if (!compiledAsync.has(js)) compiledAsync.set(js, new AsyncFunction('scope', `with (scope) {
${iterableLoops(js)}
}`));
    return compiledAsync.get(js);
  };
  const compiled = new Map();
  const body = js => {
    if (!compiled.has(js)) compiled.set(js, compile(js));
    return compiled.get(js);
  };
  const describe = script => String(script?.source ?? script ?? '').slice(0, 160);
  // Ruby scripts carry their transpiled `js`; MV/MZ scripts are JavaScript already, so the
  // converter stores only `source` (a condition's source is an expression to return).
  const jsOf = (script, condition) => typeof script?.js === 'string' ? script.js
    : dialect === 'mv' && typeof script?.source === 'string' ? (condition ? `return (${script.source}\n);` : script.source) : undefined;
  const usable = (script, condition) => script?.error === undefined && jsOf(script, condition) !== undefined;

  return {
    // A scene the game's own code asked for (`$scene = Scene_Menu.new` in a
    // script): the assigned instance, once, or null. The player's map scene
    // is the marker, so returning to it (or never leaving) reads as null;
    // the caller decides by the instance's class whether it runs it.
    takeSceneRequest() {
      if (dialect === 'mv') return null;
      const assigned = builtins.$scene;
      if (!assigned || assigned === mapSceneMarker) return null;
      builtins.$scene = mapSceneMarker;
      if (!isGameSceneInstance(assigned)) { warnOnce('$scene=', 'was assigned something without a main loop; staying on the map'); return null; }
      return assigned;
    },
    // What the shim implements, for tools/rgss-coverage.mjs: every built-in name with its own
    // member names (getters are listed, not invoked).
    // A canvas the game wrote under this name (see writeImage), for the scene to draw.
    imageCanvas,
    // The game's own Game_Screen zoom (Game_Screen.startZoom from a script or plugin), advanced by `seconds`:
    // { scale, x, y } with the zoom centre in screen pixels, or null when the engine has none or nothing is zoomed.
    // MZ's updateZoom advances by SceneManager._deltaTime, MV's by one frame per call.
    screenZoom(seconds = 1 / 60) {
      const screen = pluginGlobals.$gameScreen;
      if (dialect !== 'mv' || !screen || typeof screen.zoomScale !== 'function') return null;
      try {
        if (/_deltaTime/.test(String(screen.updateZoom))) {
          if (pluginGlobals.SceneManager) pluginGlobals.SceneManager._deltaTime = seconds;
          screen.updateZoom();
        } else for (let i = 0, frames = Math.round(seconds * 60); i < frames; i++) screen.updateZoom?.();
        const scale = Number(screen.zoomScale());
        if (!(scale > 0) || Math.abs(scale - 1) < 1e-6) return null;
        return { scale, x: Number(screen._zoomX || 0), y: Number(screen._zoomY || 0) };
      } catch (error) { warnOnce('screenZoom', `Game_Screen zoom failed: ${error.message}`); return null; }
    },
    // The display objects of the RGSS screen right now (diagnostics).
    screenItems: () => screen?.debug?.() ?? [],
    introspect() {
      // (diagnostics) the frames the script clock has run, and the scripts waiting on one
      // eslint-disable-next-line no-unused-labels
      const own = value => {
        if (!value || (typeof value !== 'object' && typeof value !== 'function')) return [];
        try { return Reflect.ownKeys(value).filter(key => typeof key === 'string'); } catch { return []; }
      };
      return {
        dialect,
        builtins: Object.fromEntries(Object.entries(dialectBuiltins()).map(([name, value]) => [name, { type: typeof value, members: own(value) }])),
        // Every distinct call that hit the loud "not implemented" path so far (the remaining script gaps).
        frames: graphicsFrames + graphicsFrameOffset,
        warned: [...warned]
      };
    },
    // Call Script: run, then play the queued waits in order. Errors are logged with the
    // original Ruby and never stop the event.
    async run(script, state, event) {
      if (!usable(script, false)) {
        console.warn('MWGP RGSS script could not be transpiled and was skipped', describe(script), script?.error ?? '');
        return;
      }
      current = { state, event };
      const mine = queue = [];
      const screenMark = screen?.mark();
      ensureBoot();
      try {
        const result = script.async === true ? await asyncBody(jsOf(script, false)).call(interpreterFor(event), scope) : body(jsOf(script, false)).call(interpreterFor(event), scope);
        void result;
        const pending = mine; queue = null;
        for (const thunk of pending) await thunk();
        return true;
      } catch (error) {
        console.error('MWGP RGSS script failed', describe(script), error, error?.stack || new Error('(no JS stack: a bare Ruby raise)').stack);
        screen?.disposeSince(screenMark);
        return false;
      } finally { queue = null; snapshotEngine(); snapshotBoot(); }
    },
    // Display-text conversion: the game's own escape chain when its loaded plugins define one.
    // Vanilla MV converts inside Window_Base (which the player does not run); whole-suite plugins instead
    // route the conversion through TextManager.convertEscapeCharacters (standard codes, backslashes folded
    // to the engine's ESC marker) and TextManager.convertExtraEscapeCharacters (the game's own codes,
    // computed from live state - exactly what the converter could only leave literal). The player runs
    // every displayed line through that chain first; null means "no game-side chain", and the caller keeps
    // its own MV-faithful resolver. state/event are the display-time bridge context (the same one scripts
    // run with), so $gameVariables/$gameParty inside the game's escape code see live values.
    convertDisplayText(text, state, event) {
      if (dialect !== 'mv') return null;
      ensurePlugins();
      const tm = pluginGlobals.TextManager;
      const base = typeof tm?.convertEscapeCharacters === 'function';
      const extra = typeof tm?.convertExtraEscapeCharacters === 'function';
      if (!base && !extra) return null;
      const saved = { current, queue };
      current = { state, event }; queue = null;
      try {
        let out = String(text);
        if (base) out = String(tm.convertEscapeCharacters.call(tm, out));
        if (extra) {
          // A chain with only the extra half still receives raw backslashes in the window pipeline;
          // fold them the way the aliased base step does.
          if (!base) out = out.replace(/\\\\/g, '\x1b\x1b').replace(/\\/g, '\x1b');
          out = String(tm.convertExtraEscapeCharacters.call(tm, out));
        }
        return out;
      } catch (error) {
        if (!warned.has('TextManager escape chain')) {
          warned.add('TextManager escape chain');
          console.warn(`MWGP the game's TextManager escape chain failed; using the player's own codes from here on: ${String(error?.message || error).slice(0, 160)}`);
        }
        return null;
      } finally { current = saved.current; queue = saved.queue; }
    },
    // Plugin Command: MV 356 runs the game's own `Game_Interpreter#pluginCommand` chain (each plugin aliases it); MZ 357
    // (`plugin` given) runs the command that plugin registered (`PluginManager.callCommand`). Both on a real engine
    // interpreter. Returns false when nothing can run it (not MV/MZ, no engine loaded, or no plugin registered the MZ command).
    // The game's own list builders (Window_ItemList#makeItemList and the like) run over a list the player built: plugins
    // that re-order or filter an item, skill or equipment list do it by wrapping `makeItemList` and rewriting `_data`.
    // No window exists here, so the call goes to a bare object: the stock builder refills `_data` from `_actor.skills()`
    // (or the party's inventory) through `includes`, both answered with the player's entries, and the hooks then act on it.
    // Returns the list as the game would show it (entries it hides are left out), or null when nothing can be said (no engine,
    // no builder, a failing hook, an empty result): the caller then keeps its own order.
    listHook(className, entries) {
      if (dialect !== 'mv' || !Array.isArray(entries) || !entries.length) return null;
      let Window;
      try { Window = unit(className); } catch { return null; }
      const build = Window?.prototype?.makeItemList;
      if (typeof build !== 'function') return null;
      const holder = Object.assign(Object.create(Window.prototype), { _data: entries.slice(), _actor: { skills: () => entries.slice() }, includes: item => entries.includes(item) });
      // A game may build a different list outside battle (its own screens); the stock path is the one asked for here.
      const party = pluginGlobals.$gameParty, wasInBattle = party?._inBattle;
      if (party) party._inBattle = true;
      try { build.call(holder); }
      catch (error) {
        const seen = (this._listWarned ||= new Set());
        if (!seen.has(className)) { seen.add(className); console.warn(`MWGP ${className}#makeItemList hook failed; the list keeps its order: ${String(error?.message || error).slice(0, 160)}`); }
        return null;
      } finally { if (party) party._inBattle = wasInBattle; }
      const out = Array.isArray(holder._data) ? holder._data.filter(entry => entries.includes(entry)) : [];
      return out.length ? out : null;
    },
    pluginCommand(name, args, state, event, { plugin, params } = {}) {
      if (dialect !== 'mv') return false;
      let Interpreter;
      try { Interpreter = unit('Game_Interpreter'); } catch { return false; }
      if (typeof Interpreter !== 'function') return false;
      const manager = pluginGlobals.PluginManager;
      const registered = plugin && typeof manager?.callCommand === 'function' && typeof manager._commands?.[`${plugin}:${name}`] === 'function';
      if (!registered && typeof Interpreter.prototype?.pluginCommand !== 'function') return false;
      current = { state, event };
      queue = null;
      try {
        const interpreter = new Interpreter();
        interpreter._mapId = mapId; interpreter._eventId = event?.id ?? 0;
        // The engine's interpreter holds the running command's parameters (356: the whole command line); plugins read `this._params`.
        interpreter._params = [[String(name), ...(args || []).map(String)].join(' ')];
        if (registered) manager.callCommand(interpreter, plugin, String(name), params || {});
        else interpreter.pluginCommand(String(name), (args || []).map(String));
        snapshotEngine();
        return true;
      } catch (error) { console.error(`MWGP plugin command "${name}" failed`, error); return true; }
    },
    // Conditional Branch > Script: a synchronous truthiness test; false on any failure.
    evaluate(script, state, event) {
      if (!usable(script, true)) {
        console.warn('MWGP RGSS script condition could not be transpiled; treating as false', describe(script), script?.error ?? '');
        return false;
      }
      ensureBoot();
      const saved = { current, queue };
      current = { state, event };
      queue = null;
      try { return Boolean(body(jsOf(script, true)).call(interpreterFor(event), scope)); }
      catch (error) { console.error('MWGP RGSS script condition failed', describe(script), error); return false; }
      finally { current = saved.current; queue = saved.queue; }
    },
    // The async pair for conditions/operands whose snippet waits on frames
    // (flagged `async` by the converter's lift): the synchronous pair would
    // read the returned promise itself (always truthy / NaN), so these await.
    async evaluateAsync(script, state, event) {
      if (!usable(script, true)) {
        console.warn('MWGP RGSS script condition could not be transpiled; treating as false', describe(script), script?.error ?? '');
        return false;
      }
      ensureBoot();
      const saved = { current, queue };
      current = { state, event };
      queue = null;
      try { return Boolean(await asyncBody(jsOf(script, true)).call(interpreterFor(event), scope)); }
      catch (error) { console.error('MWGP RGSS script condition failed', describe(script), error); return false; }
      finally { current = saved.current; queue = saved.queue; }
    },
    async evaluateValueAsync(script, state, event) {
      if (!usable(script, true)) {
        console.warn('MWGP RGSS script operand could not be transpiled; reading as 0', describe(script), script?.error ?? '');
        return 0;
      }
      ensureBoot();
      const saved = { current, queue };
      current = { state, event };
      queue = null;
      try { const value = await asyncBody(jsOf(script, true)).call(interpreterFor(event), scope); snapshotEngine(); return value; }
      catch (error) { console.error('MWGP RGSS script operand failed', describe(script), error); return 0; }
      finally { current = saved.current; queue = saved.queue; }
    },
    // Control Variables > Script: the raw eval result (not a truthiness test,
    // so strings assign as strings); 0 with a loud error on any failure,
    // matching the engine's catch (which resets the variable to 0).
    evaluateValue(script, state, event) {
      if (!usable(script, true)) {
        console.warn('MWGP RGSS script operand could not be transpiled; reading as 0', describe(script), script?.error ?? '');
        return 0;
      }
      ensureBoot();
      const saved = { current, queue };
      current = { state, event };
      queue = null;
      try { const value = body(jsOf(script, true)).call(interpreterFor(event), scope); snapshotEngine(); return value; }
      catch (error) { console.error('MWGP RGSS script operand failed', describe(script), error); return 0; }
      finally { current = saved.current; queue = saved.queue; }
    }
  };
}
