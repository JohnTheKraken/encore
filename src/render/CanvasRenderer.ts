import { TRACK_PRESETS } from '../audio/harmony';
import { computeRhythmSnapshot } from '../audio/rhythmClock';
import { INSTRUMENTS } from '../data/instruments';
import type { GameEngine } from '../game/GameEngine';
import type { Enemy } from '../game/types';

export class CanvasRenderer {
  private ctx: CanvasRenderingContext2D;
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
    const preset = TRACK_PRESETS[engine.presetId];
    const snap = engine.music.isRunning()
      ? engine.music.getRhythmSnapshot()
      : computeRhythmSnapshot(nowSec, preset.bpm);

    const pulse = engine.settings.reducedFlash ? snap.pulse * 0.35 : snap.pulse;
    const fever = engine.player.feverTimer > 0;

    // Clear deep club backdrop
    ctx.fillStyle = '#070512';
    ctx.fillRect(0, 0, w, h);

    // Camera transform with subtle screen shake
    const shakeX = engine.screenShake > 0.2 ? (Math.random() - 0.5) * engine.screenShake : 0;
    const shakeY = engine.screenShake > 0.2 ? (Math.random() - 0.5) * engine.screenShake : 0;
    const camX = engine.screen === 'title' ? Math.cos(nowSec * 0.22) * 140 : engine.cameraX;
    const camY = engine.screen === 'title' ? Math.sin(nowSec * 0.17) * 90 : engine.cameraY;

    ctx.save();
    ctx.translate(w * 0.5 - camX + shakeX, h * 0.5 - camY + shakeY);

    this.drawDiscoFloor(ctx, camX, camY, w, h, snap.beatIndex, snap.barIndex, pulse, preset.accentColor, preset.secondaryColor, fever);

    if (engine.screen !== 'title') {
      this.drawTurntables(ctx, engine);
      this.drawXpGems(ctx, engine, nowSec);
      this.drawEffects(ctx, engine);
      this.drawEnemies(ctx, engine, pulse, nowSec);
      this.drawProjectiles(ctx, engine);
      this.drawOrbitingStrings(ctx, engine);
      this.drawPlayer(ctx, engine, snap.beatPhase, pulse, preset.accentColor, preset.secondaryColor);
      this.drawFeedbackTexts(ctx, engine);
    }

    ctx.restore();

    // Sweeping club spotlights
    this.drawSpotlights(ctx, w, h, nowSec, pulse, preset.accentColor, preset.secondaryColor, fever);

