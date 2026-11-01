// Show, move, tint and rotate pictures, and read them back (Maniac picture info).
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.

export const pictureMethods = {
    // Pictures live in mwg's PictureLayer, addressed by name; the name is the RPG Maker picture id.
    // MV/MZ draw pictures in id order (Spriteset_Base creates a Sprite_Picture for every slot up to
    // maxPictures), so the layer's zIndex is the id there; XP and 2000/2003 draw them in show order,
    // which is the layer's insertion order. `Picture` carries the real RGSS/MV tone (a per-channel
    // offset plus a gray desaturation, applied as a colour matrix) instead of a multiply wash, and
    // registers the XP `subtract` blend mode on first use.
    picture(id) { return this.pictures.get(String(id)); },

    erasePicture(id) {
      this.cancelPictureTween(id);
      this.pictures.erase(String(id));
    },

    cancelPictureTween(id, slot = null) {
      // A replaced tween must release its waiter: MV lets the new command take
      // over, it never leaves the old wait hanging. One slot per animated property group, like
      // Game_Picture's own targets: a Move Picture never undoes the tone a Tint Picture is easing.
      const slots = this.pictureTweens.get(id);
      if (!slots) return;
      for (const key of slot ? [slot] : ['move', 'tone']) {
        const tween = slots[key];
        if (!tween) continue;
        delete slots[key];
        tween.resolve?.();
      }
      if (!slots.move && !slots.tone) this.pictureTweens.delete(id);
    },

    startPictureTween(id, slot, from, to, duration, resolve) {
      this.cancelPictureTween(id, slot);
      const slots = this.pictureTweens.get(id) || {};
      this.pictureTweens.set(id, slots);
      slots[slot] = { from, to, duration, elapsed: 0, resolve };
    },

    // The state a picture tween interpolates: placement, scale, opacity and the tone, which the
    // layer applies per picture. `tone` is the MV [red, green, blue, gray] quadruple.
    pictureVisual(sprite) {
      const tone = sprite?.tone || {};
      return {
        x: sprite?.x ?? 0, y: sprite?.y ?? 0,
        scaleX: (sprite?.scale?.x ?? 1) * 100, scaleY: (sprite?.scale?.y ?? 1) * 100,
        opacity: (sprite?.alpha ?? 1) * 255,
        tone: [tone.red || 0, tone.green || 0, tone.blue || 0, tone.gray || 0],
      };
    },

    applyPictureVisual(sprite, visual) {
      sprite.x = visual.x; sprite.y = visual.y;
      sprite.scale.set(visual.scaleX / 100, visual.scaleY / 100);
      sprite.alpha = visual.opacity / 255;
      const [red, green, blue, gray] = visual.tone;
      sprite.setTone(red || green || blue || gray ? { red, green, blue, gray } : null);
    },

    movePicture(command) {
      const sprite = this.picture(command.id);
      if (sprite && command.blendMode !== undefined) sprite.setBlendMode(this.pictureBlendMode(command.blendMode));
      const target = { x: command.x, y: command.y, scaleX: command.scaleX, scaleY: command.scaleY, opacity: command.opacity };
      // MV still blocks the full duration on wait even when the picture is gone.
      if (!sprite || !(command.duration > 0)) {
        if (sprite) this.applyPictureVisual(sprite, { ...this.pictureVisual(sprite), ...target });
        return command.wait ? new Promise(resolve => setTimeout(resolve, Math.max(0, command.duration) * 1000)) : Promise.resolve();
      }
      return new Promise(resolve => {
        this.startPictureTween(command.id, 'move', this.pictureVisual(sprite), target, command.duration, command.wait ? resolve : null);
        if (!command.wait) resolve();
      });
    },

    tintPicture(command) {
      const sprite = this.picture(command.id);
      const target = { tone: (command.tone || [0, 0, 0, 0]).map(value => Number(value) || 0) };
      if (!sprite || !(command.duration > 0)) {
        if (sprite) this.applyPictureVisual(sprite, { ...this.pictureVisual(sprite), tone: target.tone });
        return command.wait ? new Promise(resolve => setTimeout(resolve, Math.max(0, command.duration) * 1000)) : Promise.resolve();
      }
      return new Promise(resolve => {
        this.startPictureTween(command.id, 'tone', this.pictureVisual(sprite), target, command.duration, command.wait ? resolve : null);
        if (!command.wait) resolve();
      });
    },

    updatePictures(dt) {
      for (const sprite of this.pictures.container.children) if (sprite.pictureRotateSpeed) sprite.rotation += sprite.pictureRotateSpeed * dt;
      for (const [id, slots] of this.pictureTweens) {
        const sprite = this.picture(id);
        for (const key of ['move', 'tone']) {
          const tween = slots[key];
          if (!tween) continue;
          tween.elapsed += dt;
          const t = tween.duration > 0 ? Math.min(1, tween.elapsed / tween.duration) : 1;
          if (sprite) {
            // Start from the live picture state so the two slots never undo each other.
            const visual = this.pictureVisual(sprite);
            const mix = (from, to) => from + (to - from) * t;
            if (key === 'move') for (const field of ['x', 'y', 'scaleX', 'scaleY', 'opacity']) visual[field] = mix(tween.from[field], tween.to[field]);
            else visual.tone = tween.to.tone.map((to, index) => Math.round(mix(tween.from.tone[index], to)));
            this.applyPictureVisual(sprite, visual);
          }
          if (t >= 1) { delete slots[key]; tween.resolve?.(); }
        }
        if (!slots.move && !slots.tone) this.pictureTweens.delete(id);
      }
    },

    // Maniac Get Picture Info (EasyRPG's CommandManiacGetPictureInfo): writes the picture's position (and size) into four
    // variables; a missing picture writes zeros. info 0 = current position at the image's natural size, 1 = current position and
    // scaled size, 2 = where a running move ends. origin 0 keeps the point, 1 turns a centre into a top-left corner, 2 gives
    // left, top, right, bottom.
    getPictureInfo(state, spec) {
      const id = Number(spec.pictureVar !== undefined ? state.game.variable(spec.pictureVar) : spec.picture);
      const sprite = id > 0 ? this.picture(id) : null;
      let x = 0, y = 0, width = 0, height = 0;
      if (sprite) {
        const tween = this.pictureTweens.get(id)?.move?.to;
        const natural = { width: sprite.texture?.width ?? sprite.width / Math.abs(sprite.scale.x || 1), height: sprite.texture?.height ?? sprite.height / Math.abs(sprite.scale.y || 1) };
        const from = spec.info === 2 && tween ? tween : { x: sprite.x, y: sprite.y, scaleX: sprite.scale.x * 100, scaleY: sprite.scale.y * 100 };
        x = Math.round(from.x); y = Math.round(from.y); width = natural.width; height = natural.height;
        if (spec.info >= 1) { width = Math.round(width * Math.abs(from.scaleX) / 100); height = Math.round(height * Math.abs(from.scaleY) / 100); }
        if (spec.origin >= 1) { x -= Math.trunc(width / 2); y -= Math.trunc(height / 2); }
        if (spec.origin === 2) { width += x; height += y; }
      }
      [x, y, width, height].forEach((value, index) => state.game.setVariable(spec.vars[index], value));
    },

    // Maniac Change Picture Id: re-keys displayed pictures (move onto an id, swap two ids, slide a block by a distance), a
    // range at a time, walking from the far end when the ranges overlap like EasyRPG's loop. A picture moved onto an
    // occupied id replaces it. Ids below 1 are ignored.
    changePictureId({ op, from, size, arg }) {
      const target = op === 'slide' ? from + arg : arg;
      // The layer addresses a picture by name, so a re-key captures the old picture, erases both
      // ids and shows the captured art, placement, tone, rotation and blend mode under the new one.
      // A picture moved onto an occupied id replaces it, and re-showing puts it on top, which is
      // what the old map-plus-container did for a replaced id.
      const capture = id => {
        const sprite = this.picture(id);
        if (!sprite) return null;
        return {
          texture: sprite.texture, x: sprite.x, y: sprite.y,
          originX: sprite.anchor.x, originY: sprite.anchor.y,
          scaleX: sprite.scale.x, scaleY: sprite.scale.y, alpha: sprite.alpha,
          rotation: sprite.rotation, blendMode: sprite.blendMode, tone: { ...sprite.tone },
          canvas: sprite.mwgpCanvas, rotateSpeed: sprite.pictureRotateSpeed,
        };
      };
      const restore = (id, saved) => {
        if (!saved) return;
        const { tone, canvas, rotateSpeed, ...options } = saved;
        const sprite = this.pictures.show(String(id), this.pictureOptions({ ...options, zIndex: Number(id) }));
        sprite.setTone(tone.red || tone.green || tone.blue || tone.gray ? tone : null);
        sprite.mwgpCanvas = canvas;
        sprite.pictureRotateSpeed = rotateSpeed || 0;
      };
      const takeOut = id => {
        // Erase without cancelling the running tween: the old map kept it and re-keyed it.
        const tween = this.pictureTweens.get(id) || null;
        this.pictureTweens.delete(id);
        this.pictures.erase(String(id));
        return tween;
      };
      const move = (a, b) => {
        if (a < 1 || b < 1 || a === b) return;
        const saved = capture(a), tween = takeOut(a);
        takeOut(b);
        restore(b, saved);
        if (tween) this.pictureTweens.set(b, tween);
      };
      const swap = (a, b) => {
        if (a < 1 || b < 1 || a === b) return;
        const first = capture(a), second = capture(b);
        const tweenA = takeOut(a), tweenB = takeOut(b);
        restore(a, second); restore(b, first);
        if (tweenB) this.pictureTweens.set(a, tweenB);
        if (tweenA) this.pictureTweens.set(b, tweenA);
      };
      for (let i = 0; i < Math.max(0, size); i++) {
        const index = target > from ? size - 1 - i : i;
        (op === 'swap' ? swap : move)(from + index, target + index);
      }
    },

    // 233 Rotate Picture: Game_Picture.rotate(speed) turns the picture speed / 2 degrees every frame (60 per second),
    // about its origin; a new Show Picture resets it (the sprite is recreated).
    rotatePicture({ id, speed }) {
      const sprite = this.picture(id);
      if (sprite) sprite.pictureRotateSpeed = Number(speed) / 2 * 60 * Math.PI / 180;
    },
};
