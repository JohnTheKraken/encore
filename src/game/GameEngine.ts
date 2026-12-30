import { generateTrackTitle } from '../audio/harmony';
import { MusicEngine } from '../audio/MusicEngine';
import { computeGrooveMultiplier, evaluateBeatTiming } from '../audio/rhythmClock';
import { CHARACTERS, getThemedInstrument } from '../data/characters';
import { generateDraftOptions } from './draft';
import { loadSettings, saveSettings, updateBestRun } from './settingsStore';
import type {
  ActiveFeedbackText,
  AmpId,
  BeatGrade,
  CharacterId,
  DraftOption,
  Enemy,
  EnemyKind,
  GameScreen,
  GameSettings,
  InstrumentId,
  InstrumentRuntimeState,
  MusicTriggerEvent,
  PlayerState,
  Projectile,
  RunStats,
  TurntableZone,
  VisualEffect,
  XpGem,
} from './types';

export interface InputState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  mouseScreenX: number;
  mouseScreenY: number;
  mouseWorldX?: number;
  mouseWorldY?: number;
  mouseActive: boolean;
}

export class GameEngine {
  public readonly music: MusicEngine;
  public screen: GameScreen = 'title';
  public settings: GameSettings;
  public characterId: CharacterId = 'edm_club';
  public starterInstrument: InstrumentId = 'drums';

  public player: PlayerState;
  public instruments = new Map<InstrumentId, InstrumentRuntimeState>();
  public amps = new Map<AmpId, number>();
  public enemies: Enemy[] = [];
  public projectiles: Projectile[] = [];
  public turntables: TurntableZone[] = [];
  public effects: VisualEffect[] = [];
  public xpGems: XpGem[] = [];
  public feedbackTexts: ActiveFeedbackText[] = [];
  public draftOptions: DraftOption[] = [];
  public stats: RunStats;

  // Camera & juice state
  public cameraX = 0;
  public cameraY = 0;
  public screenShake = 0;
  public beatFlash = 0;
  public dropBannerTimer = 0;
  public lastBeatGrade: { grade: BeatGrade; deltaMs: number; at: number } | null = null;
  public finalTrackTitle = '';
  public activeBoss: Enemy | null = null;

  // Orbiting string blades state
  public stringOrbitAngle = 0;
  public stringSwellBoost = 0;

  private nextEntityId = 1;
  private spawnAccumulator = 0;
  private miniBossSpawned = false;
  private finalBossSpawned = false;
  private keytarSwingFlip = 1;
  private beatCounter = 0;
  private stringHitCooldowns = new Map<number, number>();
  private onStateChange?: () => void;

  constructor(music = new MusicEngine(), onStateChange?: () => void) {
    this.music = music;
    this.onStateChange = onStateChange;
    this.settings = loadSettings();
    this.music.setVolumes(this.settings.masterVolume, this.settings.sfxVolume);

    this.player = this.createInitialPlayer();
    this.stats = this.createInitialStats();

    this.music.onTrigger((ev) => this.handleMusicTrigger(ev));
    this.music.onBeat((beatIndex, barIndex) => this.handleBeatTick(beatIndex, barIndex));
  }

  public setOnStateChange(cb: () => void): void {
    this.onStateChange = cb;
  }

  public selectCharacter(characterId: CharacterId): void {
    this.characterId = characterId;
    this.starterInstrument = CHARACTERS[characterId].defaultStarter;
    this.music.setCharacter(characterId);
    this.notifyUI();
  }

  public updateSettings(patch: Partial<GameSettings>, notify = true): void {
    this.settings = { ...this.settings, ...patch };
    saveSettings(this.settings);
    this.music.setVolumes(this.settings.masterVolume, this.settings.sfxVolume);
    if (notify) this.notifyUI();
  }

  public startNewRun(characterId = this.characterId, starter = this.starterInstrument): void {
    this.characterId = characterId;
    this.starterInstrument = starter;
    this.music.setCharacter(characterId);

    this.player = this.createInitialPlayer();
    this.stats = this.createInitialStats();
    this.instruments.clear();
    this.amps.clear();
    this.enemies = [];
    this.projectiles = [];
    this.turntables = [];
    this.effects = [];
    this.xpGems = [];
    this.feedbackTexts = [];
    this.draftOptions = [];
    this.stringHitCooldowns.clear();

    this.cameraX = 0;
    this.cameraY = 0;
    this.screenShake = 0;
    this.beatFlash = 0;
    this.dropBannerTimer = 0;
    this.lastBeatGrade = null;
    this.finalTrackTitle = '';
    this.activeBoss = null;
    this.spawnAccumulator = 0;
    this.miniBossSpawned = false;
    this.finalBossSpawned = false;
    this.beatCounter = 0;

    // Grant starter instrument
    this.addOrUpgradeInstrument(starter);

    // Seed an opening circle of enemies so action starts right on Beat 1
    for (let i = 0; i < 8; i += 1) {
      const angle = (i / 8) * Math.PI * 2;
      this.spawnEnemyAt('static', Math.cos(angle) * 340, Math.sin(angle) * 340);
    }

    this.screen = 'playing';
    this.music.setMenuMuffle(false);
    this.syncMusicBuild();
    this.music.start();
    this.notifyUI();
  }

  public togglePause(): void {
    if (this.screen === 'playing') {
      this.screen = 'paused';
      this.music.setMenuMuffle(true);
      this.notifyUI();
    } else if (this.screen === 'paused') {
      this.screen = 'playing';
      this.music.setMenuMuffle(false);
      this.notifyUI();
    }
  }

  public returnToTitle(): void {
    this.music.stop();
    this.screen = 'title';
    this.notifyUI();
  }

  public toggleStemMute(id: InstrumentId): void {
    const inst = this.instruments.get(id);
    if (!inst) return;
    inst.muted = !inst.muted;
    if (inst.muted) inst.solo = false;
    this.syncMusicBuild();
    this.notifyUI();
  }

  public toggleStemSolo(id: InstrumentId): void {
    const inst = this.instruments.get(id);
    if (!inst) return;
    inst.solo = !inst.solo;
    if (inst.solo) inst.muted = false;
    this.syncMusicBuild();
    this.notifyUI();
  }

  public setStemVolume(id: InstrumentId, volume: number, notify = false): void {
    const inst = this.instruments.get(id);
    if (!inst) return;
    inst.volume = Math.max(0, Math.min(1, volume));
    if (inst.volume > 0 && inst.muted) {
      inst.muted = false;
    }
    this.syncMusicBuild();
    if (notify) this.notifyUI();
  }

  public selectDraftOption(index: number): void {
    if (this.screen !== 'draft') return;
    const option = this.draftOptions[index];
    if (!option) return;

    if (option.kind === 'instrument') {
      this.addOrUpgradeInstrument(option.id as InstrumentId);
    } else {
      const ampId = option.id as AmpId;
      const prev = this.amps.get(ampId) ?? 0;
      this.amps.set(ampId, prev + 1);
      if (ampId === 'metronome_heart') {
        this.player.maxHp += 25;
        this.player.hp = Math.min(this.player.maxHp, this.player.hp + 25);
      }
    }

    this.draftOptions = [];
    this.screen = 'playing';
    this.music.setMenuMuffle(false);
    this.syncMusicBuild();
    this.spawnFeedbackText(this.player.x, this.player.y - 46, 'MIX UPDATED!', '#facc15', 1.25);
    this.notifyUI();
  }