    // Fever vignette
    if (fever && engine.screen === 'playing') {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.28, w * 0.5, h * 0.5, Math.max(w, h) * 0.68);
      grad.addColorStop(0, 'rgba(250, 204, 21, 0)');
      grad.addColorStop(1, `rgba(255, 61, 129, ${0.18 + pulse * 0.12})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // Bottom-center zero-latency Beat Bar during gameplay
    if (engine.screen === 'playing') {
      this.drawBeatBar(ctx, w, h, engine, snap.beatPhase, pulse, preset.accentColor, preset.secondaryColor);
    }

    // Encore Drop Banner
    if (engine.dropBannerTimer > 0 && engine.screen === 'playing') {
      const alpha = Math.min(1, engine.dropBannerTimer);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '900 44px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#facc15';
      ctx.shadowColor = '#ff3d81';
      ctx.shadowBlur = 24;
      ctx.fillText('★ FEVER OVERDRIVE ★', w * 0.5, h * 0.22);
      ctx.restore();
    }
  }

  private drawDiscoFloor(
    ctx: CanvasRenderingContext2D,
    camX: number,
    camY: number,
    w: number,
    h: number,
    beatIndex: number,
    barIndex: number,
    pulse: number,
    accent: string,
    secondary: string,
    fever: boolean,
  ): void {
    const tile = 92;
    const startX = Math.floor((camX - w * 0.55) / tile) * tile;
    const endX = camX + w * 0.55 + tile;
    const startY = Math.floor((camY - h * 0.55) / tile) * tile;
    const endY = camY + h * 0.55 + tile;

    for (let x = startX; x <= endX; x += tile) {
      const gx = Math.round(x / tile);
      for (let y = startY; y <= endY; y += tile) {
        const gy = Math.round(y / tile);
        const checker = (Math.abs(gx + gy) + beatIndex) % 2 === 0;
        const ringWave = Math.abs((gx * gx + gy * gy) % 9 - (beatIndex % 9)) === 0;

        let fill = checker ? '#0d0920' : '#0a0719';
        if (ringWave) {
          fill = fever
            ? `rgba(250, 204, 21, ${0.09 + pulse * 0.14})`
            : barIndex % 2 === 0
              ? `rgba(255, 61, 129, ${0.05 + pulse * 0.11})`
              : `rgba(34, 211, 238, ${0.05 + pulse * 0.1})`;
        } else if (checker && pulse > 0.2) {
          fill = `rgba(124, 58, 237, ${0.03 + pulse * 0.05})`;
        }

        ctx.fillStyle = fill;
        ctx.fillRect(x + 2, y + 2, tile - 4, tile - 4);
      }
    }

    // Crisp neon floor grid lines
    ctx.strokeStyle = fever
      ? `rgba(250, 204, 21, ${0.14 + pulse * 0.14})`
      : `rgba(139, 92, 246, ${0.09 + pulse * 0.09})`;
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

    // Subtle origin stage emblem (0,0 dancefloor centerpiece)
    if (Math.hypot(camX, camY) < Math.max(w, h) * 0.9) {
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.22 + pulse * 0.18;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 140 + pulse * 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = secondary;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, 210, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawTurntables(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    for (const z of engine.turntables) {
      ctx.save();
      ctx.translate(z.x, z.y);

      const alpha = Math.min(1, z.life);
      ctx.globalAlpha = alpha * 0.85;

      // Outer green bass aura
      const grad = ctx.createRadialGradient(0, 0, 8, 0, 0, z.radius);
      grad.addColorStop(0, 'rgba(52, 211, 153, 0.28)');
      grad.addColorStop(0.75, 'rgba(16, 185, 129, 0.12)');
      grad.addColorStop(1, 'rgba(52, 211, 153, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, z.radius * (1 + z.pulse * 0.1), 0, Math.PI * 2);
      ctx.fill();

      // Spinning vinyl grooves
      ctx.rotate(z.spinAngle);
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, z.radius * 0.88, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
      ctx.lineWidth = 1.2;
      for (const frac of [0.68, 0.5, 0.34]) {
        ctx.beginPath();
        ctx.arc(0, 0, z.radius * frac, 0.3, Math.PI * 1.7);
        ctx.stroke();
      }

      // Center label
      ctx.fillStyle = '#059669';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ecfdf5';
      ctx.beginPath();
      ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  private drawXpGems(ctx: CanvasRenderingContext2D, engine: GameEngine, nowSec: number): void {
    for (const gem of engine.xpGems) {
      const bob = Math.sin(nowSec * 6 + gem.id) * 2.5;
      ctx.save();
      ctx.translate(gem.x, gem.y + bob);
      ctx.fillStyle = gem.color;
      ctx.shadowColor = gem.color;
      ctx.shadowBlur = 10;

      if (gem.heal) {
        // Healing heart / cross vinyl
        ctx.beginPath();
        ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#052e16';
        ctx.fillRect(-4, -1.5, 8, 3);
        ctx.fillRect(-1.5, -4, 3, 8);
      } else {
        // Crisp glowing musical diamond shard
        ctx.rotate(Math.PI / 4);
        const s = gem.value >= 22 ? 6.5 : 5;
        ctx.fillRect(-s, -s, s * 2, s * 2);
      }
      ctx.restore();
    }
  }

  private drawEffects(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    ctx.save();
    for (const ef of engine.effects) {
      const t = Math.max(0, ef.life / ef.maxLife);
      ctx.globalAlpha = Math.pow(t, 0.7);
      ctx.strokeStyle = ef.color;
      ctx.shadowColor = ef.color;
      ctx.shadowBlur = ef.kind === 'drop_nova' ? 28 : 14;

      if (ef.kind === 'ring' || ef.kind === 'drop_nova') {
        ctx.lineWidth = (ef.lineWidth ?? 4) * t;
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, ef.radius, 0, Math.PI * 2);
        ctx.stroke();

        if (ef.kind === 'drop_nova') {
          ctx.strokeStyle = '#ff3d81';
          ctx.lineWidth = 6 * t;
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

        // Inner crescent highlight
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

  private drawEnemies(ctx: CanvasRenderingContext2D, engine: GameEngine, pulse: number, nowSec: number): void {
    for (const e of engine.enemies) {
      // Dasher beat telegraph laser lane
      if (e.kind === 'dasher' && e.telegraphTimer > 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.72)';
        ctx.lineWidth = 3;
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.x + e.telegraphDirX * 155, e.y + e.telegraphDirY * 155);
        ctx.stroke();
        ctx.restore();
      }

      this.drawSingleEnemy(ctx, e, pulse, nowSec);
    }
  }

  private drawSingleEnemy(ctx: CanvasRenderingContext2D, e: Enemy, pulse: number, nowSec: number): void {
    ctx.save();
    const hopScale = 1 + pulse * (e.kind === 'boss' ? 0.1 : 0.14);
    ctx.translate(e.x, e.y);
    ctx.scale(hopScale, 2 - hopScale);

    const fill = e.hitFlash > 0.25 ? '#ffffff' : e.color;
    ctx.fillStyle = fill;
    ctx.strokeStyle = e.stunTimer > 0 ? '#facc15' : '#0f0a1e';
    ctx.lineWidth = e.stunTimer > 0 ? 3 : 2;
    ctx.shadowColor = e.color;
    ctx.shadowBlur = e.kind === 'boss' ? 24 : 10;

    if (e.kind === 'static') {
      // Glitchy neon diamond
      ctx.rotate(Math.PI / 4 + Math.sin(nowSec * 4 + e.beatPhaseOffset) * 0.12);
      const r = e.radius;
      ctx.fillRect(-r * 0.82, -r * 0.82, r * 1.64, r * 1.64);
      ctx.strokeRect(-r * 0.82, -r * 0.82, r * 1.64, r * 1.64);
      ctx.fillStyle = '#090612';
      ctx.fillRect(-4, -3, 3, 3);
      ctx.fillRect(2, -3, 3, 3);
    } else if (e.kind === 'brute') {
      // Heavy hexagonal subwoofer golem
      this.tracePolygon(ctx, 6, e.radius);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * (0.45 + pulse * 0.12), 0, Math.PI * 2);
      ctx.stroke();
    } else if (e.kind === 'dasher') {
      // Sleek cyan blade triangle
      const ang = e.telegraphTimer > 0 || e.dashTimer > 0
        ? Math.atan2(e.telegraphDirY, e.telegraphDirX)
        : Math.atan2(e.vy, e.vx);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(e.radius * 1.35, 0);
      ctx.lineTo(-e.radius, -e.radius * 0.85);
      ctx.lineTo(-e.radius * 0.55, 0);
      ctx.lineTo(-e.radius, e.radius * 0.85);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (e.kind === 'caster') {
      // Floating speaker core with orbiting ring
      ctx.beginPath();
      ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius + 5 + pulse * 3, nowSec * 2, nowSec * 2 + Math.PI * 1.2);
      ctx.stroke();
    } else {
      // BOSS: DJ Null / Sub-Wraith spinning neon vinyl crown
      ctx.rotate(nowSec * 1.3);
      this.tracePolygon(ctx, 8, e.radius);
      ctx.fill();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 3.5;
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * 0.55, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#090612';
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * 0.28, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Small HP bar for damaged Brutes/Casters (Boss has top HUD bar)
    if (e.kind !== 'boss' && e.hp < e.maxHp) {
      const bw = e.radius * 2;
      const ratio = Math.max(0, e.hp / e.maxHp);
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 10, bw, 4);
      ctx.fillStyle = e.color;
      ctx.fillRect(e.x - bw * 0.5, e.y - e.radius - 10, bw * ratio, 4);
    }
  }

  private drawProjectiles(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    for (const p of engine.projectiles) {
      ctx.save();
      // Motion trail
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
        // Enemy plasma orb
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

  private drawOrbitingStrings(ctx: CanvasRenderingContext2D, engine: GameEngine): void {
    const strings = engine.instruments.get('strings');
    if (!strings) return;
    const level = engine.player.feverTimer > 0 ? 5 : strings.level;
    const count = 1 + level;
    const orbitRadius = (82 + level * 11 + engine.beatFlash * 10) * engine.getAreaMultiplier();

    ctx.save();
    for (let i = 0; i < count; i += 1) {
      const a = engine.stringOrbitAngle + (i / count) * Math.PI * 2;
      const bx = engine.player.x + Math.cos(a) * orbitRadius;
      const by = engine.player.y + Math.sin(a) * orbitRadius;

      // Ribbon arc trail
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.45)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(engine.player.x, engine.player.y, orbitRadius, a - 0.45, a);
      ctx.stroke();

      // Blade tip
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(a + Math.PI * 0.5);
      ctx.fillStyle = '#fdf2f8';
      ctx.shadowColor = '#f472b6';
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
    beatPhase: number,
    pulse: number,
    accent: string,
    secondary: string,
  ): void {
    const p = engine.player;

    // 1. Diegetic pulsing Beat Ring right around the Bard!
    if (engine.settings.showBeatRing) {
      const closingRadius = p.radius + 12 + (1 - beatPhase) * 46;
      ctx.save();
      ctx.strokeStyle = p.feverTimer > 0 ? '#facc15' : secondary;
      ctx.globalAlpha = 0.14 + (1 - Math.abs(beatPhase - 0.5) * 2) * 0.25;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, closingRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Target sweet-spot ring
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.22 + pulse * 0.35;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius + 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Dash afterimages
    for (const ghost of p.afterimages) {
      ctx.save();
      ctx.globalAlpha = ghost.alpha * 0.55;
      ctx.fillStyle = ghost.color;
      ctx.beginPath();
      ctx.arc(ghost.x, ghost.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. Flowing neon disco scarf trail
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
        const def = INSTRUMENTS[inst.id];
        const ang = t + (idx / owned.length) * Math.PI * 2;
        const dist = 34 + inst.eqLevel * 7;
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

    // 5. Bard character body ("Vesper")
    ctx.save();
    ctx.translate(p.x, p.y);
    const bounce = 1 + pulse * 0.1;
    ctx.scale(bounce, 2 - bounce);

    if (p.invulnTimer > 0 && Math.floor(p.invulnTimer * 18) % 2 === 0) {
      ctx.globalAlpha = 0.55;
    }

    // Disco jacket silhouette
    ctx.fillStyle = p.feverTimer > 0 ? '#facc15' : '#181030';
    ctx.strokeStyle = p.feverTimer > 0 ? '#ffffff' : accent;
    ctx.lineWidth = 3.5;
    ctx.shadowColor = p.feverTimer > 0 ? '#facc15' : accent;
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Glowing Visor & Keytar-Staff facing aim angle
    ctx.rotate(p.aimAngle);
    ctx.fillStyle = secondary;
    ctx.beginPath();
    ctx.roundRect(4, -7, 10, 14, 4);
    ctx.fill();

    // Keytar / Mic-Staff flourish
    const swingOffset = p.strikeSwingTimer > 0 ? Math.sin((p.strikeSwingTimer / 0.22) * Math.PI) * 1.3 : 0;
    ctx.rotate(swingOffset);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(8, 10);
    ctx.lineTo(26, 14);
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

  private drawSpotlights(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    nowSec: number,
    pulse: number,
    accent: string,
    secondary: string,
    fever: boolean,
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const beams = [
      { ox: 0, oy: 0, ang: 0.65 + Math.sin(nowSec * 0.7) * 0.35, color: accent },
      { ox: w, oy: 0, ang: Math.PI - 0.65 + Math.cos(nowSec * 0.62) * 0.35, color: secondary },
    ];
    for (const b of beams) {
      const len = Math.max(w, h) * 0.85;
      const spread = 0.16;
      const grad = ctx.createLinearGradient(b.ox, b.oy, b.ox + Math.cos(b.ang) * len, b.oy + Math.sin(b.ang) * len);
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
    if (pulse > 0.1) {
      ctx.globalAlpha = pulse * 0.05;
      ctx.fillStyle = fever ? '#facc15' : accent;
      ctx.fillRect(0, 0, w, 4);
    }
    ctx.restore();
  }

  private drawBeatBar(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    engine: GameEngine,
    beatPhase: number,
    pulse: number,
    accent: string,
    secondary: string,
  ): void {
    const cx = w * 0.5;
    const cy = h - 42;
    const halfWidth = Math.min(240, w * 0.27);

    ctx.save();

    // Sleek dark track pill
    ctx.fillStyle = 'rgba(10, 7, 24, 0.82)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - halfWidth - 18, cy - 18, (halfWidth + 18) * 2, 36, 18);
    ctx.fill();
    ctx.stroke();

    // Horizontal guide line
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - halfWidth, cy);
    ctx.lineTo(cx + halfWidth, cy);
    ctx.stroke();

    // Sweet-spot bracket
    const sweetHalf = 22;
    ctx.fillStyle = `rgba(250, 204, 21, ${0.12 + pulse * 0.16})`;
    ctx.fillRect(cx - sweetHalf, cy - 13, sweetHalf * 2, 26);

    // Symmetrical beat ticks gliding inward from left & right (3 beats ahead)
    const beatsVisible = 3;
    for (let k = 0; k <= beatsVisible; k += 1) {
      const distBeats = k + (1 - beatPhase);
      if (distBeats > beatsVisible) continue;
      const norm = distBeats / beatsVisible; // 0 = center, 1 = outer edge
      const offsetX = norm * halfWidth;
      const alpha = Math.min(1, (1 - norm * 0.72) * 1.1);
      const tickHeight = 11 + (1 - norm) * 9;

      ctx.strokeStyle = k === 0 ? accent : secondary;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = k === 0 ? 4 : 3;
      ctx.lineCap = 'round';

      // Left gliding bar
      ctx.beginPath();
      ctx.moveTo(cx - offsetX, cy - tickHeight);
      ctx.lineTo(cx - offsetX, cy + tickHeight);
      ctx.stroke();

      // Right gliding bar
      ctx.beginPath();
      ctx.moveTo(cx + offsetX, cy - tickHeight);
      ctx.lineTo(cx + offsetX, cy + tickHeight);
      ctx.stroke();
    }

    // Center glowing diamond Beat Receptor
    ctx.globalAlpha = 1;
    const recentGrade =
      engine.lastBeatGrade && engine.stats.elapsedSec - engine.lastBeatGrade.at < 0.35
        ? engine.lastBeatGrade.grade
        : null;
    const diamondColor =
      recentGrade === 'PERFECT'
        ? '#facc15'
        : recentGrade === 'GOOD'
          ? '#22d3ee'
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

  private tracePolygon(ctx: CanvasRenderingContext2D, sides: number, radius: number): void {
    ctx.beginPath();
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2 - Math.PI * 0.5;
      const x = Math.cos(a) * radius;
      const y = Math.sin(a) * radius;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}
