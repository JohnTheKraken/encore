import { computeRhythmSnapshot } from '../audio/rhythmClock';
import { CHARACTERS, getThemedInstrument } from '../data/characters';
import type { GameEngine } from '../game/GameEngine';
import type { CharacterTheme, Enemy } from '../game/types';
import { SpriteBank } from './SpriteBank';

export class CanvasRenderer {
  private ctx: CanvasRenderingContext2D;
  private sprites = new SpriteBank();
  private width = 1280;
  private height = 720;

  constructor(private canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D rendering context');
    }
    this.ctx = context;
    this.resize();
  }

  public resize(): { width: number; height: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width: this.width, height: this.height };
  }

  public getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  public render(engine: GameEngine, nowSec: number): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const theme = CHARACTERS[engine.characterId];
    const snap = engine.music.isRunning()
      ? engine.music.getRhythmSnapshot()
      : computeRhythmSnapshot(nowSec, theme.bpm);

    const pulse = engine.settings.reducedFlash ? snap.pulse * 0.35 : snap.pulse;
    const fever = engine.player.feverTimer > 0;

    // Clear themed backdrop
    ctx.fillStyle = theme.uiTheme.bg;
    ctx.fillRect(0, 0, w, h);

    // Camera transform with subtle screen shake
    const shakeX = engine.screenShake > 0.2 ? (Math.random() - 0.5) * engine.screenShake : 0;
    const shakeY = engine.screenShake > 0.2 ? (Math.random() - 0.5) * engine.screenShake : 0;
    const camX = engine.screen === 'title' ? Math.cos(nowSec * 0.22) * 140 : engine.cameraX;
    const camY = engine.screen === 'title' ? Math.sin(nowSec * 0.17) * 90 : engine.cameraY;

    ctx.save();
    ctx.translate(w * 0.5 - camX + shakeX, h * 0.5 - camY + shakeY);

    this.drawThemedArenaFloor(ctx, theme, camX, camY, w, h, snap.beatIndex, snap.barIndex, pulse, fever);

    if (engine.screen !== 'title') {
      this.drawZones(ctx, engine, theme);
      this.drawXpGems(ctx, engine, nowSec);
      this.drawEffects(ctx, engine);
      this.drawEnemies(ctx, engine, theme, pulse, nowSec);
      this.drawProjectiles(ctx, engine);
      this.drawOrbitingStrings(ctx, engine, theme);
      this.drawPlayer(ctx, engine, theme, snap.beatPhase, pulse);
      this.drawFeedbackTexts(ctx, engine);
    }

    ctx.restore();

    // Sweeping themed lighting (EDM lasers / Highland warm torches / Concert Hall chandeliers)
    this.drawAtmosphereLights(ctx, theme, w, h, nowSec, pulse, fever);

    // Fever vignette
    if (fever && engine.screen === 'playing') {
      const grad = ctx.createRadialGradient(
        w * 0.5,
        h * 0.5,
        Math.min(w, h) * 0.28,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.68,
      );
      grad.addColorStop(0, 'rgba(250, 204, 21, 0)');
      grad.addColorStop(1, `${theme.uiTheme.accent}38`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // Zero-latency bottom-center Beat Bar
    if (engine.screen === 'playing') {
      this.drawBeatBar(ctx, w, h, engine, theme, snap.beatPhase, pulse);
    }

    // Themed Encore Banner
    if (engine.dropBannerTimer > 0 && engine.screen === 'playing') {
      const alpha = Math.min(1, engine.dropBannerTimer);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font =
        theme.id === 'edm_club'
          ? '900 44px "Inter", system-ui, sans-serif'
          : '900 44px Georgia, "Times New Roman", serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = theme.uiTheme.gold;
      ctx.shadowColor = theme.uiTheme.accent;
      ctx.shadowBlur = 24;
      ctx.fillText(theme.encoreBanner, w * 0.5, h * 0.22);
      ctx.restore();
    }
  }

  private drawThemedArenaFloor(
    ctx: CanvasRenderingContext2D,
    theme: CharacterTheme,
    camX: number,
    camY: number,
    w: number,
    h: number,
    beatIndex: number,
    barIndex: number,
    pulse: number,
    fever: boolean,
  ): void {
    const tile = theme.id === 'scottish_bard' ? 96 : 92;
    const startX = Math.floor((camX - w * 0.55) / tile) * tile;
    const endX = camX + w * 0.55 + tile;
    const startY = Math.floor((camY - h * 0.55) / tile) * tile;
    const endY = camY + h * 0.55 + tile;

    if (theme.id === 'scottish_bard') {
      // Highland Castle Stone Courtyard Flagstones with warm emerald-amber rune shimmer
      for (let x = startX; x <= endX; x += tile) {
        const gx = Math.round(x / tile);
        for (let y = startY; y <= endY; y += tile) {
          const gy = Math.round(y / tile);
          const stagger = gy % 2 === 0 ? 0 : tile * 0.5;
          const sx = x + stagger;
          const hash = Math.abs((gx * 73 + gy * 139) % 7);
          const isRuneStone = (Math.abs(gx) + Math.abs(gy)) % 5 === (beatIndex % 5);

          ctx.fillStyle = hash < 3 ? theme.uiTheme.floorTileA : theme.uiTheme.floorTileB;
          ctx.fillRect(sx + 3, y + 3, tile - 6, tile - 6);

          // Stone mortar edge highlight
          ctx.strokeStyle = isRuneStone
            ? `rgba(16, 185, 129, ${0.14 + pulse * 0.16})`
            : 'rgba(245, 158, 11, 0.08)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(sx + 3, y + 3, tile - 6, tile - 6);

          // Subtle moss / carved stone dot
          if (hash === 0) {
            ctx.fillStyle = `rgba(16, 185, 129, ${0.07 + pulse * 0.06})`;
            ctx.fillRect(sx + 10, y + 10, 12, 8);
          }
        }
      }
    } else if (theme.id === 'classical_maestro') {
      // Grand Baroque Inlaid Marble Concert Hall Parquet
      for (let x = startX; x <= endX; x += tile) {
        const gx = Math.round(x / tile);
        for (let y = startY; y <= endY; y += tile) {
          const gy = Math.round(y / tile);
          const checker = Math.abs(gx + gy) % 2 === 0;
          const wave = Math.abs((gx * gx + gy * gy) % 11 - (beatIndex % 11)) === 0;

          ctx.fillStyle = checker ? theme.uiTheme.floorTileA : theme.uiTheme.floorTileB;
          ctx.fillRect(x + 2, y + 2, tile - 4, tile - 4);

          if (wave) {
            ctx.fillStyle = fever
              ? `rgba(254, 240, 138, ${0.08 + pulse * 0.14})`
              : `rgba(234, 179, 8, ${0.05 + pulse * 0.1})`;
            ctx.fillRect(x + 6, y + 6, tile - 12, tile - 12);
          }

          // Gilded inner marble trim
          ctx.strokeStyle = checker
            ? `rgba(234, 179, 8, ${0.1 + pulse * 0.09})`
            : 'rgba(225, 29, 72, 0.09)';
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 5, y + 5, tile - 10, tile - 10);
        }
      }
    } else {
      // EDM Club Reactive Neon LED Checkerboard Floor
      for (let x = startX; x <= endX; x += tile) {
        const gx = Math.round(x / tile);
        for (let y = startY; y <= endY; y += tile) {
          const gy = Math.round(y / tile);
          const checker = (Math.abs(gx + gy) + beatIndex) % 2 === 0;
          const ringWave = Math.abs((gx * gx + gy * gy) % 9 - (beatIndex % 9)) === 0;

          let fill = checker ? theme.uiTheme.floorTileA : theme.uiTheme.floorTileB;
          if (ringWave) {
            fill = fever
              ? `rgba(250, 204, 21, ${0.09 + pulse * 0.14})`
              : barIndex % 2 === 0
                ? `rgba(255, 61, 129, ${0.05 + pulse * 0.12})`
                : `rgba(34, 211, 238, ${0.05 + pulse * 0.11})`;
          } else if (checker && pulse > 0.2) {
            fill = `rgba(124, 58, 237, ${0.03 + pulse * 0.05})`;
          }

          ctx.fillStyle = fill;
          ctx.fillRect(x + 2, y + 2, tile - 4, tile - 4);
        }
      }

      ctx.strokeStyle = fever
        ? `rgba(250, 204, 21, ${0.14 + pulse * 0.14})`
        : theme.uiTheme.gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = startX; x <= endX; x += tile) {
        ctx.moveTo(x, startY);
        ctx.lineTo(x, endY);
      }
      for (let y = startY; y <= endY; y += tile) {
        ctx.moveTo(startX, y);
        ctx.lineTo(endX, y);
      }
      ctx.stroke();
    }

    // Origin stage centerpiece emblem at (0,0)
    if (Math.hypot(camX, camY) < Math.max(w, h) * 0.9) {
      ctx.save();
      const magicSprite = this.sprites.get('./sprites/fx/magic_03.png');
      if (magicSprite) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.16 + pulse * 0.14;
        const size = 280 + pulse * 16;
        ctx.drawImage(magicSprite, -size * 0.5, -size * 0.5, size, size);
      }
      ctx.strokeStyle = theme.uiTheme.accent;
      ctx.globalAlpha = 0.25 + pulse * 0.16;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 145 + pulse * 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = theme.uiTheme.secondary;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, 215, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawZones(ctx: CanvasRenderingContext2D, engine: GameEngine, theme: CharacterTheme): void {
    const zoneColor = getThemedInstrument(theme.id, 'turntable').color;
    const runeImg = this.sprites.get('./sprites/fx/magic_03.png');

    for (const z of engine.turntables) {
      ctx.save();
      ctx.translate(z.x, z.y);

      const alpha = Math.min(1, z.life);
      ctx.globalAlpha = alpha * 0.85;

      const grad = ctx.createRadialGradient(0, 0, 8, 0, 0, z.radius);
      grad.addColorStop(0, `${zoneColor}44`);
      grad.addColorStop(0.75, `${zoneColor}1c`);
      grad.addColorStop(1, `${zoneColor}00`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, z.radius * (1 + z.pulse * 0.1), 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(z.spinAngle);

      if (runeImg && theme.id !== 'edm_club') {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alpha * (0.48 + z.pulse * 0.25);
        const s = z.radius * 2.1;
        ctx.drawImage(runeImg, -s * 0.5, -s * 0.5, s, s);
      }

      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = zoneColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, z.radius * 0.88, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `${zoneColor}77`;
      ctx.lineWidth = 1.2;
      for (const frac of [0.68, 0.5, 0.34]) {
        ctx.beginPath();
        ctx.arc(0, 0, z.radius * frac, 0.3, Math.PI * 1.7);
        ctx.stroke();
      }

      ctx.fillStyle = zoneColor;
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  private drawXpGems(ctx: CanvasRenderingContext2D, engine: GameEngine, nowSec: number): void {
    const healSprite = this.sprites.get('./sprites/units/pickup_heal.png');
    const xpBlue = this.sprites.get('./sprites/units/pickup_xp_blue.png');
    const xpGold = this.sprites.get('./sprites/units/pickup_xp_gold.png');

    for (const gem of engine.xpGems) {
      const bob = Math.sin(nowSec * 6 + gem.id) * 2.5;
      ctx.save();
      ctx.translate(gem.x, gem.y + bob);

      const sprite = gem.heal ? healSprite : gem.value >= 22 ? xpGold : xpBlue;
      if (sprite) {
        ctx.imageSmoothingEnabled = false;
        ctx.shadowColor = gem.color;
        ctx.shadowBlur = 10;
        const size = gem.heal ? 22 : gem.value >= 22 ? 20 : 17;
        ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
      } else {
        ctx.fillStyle = gem.color;
        ctx.shadowColor = gem.color;
        ctx.shadowBlur = 10;
        ctx.rotate(Math.PI / 4);
        const s = gem.value >= 22 ? 6.5 : 5;
        ctx.fillRect(-s, -s, s * 2, s * 2);
      }
      ctx.restore();
    }
  }

  private drawEffects(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    const ringSprite = this.sprites.get('./sprites/fx/circle_03.png');

    ctx.save();
    for (const ef of engine.effects) {
      const t = Math.max(0, ef.life / ef.maxLife);
      ctx.globalAlpha = Math.pow(t, 0.7);
      ctx.strokeStyle = ef.color;
      ctx.shadowColor = ef.color;
      ctx.shadowBlur = ef.kind === 'drop_nova' ? 28 : 14;

      if (ef.kind === 'ring' || ef.kind === 'drop_nova') {
        if (ringSprite && ef.kind === 'drop_nova') {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = t * 0.55;
          ctx.drawImage(ringSprite, ef.x - ef.radius, ef.y - ef.radius, ef.radius * 2, ef.radius * 2);
          ctx.restore();
        }
        ctx.lineWidth = (ef.lineWidth ?? 4) * t;
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, ef.radius, 0, Math.PI * 2);
        ctx.stroke();

        if (ef.kind === 'drop_nova') {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 5 * t;
          ctx.beginPath();
          ctx.arc(ef.x, ef.y, ef.radius * 0.78, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (ef.kind === 'slash') {
        const ang = ef.angle ?? 0;
        const arc = ef.arc ?? Math.PI * 0.6;
        ctx.lineWidth = (ef.lineWidth ?? 8) * t;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, ef.radius * (0.88 + (1 - t) * 0.14), ang - arc * 0.5, ang + arc * 0.5);
        ctx.stroke();

        ctx.fillStyle = ef.color;
        ctx.globalAlpha = t * 0.18;
        ctx.beginPath();
        ctx.moveTo(ef.x, ef.y);
        ctx.arc(ef.x, ef.y, ef.radius, ang - arc * 0.5, ang + arc * 0.5);
        ctx.closePath();
        ctx.fill();
      } else if (ef.kind === 'lightning' && ef.points && ef.points.length > 1) {
        ctx.lineWidth = (ef.lineWidth ?? 3.5) * t;
        ctx.beginPath();
        ctx.moveTo(ef.points[0].x, ef.points[0].y);
        for (let i = 1; i < ef.points.length; i += 1) {
          const prev = ef.points[i - 1];
          const cur = ef.points[i];
          const midX = (prev.x + cur.x) * 0.5 + (Math.random() - 0.5) * 18;
          const midY = (prev.y + cur.y) * 0.5 + (Math.random() - 0.5) * 18;
          ctx.lineTo(midX, midY);
          ctx.lineTo(cur.x, cur.y);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawEnemies(
    ctx: CanvasRenderingContext2D,
    engine: GameEngine,
    theme: CharacterTheme,
    pulse: number,
    nowSec: number,
  ): void {
    for (const e of engine.enemies) {
      if (e.kind === 'dasher' && e.telegraphTimer > 0) {
        ctx.save();
        ctx.strokeStyle = `${theme.uiTheme.secondary}bb`;
        ctx.lineWidth = 3;
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.x + e.telegraphDirX * 155, e.y + e.telegraphDirY * 155);
        ctx.stroke();
        ctx.restore();
      }

      this.drawSingleEnemy(ctx, e, theme, pulse, nowSec);
    }
  }

  private drawSingleEnemy(
    ctx: CanvasRenderingContext2D,
    e: Enemy,
    theme: CharacterTheme,
    pulse: number,
    nowSec: number,
  ): void {
    const spriteUrl = theme.sprites[e.kind];
    const sprite = this.sprites.get(spriteUrl);

    ctx.save();
    ctx.translate(e.x, e.y);

    // Ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(0, e.radius * 0.72, e.radius * 0.85, e.radius * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();

    const hopScale = 1 + pulse * (e.kind === 'boss' ? 0.08 : 0.13);
    const flipX = e.vx < -8 ? -1 : 1;
    ctx.scale(hopScale * flipX, 2 - hopScale);

    if (e.kind === 'boss') {
      // Dramatic glowing aura under headliner boss
      ctx.save();
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 3.5;
      ctx.shadowColor = e.color;
      ctx.shadowBlur = 22;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * 1.05, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (sprite) {
      ctx.imageSmoothingEnabled = false;
      const drawSize = e.kind === 'boss' ? e.radius * 2.2 : e.radius * 2.55;
      if (e.stunTimer > 0) {
        ctx.shadowColor = theme.uiTheme.gold;
        ctx.shadowBlur = 16;
      } else if (e.hitFlash > 0.2) {
        ctx.filter = 'brightness(2.8)';
      } else if (e.kind === 'boss') {
        ctx.shadowColor = e.color;
        ctx.shadowBlur = 22;
      }
      ctx.drawImage(sprite, -drawSize * 0.5, -drawSize * 0.55, drawSize, drawSize);
      ctx.filter = 'none';
    } else {
      // Fallback stylized silhouette before sprites finish loading
      ctx.fillStyle = e.hitFlash > 0.25 ? '#ffffff' : e.color;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
      ctx.fill();
    }

    // Stun stars indicator
    if (e.stunTimer > 0) {
      ctx.scale(flipX, 1);
      ctx.fillStyle = theme.uiTheme.gold;
      ctx.font = '900 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('✦', Math.cos(nowSec * 9) * 10, -e.radius - 6);
    }

    ctx.restore();

    // Small HP bar for damaged non-boss enemies
    if (e.kind !== 'boss' && e.hp < e.maxHp) {
      const bw = e.radius * 2;
      const ratio = Math.max(0, e.hp / e.maxHp);
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 13, bw, 4);
      ctx.fillStyle = e.color;
      ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 13, bw * ratio, 4);
    }
  }

  private drawProjectiles(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    const starSprite = this.sprites.get('./sprites/fx/star_04.png');
    for (const p of engine.projectiles) {
      ctx.save();
      if (p.trail.length > 1) {
        ctx.strokeStyle = p.color;
        ctx.lineCap = 'round';
        ctx.lineWidth = p.kind === 'beam' ? p.radius * 1.15 : 4;
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.moveTo(p.trail[0].x, p.trail[0].y);
        for (let i = 1; i < p.trail.length; i += 1) {
          ctx.lineTo(p.trail[i].x, p.trail[i].y);
        }
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
      ctx.translate(p.x, p.y);
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 12;

      if (p.kind === 'beam') {
        ctx.rotate(p.angle);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(-16, -p.radius * 0.5, 32, p.radius, 5);
        ctx.fill();
        ctx.stroke();
      } else if (p.kind === 'note') {
        if (starSprite) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.55;
          ctx.drawImage(starSprite, -15, -15, 30, 30);
          ctx.restore();
        }
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 13px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('♪', 0, 1);
      } else {
        ctx.fillStyle = '#0f0a1e';
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private drawOrbitingStrings(ctx: CanvasRenderingContext2D, engine: GameEngine, theme: CharacterTheme): void {
    const strings = engine.instruments.get('strings');
    if (!strings) return;
    const stringColor = getThemedInstrument(theme.id, 'strings').color;
    const level = engine.player.feverTimer > 0 ? 5 : strings.level;
    const count = 1 + level;
    const orbitRadius = (82 + level * 11 + engine.beatFlash * 10) * engine.getAreaMultiplier();

    ctx.save();
    for (let i = 0; i < count; i += 1) {
      const a = engine.stringOrbitAngle + (i / count) * Math.PI * 2;
      const bx = engine.player.x + Math.cos(a) * orbitRadius;
      const by = engine.player.y + Math.sin(a) * orbitRadius;

      ctx.strokeStyle = `${stringColor}77`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(engine.player.x, engine.player.y, orbitRadius, a - 0.45, a);
      ctx.stroke();

      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(a + Math.PI * 0.5);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = stringColor;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-8, -5.5);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-8, 5.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawPlayer(
    ctx: CanvasRenderingContext2D,
    engine: GameEngine,
    theme: CharacterTheme,
    beatPhase: number,
    pulse: number,
  ): void {
    const p = engine.player;
    const accent = theme.uiTheme.accent;
    const secondary = theme.uiTheme.secondary;
    const gold = theme.uiTheme.gold;

    // 1. Diegetic pulsing Beat Ring right around the Hero
    if (engine.settings.showBeatRing) {
      const closingRadius = p.radius + 14 + (1 - beatPhase) * 46;
      ctx.save();
      ctx.strokeStyle = p.feverTimer > 0 ? gold : secondary;
      ctx.globalAlpha = 0.14 + (1 - Math.abs(beatPhase - 0.5) * 2) * 0.25;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, closingRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.24 + pulse * 0.36;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius + 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Dash afterimages
    for (const ghost of p.afterimages) {
      ctx.save();
      ctx.globalAlpha = ghost.alpha * 0.5;
      ctx.fillStyle = ghost.color;
      ctx.beginPath();
      ctx.arc(ghost.x, ghost.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. Flowing themed cloak / tartan / scarf ribbon trail
    if (p.scarfPoints.length > 1) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < p.scarfPoints.length; i += 1) {
        const frac = 1 - i / p.scarfPoints.length;
        ctx.strokeStyle = i % 2 === 0 ? accent : secondary;
        ctx.lineWidth = 10 * frac;
        ctx.globalAlpha = 0.72 * frac;
        ctx.beginPath();
        ctx.moveTo(p.scarfPoints[i - 1].x, p.scarfPoints[i - 1].y);
        ctx.lineTo(p.scarfPoints[i].x, p.scarfPoints[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Floating mini-instrument pips orbiting gently around the Bard
    const owned = engine.getOwnedInstrumentList();
    if (owned.length > 0) {
      const t = engine.stats.elapsedSec * 1.1;
      owned.forEach((inst, idx) => {
        const def = getThemedInstrument(theme.id, inst.id);
        const ang = t + (idx / owned.length) * Math.PI * 2;
        const dist = 36 + inst.eqLevel * 7;
        const ox = p.x + Math.cos(ang) * dist;
        const oy = p.y + Math.sin(ang) * dist;
        ctx.save();
        ctx.fillStyle = def.color;
        ctx.shadowColor = def.color;
        ctx.shadowBlur = 8 + inst.eqLevel * 10;
        ctx.beginPath();
        ctx.arc(ox, oy, 4 + inst.eqLevel * 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }

    // 5. Hero sprite (Kenney CC0 pixel sprite with bounce, facing flip, weapon aim indicator)
    const heroSprite = this.sprites.get(theme.sprites.hero);
    ctx.save();
    ctx.translate(p.x, p.y);

    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(0, p.radius * 0.85, p.radius * 0.95, p.radius * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();

    const bounce = 1 + pulse * 0.1;
    const faceLeft = Math.cos(p.aimAngle) < 0 ? -1 : 1;

    if (p.invulnTimer > 0 && Math.floor(p.invulnTimer * 18) % 2 === 0) {
      ctx.globalAlpha = 0.55;
    }

    // Hero glow pedestal
    ctx.strokeStyle = p.feverTimer > 0 ? gold : accent;
    ctx.lineWidth = 2.5;
    ctx.shadowColor = p.feverTimer > 0 ? gold : accent;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(0, 2, p.radius + 3, 0, Math.PI * 2);
    ctx.stroke();

    if (heroSprite) {
      ctx.save();
      ctx.scale(bounce * faceLeft, 2 - bounce);
      ctx.imageSmoothingEnabled = false;
      const size = 48;
      ctx.drawImage(heroSprite, -size * 0.5, -size * 0.58, size, size);
      ctx.restore();
    } else {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp directional aim / baton / keytar indicator
    const swingOffset =
      p.strikeSwingTimer > 0 ? Math.sin((p.strikeSwingTimer / 0.22) * Math.PI) * 1.25 : 0;
    ctx.rotate(p.aimAngle + swingOffset);
    ctx.strokeStyle = gold;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(28, 0);
    ctx.stroke();

    ctx.restore();
  }

  private drawFeedbackTexts(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    ctx.save();
    ctx.textAlign = 'center';
    for (const ft of engine.feedbackTexts) {
      const alpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
      ctx.globalAlpha = alpha;
      ctx.font = `900 ${Math.round(15 * ft.scale)}px "Inter", system-ui, sans-serif`;
      ctx.fillStyle = ft.color;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = 8;
      ctx.fillText(ft.text, ft.x, ft.y);
    }
    ctx.restore();
  }

  private drawAtmosphereLights(
    ctx: CanvasRenderingContext2D,
    theme: CharacterTheme,
    w: number,
    h: number,
    nowSec: number,
    pulse: number,
    fever: boolean,
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    if (theme.id === 'scottish_bard') {
      // Warm flickering castle corner braziers / torches
      const flicker = 0.09 + Math.sin(nowSec * 9.5) * 0.025 + pulse * 0.05;
      for (const [cx, cy] of [
        [0, 0],
        [w, 0],
        [0, h],
        [w, h],
      ]) {
        const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, Math.min(w, h) * 0.45);
        g.addColorStop(0, `rgba(245, 158, 11, ${flicker})`);
        g.addColorStop(0.5, `rgba(16, 185, 129, ${flicker * 0.35})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
    } else {
      // EDM Club lasers or Classical Concert Hall warm chandelier beams
      const beams = [
        { ox: 0, oy: 0, ang: 0.65 + Math.sin(nowSec * 0.7) * 0.35, color: theme.uiTheme.spotlightA },
        { ox: w, oy: 0, ang: Math.PI - 0.65 + Math.cos(nowSec * 0.62) * 0.35, color: theme.uiTheme.spotlightB },
      ];
      for (const b of beams) {
        const len = Math.max(w, h) * 0.85;
        const spread = theme.id === 'classical_maestro' ? 0.22 : 0.16;
        const grad = ctx.createLinearGradient(
          b.ox,
          b.oy,
          b.ox + Math.cos(b.ang) * len,
          b.oy + Math.sin(b.ang) * len,
        );
        grad.addColorStop(0, fever ? 'rgba(250, 204, 21, 0.16)' : 'rgba(255, 255, 255, 0.08)');
        grad.addColorStop(0.5, b.color + (fever ? '24' : '12'));
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(b.ox, b.oy);
        ctx.lineTo(b.ox + Math.cos(b.ang - spread) * len, b.oy + Math.sin(b.ang - spread) * len);
        ctx.lineTo(b.ox + Math.cos(b.ang + spread) * len, b.oy + Math.sin(b.ang + spread) * len);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawBeatBar(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    engine: GameEngine,
    theme: CharacterTheme,
    beatPhase: number,
    pulse: number,
  ): void {
    const cx = w * 0.5;
    const cy = h - 42;
    const halfWidth = Math.min(240, w * 0.27);
    const accent = theme.uiTheme.accent;
    const secondary = theme.uiTheme.secondary;
    const gold = theme.uiTheme.gold;

    ctx.save();
    ctx.fillStyle = 'rgba(10, 7, 20, 0.84)';
    ctx.strokeStyle = `${gold}44`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - halfWidth - 18, cy - 18, (halfWidth + 18) * 2, 36, 18);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - halfWidth, cy);
    ctx.lineTo(cx + halfWidth, cy);
    ctx.stroke();

    const sweetHalf = 22;
    ctx.fillStyle = `${gold}${Math.round((0.12 + pulse * 0.16) * 255).toString(16).padStart(2, '0')}`;
    ctx.fillRect(cx - sweetHalf, cy - 13, sweetHalf * 2, 26);

    const beatsVisible = 3;
    for (let k = 0; k <= beatsVisible; k += 1) {
      const distBeats = k + (1 - beatPhase);
      if (distBeats > beatsVisible) continue;
      const norm = distBeats / beatsVisible;
      const offsetX = norm * halfWidth;
      const alpha = Math.min(1, (1 - norm * 0.72) * 1.1);
      const tickHeight = 11 + (1 - norm) * 9;

      ctx.strokeStyle = k === 0 ? accent : secondary;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = k === 0 ? 4 : 3;
      ctx.lineCap = 'round';

      ctx.beginPath();
      ctx.moveTo(cx - offsetX, cy - tickHeight);
      ctx.lineTo(cx - offsetX, cy + tickHeight);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx + offsetX, cy - tickHeight);
      ctx.lineTo(cx + offsetX, cy + tickHeight);
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
    const recentGrade =
      engine.lastBeatGrade && engine.stats.elapsedSec - engine.lastBeatGrade.at < 0.35
        ? engine.lastBeatGrade.grade
        : null;
    const diamondColor =
      recentGrade === 'PERFECT'
        ? gold
        : recentGrade === 'GOOD'
          ? secondary
          : recentGrade === 'MISS'
            ? '#64748b'
            : accent;
    const dSize = 11 + pulse * 4;

    ctx.translate(cx, cy);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = diamondColor;
    ctx.shadowColor = diamondColor;
    ctx.shadowBlur = 16;
    ctx.fillRect(-dSize, -dSize, dSize * 2, dSize * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(-dSize, -dSize, dSize * 2, dSize * 2);

    ctx.restore();
  }
}