  public addOrUpgradeInstrument(id: InstrumentId): void {
    const existing = this.instruments.get(id);
    if (existing) {
      existing.level = Math.min(5, existing.level + 1);
    } else {
      this.instruments.set(id, {
        id,
        level: 1,
        volume: 1,
        muted: false,
        solo: false,
        eqLevel: 0.9,
        lastTriggeredAt: this.music.getSongTimeSec(),
      });
    }
    this.syncMusicBuild();
  }

  // ==================== ACTIVE RHYTHM INPUTS (DEAD AS DISCO STYLE) ====================

  public triggerBeatStrike(): void {
    if (this.screen !== 'playing' || this.player.strikeCooldown > 0) return;

    const judgement = evaluateBeatTiming(
      this.music.getSongTimeSec(),
      this.music.getCharacter().bpm,
      this.settings.audioOffsetMs,
      this.settings.lenientTiming,
    );
    this.applyBeatJudgement(judgement, 'strike');

    const aim = this.player.aimAngle;
    this.player.strikeSwingAngle = aim;
    this.player.strikeSwingTimer = 0.22;
    this.player.strikeCooldown = judgement.grade === 'MISS' ? 0.34 : 0.2;

    const range = (judgement.grade === 'PERFECT' ? 148 : judgement.grade === 'GOOD' ? 124 : 90) * this.getAreaMultiplier();
    const arc = judgement.grade === 'PERFECT' ? Math.PI * 0.85 : Math.PI * 0.62;
    const baseDmg = 30 * judgement.powerMultiplier * this.getDamageMultiplier() * this.getBeatBonusMultiplier();

    const color =
      judgement.grade === 'PERFECT' ? '#facc15' : judgement.grade === 'GOOD' ? '#22d3ee' : '#94a3b8';

    this.effects.push({
      kind: 'slash',
      x: this.player.x,
      y: this.player.y,
      radius: range,
      maxRadius: range,
      angle: aim,
      arc,
      color,
      life: 0.24,
      maxLife: 0.24,
      lineWidth: judgement.grade === 'PERFECT' ? 12 : 7,
    });

    let hits = 0;
    for (const enemy of this.enemies) {
      const dx = enemy.x - this.player.x;
      const dy = enemy.y - this.player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > range + enemy.radius) continue;
      const angleToEnemy = Math.atan2(dy, dx);
      if (Math.abs(normalizeAngle(angleToEnemy - aim)) <= arc * 0.5) {
        this.damageEnemy(enemy, baseDmg, 'strike', judgement.grade === 'PERFECT' ? 280 : 140, angleToEnemy);
        hits += 1;
      }
    }

