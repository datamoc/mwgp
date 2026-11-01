// Screen effects, weather and fog, the map name band, the timer and camera pans.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { formatTimer } from './scene-support.js';
import { assetUrl } from './asset-url.js';

export const effectMethods = {
    updateCameraPan(dt) {
      const tween = this.panTween;
      if (!tween) return;
      tween.elapsed += dt;
      const t = tween.duration > 0 ? Math.min(1, tween.elapsed / tween.duration) : 1;
      this.cameraPan.x = tween.from.x + (tween.to.x - tween.from.x) * t;
      this.cameraPan.y = tween.from.y + (tween.to.y - tween.from.y) * t;
      if (t >= 1) { this.panTween = null; tween.resolve?.(); }
    },

    // XP 205 Change Fog Color Tone, approximated as a multiply tint: interpolated over the command's
    // duration. Brightening (positive channel offsets) and the gray (desaturation) still cannot show.
    updateFogTone(dt) {
      if (!this.fogToneTarget || !(this.fogToneDuration > 0)) return;
      this.fogToneElapsed = Math.min(this.fogToneDuration, (this.fogToneElapsed || 0) + dt);
      const k = this.fogToneElapsed / this.fogToneDuration;
      const from = this.fogToneFrom || [0, 0, 0], target = this.fogToneTarget;
      this.fogToneCurrent = [0, 1, 2].map(index => from[index] + (target[index] - from[index]) * k);
      this.applyFogTone();
      if (k >= 1) { this.fogToneTarget = null; this.fogToneDuration = 0; }
    },

    applyFogTone() {
      if (!this.fog) return;
      const channel = value => Math.round(255 * Math.max(0, Math.min(1, (255 + Math.min(0, Number(value || 0))) / 255)));
      const [red, green, blue] = this.fogToneCurrent || [0, 0, 0];
      this.fog.tint = (channel(red) << 16) | (channel(green) << 8) | channel(blue);
    },

    // Change Weather (236): particles on the weather layer; a screen tint only when the layer could not be made.
    setWeather(weather) {
      const type = String(weather?.type || 'none').toLowerCase();
      const power = Number(weather?.power || 0);
      const wait = weather?.wait ? new Promise(resolve => setTimeout(resolve, Math.max(0, Number(weather.duration || 0)) * 1000)) : Promise.resolve();
      if (type === 'none') {
        this.weather = { type: 'none', power: 0 };
        this.weatherLayer?.clear();
        this.screenEffects?.clear();
        return wait;
      }
      this.weather = { type, power };
      if (this.weatherLayer) this.weatherLayer.set(type, power);
      else if (this.screenEffects) {
        const color = type === 'snow' ? 0xdcecff : type === 'storm' ? 0x53627a : 0x416fa8;
        this.screenEffects.setTint(color, Math.max(0, Math.min(1, power / 9 * 0.35)));
      }
      return wait;
    },

    updateMapName(dt) {
      const map = this.mapName;
      if (!map) return;
      map.frames += dt * 60;
      // Fade in over 16 frames, hold, fade out over 16 frames from frame 166 (the window's +16 steps and 150-frame hold).
      const fadeIn = Math.min(1, map.frames / 16);
      const fadeOut = Math.max(0, 1 - Math.max(0, map.frames - 166) / 16);
      map.box.alpha = Math.min(fadeIn, fadeOut);
      if (map.frames >= 182) this.hideMapName();
    },

    hideMapName() {
      if (!this.mapName) return;
      this.mapName.box.removeFromParent?.();
      this.mapName.box.destroy?.({ children: true });
      this.mapName = null;
    },

    // A camera move: resolves when it ends if the command waits (Scroll Map with its wait flag, Pan Screen "wait until done").
    startPanTween(to, duration, wait) {
      this.panTween?.resolve?.();
      const tween = { from: { ...this.cameraPan }, to, elapsed: 0, duration };
      this.panTween = tween;
      return wait ? new Promise(resolve => { tween.resolve = resolve; }) : Promise.resolve();
    },

    updateSpriteFlashes(dt) {
      for (let index = (this.spriteFlashes?.length || 0) - 1; index >= 0; index--) {
        const flash = this.spriteFlashes[index];
        flash.elapsed += dt;
        flash.overlay.x = flash.source.x; flash.overlay.y = flash.source.y;
        flash.overlay.alpha = flash.strength * Math.max(0, 1 - flash.elapsed / flash.duration);
        if (flash.elapsed >= flash.duration) {
          flash.overlay.removeFromParent?.(); flash.overlay.destroy?.();
          this.spriteFlashes.splice(index, 1);
          flash.resolve();
        }
      }
    },

    // 124 Control Timer: counts down in seconds while the map runs; condition 111/timer reads it, and
    // Sprite_Timer shows the remaining time at the top right of the screen while it works.
    // 124 Control Timer: counts down in seconds while the map runs; condition 111/timer reads it, and
    // Sprite_Timer shows the remaining time at the top right of the screen while it works. RPG2003 has
    // two independent timers: id 0 lives in rpgExtra.timer (existing saves keep working), id 1 in
    // rpgExtra.timer2. Conditions and the kind-7 operand read the first unless the command names id 1.
    setTimer(spec, state) {
      const key = Number(spec.id) >= 1 ? 'timer2' : 'timer';
      const get = () => this.rpgExtra[key];
      if (spec.stop) { const t = get(); if (t) t.working = false; this.hideTimer(spec.id); return; }
      // RM2000/2003 split the engine's one timer command in three: set the time (without starting), start, stop.
      if (spec.set !== undefined || spec.setVariable !== undefined) {
        const seconds = spec.set !== undefined ? Number(spec.set) : Number(state?.game?.variable(String(spec.setVariable)) || 0);
        const t = get();
        this.rpgExtra[key] = { seconds: Math.max(0, seconds), working: Boolean(t?.working) };
        return;
      }
      if (spec.resume) { const t = get(); if (t) { t.working = true; this.showTimer(spec.id); } return; }
      this.rpgExtra[key] = { seconds: Math.max(0, Number(spec.start || 0)), working: true };
      this.showTimer(spec.id);
    },

    tickTimer(dt) {
      for (const id of [0, 1]) {
        const timer = this.rpgExtra[Number(id) >= 1 ? 'timer2' : 'timer'];
        if (!timer?.working) { this.hideTimer(id); continue; }
        timer.seconds = Math.max(0, timer.seconds - dt);
        if (timer.seconds <= 0) timer.working = false;   // the engine's onExpire aborts a battle; on the map nothing else happens
        this.updateTimerDisplay(id);
      }
    },

    updateTimerDisplay(id = 0, force = false) {
      const timer = this.rpgExtra[Number(id) >= 1 ? 'timer2' : 'timer'];
      if (!timer?.working) { this.hideTimer(id); return; }
      this.timerBoxes ||= {};
      if (!this.timerBoxes[id]) { this.showTimer(id); return; }
      const text = formatTimer(timer.seconds);
      const shown = this.timerBoxes[id];
      if (force || text !== shown.shown) { shown.shown = text; try { shown.label.setText ? shown.label.setText(text) : (shown.label.text = text); } catch { /* label gone */ } }
    },

    hideTimer(id) {
      const ids = id === undefined ? Object.keys(this.timerBoxes || {}) : [id];
      for (const key of ids) {
        const box = this.timerBoxes?.[key];
        if (!box) continue;
        box.box.removeFromParent?.();
        box.box.destroy?.({ children: true });
        delete this.timerBoxes[key];
      }
    },

    screenTint({ tone, duration, wait }) {
      if (!this.screenEffects) return Promise.resolve();
      const [red = 0, green = 0, blue = 0, gray = 0] = tone || [];
      const value = { red: Number(red) || 0, green: Number(green) || 0, blue: Number(blue) || 0, gray: Number(gray) || 0 };
      // mwg's ScreenEffects.tone applies the exact RGSS/MV tone (a per-channel offset plus a gray
      // desaturation) as a live filter over the world layer, interpolated over the command's duration.
      if (!value.red && !value.green && !value.blue && !value.gray) this.screenEffects.clearTone?.();
      else if (typeof this.screenEffects.tone === 'function') this.screenEffects.tone(value, Math.max(0, Number(duration) || 0));
      else this.screenEffects.setTone?.(value);
      const seconds = Math.max(0, Number(duration) || 0);
      return wait ? new Promise(resolve => setTimeout(resolve, seconds * 1000)) : Promise.resolve();
    },

    screenShake({ power, speed, duration, wait }) {
      // mwg Camera.shake owns the offset; without a camera (pure-canvas path) the local jitter stays.
      const seconds = Math.max(0, Number(duration) || 0);
      const magnitude = Math.max(0, Number(power) || 0);
      if (this.camera?.shake) this.camera.shake(magnitude, seconds);
      else this.shake = { power: magnitude, speed: Number(speed || 5), until: Date.now() + seconds * 1000 };
      return wait ? new Promise(resolve => setTimeout(resolve, seconds * 1000)) : Promise.resolve();
    },

    overlayTarget(target) {
      // Origins ride the sprite's center-x/feet (natural sprite height, not
      // one tile) so balloons and animations sit on tall characters' heads.
      if (target === -1) {
        if (!this.player || !this.mover) return null;
        return { x: this.player.x + this.playerSize.w / 2, feetY: this.player.y + this.playerSize.h, h: this.playerSize.h };
      }
      const id = target === 0 && this.currentEvent ? this.currentEvent.id : target;
      const item = (this.eventSprites || []).find(entry => String(entry.event.id) === String(id));
      if (!item) return null;
      return { x: item.sprite.x + item.w / 2, feetY: item.sprite.y + item.h, h: item.h };
    },

    updateOverlayAnims(dt) {
      for (let index = this.overlayAnims.length - 1; index >= 0; index--) {
        const anim = this.overlayAnims[index];
        anim.elapsed += dt;
        const frame = Math.min(anim.frameCount - 1, Math.floor(anim.elapsed * anim.fps));
        if (frame !== anim.lastFrame) { anim.lastFrame = frame; this.drawOverlayFrame(anim, frame); }
        if (anim.kind === 'balloon') anim.container.y -= (anim.rise * dt) / anim.duration;
        if (anim.elapsed >= anim.duration) {
          (anim.parent || this.overlayLayer).removeChild(anim.container);
          anim.container.destroy({ children: true });
          this.overlayAnims.splice(index, 1);
          anim.resolve?.();
        }
      }
    },

    screenFade({ direction, duration }) {
      if (!this.screenEffects) return Promise.resolve();
      if (direction === 'out') this.screenEffects.fadeOut(duration, 0x000000);
      else this.screenEffects.fadeIn(duration, 0x000000);
      // MV always blocks the event until a screen fade completes.
      return new Promise(resolve => setTimeout(resolve, duration * 1000));
    },

    screenFlash({ color, peak, duration, wait }) {
      if (!this.screenEffects) return Promise.resolve();
      this.screenEffects.flash(duration, color, peak);
      return wait ? new Promise(resolve => setTimeout(resolve, duration * 1000)) : Promise.resolve();
    },

    // Save/load feedback is a title flash plus a console line: loud enough to
    // tell a working key from a swallowed one, with no new UI primitives.
    flashTitle(text) {
      try {
        const original = document.title;
        document.title = text;
        clearTimeout(this.titleTimer);
        this.titleTimer = setTimeout(() => { document.title = original; }, 1500);
      } catch { /* headless */ }
    },

    // 2000/2003 Flash Sprite: a coloured, additive copy of the character's sprite that fades out over the duration (colour and
    // strength run 0-31).
    flashSprite(spec, state) {
      const mwg = globalThis.mwg;
      const resolve = operand => {
        if (!operand || typeof operand !== 'object') return operand;
        let id = Number(operand.variable !== undefined ? state?.game?.variable?.(String(operand.variable)) ?? 0
          : operand.switch !== undefined ? operand.indirect
            ? state?.game?.variable?.(String(operand.switch)) ?? 0
            : operand.switch : operand.value ?? 0);
        if (operand.variable !== undefined && operand.indirect) id = Number(state?.game?.variable?.(String(id)) ?? 0);
        if (operand.switch !== undefined) return state?.game?.switch?.(String(id)) ? 1 : 0;
        return id;
      };
      let { target, color, power, duration, wait } = spec;
      target = resolve(target);
      color = (color || []).map(resolve);
      power = resolve(power);
      if (typeof target === 'number') target = target === 10001 ? 'player'
        : target === 10002 ? 'vehicle:boat' : target === 10003 ? 'vehicle:ship'
          : target === 10004 ? 'vehicle:airship'
            : target === 10005 || target === 0 ? String(this.currentEvent?.id ?? 'player') : String(target);
      const source = target === 'player' ? this.player
        : String(target).startsWith('vehicle:')
          ? this.vehicleSprites?.find(entry => entry.name === String(target).slice('vehicle:'.length))?.sprite
          : (this.eventSprites || []).find(entry => String(entry.event.id) === String(target))?.sprite;
      if (!source?.texture || !(duration > 0)) return Promise.resolve();
      const to255 = value => Math.min(255, Math.round(value * 255 / 31));
      const overlay = new mwg.TintedSprite({ texture: source.texture });
      overlay.width = source.width; overlay.height = source.height; overlay.x = source.x; overlay.y = source.y;
      overlay.anchor?.set(source.anchor?.x ?? 0, source.anchor?.y ?? 0);
      overlay.tint = (to255(color[0]) << 16) | (to255(color[1]) << 8) | to255(color[2]);
      overlay.blendMode = 'add';
      overlay.zIndex = (source.zIndex || 0) + 1;
      const strength = Math.min(1, power / 31);
      overlay.alpha = strength;
      this.world.addChild(overlay);
      this.spriteFlashes ||= [];
      return new Promise(resolve => {
        this.spriteFlashes.push({ overlay, source, strength, duration, elapsed: 0, resolve });
        if (!wait) resolve();
      });
    },

    // 261 Play Movie: a full-screen <video> over the canvas, awaited to its end. A missing file or a blocked
    // playback resolves at once with a warning, so an event never hangs on it. A click skips it.
    playMovie({ name }) {
      const { project } = this;
      const url = project.assets ? `${project.assets.root}/movies/${encodeURIComponent(name)}.webm` : null;
      if (!url || typeof document === 'undefined') { console.warn(`MWGP movie '${name}' cannot be played here`); return Promise.resolve(); }
      return new Promise(resolve => {
        const video = document.createElement('video');
        Object.assign(video.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', background: '#000', zIndex: 9999, objectFit: 'contain' });
        video.src = assetUrl(url); video.autoplay = true; video.playsInline = true;
        let finished = false;
        const done = () => { if (finished) return; finished = true; video.remove(); resolve(); };
        video.addEventListener('ended', done);
        video.addEventListener('click', done);
        video.addEventListener('error', () => { console.warn(`MWGP movie '${name}' failed to load`); done(); });
        document.body.appendChild(video);
        video.play?.().catch(() => { console.warn(`MWGP movie '${name}' was blocked from playing`); done(); });
      });
    },

    playAnimationAt(command) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const animation = project.database?.animations?.[command.animation];
      if (!animation) {
        console.warn(`MWGP animation ${command.animation} has no data; skipping`);
        return Promise.resolve();
      }
      const frames = animation.frames || [];
      const container = new mwg.Container2D();
      container.x = Number(command.x || 0);
      container.y = Number(command.y || 0);
      const parent = command.parent || this.overlayLayer;
      parent.addChild(container);
      // MV advances animation frames at ~12fps; timings (per-frame SE/flash)
      // have no player equivalent and are skipped.
      const duration = Math.max(0.1, frames.length / 12);
      return new Promise(resolve => {
        this.overlayAnims.push({
          kind: 'animation', container, parent, animation, frames, frameCount: frames.length,
          fps: 12, elapsed: 0, duration,
          lastFrame: -1, resolve: command.wait ? resolve : null
        });
        if (!command.wait) resolve();
      });
    },
};
