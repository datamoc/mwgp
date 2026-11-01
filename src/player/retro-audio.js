// Dynamic audio for the MWGP player: pitch shifting, dynamic filtering, real-time effects and
// chiptune synthesis on the native Web Audio API.
//
// Everything is built from Web Audio nodes, so nothing here depends on the DOM and the module
// stays testable in Node with a fake AudioContext (the player's audio manager injects its own
// context). The chiptune voices use @datamoc/mwg-retro-audio's `PSGVoice` when the host serves
// it at /retro-audio/index.js (the local server does); otherwise the same square-wave voice is
// reproduced with a native oscillator, so the feature never disappears for want of the package.

const PITCH_NORMAL = 100;

// A rate multiplier from RPG Maker's pitch (100 = the original speed), matching the engine's
// pitch parameter semantics: 50 is an octave down, 200 an octave up.
export function pitchRate(pitch = PITCH_NORMAL) {
  const value = Number(pitch);
  return Number.isFinite(value) && value > 0 ? value / PITCH_NORMAL : 1;
}

// 0..60 → BiquadFilterNode. type: lowpass | highpass | bandpass | lowshelf | highshelf | peaking | notch.
export function createFilter(context, { type = 'lowpass', frequency = 1000, q = 1, gain = 0 } = {}) {
  const node = context.createBiquadFilter();
  node.type = type;
  node.frequency.value = Math.max(0, Math.min(Number(context.sampleRate) / 2, Number(frequency) || 0));
  node.Q.value = Number(q) || 0;
  if ('gain' in node) node.gain.value = Number(gain) || 0;
  return node;
}

// An impulse response for a plain algorithmic reverb (no sample ships with the project): decaying
// white noise, stereo, which ConvolverNode convolved with the dry signal gives a room.
export function createImpulse(context, { seconds = 2.5, decay = 3 } = {}) {
  const length = Math.max(1, Math.floor(Number(context.sampleRate) * Math.max(0.05, Number(seconds) || 2.5)));
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let index = 0; index < length; index++) {
      const envelope = Math.pow(1 - index / length, Math.max(0.1, Number(decay) || 3));
      data[index] = (Math.random() * 2 - 1) * envelope;
    }
  }
  return impulse;
}

// Reverb: ConvolverNode over a generated impulse; wet controls the mix.
export function createReverb(context, { seconds = 2.5, decay = 3, wet = 0.35 } = {}) {
  const input = context.createGain();
  const convolver = context.createConvolver();
  convolver.buffer = createImpulse(context, { seconds, decay });
  const dry = context.createGain();
  const wetGain = context.createGain();
  dry.gain.value = 1;
  wetGain.gain.value = Math.max(0, Math.min(1, Number(wet) || 0));
  input.connect(dry);
  input.connect(convolver);
  convolver.connect(wetGain);
  const output = context.createGain();
  dry.connect(output);
  wetGain.connect(output);
  return { input, output, start() {}, stop() {} };
}

// Chorus: a delay modulated by an LFO, mixed with the dry signal.
export function createChorus(context, { delay = 0.02, depth = 0.006, rate = 1.5, wet = 0.4 } = {}) {
  const input = context.createGain();
  const output = context.createGain();
  const dry = context.createGain();
  const wetGain = context.createGain();
  dry.gain.value = 1;
  wetGain.gain.value = Math.max(0, Math.min(1, Number(wet) || 0));
  const delayNode = context.createDelay(1);
  delayNode.delayTime.value = Math.max(0, Math.min(0.9, Number(delay) || 0.02));
  const lfo = context.createOscillator();
  lfo.frequency.value = Math.max(0.01, Number(rate) || 1.5);
  const lfoGain = context.createGain();
  lfoGain.gain.value = Math.max(0, Math.min(0.05, Number(depth) || 0.006));
  lfo.connect(lfoGain);
  lfoGain.connect(delayNode.delayTime);
  input.connect(dry);
  input.connect(delayNode);
  delayNode.connect(wetGain);
  dry.connect(output);
  wetGain.connect(output);
  try { lfo.start(); } catch { /* a fake context without start() */ }
  return { input, output, start() {}, stop() { try { lfo.stop(); } catch { /* already stopped */ } } };
}

