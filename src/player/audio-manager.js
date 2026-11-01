// RPG Maker sound and music, on top of mwg' audio layer (`AudioBus`, `parseMidi`,
// `renderMidiToBuffer`, `parseSoundFont`, mwg >= 0.18; off-thread MIDI render needs >= 0.20;
// per-kind mixer and Vorbis loop tags need >= 0.22).
//
// The library owns the playback semantics RPG Maker needs: BGM and BGS as independent looping
// streams (replaying the same track only retunes it), ME jingles that suspend and resume the BGM at
// its position, overlapping SE, volume/pitch/pan per play, save/replay with playheads and plain-data
// snapshots. What stays here is what the library deliberately leaves to the game:
//
//   * finding the file: the manifest's audio index (`{ bgm: { name: '.ogg' }, ... }`) resolves each
//     name to the extension that exists (XP/VX/Ace mix .ogg/.mp3/.wav/.mid; MV/MZ decode to
//     .ogg/.m4a); .wma cannot be decoded and warns once;
//   * decoding: `decodeAudioData` for real audio (with the LOOPSTART/LOOPLENGTH Vorbis comments
//     MV/MZ files carry, read by the library's `parseVorbisLoopTags`), and MIDI rendered off the main thread through
//     renderMidiToBufferAsync with the project's SoundFont (or the library's built-in synth),
//     falling back to the sync parseMidi -> renderMidiToBuffer path; the rendered PCM is cached
//     in IndexedDB because the render takes seconds and the page reloads on every map change;
//   * the player's mixer settings: master, per-kind volumes and mute, persisted here and applied
//     through the master gain and the bus's own `setMixer`;
//   * the browser's autoplay unlock and a small LRU of decoded music.
//
// The environment is injectable (`lib`, `contextFactory`, `fetchImpl`, `storage`), which keeps the
// class testable in Node with a fake AudioContext.

export const PLAYABLE_EXTENSIONS = ['.ogg', '.m4a', '.mp3', '.wav', '.aac', '.flac', '.opus'];
export const MIDI_EXTENSIONS = ['.mid', '.midi', '.rmi'];
export const UNPLAYABLE_EXTENSIONS = ['.wma'];
export const AUDIO_KINDS = ['bgm', 'bgs', 'me', 'se'];

// Best extension among the files sharing a base name: real audio first, synthesized MIDI next.
export function chooseExtension(extensions) {
  const lower = extensions.map(extension => String(extension).toLowerCase());
  for (const candidate of [...PLAYABLE_EXTENSIONS, ...MIDI_EXTENSIONS]) if (lower.includes(candidate)) return candidate;
  return lower[0] || null;
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, Number.isFinite(Number(value)) ? Number(value) : low));

function midiTicksAt(file, position) {
  if (!file || !(file.ticksPerQuarter > 0)) return 0;
  const seconds = Math.max(0, Number(position) || 0);
  let tick = 0, elapsed = 0, tempo = 500000;
  for (const event of file.events) {
    if (event.type !== 'tempo') continue;
    const deltaSeconds = (event.tick - tick) * tempo / (file.ticksPerQuarter * 1_000_000);
    if (elapsed + deltaSeconds > seconds) break;
    elapsed += deltaSeconds;
    tick = event.tick;
    tempo = event.microsecondsPerQuarter;
  }
  return Math.max(0, Math.floor(tick + (seconds - elapsed) * file.ticksPerQuarter * 1_000_000 / tempo));
}

export class AudioManager {
  constructor({ root = '', index = null, lib = null, contextFactory = null, fetchImpl = null, storage = null, log = console, soundfontUrls = [], renderCache = undefined, cacheVersion = '' } = {}) {
    this.root = String(root).replace(/\/$/, '');
    this.index = index;
    this.lib = lib || globalThis.mwg?.Audio || null;
    this.contextFactory = contextFactory || (() => (typeof AudioContext !== 'undefined' ? new AudioContext() : typeof webkitAudioContext !== 'undefined' ? new webkitAudioContext() : null));
    this.fetchImpl = fetchImpl || (typeof fetch === 'function' ? (...args) => fetch(...args) : null);
    this.storage = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    this.log = log;
    this.soundfontUrls = soundfontUrls;
    this.soundfontUrl = null;
    this.soundfontBytes = null;   // raw SoundFont 2 bytes for the worker render path
    this.soundfontPromise = null;
    this.renderCache = renderCache === undefined ? indexedDbRenderCache() : renderCache;
    this.cacheVersion = String(cacheVersion);
    this.context = null;
    this.master = null;
    this.bus = null;
    this.buffers = new Map();     // "kind/name" -> Promise<{ buffer, loop }>
    this.midiFiles = new Map();  // parsed tempo maps for Control Variables MIDI tick reads
    this.midiFileData = new Map();
    this.bufferOrder = [];        // LRU of music buffers
    this.warned = new Set();
    this.volumes = { master: 1, bgm: 1, bgs: 1, me: 1, se: 1, muted: false };
    this.loadVolumes();
  }

