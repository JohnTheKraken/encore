import type {
  BeatGrade,
  InstrumentId,
  InstrumentRuntimeState,
  MusicTriggerEvent,
  TrackPreset,
  TrackPresetId,
} from '../game/types';
import { midiToFreq, TRACK_PRESETS } from './harmony';
import { evaluateInstrumentStep, type PatternNoteEvent } from './patterns';
import { computeRhythmSnapshot, type RhythmSnapshot } from './rhythmClock';

type TriggerListener = (event: MusicTriggerEvent) => void;
type BeatListener = (beatIndex: number, barIndex: number) => void;

export class MusicEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private djFilter: BiquadFilterNode | null = null;
  private delaySend: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private preset: TrackPreset = TRACK_PRESETS.club_cataclysm;
  private running = false;
  private muted = false;
  private masterVolume = 0.75;
  private sfxVolume = 0.8;
  private filterMuffled = false;
  private feverActive = false;
  private grooveTier = 1;

  // High-precision timing state
  private songStartAudioTime = 0;
  private fallbackStartPerfMs = 0;
  private nextStepIndex = 0;
  private nextStepAudioTime = 0;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private lastDispatchedBeat = -1;

  // Active instrument build & per-stem meters
  private instruments = new Map<InstrumentId, InstrumentRuntimeState>();
  private triggerListeners = new Set<TriggerListener>();
  private beatListeners = new Set<BeatListener>();

  // Pending visual/gameplay events scheduled slightly ahead in audio time
  private queuedTriggers: Array<{ fireAtSongSec: number; event: MusicTriggerEvent }> = [];

  public setPreset(presetId: TrackPresetId): void {
    this.preset = TRACK_PRESETS[presetId];
  }

  public getPreset(): TrackPreset {
    return this.preset;
  }

  public setInstruments(list: InstrumentRuntimeState[]): void {
    this.instruments.clear();
    for (const item of list) {
      this.instruments.set(item.id, item);
    }
  }

  public setGrooveState(tier: number, feverActive: boolean): void {
    this.grooveTier = tier;
    this.feverActive = feverActive;
  }

  public setVolumes(masterVolume: number, sfxVolume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, masterVolume));
    this.sfxVolume = Math.max(0, Math.min(1, sfxVolume));
    if (this.ctx && this.masterGain && this.sfxBus) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.masterVolume, now, 0.03);
      this.sfxBus.gain.setTargetAtTime(this.sfxVolume, now, 0.03);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.masterVolume, this.ctx.currentTime, 0.03);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * Applies a smooth DJ low-pass filter sweep during Draft/Pause menus so your
   * song keeps grooving softly in the background instead of awkwardly cutting out.
   */
  public setMenuMuffle(muffled: boolean): void {
    this.filterMuffled = muffled;
    if (this.ctx && this.djFilter) {
      const now = this.ctx.currentTime;
      this.djFilter.frequency.cancelScheduledValues(now);
      this.djFilter.frequency.setTargetAtTime(muffled ? 560 : 18500, now, 0.09);
      this.djFilter.Q.setTargetAtTime(muffled ? 2.4 : 0.7, now, 0.09);
    }
  }

  public onTrigger(cb: TriggerListener): () => void {
    this.triggerListeners.add(cb);
    return () => this.triggerListeners.delete(cb);
  }

  public onBeat(cb: BeatListener): () => void {
    this.beatListeners.add(cb);
    return () => this.beatListeners.delete(cb);
  }

  public ensureContext(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.14;

      this.djFilter = this.ctx.createBiquadFilter();
      this.djFilter.type = 'lowpass';
      this.djFilter.frequency.value = 18500;
      this.djFilter.Q.value = 0.7;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;

      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = 0.82;

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = this.sfxVolume;

      // Subtle stereo disco echo send
      this.delaySend = this.ctx.createGain();
      this.delaySend.gain.value = 0.22;
      const delay = this.ctx.createDelay(1.0);
      delay.delayTime.value = (60 / this.preset.bpm) * 0.75; // dotted 8th disco delay
      const delayFb = this.ctx.createGain();
      delayFb.gain.value = 0.28;
      const delayFilter = this.ctx.createBiquadFilter();
      delayFilter.type = 'highpass';
      delayFilter.frequency.value = 420;

      this.delaySend.connect(delay);
      delay.connect(delayFilter);
      delayFilter.connect(delayFb);
      delayFb.connect(delay);
      delayFilter.connect(this.djFilter);

      this.musicBus.connect(this.djFilter);
      this.djFilter.connect(compressor);
      this.sfxBus.connect(compressor);
      compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public start(): void {
    this.ensureContext();
    this.stop();
    this.running = true;
    this.nextStepIndex = 0;
    this.lastDispatchedBeat = -1;
    this.queuedTriggers = [];

    if (this.ctx) {
      this.songStartAudioTime = this.ctx.currentTime + 0.06;
      this.nextStepAudioTime = this.songStartAudioTime;
    }
    this.fallbackStartPerfMs = performance.now() + 60;

    this.schedulerTimer = globalThis.setInterval(() => this.scheduleAhead(), 25);
    this.scheduleAhead();
  }

  public stop(): void {
    this.running = false;
    if (this.schedulerTimer !== null) {
      globalThis.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.queuedTriggers = [];
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getSongTimeSec(): number {
    if (!this.running) return 0;
    if (this.ctx && this.ctx.state === 'running') {
      return Math.max(0, this.ctx.currentTime - this.songStartAudioTime);
    }
    return Math.max(0, (performance.now() - this.fallbackStartPerfMs) / 1000);
  }

  public getRhythmSnapshot(): RhythmSnapshot {
    return computeRhythmSnapshot(this.getSongTimeSec(), this.preset.bpm);
  }

  /**
   * Called once per animation frame by the game loop to flush scheduled musical
   * triggers into gameplay weapons and beat events with zero jitter.
   */
  public flushFrameEvents(dt: number): void {
    if (!this.running) return;
    const nowSongSec = this.getSongTimeSec();

    // Decay EQ visual meters smoothly
    for (const inst of this.instruments.values()) {
      inst.eqLevel = Math.max(0, inst.eqLevel - dt * 3.2);
    }

    // Emit beat boundaries
    const snap = computeRhythmSnapshot(nowSongSec, this.preset.bpm);
    if (snap.beatIndex > this.lastDispatchedBeat) {
      this.lastDispatchedBeat = snap.beatIndex;
      for (const cb of this.beatListeners) {
        cb(snap.beatIndex, snap.barIndex);
      }
    }

    // Flush note triggers whose song timestamp has arrived
    let i = 0;
    while (i < this.queuedTriggers.length) {
      const item = this.queuedTriggers[i];
      if (item.fireAtSongSec <= nowSongSec) {
        const inst = this.instruments.get(item.event.instrumentId);
        if (inst) {
          inst.eqLevel = Math.min(1, Math.max(inst.eqLevel, 0.55 + item.event.velocity * 0.45));
          inst.lastTriggeredAt = nowSongSec;
        }
        for (const cb of this.triggerListeners) {
          cb(item.event);
        }
        this.queuedTriggers.splice(i, 1);
      } else {
        i += 1;
      }
    }
  }

  private scheduleAhead(): void {
    if (!this.running) return;
    const stepDur = 60 / this.preset.bpm / 4;
    const lookaheadSec = 0.11;

    if (this.ctx && this.ctx.state === 'running') {
      while (this.nextStepAudioTime < this.ctx.currentTime + lookaheadSec) {
        const songSec = this.nextStepAudioTime - this.songStartAudioTime;
        this.scheduleStep(this.nextStepIndex, this.nextStepAudioTime, songSec, stepDur);
        this.nextStepIndex += 1;
        this.nextStepAudioTime += stepDur;
      }
    } else {
      // Headless / suspended fallback so combat still ticks cleanly on tempo
      const nowSongSec = this.getSongTimeSec();
      while (this.nextStepIndex * stepDur <= nowSongSec + 0.04) {
        this.scheduleStep(this.nextStepIndex, 0, this.nextStepIndex * stepDur, stepDur);
        this.nextStepIndex += 1;
      }
    }
  }

  private isInstrumentAudible(inst: InstrumentRuntimeState): boolean {
    let anySolo = false;
    for (const candidate of this.instruments.values()) {
      if (candidate.solo) {
        anySolo = true;
        break;
      }
    }
    if (anySolo) return inst.solo;
    return !inst.muted;
  }

  private scheduleStep(stepIndex: number, audioTime: number, songSec: number, stepDur: number): void {
    const stepInPhrase = ((stepIndex % 64) + 64) % 64;
    const stepInBar = stepInPhrase % 16;
    const barIndex = Math.floor(stepInPhrase / 16);
    const beatIndex = Math.floor(stepIndex / 4);
    const chord = this.preset.chords[barIndex % this.preset.chords.length];

    // Subtle foundation metronome pulse so the player always feels the disco groove
    // even if they haven't drafted Drums yet.
    const hasDrums = this.instruments.has('drums');
    if (this.ctx && audioTime > 0) {
      if (stepInBar % 4 === 0 && !hasDrums) {
        this.synthKick(audioTime, 0.34, false);
      }
      if (stepInBar % 4 === 2 && !hasDrums) {
        this.synthHiHat(audioTime, this.grooveTier >= 2 ? 0.18 : 0.11, false);
      }
      // Subtle groove shimmer shaker when combo is rolling!
      if (this.grooveTier >= 3 && stepInBar % 2 === 1) {
        this.synthHiHat(audioTime, 0.075, false);
      }
    }

    // Schedule each owned instrument's real-time musical layer
    for (const inst of this.instruments.values()) {
      const notes = evaluateInstrumentStep(
        inst.id,
        inst.level,
        stepInPhrase,
        chord,
        this.feverActive,
      );
      if (notes.length === 0) continue;

      const audible = this.isInstrumentAudible(inst);
      for (const note of notes) {
        if (audible && this.ctx && audioTime > 0) {
          this.playNote(audioTime, stepDur, note);
        }

        if (note.triggersWeapon && !this.filterMuffled) {
          this.queuedTriggers.push({
            fireAtSongSec: songSec,
            event: {
              instrumentId: inst.id,
              step: stepInPhrase,
              beatIndex,
              barIndex,
              midiNote: note.midiNotes[0] ?? chord.root,
              velocity: note.velocity,
              accent: note.accent,
              level: this.feverActive ? 5 : inst.level,
            },
          });
        } else if (audible) {
          // Still nudge EQ bar even during pause/jam mode!
          this.queuedTriggers.push({
            fireAtSongSec: songSec,
            event: {
              instrumentId: inst.id,
              step: stepInPhrase,
              beatIndex,
              barIndex,
              midiNote: note.midiNotes[0] ?? chord.root,
              velocity: note.velocity * 0.6,
              accent: false,
              level: inst.level,
            },
          });
        }
      }
    }
  }

  private playNote(time: number, stepDur: number, note: PatternNoteEvent): void {
    const dur = Math.max(0.05, note.durationSteps * stepDur);
    switch (note.articulation) {
      case 'drum_kick':
        this.synthKick(time, note.velocity * 0.85, note.accent);
        break;
      case 'drum_snare':
        this.synthSnare(time, note.velocity * 0.72);
        break;
      case 'drum_hat':
        this.synthHiHat(time, note.velocity * 0.32, false);
        break;
      case 'drum_hat_open':
        this.synthHiHat(time, note.velocity * 0.36, true);
        break;
      case 'drum_tom':
        this.synthTom(time, midiToFreq(note.midiNotes[0] ?? 48), note.velocity * 0.58);
        break;
      case 'drum_crash':
        this.synthCrash(time, note.velocity * 0.32);
        break;
      case 'slap_bass':
        this.synthSlapBass(time, note.midiNotes, dur, note.velocity * 0.56, note.accent);
        break;
      case 'arp_lead':
        this.synthArpLead(time, note.midiNotes, dur, note.velocity * 0.28, note.accent);
        break;
      case 'keytar_chord':
        this.synthKeytarChord(time, note.midiNotes, dur, note.velocity * 0.24);
        break;
      case 'brass_stab':
        this.synthBrassStab(time, note.midiNotes, dur, note.velocity * 0.26);
        break;
      case 'disco_string':
        this.synthDiscoStrings(time, note.midiNotes, dur, note.velocity * 0.22);
        break;
      case 'sub_drop':
        this.synthSubDrop(time, midiToFreq(note.midiNotes[0] ?? 33), dur, note.velocity * 0.62);
        break;
      case 'vinyl_scratch':
        this.synthVinylScratch(time, dur, note.velocity * 0.36);
        break;
      case 'vocoder_chord':
        this.synthVocoder(time, note.midiNotes, dur, note.velocity * 0.24);
        break;
    }
  }

  // ==================== INSTRUMENT SYNTH VOICES ====================

  private synthKick(time: number, gainAmt: number, punchy: boolean): void {
    if (!this.ctx || !this.musicBus) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(punchy ? 165 : 140, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.085);
    osc.frequency.exponentialRampToValueAtTime(34, time + 0.22);

    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);

    osc.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.25);
  }

  private synthSnare(time: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    // Crisp disco clap-snare noise burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1850;
    filter.Q.value = 0.85;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt * 0.72, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + 0.17);

    // Body tone
    const osc = this.ctx.createOscillator();
    const bodyGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, time);
    osc.frequency.exponentialRampToValueAtTime(110, time + 0.09);
    bodyGain.gain.setValueAtTime(gainAmt * 0.48, time);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
    osc.connect(bodyGain);
    bodyGain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.11);
  }

  private synthHiHat(time: number, gainAmt: number, open: boolean): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6800;

    const gain = this.ctx.createGain();
    const decay = open ? 0.19 : 0.045;
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decay);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + decay + 0.01);
  }

  private synthTom(time: number, freq: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.45, time);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.72, time + 0.16);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
    osc.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.19);
  }

  private synthCrash(time: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 4500;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.85);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + 0.88);
  }

  private synthSlapBass(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
  ): void {
    if (!this.ctx || !this.musicBus) return;
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi);
      const osc = this.ctx.createOscillator();
      const sub = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);
      sub.type = 'sine';
      sub.frequency.setValueAtTime(freq * 0.5, time);

      // Funky slap envelope filter pop
      filter.type = 'lowpass';
      filter.Q.value = accent ? 6.5 : 4.2;
      filter.frequency.setValueAtTime(accent ? 2800 : 1900, time);
      filter.frequency.exponentialRampToValueAtTime(240, time + Math.min(dur, 0.22));

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(amp, time + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.03);

      osc.connect(filter);
      sub.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicBus);

      osc.start(time);
      sub.start(time);
      osc.stop(time + dur + 0.05);
      sub.stop(time + dur + 0.05);
    }
  }

  private synthArpLead(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
  ): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi);
      const oscA = this.ctx.createOscillator();
      const oscB = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      oscA.type = 'sawtooth';
      oscB.type = 'square';
      oscA.frequency.setValueAtTime(freq, time);
      oscB.frequency.setValueAtTime(freq * 1.004, time); // slight synthwave detune

      filter.type = 'lowpass';
      filter.Q.value = 3.2;
      filter.frequency.setValueAtTime(accent ? 5200 : 3400, time);
      filter.frequency.exponentialRampToValueAtTime(900, time + dur);

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(amp, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.05);

      oscA.connect(filter);
      oscB.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicBus);
      gain.connect(this.delaySend);

      oscA.start(time);
      oscB.start(time);
      oscA.stop(time + dur + 0.06);
      oscB.stop(time + dur + 0.06);
    }
  }

  private synthKeytarChord(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200, time);
    filter.frequency.exponentialRampToValueAtTime(1100, time + dur);
    filter.Q.value = 0.9;

    const gain = this.ctx.createGain();
    const perNote = gainAmt / Math.sqrt(midiNotes.length);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(perNote, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.04);

    filter.connect(gain);
    gain.connect(this.musicBus);
    gain.connect(this.delaySend);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midi), time);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + dur + 0.05);
    }
  }

  private synthBrassStab(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus) return;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.6;
    filter.frequency.setValueAtTime(600, time);
    filter.frequency.exponentialRampToValueAtTime(3600, time + 0.045);
    filter.frequency.exponentialRampToValueAtTime(1200, time + dur);

    const gain = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.05);

    filter.connect(gain);
    gain.connect(this.musicBus);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      const targetFreq = midiToFreq(midi);
      osc.type = 'sawtooth';
      // Signature disco horn pitch scoop
      osc.frequency.setValueAtTime(targetFreq * 0.975, time);
      osc.frequency.exponentialRampToValueAtTime(targetFreq, time + 0.035);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + dur + 0.06);
    }
  }

  private synthDiscoStrings(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 4200;

    const gain = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + Math.min(0.09, dur * 0.35));
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.08);

    filter.connect(gain);
    gain.connect(this.musicBus);
    gain.connect(this.delaySend);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const detune of [-7, 7]) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(f, time);
        osc.detune.setValueAtTime(detune, time);
        osc.connect(filter);
        osc.start(time);
        osc.stop(time + dur + 0.1);
      }
    }
  }

  private synthSubDrop(time: number, freq: number, dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const clampedFreq = Math.max(36, Math.min(72, freq));
    osc.frequency.setValueAtTime(clampedFreq * 1.4, time);
    osc.frequency.exponentialRampToValueAtTime(clampedFreq, time + 0.14);

    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + Math.min(dur, 0.65));

    osc.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + Math.min(dur, 0.68));
  }

  private synthVinylScratch(time: number, dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 5.5;
    bp.frequency.setValueAtTime(800, time);
    bp.frequency.exponentialRampToValueAtTime(2800, time + dur * 0.45);
    bp.frequency.exponentialRampToValueAtTime(650, time + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(gainAmt, time + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + dur + 0.02);
  }

  private synthVocoder(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    // Dual formant bandpass filters create an unmistakable robotic talkbox/vocoder choir!
    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(720, time);
    f1.frequency.linearRampToValueAtTime(980, time + dur * 0.6);
    f1.Q.value = 4.5;

    const f2 = this.ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(1950, time);
    f2.frequency.linearRampToValueAtTime(2450, time + dur * 0.6);
    f2.Q.value = 5.0;

    const gain = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.06);

    f1.connect(gain);
    f2.connect(gain);
    gain.connect(this.musicBus);
    gain.connect(this.delaySend);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(midiToFreq(midi), time);
      osc.connect(f1);
      osc.connect(f2);
      osc.start(time);
      osc.stop(time + dur + 0.08);
    }
  }

  // ==================== ACTIVE COMBAT & UI SFX ====================

  public playBeatActionSfx(grade: BeatGrade, kind: 'strike' | 'dash' | 'drop'): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const snap = this.getRhythmSnapshot();
    const chord = this.preset.chords[snap.barIndex % this.preset.chords.length];

    if (kind === 'drop') {
      // Colossal Encore Drop supernova synth burst!
      const notes = [...chord.notes, chord.notes[0] + 12, chord.notes[2] + 12];
      for (const midi of notes) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(midiToFreq(midi), now);
        g.gain.setValueAtTime(0.11, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
        osc.connect(g);
        g.connect(this.sfxBus);
        osc.start(now);
        osc.stop(now + 0.72);
      }
      this.synthKick(now, 0.9, true);
      return;
    }

    if (grade === 'MISS') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(82, now + 0.11);
      g.gain.setValueAtTime(0.22, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.13);
      return;
    }

    // Harmonized in-key chime / whoosh for PERFECT / GOOD!
    const root = chord.notes[grade === 'PERFECT' ? 2 : 0] + (kind === 'strike' ? 12 : 0);
    const notes = grade === 'PERFECT' ? [root, root + 7] : [root];
    for (const midi of notes) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = kind === 'dash' ? 'sine' : 'triangle';
      const freq = midiToFreq(midi);
      osc.frequency.setValueAtTime(kind === 'dash' ? freq * 0.75 : freq, now);
      if (kind === 'dash') {
        osc.frequency.exponentialRampToValueAtTime(freq * 1.5, now + 0.11);
      }
      g.gain.setValueAtTime(grade === 'PERFECT' ? 0.22 : 0.15, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.18);
    }
  }

  public playXpBlip(combo: number): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const snap = this.getRhythmSnapshot();
    const chord = this.preset.chords[snap.barIndex % this.preset.chords.length];
    const midi = chord.notes[combo % chord.notes.length] + 12;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(midiToFreq(midi), now);
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  public playLevelUpFanfare(): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const chord = this.preset.chords[0];
    chord.notes.slice(0, 4).forEach((midi, idx) => {
      if (!this.ctx || !this.sfxBus) return;
      const t = now + idx * 0.055;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midi + 12), t);
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.28);
    });
  }

  public playDamageSfx(): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.18);
    g.gain.setValueAtTime(0.26, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = ctx.sampleRate * 1.0;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }
}
