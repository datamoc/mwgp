// Unit checks for the dynamic-audio layer (src/player/retro-audio.js) with a fake AudioContext:
// pitch/filter/effect graph, buffer playback, and the chiptune voices. Runs in Node, no DOM.
import { pitchRate, createFilter, createReverb, createChorus, createDistortion, createEffect, noteFrequency, RetroAudio, ChipVoice } from '../src/player/retro-audio.js';

let failures = 0;
const ok = (condition, label) => { if (!condition) { failures++; console.error('FAIL', label); } };

// ---- fake Web Audio ----
const param = value => ({ value, setTargetAtTime() {} });
const node = (extra = {}) => ({ connect() { return this; }, disconnect() {}, start() { this.started = true; }, stop() { this.stopped = true; }, ...extra });
function fakeContext(sampleRate = 44100) {
  const context = {
    sampleRate, currentTime: 0, destination: node(),
    createGain: () => node({ gain: param(1) }),
    createBiquadFilter: () => node({ type: 'lowpass', frequency: param(350), Q: param(1), gain: param(0) }),
    createConvolver: () => node({ buffer: null }),
    createDelay: () => node({ delayTime: param(0) }),
    createOscillator: () => node({ type: 'sine', frequency: param(440), detune: param(0) }),
    createWaveShaper: () => node({ curve: null, oversample: 'none' }),
    createStereoPanner: () => node({ pan: param(0) }),
    createBuffer: (channels, length, rate) => ({
      numberOfChannels: channels, length, sampleRate: rate,
      channels: Array.from({ length: channels }, () => new Float32Array(length)),
      getChannelData(index) { return this.channels[index] },
    }),
    createBufferSource: () => node({ buffer: null, playbackRate: param(1), onended: null }),
  };
  return context;
}

// ---- pure helpers ----
ok(pitchRate(100) === 1, 'pitch 100 is the normal rate');
ok(pitchRate(200) === 2, 'pitch 200 doubles the rate');
ok(Math.abs(noteFrequency(69) - 440) < 1e-9, 'A4 = 440 Hz');
ok(Math.abs(noteFrequency(60) - 261.6255653) < 1e-6, 'C4 = 261.63 Hz');

const context = fakeContext();
const filter = createFilter(context, { type: 'highpass', frequency: 500, q: 2 });
ok(filter.type === 'highpass' && filter.frequency.value === 500 && filter.Q.value === 2, 'filter sets type/frequency/Q');

const reverb = createReverb(context, { seconds: 1, decay: 2, wet: 0.5 });
ok(reverb.input && reverb.output && reverb.output, 'reverb has input/output');
const impulse = createReverb(context, { seconds: 1 }).input; // node exists
ok(impulse, 'reverb convolver built');
const chorus = createChorus(context, { delay: 0.03, depth: 0.005, rate: 2 });
ok(chorus.input && chorus.output, 'chorus has input/output');
const distortion = createDistortion(context, { amount: 40 });
ok(distortion.input && distortion.output, 'distortion has input/output');
ok(createEffect(context, 'reverb', {}) !== null, 'effect by name: reverb');
ok(createEffect(context, 'none', {}) === null, 'effect by name: none');

// ---- RetroAudio ----
const destination = node();
const retro = new RetroAudio(context, destination);
const buffer = context.createBuffer(2, 128, 44100);
const source = retro.playBuffer(buffer, { volume: 0.5, pitch: 150, pan: 40, filter: { type: 'lowpass', frequency: 900 }, effect: 'chorus' });
ok(source && source.started === true, 'playBuffer starts a source');
ok(source.playbackRate.value === 1.5, 'playBuffer applies the pitch rate');

const voice = retro.noteOn('lead', 60, { volume: 0.3 });
ok(voice && Math.abs(voice.oscillator.frequency.value - noteFrequency(60)) < 1e-6, 'noteOn sets the frequency');
ok(voice.gain.gain.value === 0.3, 'noteOn sets the volume');
retro.noteOff('lead');
ok(voice.gain.gain.value === 0, 'noteOff silences the voice');

retro.playChiptune([{ note: 60, at: 0, duration: 0.1 }, { note: 64, at: 0.2, duration: 0.1 }], { volume: 0.2 });
ok(retro.voices.size >= 3, 'playChiptune creates voices');

const chip = new ChipVoice(context, destination, { type: 'square', volume: 0.1 });
chip.setFrequency(220);
ok(chip.oscillator.frequency.value === 220, 'chip voice sets frequency');
chip.stop();
ok(chip.oscillator.stopped === true, 'chip voice stops');

retro.dispose();
ok(retro.voices.size === 0, 'dispose clears the voices');

if (failures) { console.error(`retro audio test: ${failures} failure(s)`); process.exit(1); }
console.log('retro audio ok: pitch, filter, reverb, chorus, distortion, buffer playback, chiptune voices');