  // ---- environment --------------------------------------------------------------------
  ensureContext() {
    if (this.context) return this.context;
    if (!this.lib?.AudioBus) { this.warnOnce('lib', 'MWGP audio: mwg audio (AudioBus) is unavailable; audio disabled'); return null; }
    try { this.context = this.contextFactory(); } catch (error) { this.warnOnce('context', `MWGP audio: no AudioContext (${error?.message || error}); audio disabled`); }
    if (!this.context) return null;
    this.master = this.context.createGain();
    this.master.connect(this.context.destination);
    this.applyMaster();
    // The bus loader goes through a mutable holder so a retro preset can be applied to the SE
    // path later (retroEffectsLoader wraps this base loader) without rebuilding the bus.
    this.busLoader ||= (kind, name) => this.load(kind, name);
    this.bus = new this.lib.AudioBus(this.context, { destination: this.master, load: (kind, name) => this.busLoader(kind, name) });
    for (const kind of AUDIO_KINDS) this.bus.setMixer(kind, { volume: this.volumes[kind] });
    // Dynamic audio (pitch, filtering, effects, chiptune) rides on the same context and master
    // gain, so the player's mixer above it still applies. Loaded lazily: a host that does not
    // serve src/player/retro-audio.js simply keeps the plain engine playback.
    this.retro = null;
    this.retroPending ||= Promise.resolve().then(() => import('./retro-audio.js')).then(
      async module => {
        // The optional @datamoc/mwg-retro-audio package (0.7.0) supplies the chip voices and the
        // named retro effect presets; without it the module's native voice and effects still run.
        const retro = await Promise.resolve(module.loadRetroModule?.()).catch(() => null);
        this.retroMwg = await Promise.resolve(module.loadRetroMwgModule?.()).catch(() => null);
        this.retro = new module.RetroAudio(this.context, this.master, { retro });
        return this.retro;
      },
      () => null
    );
    return this.context;
  }

  // Browsers keep an AudioContext suspended until a user gesture. Sources are scheduled
  // regardless (they start when the context resumes), and the first key/click/touch resumes it.
  unlock(target = typeof window !== 'undefined' ? window : null) {
    const resume = () => { try { this.ensureContext()?.resume?.(); } catch { /* ignore */ } };
    resume();
    if (!target?.addEventListener || this.unlockInstalled) return;
    this.unlockInstalled = true;
    const once = () => { resume(); for (const type of ['keydown', 'pointerdown', 'touchstart']) target.removeEventListener(type, once); };
    for (const type of ['keydown', 'pointerdown', 'touchstart']) target.addEventListener(type, once);
  }