// Distortion: a soft-clipping curve on a WaveShaperNode.
export function createDistortion(context, { amount = 20, wet = 1 } = {}) {
  const input = context.createGain();
  const output = context.createGain();
  const shaper = context.createWaveShaper();
  const drive = Math.max(1, Number(amount) || 20);
  const curve = new Float32Array(1024);
  for (let index = 0; index < curve.length; index++) {
    const x = (index / (curve.length - 1)) * 2 - 1;
    curve[index] = Math.tanh(x * drive);
  }
  shaper.curve = curve;
  shaper.oversample = '2x';
  const dry = context.createGain();
  const wetGain = context.createGain();
  dry.gain.value = 1 - Math.max(0, Math.min(1, Number(wet) ?? 1));
  wetGain.gain.value = Math.max(0, Math.min(1, Number(wet) ?? 1));
  input.connect(dry);
  input.connect(shaper);
  shaper.connect(wetGain);
  dry.connect(output);
  wetGain.connect(output);
  return { input, output, start() {}, stop() {} };
}

// An effect by name, for scripts and the player: reverb | chorus | distortion | none.
export function createEffect(context, kind, options = {}) {
  switch (String(kind || '').toLowerCase()) {
    case 'reverb': return createReverb(context, options);
    case 'chorus': return createChorus(context, options);
    case 'distortion': case 'overdrive': return createDistortion(context, options);
    default: return null;
  }
}

export function noteFrequency(note) {
  return 440 * Math.pow(2, (Number(note) - 69) / 12);
}

// The retro-audio package's PSGVoice when served (/retro-audio/index.js), else null: the native
// voice below is the same oscillator+gain pair, so the feature works either way.
let retroPromise = null;
export function loadRetroModule() {
  if (retroPromise) return retroPromise;
  retroPromise = (typeof window === 'undefined'
    ? Promise.resolve(null)
    : import('/retro-audio/index.js').catch(() => null));
  return retroPromise;
}

// The retro-audio package's `./mwg` entry (retroEffectsFor / retroEffectsLoader), served at
// /retro-audio/mwg/index.js by src/server.js; null outside a browser or when the package is absent.
let retroMwgPromise = null;
export function loadRetroMwgModule() {
  if (retroMwgPromise) return retroMwgPromise;
  retroMwgPromise = (typeof window === 'undefined'
    ? Promise.resolve(null)
    : import('/retro-audio/mwg/index.js').catch(() => null));
  return retroMwgPromise;
}

// One chip voice: PSGVoice from @datamoc/mwg-retro-audio when available, a native oscillator
// otherwise. Square by default (the AY/NES pulse shape), with volume and frequency.
export class ChipVoice {
  constructor(context, destination, { type = 'square', volume = 0.2 } = {}) {
    this.context = context;
    this.volume = volume;
    this.oscillator = context.createOscillator();
    this.oscillator.type = type === 'pulse' ? 'square' : type;
    this.gain = context.createGain();
    this.gain.gain.value = volume;
    this.oscillator.connect(this.gain);
    this.gain.connect(destination);
    try { this.oscillator.start(); } catch { /* a fake context without start() */ }
    this.psg = null;
    this.frequency = 0;
  }
  setFrequency(hz) {
    this.frequency = Math.max(0, Number(hz) || 0);
    if (this.oscillator) this.oscillator.frequency.value = this.frequency;
    if (this.psg) this.psg.setFrequency(this.frequency);
  }
  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, Number(value) || 0));
    this.gain.gain.value = this.volume;
    this.psg?.setVolume(this.volume);
  }
  stop() {
    try { this.oscillator.stop(); } catch { /* already stopped */ }
    this.psg?.stop?.();
    try { this.gain.disconnect(); } catch { /* already detached */ }
  }
}

// The player's dynamic-audio layer: play a decoded buffer with pitch, filter and effect, and run
// chiptune voices. It hangs off the audio manager's context and master gain, so the mixer above it
// still applies. When @datamoc/mwg-retro-audio is served, its `retroVoice` plays the chiptune
// voices and its `createRetroEffectChain` applies the named retro presets; the native voice and
// the local reverb/chorus/distortion stay as the fallback.
const RETRO_PRESETS = ['nes', 'sid', 'gameboy', 'mega-drive', 'adlib', 'pc-speaker', 'atari-st', 'bitcrush', 'lofi'];

