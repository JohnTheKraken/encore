export type InstrumentId =
  | 'drums'
  | 'bass'
  | 'synth'
  | 'keytar'
  | 'brass'
  | 'strings'
  | 'turntable'
  | 'vocoder';

export type AmpId =
  | 'overdrive'
  | 'subwoofer'
  | 'gold_vinyl'
  | 'metronome_heart'
  | 'strobe_rig'
  | 'reverb_tank';

export type TrackPresetId = 'club_cataclysm' | 'neon_overdrive' | 'velvet_funk';

export type InstrumentRole = 'RHYTHM' | 'BASS' | 'MELODY' | 'HARMONY' | 'BRASS' | 'FX';

export type BeatGrade = 'PERFECT' | 'GOOD' | 'MISS';

export type GameScreen = 'title' | 'playing' | 'draft' | 'paused' | 'gameover' | 'victory';

export interface InstrumentDefinition {
  id: InstrumentId;
  name: string;
  subtitle: string;
  role: InstrumentRole;
  color: string;
  glowColor: string;
  icon: string;
  weaponSummary: string;
  starterEligible: boolean;
  levelDescriptions: [string, string, string, string, string];
  musicLayers: [string, string, string, string, string];
}

export interface AmpDefinition {
  id: AmpId;
  name: string;
  color: string;
  icon: string;
  maxLevel: number;
  summary: string;
  perLevelLabel: string;
}

export interface TrackPreset {
  id: TrackPresetId;
  name: string;
  subtitle: string;
  bpm: number;
  keyLabel: string;
  rootMidi: number;
  accentColor: string;
  secondaryColor: string;
  chords: ChordSpec[];
}

export interface ChordSpec {
  name: string;
  root: number; // MIDI note for bass root (e.g., 45 = A2)
  notes: number[]; // Chord tones in MIDI (around C4-E5)
  scale: number[]; // 7-note scale offsets in semitones from chord root or key root
}

export interface MusicTriggerEvent {
  instrumentId: InstrumentId;
  step: number; // 0..63 across 4 bars
  beatIndex: number;
  barIndex: number;
  midiNote: number;
  velocity: number; // 0..1
  accent: boolean;
  level: number;
}

export interface DraftOption {
  kind: 'instrument' | 'amp';
  id: InstrumentId | AmpId;
  nextLevel: number;
  isNew: boolean;
  isMasterwork: boolean;
}

export interface GameSettings {
  masterVolume: number; // 0..1
  sfxVolume: number; // 0..1
  audioOffsetMs: number; // -150..150
  lenientTiming: boolean;
  screenShake: boolean;
  reducedFlash: boolean;
  showBeatRing: boolean;
}

export interface RunStats {
  elapsedSec: number;
  kills: number;
  level: number;
  score: number;
  combo: number;
  maxCombo: number;
  perfectHits: number;
  goodHits: number;
  missHits: number;
  encoreDropsUsed: number;
  bossesDefeated: number;
  totalDamage: number;
  damageByInstrument: Partial<Record<InstrumentId | 'strike' | 'dash' | 'drop', number>>;
}

export interface InstrumentRuntimeState {
  id: InstrumentId;
  level: number; // 1..5
  muted: boolean;
  solo: boolean;
  eqLevel: number; // 0..1 visual meter
  lastTriggeredAt: number;
}

export interface BeatJudgementResult {
  grade: BeatGrade;
  deltaMs: number; // signed: negative = early, positive = late
  nearestBeat: number;
  comboDelta: number;
  powerMultiplier: number;
}

export interface ActiveFeedbackText {
  id: number;
  x: number;
  y: number;
  text: string;
  color: string;
  scale: number;
  life: number;
  maxLife: number;
  vy: number;
}

export type EnemyKind = 'static' | 'brute' | 'dasher' | 'caster' | 'boss';

export interface Enemy {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  hp: number;
  maxHp: number;
  speed: number;
  damage: number;
  xpValue: number;
  color: string;
  hitFlash: number;
  stunTimer: number;
  beatPhaseOffset: number;
  telegraphTimer: number;
  telegraphDirX: number;
  telegraphDirY: number;
  dashTimer: number;
  shootCooldownBeats: number;
  name?: string;
}

export interface Projectile {
  id: number;
  source: InstrumentId | 'enemy';
  friendly: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  color: string;
  life: number;
  maxLife: number;
  pierce: number;
  homing: number;
  chainCount: number;
  hitIds: Set<number>;
  trail: Array<{ x: number; y: number }>;
  kind: 'note' | 'beam' | 'wave' | 'horn' | 'enemy_orb';
  angle: number;
  arcWidth?: number;
}

export interface TurntableZone {
  id: number;
  x: number;
  y: number;
  radius: number;
  damage: number;
  life: number;
  maxLife: number;
  spinAngle: number;
  pulse: number;
  level: number;
}

export interface VisualEffect {
  kind: 'ring' | 'slash' | 'lightning' | 'beam' | 'spark' | 'drop_nova';
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  radius: number;
  maxRadius: number;
  angle?: number;
  arc?: number;
  color: string;
  life: number;
  maxLife: number;
  lineWidth?: number;
  points?: Array<{ x: number; y: number }>;
}

export interface XpGem {
  id: number;
  x: number;
  y: number;
  value: number;
  color: string;
  magnetized: boolean;
  heal?: number;
}

export interface PlayerState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facingAngle: number;
  aimAngle: number;
  radius: number;
  hp: number;
  maxHp: number;
  xp: number;
  xpToNext: number;
  level: number;
  invulnTimer: number;
  dashTimer: number;
  dashCooldown: number;
  dashDirX: number;
  dashDirY: number;
  strikeCooldown: number;
  strikeSwingTimer: number;
  strikeSwingAngle: number;
  encoreMeter: number; // 0..100
  feverTimer: number; // >0 while Encore Drop Fever Mode is active
  afterimages: Array<{ x: number; y: number; alpha: number; color: string }>;
  scarfPoints: Array<{ x: number; y: number }>;
}