    if (judgement.grade === 'PERFECT') {
      this.addScreenShake(6);
      this.addEncoreMeter(hits > 0 ? 9 : 4);
      // Perfect Beat Strike echoes a free bonus chord pulse from your highest-level instrument!
      this.triggerAccentEcho();
    } else if (judgement.grade === 'GOOD') {
      this.addEncoreMeter(hits > 0 ? 5 : 2);
    }
  }

  public triggerGrooveDash(input: InputState): void {
    if (this.screen !== 'playing' || this.player.dashCooldown > 0) return;

    const judgement = evaluateBeatTiming(
      this.music.getSongTimeSec(),
      this.music.getCharacter().bpm,
      this.settings.audioOffsetMs,
      this.settings.lenientTiming,
    );
    this.applyBeatJudgement(judgement, 'dash');

    let dx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let dy = (input.down ? 1 : 0) - (input.up ? 1 : 0);
    if (dx === 0 && dy === 0) {
      dx = Math.cos(this.player.aimAngle);
      dy = Math.sin(this.player.aimAngle);
    } else {
      const len = Math.hypot(dx, dy);
      dx /= len;
      dy /= len;
    }

    const perfect = judgement.grade === 'PERFECT';
    const good = judgement.grade === 'GOOD';

    this.player.dashDirX = dx;
    this.player.dashDirY = dy;
    this.player.dashTimer = perfect ? 0.22 : good ? 0.18 : 0.13;
    this.player.invulnTimer = Math.max(this.player.invulnTimer, perfect ? 0.42 : good ? 0.3 : 0.18);
    // On-beat Groove Dash refunds cooldown almost immediately!
    this.player.dashCooldown = perfect ? 0.44 : good ? 0.72 : 1.35;

    if (perfect || good) {
      const wakeRadius = (perfect ? 125 : 88) * this.getAreaMultiplier();
      const wakeDamage = (perfect ? 32 : 18) * this.getDamageMultiplier() * this.getBeatBonusMultiplier();
      this.effects.push({
        kind: 'ring',
        x: this.player.x,
        y: this.player.y,
        radius: 18,
        maxRadius: wakeRadius,
        color: perfect ? '#ff3d81' : '#22d3ee',
        life: 0.32,
        maxLife: 0.32,
        lineWidth: perfect ? 6 : 4,
      });

      for (const enemy of this.enemies) {
        const dist = Math.hypot(enemy.x - this.player.x, enemy.y - this.player.y);
        if (dist <= wakeRadius + enemy.radius) {
          const pushAngle = Math.atan2(enemy.y - this.player.y, enemy.x - this.player.x);
          this.damageEnemy(enemy, wakeDamage, 'dash', 260, pushAngle);
        }
      }
      this.addEncoreMeter(perfect ? 8 : 4);
      if (perfect) this.addScreenShake(5);
    }
  }

  public triggerEncoreDrop(): void {
    if (this.screen !== 'playing' || this.player.encoreMeter < 100) return;

    const judgement = evaluateBeatTiming(
      this.music.getSongTimeSec(),
      this.music.getCharacter().bpm,
      this.settings.audioOffsetMs,
      this.settings.lenientTiming,
    );

    this.player.encoreMeter = 0;
    this.player.feverTimer = judgement.grade === 'MISS' ? 7.0 : 9.0;
    this.player.invulnTimer = Math.max(this.player.invulnTimer, 1.4);
    this.stats.encoreDropsUsed += 1;
    this.dropBannerTimer = 2.0;

    this.music.playBeatActionSfx('PERFECT', 'drop');
    this.addScreenShake(16);

    const novaRadius = 460 * this.getAreaMultiplier();
    const novaDamage = (judgement.grade === 'PERFECT' ? 140 : 100) * this.getDamageMultiplier();

    this.effects.push({
      kind: 'drop_nova',
      x: this.player.x,
      y: this.player.y,
      radius: 24,
      maxRadius: novaRadius,
      color: '#facc15',
      life: 0.65,
      maxLife: 0.65,
      lineWidth: 14,
    });

    for (const enemy of this.enemies) {
      const dx = enemy.x - this.player.x;
      const dy = enemy.y - this.player.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= novaRadius + enemy.radius) {
        const angle = Math.atan2(dy, dx);
        this.damageEnemy(enemy, novaDamage, 'drop', 420, angle);
        enemy.stunTimer = Math.max(enemy.stunTimer, 0.9);
      }
    }

    // Clear hostile bullets on Drop!
    this.projectiles = this.projectiles.filter((p) => p.friendly);

    this.spawnFeedbackText(
      this.player.x,
      this.player.y - 54,
      judgement.grade === 'PERFECT' ? 'PERFECT ENCORE DROP!!' : 'ENCORE DROP!',
      '#facc15',
      1.55,
    );
    this.syncGrooveToMusic();
  }

  // ==================== MAIN SIMULATION TICK ====================

  public update(dt: number, input: InputState, canvasWidth: number, canvasHeight: number): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.music.flushFrameEvents(safeDt);

    if (this.screen !== 'playing') {
      return;
    }

    this.stats.elapsedSec += safeDt;
    this.beatFlash = Math.max(0, this.beatFlash - safeDt * 3.5);
    this.screenShake = Math.max(0, this.screenShake - safeDt * 28);
    this.dropBannerTimer = Math.max(0, this.dropBannerTimer - safeDt);

    this.updatePlayer(safeDt, input, canvasWidth, canvasHeight);
    this.updateWaveSpawner(safeDt);
    this.updateOrbitingStrings(safeDt);
    this.updateTurntables(safeDt);
    this.updateProjectiles(safeDt);
    this.updateEnemies(safeDt);
    this.updateXpGems(safeDt);
    this.updateEffectsAndTexts(safeDt);

    // Smooth camera tracking
    this.cameraX += (this.player.x - this.cameraX) * Math.min(1, safeDt * 9);
    this.cameraY += (this.player.y - this.cameraY) * Math.min(1, safeDt * 9);

    this.syncGrooveToMusic();
  }

  private updatePlayer(dt: number, input: InputState, canvasWidth: number, canvasHeight: number): void {
    const p = this.player;
    p.invulnTimer = Math.max(0, p.invulnTimer - dt);
    p.dashCooldown = Math.max(0, p.dashCooldown - dt);
    p.strikeCooldown = Math.max(0, p.strikeCooldown - dt);
    p.strikeSwingTimer = Math.max(0, p.strikeSwingTimer - dt);
    p.feverTimer = Math.max(0, p.feverTimer - dt);

    const speedAmp = 1 + (this.amps.get('strobe_rig') ?? 0) * 0.1;
    const feverSpeed = p.feverTimer > 0 ? 1.18 : 1;
    const baseSpeed = 235 * speedAmp * feverSpeed;

    if (p.dashTimer > 0) {
      p.dashTimer = Math.max(0, p.dashTimer - dt);
      const dashSpeed = 690 * speedAmp;
      p.vx = p.dashDirX * dashSpeed;
      p.vy = p.dashDirY * dashSpeed;
      p.afterimages.push({
        x: p.x,
        y: p.y,
        alpha: 0.72,
        color: p.feverTimer > 0 ? '#facc15' : '#ff3d81',
      });
    } else {
      let mx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      let my = (input.down ? 1 : 0) - (input.up ? 1 : 0);
      const len = Math.hypot(mx, my);
      if (len > 0) {
        mx /= len;
        my /= len;
        p.facingAngle = Math.atan2(my, mx);
      }
      p.vx = mx * baseSpeed;
      p.vy = my * baseSpeed;
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;

    // Aim toward raycasted 3D ground point (or 2D fallback) if mouse moved, else movement direction
    if (input.mouseActive) {
      const worldMouseX =
        input.mouseWorldX !== undefined
          ? input.mouseWorldX
          : this.cameraX + (input.mouseScreenX - canvasWidth * 0.5);
      const worldMouseY =
        input.mouseWorldY !== undefined
          ? input.mouseWorldY
          : this.cameraY + (input.mouseScreenY - canvasHeight * 0.5);
      p.aimAngle = Math.atan2(worldMouseY - p.y, worldMouseX - p.x);
    } else {
      p.aimAngle = p.facingAngle;
    }

    // Update flowing disco scarf physics trail
    if (p.scarfPoints.length === 0) {
      for (let i = 0; i < 7; i += 1) {
        p.scarfPoints.push({ x: p.x, y: p.y });
      }
    }
    p.scarfPoints[0].x = p.x;
    p.scarfPoints[0].y = p.y;
    for (let i = 1; i < p.scarfPoints.length; i += 1) {
      const prev = p.scarfPoints[i - 1];
      const cur = p.scarfPoints[i];
      const dx = prev.x - cur.x;
      const dy = prev.y - cur.y;
      const d = Math.hypot(dx, dy);
      const seg = 9;
      if (d > seg) {
        cur.x = prev.x - (dx / d) * seg;
        cur.y = prev.y - (dy / d) * seg;
      }
    }

    // Fade afterimages
    for (let i = p.afterimages.length - 1; i >= 0; i -= 1) {
      p.afterimages[i].alpha -= dt * 3.8;
      if (p.afterimages[i].alpha <= 0) {
        p.afterimages.splice(i, 1);
      }
    }
  }

  private updateWaveSpawner(dt: number): void {
    const elapsed = this.stats.elapsedSec;

    const charTheme = CHARACTERS[this.characterId];
    // Spawn Mini-Boss at 120s (2:00)
    if (!this.miniBossSpawned && elapsed >= 120) {
      this.miniBossSpawned = true;
      this.spawnBoss(charTheme.bossNames[0], 1400, 38, charTheme.uiTheme.secondary);
    }
    // Spawn Stage Boss at 240s (4:00)
    if (!this.finalBossSpawned && elapsed >= 240) {
      this.finalBossSpawned = true;
      this.spawnBoss(charTheme.bossNames[1], 3200, 48, charTheme.uiTheme.accent);
    }

    const maxEnemies = Math.min(180, 26 + Math.floor(elapsed * 0.7));
    if (this.enemies.length >= maxEnemies) return;

    const spawnsPerSec = 1.45 + Math.min(4.8, elapsed / 46);
    this.spawnAccumulator += dt * spawnsPerSec;

    while (this.spawnAccumulator >= 1) {
      this.spawnAccumulator -= 1;
      const angle = Math.random() * Math.PI * 2;
      const dist = 520 + Math.random() * 140;
      const kind = this.pickEnemyKind(elapsed);
      this.spawnEnemyAt(kind, this.player.x + Math.cos(angle) * dist, this.player.y + Math.sin(angle) * dist);
    }
  }

  private pickEnemyKind(elapsed: number): EnemyKind {
    const r = Math.random();
    if (elapsed > 90 && r < 0.14) return 'caster';
    if (elapsed > 55 && r < 0.34) return 'dasher';
    if (elapsed > 25 && r < 0.54) return 'brute';
    return 'static';
  }

  private spawnEnemyAt(kind: EnemyKind, x: number, y: number): Enemy {
    const scale = 1 + this.stats.elapsedSec / 145;
    const specs: Record<
      Exclude<EnemyKind, 'boss'>,
      { radius: number; hp: number; speed: number; damage: number; xp: number; color: string }
    > = {
      static: { radius: 14, hp: 28, speed: 94, damage: 9, xp: 10, color: '#9333ea' },
      brute: { radius: 22, hp: 92, speed: 62, damage: 16, xp: 24, color: '#ef4444' },
      dasher: { radius: 13, hp: 38, speed: 120, damage: 13, xp: 18, color: '#06b6d4' },
      caster: { radius: 17, hp: 56, speed: 74, damage: 12, xp: 22, color: '#f59e0b' },
    };

    const s = specs[kind === 'boss' ? 'brute' : kind];
    const enemy: Enemy = {
      id: this.nextEntityId++,
      kind,
      x,
      y,
      vx: 0,
      vy: 0,
      radius: s.radius,
      hp: Math.round(s.hp * scale),
      maxHp: Math.round(s.hp * scale),
      speed: s.speed,
      damage: s.damage,
      xpValue: s.xp,
      color: s.color,
      hitFlash: 0,
      stunTimer: 0,
      beatPhaseOffset: Math.random() * Math.PI * 2,
      telegraphTimer: 0,
      telegraphDirX: 0,
      telegraphDirY: 0,
      dashTimer: 0,
      shootCooldownBeats: 3 + Math.floor(Math.random() * 3),
    };
    this.enemies.push(enemy);
    return enemy;
  }

  private spawnBoss(name: string, maxHp: number, radius: number, color: string): void {
    const angle = Math.random() * Math.PI * 2;
    const boss: Enemy = {
      id: this.nextEntityId++,
      kind: 'boss',
      name,
      x: this.player.x + Math.cos(angle) * 440,
      y: this.player.y + Math.sin(angle) * 440,
      vx: 0,
      vy: 0,
      radius,
      hp: maxHp,
      maxHp,
      speed: 88,
      damage: 22,
      xpValue: 180,
      color,
      hitFlash: 0,
      stunTimer: 0,
      beatPhaseOffset: 0,
      telegraphTimer: 0,
      telegraphDirX: 0,
      telegraphDirY: 0,
      dashTimer: 0,
      shootCooldownBeats: 4,
    };
    this.enemies.push(boss);
    this.activeBoss = boss;
    this.spawnFeedbackText(this.player.x, this.player.y - 70, `HEADLINER: ${name}`, color, 1.45);
    this.addScreenShake(10);
  }

  // ==================== MUSICAL WEAPON TRIGGERS ====================

  private handleBeatTick(beatIndex: number, barIndex: number): void {
    if (this.screen !== 'playing') return;
    this.beatCounter = beatIndex;
    this.beatFlash = 1.0;

    // Metronome Heart passive regen every 2 bars (8 beats)
    const heartLvl = this.amps.get('metronome_heart') ?? 0;
    if (heartLvl > 0 && beatIndex % 8 === 0 && this.player.hp < this.player.maxHp) {
      this.player.hp = Math.min(this.player.maxHp, this.player.hp + heartLvl);
    }

    // Masterwork Vocoder heals 2 HP on bar 0 downbeat
    const vocoder = this.instruments.get('vocoder');
    if (vocoder && vocoder.level >= 5 && barIndex === 0 && beatIndex % 4 === 0) {
      this.player.hp = Math.min(this.player.maxHp, this.player.hp + 2);
    }

    // Beat-synced enemy telegraphs & shots!
    for (const enemy of this.enemies) {
      if (enemy.stunTimer > 0) continue;
      if (enemy.kind === 'dasher') {
        const dist = Math.hypot(this.player.x - enemy.x, this.player.y - enemy.y);
        if (dist < 320 && enemy.telegraphTimer <= 0 && enemy.dashTimer <= 0 && beatIndex % 4 === 1) {
          const ang = Math.atan2(this.player.y - enemy.y, this.player.x - enemy.x);
          enemy.telegraphDirX = Math.cos(ang);
          enemy.telegraphDirY = Math.sin(ang);
          enemy.telegraphTimer = this.music.getRhythmSnapshot().beatDurationSec * 0.92;
        }
      } else if (enemy.kind === 'caster') {
        enemy.shootCooldownBeats -= 1;
        if (enemy.shootCooldownBeats <= 0) {
          enemy.shootCooldownBeats = 4;
          const dist = Math.hypot(this.player.x - enemy.x, this.player.y - enemy.y);
          if (dist < 440) {
            const ang = Math.atan2(this.player.y - enemy.y, this.player.x - enemy.x);
            this.projectiles.push({
              id: this.nextEntityId++,
              source: 'enemy',
              friendly: false,
              x: enemy.x,
              y: enemy.y,
              vx: Math.cos(ang) * 205,
              vy: Math.sin(ang) * 205,
              radius: 8,
              damage: enemy.damage,
              color: '#fb923c',
              life: 2.6,
              maxLife: 2.6,
              pierce: 0,
              homing: 0,
              chainCount: 0,
              hitIds: new Set(),
              trail: [],
              kind: 'enemy_orb',
              angle: ang,
            });
          }
        }
      } else if (enemy.kind === 'boss') {
        enemy.shootCooldownBeats -= 1;
        if (enemy.shootCooldownBeats <= 0) {
          enemy.shootCooldownBeats = 4;
          const count = 10;
          const baseAng = (beatIndex * 0.35) % (Math.PI * 2);
          for (let i = 0; i < count; i += 1) {
            const ang = baseAng + (i / count) * Math.PI * 2;
            this.projectiles.push({
              id: this.nextEntityId++,
              source: 'enemy',
              friendly: false,
              x: enemy.x,
              y: enemy.y,
              vx: Math.cos(ang) * 195,
              vy: Math.sin(ang) * 195,
              radius: 9,
              damage: 15,
              color: '#ff3d81',
              life: 3.1,
              maxLife: 3.1,
              pierce: 0,
              homing: 0,
              chainCount: 0,
              hitIds: new Set(),
              trail: [],
              kind: 'enemy_orb',
              angle: ang,
            });
          }
        }
      }
    }

    // Turntable downbeat detonations!
    if (beatIndex % 4 === 0 && this.turntables.length > 0) {
      for (const zone of this.turntables) {
        zone.pulse = 1;
        this.effects.push({
          kind: 'ring',
          x: zone.x,
          y: zone.y,
          radius: 16,
          maxRadius: zone.radius * 1.12,
          color: '#34d399',
          life: 0.34,
          maxLife: 0.34,
          lineWidth: 5,
        });
        for (const enemy of this.enemies) {
          const dist = Math.hypot(enemy.x - zone.x, enemy.y - zone.y);
          if (dist <= zone.radius + enemy.radius) {
            this.damageEnemy(enemy, zone.damage, 'turntable', 90, Math.atan2(enemy.y - zone.y, enemy.x - zone.x));
          }
        }
      }
    }
  }

  private handleMusicTrigger(ev: MusicTriggerEvent): void {
    if (this.screen !== 'playing') return;
    const dmgMult = this.getDamageMultiplier();
    const areaMult = this.getAreaMultiplier();
    const extraPierce = this.amps.get('reverb_tank') ?? 0;

    switch (ev.instrumentId) {
      case 'drums': {
        const isAccent = ev.accent;
        const radius = (95 + ev.level * 20 + (isAccent ? 38 : 0)) * areaMult;
        const damage = (16 + ev.level * 6 + (isAccent ? 12 : 0)) * dmgMult;
        this.effects.push({
          kind: 'ring',
          x: this.player.x,
          y: this.player.y,
          radius: 18,
          maxRadius: radius,
          color: isAccent ? '#ff3d81' : '#fb7185',
          life: 0.3,
          maxLife: 0.3,
          lineWidth: isAccent ? 6 : 3.5,
        });
        for (const enemy of this.enemies) {
          const dist = Math.hypot(enemy.x - this.player.x, enemy.y - this.player.y);
          if (dist <= radius + enemy.radius) {
            const ang = Math.atan2(enemy.y - this.player.y, enemy.x - this.player.x);
            this.damageEnemy(enemy, damage, 'drums', isAccent ? 185 : 95, ang);
            if (ev.level >= 5 && isAccent) {
              enemy.stunTimer = Math.max(enemy.stunTimer, 0.25);
            }
          }
        }
        break;
      }

      case 'bass': {
        const target = this.findNearestEnemy(this.player.x, this.player.y, 520);
        const angle = target
          ? Math.atan2(target.y - this.player.y, target.x - this.player.x)
          : this.player.aimAngle;
        const count = ev.level >= 4 && ev.accent ? 2 : 1;
        for (let i = 0; i < count; i += 1) {
          const spread = count === 2 ? (i === 0 ? -0.14 : 0.14) : 0;
          const a = angle + spread;
          this.projectiles.push({
            id: this.nextEntityId++,
            source: 'bass',
            friendly: true,
            x: this.player.x + Math.cos(a) * 18,
            y: this.player.y + Math.sin(a) * 18,
            vx: Math.cos(a) * (540 + ev.level * 25),
            vy: Math.sin(a) * (540 + ev.level * 25),
            radius: (8 + ev.level * 1.5) * Math.sqrt(areaMult),
            damage: (22 + ev.level * 9) * dmgMult,
            color: '#a855f7',
            life: 0.95,
            maxLife: 0.95,
            pierce: 2 + ev.level + extraPierce,
            homing: 0,
            chainCount: 0,
            hitIds: new Set(),
            trail: [],
            kind: 'beam',
            angle: a,
          });
        }
        break;
      }

      case 'synth': {
        const target = this.findNearestEnemy(this.player.x, this.player.y, 560);
        const baseAng = target
          ? Math.atan2(target.y - this.player.y, target.x - this.player.x)
          : this.player.aimAngle + (ev.step % 8) * 0.25;
        const count = ev.level >= 5 && ev.accent ? 2 : 1;
        for (let i = 0; i < count; i += 1) {
          const ang = baseAng + (i === 0 ? 0 : 0.22);
          this.projectiles.push({
            id: this.nextEntityId++,
            source: 'synth',
            friendly: true,
            x: this.player.x,
            y: this.player.y,
            vx: Math.cos(ang) * 430,
            vy: Math.sin(ang) * 430,
            radius: 7,
            damage: (14 + ev.level * 5.5) * dmgMult,
            color: '#22d3ee',
            life: 1.35,
            maxLife: 1.35,
            pierce: 0 + extraPierce,
            homing: 5.2,
            chainCount: ev.level >= 3 ? (ev.level >= 5 ? 3 : 1) + extraPierce : 0,
            hitIds: new Set(),
            trail: [],
            kind: 'note',
            angle: ang,
          });
        }
        break;
      }

      case 'keytar': {
        this.keytarSwingFlip *= -1;
        const isHalo = ev.level >= 5 && ev.step % 16 === 0;
        const baseAngle = this.player.aimAngle + (ev.level >= 2 && this.keytarSwingFlip < 0 ? Math.PI : 0);
        const radius = (118 + ev.level * 18) * areaMult;
        const arc = isHalo ? Math.PI * 2 : (Math.PI * (0.58 + ev.level * 0.08));
        const damage = (20 + ev.level * 7.5) * dmgMult;

        this.effects.push({
          kind: 'slash',
          x: this.player.x,
          y: this.player.y,
          radius,
          maxRadius: radius,
          angle: baseAngle,
          arc,
          color: '#facc15',
          life: 0.26,
          maxLife: 0.26,
          lineWidth: isHalo ? 10 : 7,
        });

        for (const enemy of this.enemies) {
          const dx = enemy.x - this.player.x;
          const dy = enemy.y - this.player.y;
          const dist = Math.hypot(dx, dy);
          if (dist > radius + enemy.radius) continue;
          const ang = Math.atan2(dy, dx);
          if (isHalo || Math.abs(normalizeAngle(ang - baseAngle)) <= arc * 0.5) {
            this.damageEnemy(enemy, damage, 'keytar', 155, ang);
          }
        }
        break;
      }

      case 'brass': {
        const target = this.findNearestEnemy(this.player.x, this.player.y, 480);
        const dir = target
          ? Math.atan2(target.y - this.player.y, target.x - this.player.x)
          : this.player.aimAngle;
        const dirs = ev.level >= 4 ? [dir, dir + Math.PI] : [dir];
        const range = (175 + ev.level * 24) * areaMult;
        const coneArc = Math.PI * (0.36 + ev.level * 0.04);
        const damage = (30 + ev.level * 11) * dmgMult;

        for (const a of dirs) {
          this.effects.push({
            kind: 'slash',
            x: this.player.x,
            y: this.player.y,
            radius: range,
            maxRadius: range,
            angle: a,
            arc: coneArc,
            color: '#fb923c',
            life: 0.32,
            maxLife: 0.32,
            lineWidth: 11,
          });
          for (const enemy of this.enemies) {
            const dx = enemy.x - this.player.x;
            const dy = enemy.y - this.player.y;
            const dist = Math.hypot(dx, dy);
            if (dist > range + enemy.radius) continue;
            const ang = Math.atan2(dy, dx);
            if (Math.abs(normalizeAngle(ang - a)) <= coneArc * 0.5) {
              this.damageEnemy(enemy, damage, 'brass', 280, ang);
              if (ev.level >= 2) {
                enemy.stunTimer = Math.max(enemy.stunTimer, 0.35 + ev.level * 0.05);
              }
            }
          }
        }
        break;
      }

      case 'strings': {
        // String swell accelerates the orbiting blades & flashes a radiant pulse
        this.stringSwellBoost = 1.0;
        this.effects.push({
          kind: 'ring',
          x: this.player.x,
          y: this.player.y,
          radius: 40,
          maxRadius: (95 + ev.level * 12) * areaMult,
          color: '#f472b6',
          life: 0.25,
          maxLife: 0.25,
          lineWidth: 2.5,
        });
        break;
      }

      case 'turntable': {
        const maxZones = ev.level >= 5 ? 3 : ev.level >= 3 ? 2 : 1;
        const target = this.findNearestEnemy(this.player.x, this.player.y, 380);
        const zx = target ? target.x : this.player.x + Math.cos(this.player.aimAngle) * 140;
        const zy = target ? target.y : this.player.y + Math.sin(this.player.aimAngle) * 140;

        if (this.turntables.length >= maxZones) {
          this.turntables.shift();
        }
        this.turntables.push({
          id: this.nextEntityId++,
          x: zx,
          y: zy,
          radius: (88 + ev.level * 14) * areaMult,
          damage: (28 + ev.level * 11) * dmgMult,
          life: 8.5,
          maxLife: 8.5,
          spinAngle: 0,
          pulse: 1,
          level: ev.level,
        });
        break;
      }

      case 'vocoder': {
        const chains = (ev.level >= 5 ? 10 : 2 + ev.level * 1.5) + extraPierce;
        const chainCount = Math.floor(chains);
        const damage = (22 + ev.level * 8) * dmgMult;
        const hitSet = new Set<number>();
        const points: Array<{ x: number; y: number }> = [{ x: this.player.x, y: this.player.y }];

        let curX = this.player.x;
        let curY = this.player.y;

        for (let i = 0; i < chainCount; i += 1) {
          const next = this.findNearestEnemy(curX, curY, 310 * areaMult, hitSet);
          if (!next) break;
          hitSet.add(next.id);
          points.push({ x: next.x, y: next.y });
          this.damageEnemy(next, damage, 'vocoder', 45, Math.atan2(next.y - curY, next.x - curX));
          if (ev.level >= 4) {
            next.stunTimer = Math.max(next.stunTimer, 0.28);
          }
          curX = next.x;
          curY = next.y;
        }

        if (points.length > 1) {
          this.effects.push({
            kind: 'lightning',
            x: this.player.x,
            y: this.player.y,
            radius: 0,
            maxRadius: 0,
            color: '#60a5fa',
            life: 0.28,
            maxLife: 0.28,
            lineWidth: 3.5,
            points,
          });
          if (ev.level >= 2) {
            this.addEncoreMeter(3.5);
          }
        }
        break;
      }
    }
  }

  private triggerAccentEcho(): void {
    let best: InstrumentRuntimeState | null = null;
    for (const inst of this.instruments.values()) {
      if (!best || inst.level > best.level) {
        best = inst;
      }
    }
    if (!best) return;
    this.handleMusicTrigger({
      instrumentId: best.id,
      step: this.music.getRhythmSnapshot().stepInPhrase,
      beatIndex: this.beatCounter,
      barIndex: this.music.getRhythmSnapshot().barIndex,
      midiNote: 69,
      velocity: 1,
      accent: true,
      level: best.level,
    });
  }

  // ==================== ENTITY & COLLISION UPDATES ====================

  private updateOrbitingStrings(dt: number): void {
    const strings = this.instruments.get('strings');
    if (!strings) return;

    this.stringSwellBoost = Math.max(0, this.stringSwellBoost - dt * 1.8);
    const level = this.player.feverTimer > 0 ? 5 : strings.level;
    const count = 1 + level; // 2..6 blades
    const orbitRadius = (82 + level * 11 + this.beatFlash * 10) * this.getAreaMultiplier();
    const spinSpeed = 2.6 + level * 0.42 + this.stringSwellBoost * 2.8;
    this.stringOrbitAngle += spinSpeed * dt;

    // Tick per-enemy blade hit cooldown
    for (const [id, cd] of this.stringHitCooldowns.entries()) {
      if (cd - dt <= 0) this.stringHitCooldowns.delete(id);
      else this.stringHitCooldowns.set(id, cd - dt);
    }

    const damage = (16 + level * 6) * this.getDamageMultiplier();
    for (let i = 0; i < count; i += 1) {
      const a = this.stringOrbitAngle + (i / count) * Math.PI * 2;
      const bx = this.player.x + Math.cos(a) * orbitRadius;
      const by = this.player.y + Math.sin(a) * orbitRadius;

      for (const enemy of this.enemies) {
        if (this.stringHitCooldowns.has(enemy.id)) continue;
        const dist = Math.hypot(enemy.x - bx, enemy.y - by);
        if (dist <= enemy.radius + 16) {
          this.stringHitCooldowns.set(enemy.id, 0.24);
          this.damageEnemy(enemy, damage, 'strings', 110, a);
        }
      }
    }
  }

  private updateTurntables(dt: number): void {
    for (let i = this.turntables.length - 1; i >= 0; i -= 1) {
      const z = this.turntables[i];
      z.life -= dt;
      z.spinAngle += dt * (4.5 + z.level * 0.8);
      z.pulse = Math.max(0, z.pulse - dt * 3);

      // Pull enemies inward gently while spinning
      const pullStrength = 42 + z.level * 14;
      for (const enemy of this.enemies) {
        if (enemy.kind === 'boss') continue;
        const dx = z.x - enemy.x;
        const dy = z.y - enemy.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 10 && dist <= z.radius * 1.15) {
          enemy.x += (dx / dist) * pullStrength * dt;
          enemy.y += (dy / dist) * pullStrength * dt;
        }
      }

      if (z.life <= 0) {
        this.turntables.splice(i, 1);
      }
    }
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i -= 1) {
      const p = this.projectiles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.projectiles.splice(i, 1);
        continue;
      }

      // Homing steering for Synth Arpeggio notes
      if (p.friendly && p.homing > 0) {
        const target = this.findNearestEnemy(p.x, p.y, 340, p.hitIds);
        if (target) {
          const speed = Math.hypot(p.vx, p.vy);
          const desired = Math.atan2(target.y - p.y, target.x - p.x);
          const current = Math.atan2(p.vy, p.vx);
          const diff = normalizeAngle(desired - current);
          const nextAngle = current + clamp(diff, -p.homing * dt, p.homing * dt);
          p.vx = Math.cos(nextAngle) * speed;
          p.vy = Math.sin(nextAngle) * speed;
          p.angle = nextAngle;
        }
      }

      p.trail.push({ x: p.x, y: p.y });
      if (p.trail.length > 6) p.trail.shift();

      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (p.friendly) {
        let destroyed = false;
        for (const enemy of this.enemies) {
          if (p.hitIds.has(enemy.id)) continue;
          const dist = Math.hypot(enemy.x - p.x, enemy.y - p.y);
          if (dist <= enemy.radius + p.radius) {
            p.hitIds.add(enemy.id);
            this.damageEnemy(
              enemy,
              p.damage,
              p.source === 'enemy' ? 'synth' : p.source,
              75,
              Math.atan2(p.vy, p.vx),
            );

            if (p.chainCount > 0) {
              const nextTarget = this.findNearestEnemy(enemy.x, enemy.y, 260, p.hitIds);
              if (nextTarget) {
                p.chainCount -= 1;
                const speed = Math.hypot(p.vx, p.vy);
                const ang = Math.atan2(nextTarget.y - p.y, nextTarget.x - p.x);
                p.vx = Math.cos(ang) * speed;
                p.vy = Math.sin(ang) * speed;
                p.angle = ang;
                continue;
              }
            }

            if (p.pierce > 0) {
              p.pierce -= 1;
            } else {
              destroyed = true;
              break;
            }
          }
        }
        if (destroyed) {
          this.projectiles.splice(i, 1);
        }
      } else {
        // Enemy projectile vs Player
        const dist = Math.hypot(this.player.x - p.x, this.player.y - p.y);
        if (dist <= this.player.radius + p.radius) {
          this.damagePlayer(p.damage);
          this.projectiles.splice(i, 1);
        }
      }
    }
  }

  private updateEnemies(dt: number): void {
    const p = this.player;
    const snap = this.music.getRhythmSnapshot();
    const beatHop = 1 + snap.pulse * 0.28;

    for (let i = this.enemies.length - 1; i >= 0; i -= 1) {
      const e = this.enemies[i];
      e.hitFlash = Math.max(0, e.hitFlash - dt * 5);

      if (e.stunTimer > 0) {
        e.stunTimer = Math.max(0, e.stunTimer - dt);
        e.vx *= 0.86;
        e.vy *= 0.86;
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        continue;
      }

      const dx = p.x - e.x;
      const dy = p.y - e.y;
      const dist = Math.max(1, Math.hypot(dx, dy));

      if (e.kind === 'dasher' && e.telegraphTimer > 0) {
        e.telegraphTimer -= dt;
        if (e.telegraphTimer <= 0) {
          e.dashTimer = 0.28;
        }
        e.vx *= 0.82;
        e.vy *= 0.82;
      } else if (e.kind === 'dasher' && e.dashTimer > 0) {
        e.dashTimer -= dt;
        e.vx = e.telegraphDirX * 420;
        e.vy = e.telegraphDirY * 420;
      } else if (e.kind === 'caster' && dist < 240) {
        // Keep midrange distance
        e.vx = (-dx / dist) * e.speed * 0.6;
        e.vy = (-dy / dist) * e.speed * 0.6;
      } else {
        const targetVx = (dx / dist) * e.speed * beatHop;
        const targetVy = (dy / dist) * e.speed * beatHop;
        e.vx += (targetVx - e.vx) * Math.min(1, dt * 7);
        e.vy += (targetVy - e.vy) * Math.min(1, dt * 7);
      }

      e.x += e.vx * dt;
      e.y += e.vy * dt;

      // Soft separation between nearby enemies
      for (let j = i - 1; j >= Math.max(0, i - 14); j -= 1) {
        const other = this.enemies[j];
        const sdx = e.x - other.x;
        const sdy = e.y - other.y;
        const minDist = e.radius + other.radius;
        const d2 = sdx * sdx + sdy * sdy;
        if (d2 > 0.01 && d2 < minDist * minDist) {
          const d = Math.sqrt(d2);
          const push = (minDist - d) * 0.35;
          const nx = sdx / d;
          const ny = sdy / d;
          e.x += nx * push;
          e.y += ny * push;
          other.x -= nx * push;
          other.y -= ny * push;
        }
      }

      // Contact damage with player
      if (dist <= e.radius + p.radius) {
        this.damagePlayer(e.damage);
      }

      // Despawn far-away non-boss enemies and re-wrap closer
      if (e.kind !== 'boss' && dist > 1100) {
        const angle = Math.random() * Math.PI * 2;
        e.x = p.x + Math.cos(angle) * 560;
        e.y = p.y + Math.sin(angle) * 560;
      }
    }
  }

  private updateXpGems(dt: number): void {
    const magnetRange = 115 * (1 + (this.amps.get('gold_vinyl') ?? 0) * 0.35) * (this.player.feverTimer > 0 ? 1.8 : 1);
    const xpMult = 1 + (this.amps.get('gold_vinyl') ?? 0) * 0.12;

    for (let i = this.xpGems.length - 1; i >= 0; i -= 1) {
      const gem = this.xpGems[i];
      const dx = this.player.x - gem.x;
      const dy = this.player.y - gem.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= magnetRange) {
        gem.magnetized = true;
      }
      if (gem.magnetized && dist > 1) {
        const pullSpeed = 480;
        gem.x += (dx / dist) * pullSpeed * dt;
        gem.y += (dy / dist) * pullSpeed * dt;
      }

      if (dist <= this.player.radius + 14) {
        if (gem.heal) {
          this.player.hp = Math.min(this.player.maxHp, this.player.hp + gem.heal);
          this.spawnFeedbackText(this.player.x, this.player.y - 26, `+${gem.heal} HP`, '#4ade80', 1.0);
        } else {
          this.player.xp += gem.value * xpMult;
          this.stats.score += Math.round(gem.value * 5);
          this.music.playXpBlip(this.stats.combo);
        }
        this.xpGems.splice(i, 1);

        if (this.player.xp >= this.player.xpToNext) {
          this.triggerLevelUp();
          return;
        }
      }
    }
  }

  private updateEffectsAndTexts(dt: number): void {
    for (let i = this.effects.length - 1; i >= 0; i -= 1) {
      const ef = this.effects[i];
      ef.life -= dt;
      if (ef.kind === 'ring' || ef.kind === 'drop_nova') {
        const progress = 1 - Math.max(0, ef.life / ef.maxLife);
        ef.radius = ef.maxRadius * (0.15 + 0.85 * Math.pow(progress, 0.55));
      }
      if (ef.life <= 0) {
        this.effects.splice(i, 1);
      }
    }

    for (let i = this.feedbackTexts.length - 1; i >= 0; i -= 1) {
      const ft = this.feedbackTexts[i];
      ft.life -= dt;
      ft.y += ft.vy * dt;
      if (ft.life <= 0) {
        this.feedbackTexts.splice(i, 1);
      }
    }
  }

  // ==================== DAMAGE, LEVEL UP, AND END-OF-RUN ====================

  private damageEnemy(
    enemy: Enemy,
    rawDamage: number,
    source: InstrumentId | 'strike' | 'dash' | 'drop',
    knockback: number,
    pushAngle: number,
  ): void {
    const dmg = Math.max(1, Math.round(rawDamage));
    enemy.hp -= dmg;
    enemy.hitFlash = 1;
    this.stats.totalDamage += dmg;
    this.stats.damageByInstrument[source] = (this.stats.damageByInstrument[source] ?? 0) + dmg;

    const kbResist = enemy.kind === 'boss' ? 0.08 : enemy.kind === 'brute' ? 0.35 : 1.0;
    enemy.vx += Math.cos(pushAngle) * knockback * kbResist;
    enemy.vy += Math.sin(pushAngle) * knockback * kbResist;

    if (enemy.hp <= 0) {
      const idx = this.enemies.indexOf(enemy);
      if (idx !== -1) this.enemies.splice(idx, 1);

      this.stats.kills += 1;
      const groove = computeGrooveMultiplier(this.stats.combo, this.player.feverTimer > 0);
      this.stats.score += Math.round(enemy.xpValue * 10 * groove.multiplier);
      this.addEncoreMeter(enemy.kind === 'boss' ? 40 : 1.7);

      // Burst ring VFX
      this.effects.push({
        kind: 'ring',
        x: enemy.x,
        y: enemy.y,
        radius: 6,
        maxRadius: enemy.radius * 2.2,
        color: enemy.color,
        life: 0.24,
        maxLife: 0.24,
        lineWidth: 3,
      });

      // Drop XP Gem (or rare Healing Heart Vinyl)
      const dropHeal = Math.random() < 0.032 && this.player.hp < this.player.maxHp * 0.85;
      this.xpGems.push({
        id: this.nextEntityId++,
        x: enemy.x,
        y: enemy.y,
        value: enemy.xpValue,
        color: dropHeal ? '#4ade80' : enemy.xpValue >= 22 ? '#facc15' : '#22d3ee',
        magnetized: false,
        heal: dropHeal ? 18 : undefined,
      });

      if (enemy.kind === 'boss') {
        this.stats.bossesDefeated += 1;
        this.activeBoss = null;
        this.addScreenShake(14);
        if (this.finalBossSpawned && enemy.name === CHARACTERS[this.characterId].bossNames[1]) {
          this.finishRun(true);
        } else {
          // Mini-boss showers bonus XP gems!
          for (let k = 0; k < 8; k += 1) {
            const ang = (k / 8) * Math.PI * 2;
            this.xpGems.push({
              id: this.nextEntityId++,
              x: enemy.x + Math.cos(ang) * 32,
              y: enemy.y + Math.sin(ang) * 32,
              value: 30,
              color: '#facc15',
              magnetized: true,
            });
          }
          this.spawnFeedbackText(enemy.x, enemy.y - 30, 'MINI-BOSS SILENCED!', '#facc15', 1.45);
        }
      }
    }
  }

  private damagePlayer(amount: number): void {
    if (this.player.invulnTimer > 0 || this.screen !== 'playing') return;
    this.player.hp = Math.max(0, this.player.hp - amount);
    this.player.invulnTimer = 0.65;
    this.stats.combo = Math.floor(this.stats.combo * 0.5);
    this.addScreenShake(9);
    this.music.playDamageSfx();
    this.spawnFeedbackText(this.player.x, this.player.y - 34, `-${amount}`, '#fb7185', 1.15);

    if (this.player.hp <= 0) {
      this.finishRun(false);
    }
  }

  private triggerLevelUp(): void {
    this.player.xp -= this.player.xpToNext;
    this.player.level += 1;
    this.stats.level = this.player.level;
    this.player.xpToNext = Math.round(45 * Math.pow(1.26, this.player.level - 1));
    this.player.hp = Math.min(this.player.maxHp, this.player.hp + 10);

    const ownedInst = new Map<InstrumentId, number>();
    for (const [id, st] of this.instruments.entries()) {
      ownedInst.set(id, st.level);
    }
    this.draftOptions = generateDraftOptions(ownedInst, this.amps);
    this.music.playLevelUpFanfare();

    if (this.draftOptions.length > 0) {
      this.screen = 'draft';
      this.music.setMenuMuffle(true);
    } else {
      // All maxed out! Grant Encore charge + score bonus
      this.addEncoreMeter(35);
      this.stats.score += 1000;
      this.spawnFeedbackText(this.player.x, this.player.y - 44, 'ALL TRACKS MASTERED! +1000', '#facc15', 1.3);
    }
    this.notifyUI();
  }

  private finishRun(victory: boolean): void {
    this.screen = victory ? 'victory' : 'gameover';
    // Keep the player's completed track playing clearly on the end screen (unmuffled Jam Mode!)
    this.music.setMenuMuffle(false);
    this.finalTrackTitle = generateTrackTitle(
      this.characterId,
      Array.from(this.instruments.values()).map((i) => ({ id: i.id, level: i.level })),
      this.stats.kills,
    );
    updateBestRun({
      score: this.stats.score,
      maxCombo: this.stats.maxCombo,
      elapsedSec: this.stats.elapsedSec,
      victory,
      trackTitle: this.finalTrackTitle,
    });
    this.notifyUI();
  }

  private applyBeatJudgement(
    judgement: ReturnType<typeof evaluateBeatTiming>,
    action: 'strike' | 'dash',
  ): void {
    this.lastBeatGrade = {
      grade: judgement.grade,
      deltaMs: judgement.deltaMs,
      at: this.stats.elapsedSec,
    };
    this.music.playBeatActionSfx(judgement.grade, action);

    if (judgement.grade === 'PERFECT') {
      this.stats.perfectHits += 1;
      this.stats.combo += judgement.comboDelta;
      this.stats.maxCombo = Math.max(this.stats.maxCombo, this.stats.combo);
      this.spawnFeedbackText(this.player.x, this.player.y - 40, 'PERFECT!', '#facc15', 1.25);
    } else if (judgement.grade === 'GOOD') {
      this.stats.goodHits += 1;
      this.stats.combo += judgement.comboDelta;
      this.stats.maxCombo = Math.max(this.stats.maxCombo, this.stats.combo);
      this.spawnFeedbackText(this.player.x, this.player.y - 38, 'GOOD', '#22d3ee', 1.05);
    } else {
      this.stats.missHits += 1;
      this.stats.combo = 0;
      this.spawnFeedbackText(this.player.x, this.player.y - 36, 'OFF-BEAT', '#94a3b8', 0.92);
    }
  }

  // ==================== HELPERS & MULTIPLIERS ====================

  public getDamageMultiplier(): number {
    const overdrive = 1 + (this.amps.get('overdrive') ?? 0) * 0.18;
    const groove = computeGrooveMultiplier(this.stats.combo, this.player.feverTimer > 0).multiplier;
    return overdrive * groove;
  }

  public getAreaMultiplier(): number {
    const sub = 1 + (this.amps.get('subwoofer') ?? 0) * 0.16;
    const fever = this.player.feverTimer > 0 ? 1.2 : 1;
    return sub * fever;
  }

  public getBeatBonusMultiplier(): number {
    return 1 + (this.amps.get('reverb_tank') ?? 0) * 0.12;
  }

  public getAccuracyPercent(): number {
    const total = this.stats.perfectHits + this.stats.goodHits + this.stats.missHits;
    if (total === 0) return 100;
    return Math.round(((this.stats.perfectHits + this.stats.goodHits * 0.7) / total) * 100);
  }

  public getOwnedInstrumentList(): InstrumentRuntimeState[] {
    return Array.from(this.instruments.values());
  }

  private addEncoreMeter(amount: number): void {
    if (this.player.feverTimer > 0) return;
    const boost = 1 + (this.amps.get('strobe_rig') ?? 0) * 0.15;
    this.player.encoreMeter = Math.min(100, this.player.encoreMeter + amount * boost);
  }

  private addScreenShake(amount: number): void {
    if (!this.settings.screenShake) return;
    this.screenShake = Math.min(20, Math.max(this.screenShake, amount));
  }

  private spawnFeedbackText(x: number, y: number, text: string, color: string, scale = 1): void {
    this.feedbackTexts.push({
      id: this.nextEntityId++,
      x,
      y,
      text,
      color,
      scale,
      life: 0.72,
      maxLife: 0.72,
      vy: -42,
    });
  }

  private findNearestEnemy(
    x: number,
    y: number,
    maxRange: number,
    exclude?: Set<number>,
  ): Enemy | null {
    let best: Enemy | null = null;
    let bestDistSq = maxRange * maxRange;
    for (const enemy of this.enemies) {
      if (exclude?.has(enemy.id)) continue;
      const dx = enemy.x - x;
      const dy = enemy.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = enemy;
      }
    }
    return best;
  }

  private syncMusicBuild(): void {
    this.music.setInstruments(Array.from(this.instruments.values()));
    this.syncGrooveToMusic();
  }

  private syncGrooveToMusic(): void {
    const groove = computeGrooveMultiplier(this.stats.combo, this.player.feverTimer > 0);
    this.music.setGrooveState(groove.tier, this.player.feverTimer > 0);
  }

  private notifyUI(): void {
    this.onStateChange?.();
  }

  private createInitialPlayer(): PlayerState {
    return {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      facingAngle: 0,
      aimAngle: 0,
      radius: 17,
      hp: 100,
      maxHp: 100,
      xp: 0,
      xpToNext: 45,
      level: 1,
      invulnTimer: 0,
      dashTimer: 0,
      dashCooldown: 0,
      dashDirX: 1,
      dashDirY: 0,
      strikeCooldown: 0,
      strikeSwingTimer: 0,
      strikeSwingAngle: 0,
      encoreMeter: 0,
      feverTimer: 0,
      afterimages: [],
      scarfPoints: [],
    };
  }

  private createInitialStats(): RunStats {
    return {
      elapsedSec: 0,
      kills: 0,
      level: 1,
      score: 0,
      combo: 0,
      maxCombo: 0,
      perfectHits: 0,
      goodHits: 0,
      missHits: 0,
      encoreDropsUsed: 0,
      bossesDefeated: 0,
      totalDamage: 0,
      damageByInstrument: {},
    };
  }

  public getCurrentCharacterName(): string {
    return CHARACTERS[this.characterId].name;
  }

  public getInstrumentColor(id: InstrumentId): string {
    return getThemedInstrument(this.characterId, id).color;
  }
}

function normalizeAngle(a: number): number {
  let res = a;
  while (res > Math.PI) res -= Math.PI * 2;
  while (res < -Math.PI) res += Math.PI * 2;
  return res;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