  warnOnce(key, message) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.log.warn(message);
  }

  // ---- files --------------------------------------------------------------------------
  extensionOf(kind, name) {
    const entry = this.index?.[kind]?.[name];
    if (entry === undefined) return this.index ? null : '.ogg';   // no index (older manifests): MV default
    return Array.isArray(entry) ? chooseExtension(entry) : entry;
  }

  urlFor(kind, name) {
    const extension = this.extensionOf(kind, name);
    if (!extension) { this.warnOnce(`missing:${kind}/${name}`, `MWGP audio: ${kind} "${name}" is not in the converted audio; skipping`); return null; }
    if (UNPLAYABLE_EXTENSIONS.includes(extension.toLowerCase())) {
      this.warnOnce(`format:${extension}`, `MWGP audio: ${extension} files (${kind} "${name}") cannot be decoded by browsers; skipping`);
      return null;
    }
    return `${this.root}/audio/${kind}/${encodeURIComponent(name)}${extension}`;
  }

  // Decoded track for the bus: { buffer, loop }, or null when it cannot be had (already warned).
  load(kind, name) {
    const key = `${kind}/${name}`;
    if (this.buffers.has(key)) { this.touch(key); return this.buffers.get(key); }
    const url = this.urlFor(kind, name);
    const context = this.ensureContext();
    if (!url || !context || !this.fetchImpl) return Promise.resolve(null);
    const promise = this.decode(kind, name, url, context).catch(error => {
      this.buffers.delete(key);
      this.warnOnce(`load:${key}`, `MWGP audio: could not load ${kind} "${name}" (${error?.message || error}); skipping`);
      return null;
    });
    this.buffers.set(key, promise);
    if (kind === 'bgm' || kind === 'bgs') { this.bufferOrder.push(key); this.evict(); }
    return promise;
  }

  async decode(kind, name, url, context) {
    const isMidi = MIDI_EXTENSIONS.includes(String(this.extensionOf(kind, name)).toLowerCase());
    // Synthesizing a MIDI track takes seconds and the page reloads on every map change, so the
    // rendered PCM is cached (keyed by file, SoundFont and conversion) and reused across reloads.
    const font = isMidi ? await this.soundfont() : null;
    const cacheKey = isMidi ? `${url}|${this.soundfontUrl || 'synth'}|${this.cacheVersion}:assets${this.assetsRevision}|lib2` : null;
    if (cacheKey && this.renderCache) {
      const cached = await Promise.resolve(this.renderCache.get(cacheKey)).catch(() => null);
      if (cached?.channels?.length) {
        await this.loadMidiFile(kind, name);
        return { buffer: this.bufferFromFrames(context, cached.channels, cached.rate), loop: cached.loop };
      }
    }
    const response = await this.fetchImpl(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    if (isMidi) {
      try { this.midiFileData.set(`${kind}/${name}`, this.lib.parseMidi(new Uint8Array(bytes))); } catch { /* renderer reports invalid MIDI */ }
      const rendered = await this.renderMidi(bytes, font);
      const loop = { start: rendered.loopStart, end: rendered.loopEnd };
      const channels = [rendered.left, rendered.right];
      if (cacheKey && this.renderCache) Promise.resolve(this.renderCache.set(cacheKey, { rate: rendered.sampleRate, channels, loop })).catch(() => {});
      return { buffer: this.bufferFromFrames(context, channels, rendered.sampleRate), loop };
    }
    const tags = kind === 'bgm' || kind === 'bgs' ? this.lib.parseVorbisLoopTags(new Uint8Array(bytes)) : null;
    const buffer = await context.decodeAudioData(bytes.slice(0));
    return { buffer, loop: this.lib.loopRegionFromTags(tags, buffer.sampleRate, buffer.duration) };
  }

  // MIDI bytes -> stereo PCM frames. Prefers the library's worker render (mwg 0.20+):
  // synthesising a real track costs seconds and would freeze the scene's frames on the main
  // thread. Bit-identical to the sync path, so the IndexedDB render cache stays valid across
  // the switch; a worker failure (or an older library) falls back loudly to the sync render.
  async renderMidi(bytes, font) {
    if (typeof this.lib.renderMidiToBufferAsync === 'function') {
      try {
        return await this.lib.renderMidiToBufferAsync(bytes, { soundFontBytes: this.soundfontBytes ?? undefined, sampleRate: 22050 });
      } catch (error) {
        this.warnOnce('midi-worker', `MWGP audio: worker MIDI render failed (${error?.message || error}); rendering on the main thread`);
      }
    }
    return this.lib.renderMidiToBuffer(this.lib.parseMidi(new Uint8Array(bytes)), { soundfont: font, sampleRate: 22050 });
  }

  bufferFromFrames(context, channels, rate) {
    const buffer = context.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((data, channel) => (buffer.copyToChannel ? buffer.copyToChannel(data, channel) : buffer.getChannelData(channel).set(data)));
    return buffer;
  }

  // The first SoundFont that loads (the project's own, then a shared vetted one) voices every MIDI
  // track; without one the library's built-in synth plays.
  soundfont() {
    if (!this.soundfontPromise) {
      this.soundfontPromise = (async () => {
        for (const url of this.soundfontUrls) {
          try {
            const response = await this.fetchImpl(url);
            if (!response.ok) continue;
            const bytes = await response.arrayBuffer();
            const font = this.lib.parseSoundFont(bytes);
            this.log.info?.(`MWGP audio: MIDI voiced by SoundFont ${url}`);
            this.soundfontUrl = url;
            this.soundfontBytes = bytes;
            return font;
          } catch (error) { this.warnOnce(`soundfont:${url}`, `MWGP audio: SoundFont ${url} unusable (${error?.message || error}); trying the next`); }
        }
        return null;
      })();
    }
    return this.soundfontPromise;
  }

  touch(key) {
    const at = this.bufferOrder.indexOf(key);
    if (at >= 0) { this.bufferOrder.splice(at, 1); this.bufferOrder.push(key); }
  }

  // Decoded music is large; keep only the few tracks a map can switch between.
  evict(limit = 4) {
    while (this.bufferOrder.length > limit) this.buffers.delete(this.bufferOrder.shift());
  }

  preload(entries) {
    return Promise.all((entries || []).filter(entry => entry?.name).map(entry => this.load(entry.kind || entry.dir, entry.name)));
  }

  // ---- mixer --------------------------------------------------------------------------
  applyMaster() {
    if (this.master) this.master.gain.value = this.volumes.muted ? 0 : this.volumes.master;
  }

  setVolume(kind, value) {
    this.volumes[kind] = clamp(value, 0, 1);
    if (AUDIO_KINDS.includes(kind)) this.bus?.setMixer(kind, { volume: this.volumes[kind] });
    else this.applyMaster();
    this.saveVolumes();
  }

  setMuted(muted) { this.volumes.muted = Boolean(muted); this.applyMaster(); this.saveVolumes(); }
  toggleMute() { this.setMuted(!this.volumes.muted); return this.volumes.muted; }

  loadVolumes() {
    try {
      const saved = JSON.parse(this.storage?.getItem?.('mwgp.audio.volumes') || 'null');
      if (saved && typeof saved === 'object') for (const key of Object.keys(this.volumes)) if (key in saved) this.volumes[key] = key === 'muted' ? Boolean(saved[key]) : clamp(saved[key], 0, 1);
    } catch { /* storage unavailable or corrupt: defaults */ }
  }

  saveVolumes() {
    try { this.storage?.setItem?.('mwgp.audio.volumes', JSON.stringify(this.volumes)); } catch { /* ignore */ }
  }

  // ---- playback (delegated to the bus) ------------------------------------------------

  playBgm(track) { this.ensureContext(); return this.bus?.playBgm(track); }
  playBgs(track) { this.ensureContext(); return this.bus?.playBgs(track); }
  playMe(track) { this.ensureContext(); return this.bus?.playMe(track); }
  playSe(track) { this.ensureContext(); return this.bus?.playSe(track); }

  // ---- dynamic audio (pitch, filtering, real-time effects, chiptune) ---------------------
  // Use when a game or script wants more than the engine's plain playback. Everything is
  // optional: playSeDynamics falls back to the normal path when it cannot load the buffer.
  //   effects: { volume?: 0..1, pitch?: 100=normal, pan?: -100..100,
  //              filter?: { type: 'lowpass'|'highpass'|'bandpass'|..., frequency, q, gain },
  //              effect?: 'reverb'|'chorus'|'distortion' | { kind, wet, ... } }
  async playSeDynamics(track = {}, effects = {}) {
    const retro = await this.ensureRetro();
    if (!retro) return this.bus?.playSe(track) ?? null;
    const loaded = await this.load('se', track.name);
    if (!loaded?.buffer) return null;
    return retro.playBuffer(loaded.buffer, {
      volume: (Number(track.volume ?? 100) / 100) * Number(effects.volume ?? 1),
      pitch: Number(effects.pitch ?? track.pitch ?? 100),
      pan: Number(effects.pan ?? track.pan ?? 0),
      filter: effects.filter || null,
      effect: effects.effect || null,
    });
  }
  // The dynamic-audio layer, once its module is loaded (null when the host does not serve it).
  async ensureRetro() {
    this.ensureContext();
    if (!this.retro && this.retroPending) await this.retroPending;
    return this.retro;
  }
  // ---- retro effect presets on the engine's own playback (mwg-retro-audio 0.7.0) ----------
  // 'se' wraps the bus loader (retroEffectsLoader: each decoded sample is processed once);
  // 'bgm'/'bgs'/'me' attach the live chain to the bus channel (retroEffectsFor over mwg 0.53's
  // Channel.insert). preset 'none' removes it. Returns the live handle, or null.
  async setRetroPreset(kind = 'se', preset = 'none') {
    this.ensureContext();
    if (this.retroPending) await this.retroPending;
    const retro = this.retroMwg;
    if (!retro) return null;
    if (kind === 'se') {
      const base = (k, n) => this.load(k, n);
      this.busLoader = preset === 'none' || typeof retro.retroEffectsLoader !== 'function'
        ? base
        : retro.retroEffectsLoader(base, preset);
      return null;
    }
    const channel = kind === 'me' ? this.bus?.me : this.bus?.[`${kind}Channel`];
    if (!channel || typeof retro.retroEffectsFor !== 'function') return null;
    this.retroChannelEffects ||= new Map();
    this.retroChannelEffects.get(kind)?.dispose?.();
    this.retroChannelEffects.delete(kind);
    if (preset === 'none') return null;
    const handle = retro.retroEffectsFor(channel, preset);
    this.retroChannelEffects.set(kind, handle);
    return handle;
  }
  // A live pitch/filter/effect on a loaded buffer, for scripts (a BGS or SE with a moving filter).
  async playBufferWith(kind, name, effects = {}) {
    const retro = await this.ensureRetro();
    if (!retro) return null;
    const loaded = await this.load(kind, name);
    if (!loaded?.buffer) return null;
    return retro.playBuffer(loaded.buffer, effects);
  }
  // Chiptune: [{ note, at?, duration? }] (MIDI note numbers) on the retro-audio chip voice, or a
  // single named voice driven by noteOn/noteOff.
  async chiptune(notes, options = {}) { const retro = await this.ensureRetro(); return retro?.playChiptune(notes, options) ?? null; }
  async chiptuneNoteOn(name, note, options = {}) { const retro = await this.ensureRetro(); return retro?.noteOn(name, note, options) ?? null; }
  chiptuneNoteOff(name) { this.retro?.noteOff(name); }
  stopBgm() { this.bus?.stopBgm(); }
  stopBgs() { this.bus?.stopBgs(); }
  stopMe(resume = true) { this.bus?.stopMe(resume); }
  stopSe() { this.bus?.stopSe(); }
  fadeOutBgm(seconds) { this.bus?.fadeOutBgm(seconds); }
  fadeOutBgs(seconds) { this.bus?.fadeOutBgs(seconds); }
  stopAll() { this.bus?.stopAll(); }

  currentTrack(kind) { return this.bus?.currentTrack(kind) ?? null; }
  isPlaying(kind) { return Boolean(this.bus?.[`${kind}Channel`]?.isPlaying); }

  async midiTicks(kind = 'bgm') {
    const track = this.currentTrack(kind);
    if (!track || !MIDI_EXTENSIONS.includes(String(this.extensionOf(kind, track.name)).toLowerCase())) return 0;
    const file = await this.loadMidiFile(kind, track.name);
    return midiTicksAt(file, track.pos);
  }

  midiTicksSync(kind = 'bgm') {
    const track = this.currentTrack(kind);
    if (!track || !MIDI_EXTENSIONS.includes(String(this.extensionOf(kind, track.name)).toLowerCase())) return 0;
    return midiTicksAt(this.midiFileData.get(`${kind}/${track.name}`), track.pos);
  }

  loadMidiFile(kind, name) {
    const key = `${kind}/${name}`;
    if (this.midiFileData.has(key)) return Promise.resolve(this.midiFileData.get(key));
    if (this.midiFiles.has(key)) return this.midiFiles.get(key);
    const url = this.urlFor(kind, name);
    if (!url || !this.fetchImpl || typeof this.lib?.parseMidi !== 'function') return Promise.resolve(null);
    const promise = Promise.resolve(this.fetchImpl(url)).then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    }).then(bytes => {
      const file = this.lib.parseMidi(new Uint8Array(bytes));
      this.midiFileData.set(key, file);
      return file;
    }).catch(error => {
      this.midiFiles.delete(key);
      this.warnOnce(`midi-ticks:${key}`, `MWGP audio: could not read MIDI ticks for "${name}" (${error?.message || error})`);
      return null;
    });
    this.midiFiles.set(key, promise);
    return promise;
  }

  // Save BGM / Save BGS memorize the playing track; Replay restores it from where it was saved.
  saveBgm() { return this.bus?.saveBgm() ?? null; }
  saveBgs() { return this.bus?.saveBgs() ?? null; }
  replayBgm() { return this.bus ? this.bus.replayBgm() : Promise.resolve(); }
  replayBgs() { return this.bus ? this.bus.replayBgs() : Promise.resolve(); }

  // ---- state --------------------------------------------------------------------------
  snapshot() {
    return this.bus?.snapshot() ?? { bgm: null, bgs: null, savedBgm: null, savedBgs: null };
  }

  restore(state) {
    if (!state || typeof state !== 'object') return;
    this.ensureContext();
    this.bus?.restore(state);
  }
}

// IndexedDB store for rendered MIDI buffers (plain typed arrays, structured-cloned), or null where
// IndexedDB is unavailable (Node, private windows): rendering then simply happens every time.
export function indexedDbRenderCache(name = 'mwgp-audio-cache') {
  if (typeof indexedDB === 'undefined') return null;
  let opened = null;
  const open = () => opened ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('renders');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = (mode, action) => open().then(database => new Promise((resolve, reject) => {
    const store = database.transaction('renders', mode).objectStore('renders');
    const request = action(store);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  }));
  return { get: key => run('readonly', store => store.get(key)), set: (key, value) => run('readwrite', store => store.put(value, key)) };
}
