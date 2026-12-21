// The battle stage: enemy and actor sprites, the status panel and battle animations.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { stagePositions } from './formation.js';
import { gaugePalette } from './battle-look.js';

export const stageMethods = {
    // The battle stage: the map's battle background and each enemy's battler at its troop position, drawn over the
    // map while the dialogue-driven battle runs (no animations). Missing images degrade to nothing, never an error.
    async buildBattleStage(enemies, actors = []) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const { mapEntry, game, loadResource } = this.ctx;
      const root = project.assets?.root;
      if (!root || !mwg.Container2D) return;
      const data = mapEntry?.data || {};
      const scaleX = game.width / Number(project.display?.width || 816), scaleY = game.height / Number(project.display?.height || 624);
      const stage = new mwg.Container2D();
      // Change Battle Back (283) overrides the map's own battlebacks until the next such command.
      const backName = key => this.rpgExtra.system?.battleback?.[key === 'battleback1Name' ? 'first' : 'second'] || data[key];
      const wanted = [
        ...['battleback1Name', 'battleback2Name'].map(key => backName(key) && { url: `${root}/img/battlebacks${key === 'battleback1Name' ? 1 : 2}/${encodeURIComponent(backName(key))}.png`, back: true }),
        ...enemies.map(enemy => enemy.source?.battlerName && { url: `${root}/img/enemies/${encodeURIComponent(enemy.source.battlerName)}.png`, enemy })
      ].filter(Boolean);
      const loaded = await Promise.all(wanted.map(entry => loadResource(entry.url).then(() => true, () => false)));
      // A solid dark base (a 4x4 black image) so the map behind stays unreadable when a battle has no backdrop art.
      const base = document.createElement('canvas'); base.width = base.height = 4;
      const baseContext = base.getContext('2d'); baseContext.fillStyle = '#05060a'; baseContext.fillRect(0, 0, 4, 4);
      const baseUrl = base.toDataURL();
      await loadResource(baseUrl).catch(() => {});
      const shade = new mwg.TintedSprite({ texture: mwg.Resources.texture(baseUrl) });
      shade.width = game.width; shade.height = game.height;
      stage.addChildAt ? stage.addChildAt(shade, 0) : stage.addChild(shade);
      this.battleSprites = [];
      wanted.forEach((entry, index) => {
        if (!loaded[index]) return;
        const sprite = new mwg.TintedSprite({ texture: mwg.Resources.texture(entry.url) });
        if (entry.back) { sprite.width = game.width; sprite.height = game.height; }
        else {
          sprite.anchor?.set(0.5, 1);
          sprite.scale.set(scaleX, scaleY);
          sprite.x = Number(entry.enemy.member?.x || 0) * scaleX; sprite.y = Number(entry.enemy.member?.y || 0) * scaleY;
          sprite.fxBase = { x: sprite.x, y: sprite.y };
          this.battleSprites.push({ sprite, enemy: entry.enemy });
        }
        stage.addChild(sprite);
      });
      // The party: each actor's side-view battler (idle pose of the `wait` row of the 9x6 sv_actors sheet), on the right
      // in MV's default formation. Actors without art are simply not drawn.
      // The party stands in the chosen formation (formation.js); MV's own staggered layout is the 'default'.
      const spots = stagePositions(this.rpgExtra.formation || 'default', actors.length);
      for (const [index, actor] of actors.entries()) {
        const name = actor.source?.battlerName;
        if (!name) continue;
        const url = `${root}/img/sv_actors/${encodeURIComponent(name)}.png`;
        if (!(await loadResource(url).then(() => true, () => false))) continue;
        const texture = mwg.Resources.texture(url);
        const cellW = Math.floor(Number(texture.width) / 9), cellH = Math.floor(Number(texture.height) / 6);
        if (!cellW || !cellH) continue;
        const frame = mwg.SpriteSheet.grid(url, cellW, cellH).get(9 + 1);
        if (!frame) continue;
        const sprite = new mwg.TintedSprite({ texture: frame });
        sprite.anchor?.set(0.5, 1);
        sprite.scale.set(scaleX, scaleY);
        sprite.x = spots[index].x * scaleX; sprite.y = spots[index].y * scaleY;
        sprite.fxBase = { x: sprite.x, y: sprite.y };
        stage.addChild(sprite);
        (this.battleActorSprites ||= []).push({ sprite, actor, sheet: mwg.SpriteSheet.grid(url, cellW, cellH), motion: { name: 'wait', elapsed: 0, oneShot: false } });
      }
      this.battleShadeTexture = mwg.Resources.texture(baseUrl);
      this.buildBattleStatus(stage, actors);
      this.battleFx = { stack: new mwg.FloatingTextStack(), motions: [] };
      stage.addChild(this.battleFx.stack);
      this.battleStage = stage;
      this.stage.addChild(stage);
      this.refreshBattleStage();
    },

    // ---- battle status panel: name, HP / MP / TP gauges (the engine's gauge colours) -------------------------------
    // Top right of the stage, clear of the message box at the bottom. One row per battle member.
    buildBattleStatus(stage, actors) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const { game } = this.ctx;
      const palette = gaugePalette();
      const scale = game.height / Number(project.display?.height || 624);
      const rowHeight = 30 * scale, gaugeHeight = (project.source?.engine === 'rpg-maker-mz' ? 12 : 6) * scale;
      const showTp = project.database?.system?.optDisplayTp !== false;
      const width = (showTp ? 560 : 430) * scale;
      const panel = new mwg.Container2D();
      const back = new mwg.TintedSprite({ texture: this.battleShadeTexture });
      back.width = width; back.height = actors.length * rowHeight + 12 * scale; back.alpha = 0.6;
      panel.addChild(back);
      const gradient = (from, to) => {
        const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 1;
        const context = canvas.getContext('2d');
        const fill = context.createLinearGradient(0, 0, 64, 0);
        const css = value => `#${value.toString(16).padStart(6, '0')}`;
        fill.addColorStop(0, css(from)); fill.addColorStop(1, css(to));
        context.fillStyle = fill; context.fillRect(0, 0, 64, 1);
        return mwg.Texture2D.from(canvas);
      };
      const rows = actors.map((actor, index) => {
        const y = 6 * scale + index * rowHeight;
        const name = new mwg.Label({ text: actor.name, size: 18 * scale, color: palette.text });
        name.x = 8 * scale; name.y = y; panel.addChild(name);
        const gauge = (label, x, w, colors) => {
          const caption = new mwg.Label({ text: label, size: 14 * scale, color: palette.crisis });
          caption.x = x; caption.y = y; panel.addChild(caption);
          const bar = new mwg.Bar({ width: w, height: gaugeHeight, value: 1, max: 1, fillTexture: gradient(colors[0], colors[1]), background: palette.gaugeBack });
          bar.x = x; bar.y = y + 20 * scale; panel.addChild(bar);
          const value = new mwg.Label({ text: '', size: 14 * scale, color: palette.text, align: 'right' });
          value.anchor?.set(1, 0); value.x = x + w; value.y = y; panel.addChild(value);   // right-aligned to the gauge's end
          return { bar, value, w };
        };
        return { actor, hp: gauge('HP', 150 * scale, 120 * scale, palette.hp), mp: gauge('MP', 290 * scale, 120 * scale, palette.mp), tp: showTp ? gauge('TP', 430 * scale, 110 * scale, palette.tp) : null, name };
      });
      panel.x = game.width - width - 8 * scale; panel.y = 8 * scale;
      stage.addChild(panel);
      this.battleStatus = { panel, rows };
      this.refreshBattleStatus();
    },

    battlePointFor(battler) {
      const { game } = this.ctx;
      const sprite = this.battleSpriteFor(battler);
      if (sprite) return { x: sprite.fxBase?.x ?? sprite.x, y: (sprite.fxBase?.y ?? sprite.y) - (sprite.height || 0) / 2, feetY: sprite.fxBase?.y ?? sprite.y, height: sprite.height || 0, sprite };
      const index = Number(battler.index || 0);
      return battler.isActor ? { x: game.width * 0.78, y: game.height * (0.45 + index * 0.06), feetY: game.height * (0.5 + index * 0.06), height: 0 } : { x: game.width * (0.25 + index * 0.1), y: game.height * 0.4, feetY: game.height * 0.45, height: 0 };
    },

    // The animation's sheets load on first use (only the current map's event animations are preloaded).
    async playBattleAnimation(id, point) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const { animationSheets, loadResource, game } = this.ctx;
      const animation = project.database?.animations?.[id];
      if (!animation || !this.battleStage || !project.assets?.animations) return;
      for (const name of [animation.animation1Name, animation.animation2Name].filter(Boolean)) {
        if (animationSheets.has(name)) continue;
        const url = `${project.assets.root}/img/animations/${encodeURIComponent(name)}.png`;
        if (await loadResource(url).then(() => true, () => false)) animationSheets.set(name, mwg.SpriteSheet.grid(url, 192));
      }
      if (!this.battleStage) return;   // the battle ended while the sheets loaded
      const y = animation.position === 3 ? game.height / 2 : animation.position === 2 ? point.feetY : animation.position === 0 ? point.feetY - point.height : point.y;
      await this.playAnimationAt({ animation: id, x: animation.position === 3 ? game.width / 2 : point.x, y, wait: false, parent: this.battleStage });
    },

    playAnimation(command) {
      const { project } = this;
      const { game } = this.ctx;
      const origin = this.overlayTarget(command.target);
      const animation = project.database?.animations?.[command.animation];
      if (!origin || !animation) {
        console.warn(`MWGP animation ${command.animation} has no target or data; skipping`);
        return Promise.resolve();
      }
      const anchorY = animation.position === 3
        ? game.height / 2
        : animation.position === 2 ? origin.feetY : animation.position === 0 ? origin.feetY - origin.h : origin.feetY - origin.h / 2;
      return this.playAnimationAt({ ...command, x: animation.position === 3 ? game.width / 2 : origin.x, y: anchorY });
    },
};
