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

    // Maniac Edit Picture: writes width x height pixels, one 0xAARRGGBB value per variable starting at `firstVariable`, into the
    // picture's own canvas (an image picture is first copied onto one, so the shared texture stays untouched). Flags: opaque replaces
    // the area with fully opaque pixels, over draws without clearing, neither clears the area then draws over.
    editPicture(state, spec) {
      const mwg = globalThis.mwg;
      const sprite = this.picture(spec.id);
      if (!sprite) return;
      if (!sprite.mwgpCanvas) {
        const resource = sprite.texture?.source?.resource;
        const width = Math.round(sprite.texture?.width || resource?.width || 0), height = Math.round(sprite.texture?.height || resource?.height || 0);
        if (!(width > 0 && height > 0)) return;
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        if (resource) canvas.getContext('2d').drawImage(resource, 0, 0);
        sprite.mwgpCanvas = canvas;
        sprite.setTexture(mwg.Texture2D.from(canvas));
      }
      const canvas = sprite.mwgpCanvas, context = canvas.getContext('2d');
      const patch = context.createImageData(spec.width, spec.height);
      for (let i = 0; i < spec.width * spec.height; i++) {
        const value = Math.trunc(Number(state.game.variable(String(spec.firstVariable + i)))) | 0;
        patch.data.set([(value >> 16) & 255, (value >> 8) & 255, value & 255, spec.opaque ? 255 : (value >>> 24) & 255], i * 4);
      }
      if (spec.opaque) context.putImageData(patch, spec.x, spec.y);
      else {
        const layer = document.createElement('canvas');
        layer.width = spec.width; layer.height = spec.height;
        layer.getContext('2d').putImageData(patch, 0, 0);
        if (!spec.over) context.clearRect(spec.x, spec.y, spec.width, spec.height);
        context.drawImage(layer, spec.x, spec.y);
      }
      sprite.texture.source?.update?.();
    },

    // Maniac Show String Picture: the text drawn onto a canvas and shown as picture `id` (so Move, Tint, Erase and Change Picture Id
    // act on it). The window skin, gradient text, letter and line spacing, effects and blend modes are not drawn; a dark translucent
    // frame stands for the window frame.
    showStringPicture(state, spec) {
      const mwg = globalThis.mwg;
      const strings = this.rpgExtra.strings || {};
      const text = spec.text.literal !== undefined ? spec.text.literal
        : spec.text.ref !== undefined ? String(strings[Number(spec.text.ref)] ?? '')
          : String(strings[Math.trunc(Number(state.game.variable(spec.text.refVar)))] ?? '');
      const lines = text.split('\n');
      const size = spec.fontSize > 0 ? spec.fontSize : 12, lineHeight = Math.round(size * 1.4), margin = spec.frame ? 6 : 0;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.font = `${spec.bold ? 'bold ' : ''}${size}px sans-serif`;
      const textWidth = Math.ceil(Math.max(1, ...lines.map(line => ctx.measureText(line).width)));
      canvas.width = Math.max(1, spec.width > 0 ? spec.width : textWidth + margin * 2);
      canvas.height = Math.max(1, spec.height > 0 ? spec.height : lines.length * lineHeight + margin * 2);
      const draw = canvas.getContext('2d');
      if (spec.frame) { draw.fillStyle = 'rgba(16, 16, 40, 0.75)'; draw.fillRect(0, 0, canvas.width, canvas.height); }
      draw.font = ctx.font; draw.textBaseline = 'top';
      lines.forEach((line, index) => {
        const y = margin + index * lineHeight;
        if (spec.shadow) { draw.fillStyle = 'rgba(0, 0, 0, 0.8)'; draw.fillText(line, margin + 1, y + 1); }
        draw.fillStyle = '#ffffff'; draw.fillText(line, margin, y);
      });
      this.cancelPictureTween(spec.id);
      const origin = spec.origin === 1 ? 0.5 : 0;
      const sprite = this.pictures.show(String(spec.id), this.pictureOptions({
        texture: mwg.Texture2D.from(canvas), x: spec.x, y: spec.y, originX: origin, originY: origin,
        scaleX: spec.magnify / 100, scaleY: spec.magnify / 100,
        alpha: Math.max(0, Math.min(1, (100 - spec.transparency) / 100)), rotation: 0,
        zIndex: Number(spec.id),
      }));
      sprite.mwgpCanvas = canvas;
      sprite.setTone(null);
      sprite.pictureRotateSpeed = 0;
    },
};