export class RetroAudio {
  constructor(context, destination, { retro = null } = {}) {
    this.context = context;
    this.destination = destination;
    this.retro = retro;
    this.voices = new Map();
    this.sources = new Set();
    this.effects = new Map();
  }
  effect(kind, options = {}) {
    if (!kind || kind === 'none') return null;
    const name = typeof kind === 'string' ? kind : kind.kind || kind.name;
    const key = `${name}:${JSON.stringify(options)}`;
    if (!this.effects.has(key)) {
      let node = null;
      if (RETRO_PRESETS.includes(name) && typeof this.retro?.createRetroEffectChain === 'function') {
        try { node = this.retro.createRetroEffectChain(this.context, name); } catch { node = null; }
      }
      if (!node) node = createEffect(this.context, name, options);
      this.effects.set(key, node);
    }
    return this.effects.get(key);
  }
  // Play a decoded buffer with a pitch rate, a filter and/or an effect, mixed on the master path.
  playBuffer(buffer, { volume = 1, pitch = PITCH_NORMAL, pan = 0, filter = null, effect = null } = {}) {
    if (!buffer) return null;
    const context = this.context;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitchRate(pitch);
    const gain = context.createGain();
    gain.gain.value = Math.max(0, Math.min(1, Number(volume) || 0));
    let tail = source;
    tail.connect(gain);
    tail = gain;
    if (filter) { const node = createFilter(context, filter); tail.connect(node); tail = node; }
    if (effect) { const node = this.effect(effect.kind || effect, effect); if (node) { tail.connect(node.input); tail = node.output; } }
    let panner = null;
    if (pan && typeof context.createStereoPanner === 'function') {
      panner = context.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, Number(pan) / 100));
      tail.connect(panner);
      tail = panner;
    }
    tail.connect(this.destination);
    try { source.start(); } catch { /* a fake context without start() */ }
    this.sources.add(source);
    source.onended = () => { this.sources.delete(source); try { source.disconnect(); } catch { /* detached */ } };
    return source;
  }
  voice(name = 'lead', { type = 'square', volume = 0.2 } = {}) {
    if (!this.voices.has(name)) {
      // The package's chip voice (0.7.0) when served: one oscillator with scheduled notes; the
      // native square voice below is the same shape, so the feature never disappears.
      const chip = type === 'pulse' ? 'square' : type;
      const retro = typeof this.retro?.retroVoice === 'function'
        ? (() => { try { return this.retro.retroVoice({ chip, context: this.context, destination: this.destination, volume }); } catch { return null; } })()
        : null;
      this.voices.set(name, retro || new ChipVoice(this.context, this.destination, { type, volume }));
    }
    return this.voices.get(name);
  }
  noteOn(name, note, { volume = 0.2, type = 'square' } = {}) {
    const voice = this.voice(name, { type, volume });
    voice.setVolume(volume);
    voice.setFrequency(noteFrequency(note));
    return voice;
  }
  noteOff(name) {
    const voice = this.voices.get(name);
    if (!voice) return;
    voice.setVolume(0);
  }
  // A chiptune burst: [{ note, at (seconds), duration (seconds) }]. With the package's `RetroVoice`
  // the note list is scheduled by `playNotes` (one voice, AudioContext clock); otherwise the same
  // list plays on the native voice through short timers.
  playChiptune(notes, { volume = 0.2, type = 'square', tempo = 120 } = {}) {
    const voice = this.voice('chiptune', { type, volume });
    const list = (Array.isArray(notes) ? notes : []).map(entry => ({
      note: entry.note,
      at: Math.max(0, Number(entry.at) || 0),
      duration: Math.max(0.02, Number(entry.duration) || 0.25),
      ...(entry.volume !== undefined ? { volume: entry.volume } : {}),
    }));
    if (typeof voice.playNotes === 'function') { voice.playNotes(list, { loop: false, volume }); return voice; }
    const now = this.context.currentTime || 0;
    const beat = 60 / Math.max(1, Number(tempo) || 120);
    let last = 0;
    for (const entry of list) {
      const at = now + entry.at;
      const duration = entry.duration * (entry.at !== undefined ? 1 : beat);
      const nativeVoice = this.voice(`note:${last++}`, { type, volume });
      nativeVoice.setVolume(volume);
      nativeVoice.setFrequency(noteFrequency(entry.note));
      if (typeof setTimeout === 'function') setTimeout(() => nativeVoice.setVolume(0), Math.max(0, (at + duration - now) * 1000));
    }
    return voice;
  }
  dispose() {
    for (const voice of this.voices.values()) voice.stop();
    this.voices.clear();
    for (const source of this.sources) { try { source.stop(); } catch { /* already stopped */ } }
    this.sources.clear();
    for (const effect of this.effects.values()) { effect?.dispose?.(); effect?.stop?.(); }
    this.effects.clear();
  }
}
