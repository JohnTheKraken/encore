import { CHARACTERS } from '../data/characters';
import type {
  BeatGrade,
  CharacterId,
  CharacterTheme,
  InstrumentId,
  InstrumentRuntimeState,
  MusicTriggerEvent,
} from '../game/types';
import { midiToFreq } from './harmony';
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
  private delayNode: DelayNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private character: CharacterTheme = CHARACTERS.edm_club;
  private running = false;
  private muted = false;
  private masterVolume = 0.75;
  private sfxVolume = 0.8;
  private filterMuffled = false;
  private feverActive = false;
  private grooveTier = 1;

  private songStartAudioTime = 0;
  private fallbackStartPerfMs = 0;
  private nextStepIndex = 0;
  private nextStepAudioTime = 0;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private lastDispatchedBeat = -1;

  private instruments = new Map<InstrumentId, InstrumentRuntimeState>();
  private triggerListeners = new Set<TriggerListener>();
  private beatListeners = new Set<BeatListener>();
  private queuedTriggers: Array<{ fireAtSongSec: number; event: MusicTriggerEvent }> = [];

  public setCharacter(characterId: CharacterId): void {
    this.character = CHARACTERS[characterId];
    if (this.ctx && this.delayNode) {
      this.delayNode.delayTime.setTargetAtTime(
        (60 / this.character.bpm) * 0.75,
        this.ctx.currentTime,
        0.04,
      );
    }
  }

  public getCharacter(): CharacterTheme {
    return this.character;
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

  public setMenuMuffle(muffled: boolean): void {
    this.filterMuffled = muffled;
    if (this.ctx && this.djFilter) {
      const now = this.ctx.currentTime;
      this.djFilter.frequency.cancelScheduledValues(now);
      this.djFilter.frequency.setTargetAtTime(muffled ? 620 : 18500, now, 0.09);
      this.djFilter.Q.setTargetAtTime(muffled ? 1.8 : 0.7, now, 0.09);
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
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 20;
      compressor.ratio.value = 4.5;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.16;

      this.djFilter = this.ctx.createBiquadFilter();
      this.djFilter.type = 'lowpass';
      this.djFilter.frequency.value = 18500;
      this.djFilter.Q.value = 0.7;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;

      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = 0.84;

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = this.sfxVolume;

      // Clean hall / stereo echo send (high-passed so it never muddies the low end)
      this.delaySend = this.ctx.createGain();
      this.delaySend.gain.value = 0.2;
      this.delayNode = this.ctx.createDelay(1.0);
      this.delayNode.delayTime.value = (60 / this.character.bpm) * 0.75;
      const delayFb = this.ctx.createGain();
      delayFb.gain.value = 0.24;
      const delayFilter = this.ctx.createBiquadFilter();
      delayFilter.type = 'bandpass';
      delayFilter.frequency.value = 1500;
      delayFilter.Q.value = 0.6;

      this.delaySend.connect(this.delayNode);
      this.delayNode.connect(delayFilter);
      delayFilter.connect(delayFb);
      delayFb.connect(this.delayNode);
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
    return computeRhythmSnapshot(this.getSongTimeSec(), this.character.bpm);
  }

  public flushFrameEvents(dt: number): void {
    if (!this.running) return;
    const nowSongSec = this.getSongTimeSec();

    for (const inst of this.instruments.values()) {
      inst.eqLevel = Math.max(0, inst.eqLevel - dt * 3.2);
    }

    const snap = computeRhythmSnapshot(nowSongSec, this.character.bpm);
    if (snap.beatIndex > this.lastDispatchedBeat) {
      this.lastDispatchedBeat = snap.beatIndex;
      for (const cb of this.beatListeners) {
        cb(snap.beatIndex, snap.barIndex);
      }
    }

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
    const stepDur = 60 / this.character.bpm / 4;
    const lookaheadSec = 0.11;

    if (this.ctx && this.ctx.state === 'running') {
      while (this.nextStepAudioTime < this.ctx.currentTime + lookaheadSec) {
        const songSec = this.nextStepAudioTime - this.songStartAudioTime;
        this.scheduleStep(this.nextStepIndex, this.nextStepAudioTime, songSec, stepDur);
        this.nextStepIndex += 1;
        this.nextStepAudioTime += stepDur;
      }
    } else {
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
    const chord = this.character.chords[barIndex % this.character.chords.length];
    const charId = this.character.id;

    // Gentle themed pulse anchor when player hasn't drafted Drums yet
    const hasDrums = this.instruments.has('drums');
    if (this.ctx && audioTime > 0 && !hasDrums) {
      if (stepInBar % 4 === 0) {
        if (charId === 'scottish_bard') {
          this.synthBodhran(audioTime, 0.3, false);
        } else if (charId === 'classical_maestro') {
          this.synthTimpani(audioTime, midiToFreq(chord.root), 0.3, false);
        } else {
          this.synthClubKick(audioTime, 0.32, false);
        }
      }
      if (stepInBar % 4 === 2 && this.grooveTier >= 2) {
        this.synthHiHat(audioTime, 0.11, false);
      }
    }

    for (const inst of this.instruments.values()) {
      const notes = evaluateInstrumentStep(
        charId,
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
          this.playThemedNote(charId, audioTime, stepDur, note);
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

  private playThemedNote(
    charId: CharacterId,
    time: number,
    stepDur: number,
    note: PatternNoteEvent,
  ): void {
    const dur = Math.max(0.05, note.durationSteps * stepDur);

    switch (note.articulation) {
      case 'drum_kick':
        if (charId === 'scottish_bard') {
          this.synthBodhran(time, note.velocity * 0.78, note.accent);
        } else if (charId === 'classical_maestro') {
          this.synthTimpani(time, midiToFreq(note.midiNotes[0] ?? 36), note.velocity * 0.78, note.accent);
        } else {
          this.synthClubKick(time, note.velocity * 0.85, note.accent);
        }
        break;
      case 'drum_snare':
        if (charId === 'scottish_bard') {
          this.synthWoodTipper(time, note.velocity * 0.56);
        } else {
          this.synthSnare(time, note.velocity * 0.62);
        }
        break;
      case 'drum_hat':
        this.synthHiHat(time, note.velocity * 0.24, false);
        break;
      case 'drum_hat_open':
        this.synthHiHat(time, note.velocity * 0.28, true);
        break;
      case 'drum_tom':
        if (charId === 'classical_maestro') {
          this.synthTimpani(time, midiToFreq(note.midiNotes[0] ?? 43), note.velocity * 0.65, true);
        } else {
          this.synthTom(time, midiToFreq(note.midiNotes[0] ?? 48), note.velocity * 0.52);
        }
        break;
      case 'drum_crash':
        this.synthCrash(time, note.velocity * 0.25);
        break;
      case 'bass_line':
        if (charId === 'scottish_bard') {
          this.synthCelticLute(time, note.midiNotes, dur, note.velocity * 0.44);
        } else if (charId === 'classical_maestro') {
          this.synthSoloCello(time, note.midiNotes, dur, note.velocity * 0.42);
        } else {
          this.synthEdmSubBass(time, note.midiNotes, dur, note.velocity * 0.48, note.accent);
        }
        break;
      case 'melody_lead':
        if (charId === 'scottish_bard') {
          this.synthBagpipes(time, note.midiNotes, dur, note.velocity * 0.24, note.accent);
        } else if (charId === 'classical_maestro') {
          this.synthHarpsichord(time, note.midiNotes, dur, note.velocity * 0.25);
        } else {
          this.synthEdmPluckArp(time, note.midiNotes, dur, note.velocity * 0.24, note.accent);
        }
        break;
      case 'chord_stab':
        if (charId === 'scottish_bard') {
          this.synthCelticHarp(time, note.midiNotes, dur, note.velocity * 0.24);
        } else if (charId === 'classical_maestro') {
          this.synthGrandPiano(time, note.midiNotes, dur, note.velocity * 0.26);
        } else {
          this.synthHousePiano(time, note.midiNotes, dur, note.velocity * 0.23);
        }
        break;
      case 'brass_hit':
        this.synthBrass(time, note.midiNotes, dur, note.velocity * 0.23, charId);
        break;
      case 'string_line':
        this.synthStrings(time, note.midiNotes, dur, note.velocity * 0.2, charId);
        break;
      case 'sub_drop':
        if (charId === 'classical_maestro') {
          this.synthPipeOrgan(time, note.midiNotes, dur, note.velocity * 0.28);
        } else {
          this.synthSubDrop(time, midiToFreq(note.midiNotes[0] ?? 36), dur, note.velocity * 0.56);
        }
        break;
      case 'fx_sweep':
        this.synthFxSweep(time, dur, note.velocity * 0.28, charId);
        break;
      case 'choir_pad':
        this.synthChoir(time, note.midiNotes, dur, note.velocity * 0.2, charId);
        break;
    }
  }

  // ==================== PERCUSSION VOICES ====================

  private synthClubKick(time: number, gainAmt: number, punchy: boolean): void {
    if (!this.ctx || !this.musicBus) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(punchy ? 160 : 138, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.08);
    osc.frequency.exponentialRampToValueAtTime(34, time + 0.22);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
    osc.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.25);
  }

  private synthBodhran(time: number, gainAmt: number, accent: boolean): void {
    if (!this.ctx || !this.musicBus) return;
    // Warm resonant Scottish goatskin frame drum
    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 132 : 112, time);
    osc.frequency.exponentialRampToValueAtTime(64, time + 0.14);
    lp.type = 'lowpass';
    lp.frequency.value = 340;
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.26);
  }

  private synthWoodTipper(time: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1350;
    bp.Q.value = 2.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.085);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + 0.09);
  }

  private synthTimpani(time: number, freq: number, gainAmt: number, accent: boolean): void {
    if (!this.ctx || !this.musicBus) return;
    // Orchestral kettle drum: tuned fundamental + characteristic 1.5x fifth overtone
    const baseFreq = Math.max(55, Math.min(140, freq));
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(baseFreq * 1.16, time);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq, time + 0.07);
    osc2.frequency.setValueAtTime(baseFreq * 1.5, time);

    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(accent ? 540 : 380, time);
    lp.frequency.exponentialRampToValueAtTime(140, time + 0.42);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(gainAmt, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.46);

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(gain);
    gain.connect(this.musicBus);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + 0.48);
    osc2.stop(time + 0.48);
  }

  private synthSnare(time: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1900;
    bp.Q.value = 0.9;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt * 0.68, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.14);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + 0.15);

    const osc = this.ctx.createOscillator();
    const bg = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, time);
    osc.frequency.exponentialRampToValueAtTime(115, time + 0.08);
    bg.gain.setValueAtTime(gainAmt * 0.4, time);
    bg.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
    osc.connect(bg);
    bg.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.1);
  }

  private synthHiHat(time: number, gainAmt: number, open: boolean): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7400;
    const gain = this.ctx.createGain();
    const decay = open ? 0.16 : 0.04;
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
    osc.frequency.setValueAtTime(freq * 1.4, time);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.75, time + 0.15);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.17);
    osc.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + 0.18);
  }

  private synthCrash(time: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5200;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.78);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.musicBus);
    src.start(time);
    src.stop(time + 0.8);
  }

  // ==================== BASS / LOW-END VOICES (80Hz - 700Hz) ====================

  private synthEdmSubBass(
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
      const lp = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);
      sub.type = 'sine';
      sub.frequency.setValueAtTime(freq * 0.5, time);

      // Clean low-pass ceiling (never buzzes into lead frequencies!)
      lp.type = 'lowpass';
      lp.Q.value = 2.4;
      lp.frequency.setValueAtTime(accent ? 920 : 620, time);
      lp.frequency.exponentialRampToValueAtTime(190, time + Math.min(dur, 0.22));

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(amp, time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.03);

      osc.connect(lp);
      sub.connect(lp);
      lp.connect(gain);
      gain.connect(this.musicBus);
      osc.start(time);
      sub.start(time);
      osc.stop(time + dur + 0.04);
      sub.stop(time + dur + 0.04);
    }
  }

  private synthCelticLute(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus) return;
    // Warm plucked acoustic lute: triangle fundamental + mellow 2nd harmonic + wood body EQ
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi + 12); // acoustic lute register
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq, time);
      osc2.frequency.setValueAtTime(freq * 2, time);

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2200, time);
      lp.frequency.exponentialRampToValueAtTime(480, time + Math.min(dur, 0.28));

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(amp, time + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, time + Math.max(0.28, dur));

      osc1.connect(lp);
      osc2.connect(lp);
      lp.connect(gain);
      gain.connect(this.musicBus);
      osc1.start(time);
      osc2.start(time);
      osc1.stop(time + Math.max(0.3, dur + 0.04));
      osc2.stop(time + Math.max(0.3, dur + 0.04));
    }
  }

  private synthSoloCello(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus) return;
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi);
      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const body = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);

      body.type = 'peaking';
      body.frequency.value = 320;
      body.gain.value = 5;

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1100, time);
      lp.frequency.exponentialRampToValueAtTime(520, time + dur);

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(amp, time + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.04);

      osc.connect(body);
      body.connect(lp);
      lp.connect(gain);
      gain.connect(this.musicBus);
      osc.start(time);
      osc.stop(time + dur + 0.06);
    }
  }

  // ==================== MELODY / LEAD VOICES (700Hz - 4.5kHz) ====================

  private synthEdmPluckArp(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
  ): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi);
      const osc = this.ctx.createOscillator();
      const hp = this.ctx.createBiquadFilter();
      const lp = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);

      hp.type = 'highpass';
      hp.frequency.value = 420;

      lp.type = 'lowpass';
      lp.Q.value = 1.6;
      lp.frequency.setValueAtTime(accent ? 3800 : 2600, time);
      lp.frequency.exponentialRampToValueAtTime(750, time + Math.min(dur, 0.16));

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(amp, time + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.03);

      osc.connect(hp);
      hp.connect(lp);
      lp.connect(gain);
      gain.connect(this.musicBus);
      gain.connect(this.delaySend);
      osc.start(time);
      osc.stop(time + dur + 0.05);
    }
  }

  private synthBagpipes(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
  ): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    const chanterMidi = midiNotes[0] ?? 74;
    const droneMidis = midiNotes.slice(1); // D + A bagpipe drone pipes on bar downbeat!

    // 1. Reedy Highland Bagpipe Chanter (double-reed nasal bandpass)
    const chanter = this.ctx.createOscillator();
    const bp = this.ctx.createBiquadFilter();
    const lp = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    const targetFreq = midiToFreq(chanterMidi);
    chanter.type = 'sawtooth';
    // Signature Scottish grace-note grace flick on accents!
    if (accent) {
      chanter.frequency.setValueAtTime(targetFreq * 1.12, time);
      chanter.frequency.setValueAtTime(targetFreq, time + 0.024);
    } else {
      chanter.frequency.setValueAtTime(targetFreq, time);
    }

    bp.type = 'bandpass';
    bp.frequency.value = 1450;
    bp.Q.value = 1.8;

    lp.type = 'lowpass';
    lp.frequency.value = 3200;

    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + 0.015);
    g.gain.setValueAtTime(gainAmt * 0.9, time + dur * 0.78);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.04);

    chanter.connect(bp);
    bp.connect(lp);
    lp.connect(g);
    g.connect(this.musicBus);
    g.connect(this.delaySend);
    chanter.start(time);
    chanter.stop(time + dur + 0.06);

    // 2. Warm sustained Highland D+A Drone Pipes on bar downbeat
    if (droneMidis.length > 0) {
      const droneDur = (60 / this.character.bpm) * 3.85;
      const droneLp = this.ctx.createBiquadFilter();
      droneLp.type = 'lowpass';
      droneLp.frequency.value = 620;
      const droneGain = this.ctx.createGain();
      droneGain.gain.setValueAtTime(0.001, time);
      droneGain.gain.linearRampToValueAtTime(0.065, time + 0.12);
      droneGain.gain.setValueAtTime(0.06, time + droneDur * 0.85);
      droneGain.gain.exponentialRampToValueAtTime(0.001, time + droneDur);
      droneLp.connect(droneGain);
      droneGain.connect(this.musicBus);

      for (const dm of droneMidis) {
        const dOsc = this.ctx.createOscillator();
        dOsc.type = 'sawtooth';
        dOsc.frequency.setValueAtTime(midiToFreq(dm), time);
        dOsc.connect(droneLp);
        dOsc.start(time);
        dOsc.stop(time + droneDur + 0.05);
      }
    }
  }

  private synthHarpsichord(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    // Crisp Baroque plucked harpsichord (high-passed narrow harmonic spectrum, snappy pluck)
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi);
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const hp = this.ctx.createBiquadFilter();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();

      osc1.type = 'sawtooth';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, time);
      osc2.frequency.setValueAtTime(freq * 2, time);

      hp.type = 'highpass';
      hp.frequency.value = 500;
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(4600, time);
      lp.frequency.exponentialRampToValueAtTime(1400, time + Math.min(dur, 0.22));

      const amp = gainAmt / Math.sqrt(midiNotes.length);
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(amp, time + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, time + Math.max(0.18, dur));

      osc1.connect(hp);
      osc2.connect(hp);
      hp.connect(lp);
      lp.connect(g);
      g.connect(this.musicBus);
      g.connect(this.delaySend);
      osc1.start(time);
      osc2.start(time);
      osc1.stop(time + Math.max(0.2, dur + 0.04));
      osc2.stop(time + Math.max(0.2, dur + 0.04));
    }
  }

  // ==================== CHORD / HARMONY VOICES (350Hz - 2.4kHz) ====================

  private synthHousePiano(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 320;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2900, time);
    lp.frequency.exponentialRampToValueAtTime(1100, time + dur);

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.05);

    hp.connect(lp);
    lp.connect(g);
    g.connect(this.musicBus);
    g.connect(this.delaySend);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midi), time);
      osc.connect(hp);
      osc.start(time);
      osc.stop(time + dur + 0.06);
    }
  }

  private synthCelticHarp(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    // Sparkling rolled harp arpeggio (each chord note staggered by 24ms!)
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    midiNotes.forEach((midi, idx) => {
      if (!this.ctx || !this.musicBus || !this.delaySend) return;
      const t = time + idx * 0.024;
      const freq = midiToFreq(midi + 12);
      const osc = this.ctx.createOscillator();
      const overtone = this.ctx.createOscillator();
      const g = this.ctx.createGain();

      osc.type = 'triangle';
      overtone.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      overtone.frequency.setValueAtTime(freq * 2, t);

      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, t + Math.max(0.45, dur));

      osc.connect(g);
      overtone.connect(g);
      g.connect(this.musicBus);
      g.connect(this.delaySend);
      osc.start(t);
      overtone.start(t);
      osc.stop(t + Math.max(0.48, dur + 0.05));
      overtone.stop(t + Math.max(0.48, dur + 0.05));
    });
  }

  private synthGrandPiano(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    // Rich Concert Grand Piano: warm felt-hammer attack + resonant decay
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(3600, time);
    lp.frequency.exponentialRampToValueAtTime(880, time + Math.max(0.35, dur));

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, time + Math.max(0.4, dur));

    lp.connect(g);
    g.connect(this.musicBus);
    g.connect(this.delaySend);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(f, time);
      osc2.frequency.setValueAtTime(f * 2, time);
      osc1.connect(lp);
      osc2.connect(lp);
      osc1.start(time);
      osc2.start(time);
      osc1.stop(time + Math.max(0.45, dur + 0.06));
      osc2.stop(time + Math.max(0.45, dur + 0.06));
    }
  }

  // ==================== BRASS / STRINGS / ORGAN / CHOIR ====================

  private synthBrass(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    charId: CharacterId,
  ): void {
    if (!this.ctx || !this.musicBus) return;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.2;
    const peakHz = charId === 'scottish_bard' ? 1650 : 2800;
    lp.frequency.setValueAtTime(480, time);
    lp.frequency.exponentialRampToValueAtTime(peakHz, time + 0.055);
    lp.frequency.exponentialRampToValueAtTime(900, time + dur);

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.032);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.06);

    lp.connect(g);
    g.connect(this.musicBus);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      const targetFreq = midiToFreq(charId === 'scottish_bard' ? midi - 12 : midi);
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(targetFreq * 0.985, time);
      osc.frequency.exponentialRampToValueAtTime(targetFreq, time + 0.04);
      osc.connect(lp);
      osc.start(time);
      osc.stop(time + dur + 0.08);
    }
  }

  private synthStrings(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    charId: CharacterId,
  ): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 480;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = charId === 'scottish_bard' ? 3600 : 4200;

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    const attack = charId === 'edm_club' ? 0.09 : 0.045;
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + Math.min(attack, dur * 0.35));
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.08);

    hp.connect(lp);
    lp.connect(g);
    g.connect(this.musicBus);
    g.connect(this.delaySend);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const detune of [-5, 5]) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(f, time);
        osc.detune.setValueAtTime(detune, time);
        osc.connect(hp);
        osc.start(time);
        osc.stop(time + dur + 0.1);
      }
    }
  }

  private synthPipeOrgan(time: number, midiNotes: number[], dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    // Gothic Bach Cathedral Pipe Organ: 16' + 8' + 4' drawbars through warm church low-pass
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2100;

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length * 2);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.04);
    g.gain.setValueAtTime(amp * 0.88, time + dur * 0.8);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.12);

    lp.connect(g);
    g.connect(this.musicBus);
    g.connect(this.delaySend);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const mult of [1, 2]) {
        const osc = this.ctx.createOscillator();
        osc.type = mult === 1 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(f * mult, time);
        osc.connect(lp);
        osc.start(time);
        osc.stop(time + dur + 0.15);
      }
    }
  }

  private synthSubDrop(time: number, freq: number, dur: number, gainAmt: number): void {
    if (!this.ctx || !this.musicBus) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const clampedFreq = Math.max(38, Math.min(72, freq));
    osc.frequency.setValueAtTime(clampedFreq * 1.38, time);
    osc.frequency.exponentialRampToValueAtTime(clampedFreq, time + 0.14);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + Math.min(dur, 0.6));
    osc.connect(gain);
    gain.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + Math.min(dur, 0.64));
  }

  private synthFxSweep(time: number, dur: number, gainAmt: number, charId: CharacterId): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = charId === 'edm_club' ? 4.8 : 2.2;
    bp.frequency.setValueAtTime(charId === 'scottish_bard' ? 600 : 850, time);
    bp.frequency.exponentialRampToValueAtTime(charId === 'edm_club' ? 2600 : 1400, time + dur * 0.5);
    bp.frequency.exponentialRampToValueAtTime(550, time + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.musicBus);
    src.start(time);
    src.stop(time + dur + 0.02);
  }

  private synthChoir(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    charId: CharacterId,
  ): void {
    if (!this.ctx || !this.musicBus || !this.delaySend) return;
    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(charId === 'classical_maestro' ? 640 : 720, time);
    f1.Q.value = 3.8;

    const f2 = this.ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(charId === 'scottish_bard' ? 1450 : 1950, time);
    f2.Q.value = 4.0;

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.08);

    f1.connect(g);
    f2.connect(g);
    g.connect(this.musicBus);
    g.connect(this.delaySend);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      osc.type = charId === 'edm_club' ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midi), time);
      osc.connect(f1);
      osc.connect(f2);
      osc.start(time);
      osc.stop(time + dur + 0.1);
    }
  }

  // ==================== ACTIVE COMBAT & UI SFX ====================

  public playBeatActionSfx(grade: BeatGrade, kind: 'strike' | 'dash' | 'drop'): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const snap = this.getRhythmSnapshot();
    const chord = this.character.chords[snap.barIndex % this.character.chords.length];

    if (kind === 'drop') {
      const notes = [...chord.notes, chord.notes[0] + 12];
      for (const midi of notes) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = this.character.id === 'edm_club' ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(midiToFreq(midi), now);
        g.gain.setValueAtTime(0.11, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
        osc.connect(g);
        g.connect(this.sfxBus);
        osc.start(now);
        osc.stop(now + 0.68);
      }
      this.synthClubKick(now, 0.85, true);
      return;
    }

    if (grade === 'MISS') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(155, now);
      osc.frequency.exponentialRampToValueAtTime(84, now + 0.1);
      g.gain.setValueAtTime(0.2, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.12);
      return;
    }

    const root = chord.notes[grade === 'PERFECT' ? 2 : 0] + (kind === 'strike' ? 12 : 0);
    const notes = grade === 'PERFECT' ? [root, root + 7] : [root];
    for (const midi of notes) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = kind === 'dash' ? 'sine' : 'triangle';
      const freq = midiToFreq(midi);
      osc.frequency.setValueAtTime(kind === 'dash' ? freq * 0.78 : freq, now);
      if (kind === 'dash') {
        osc.frequency.exponentialRampToValueAtTime(freq * 1.45, now + 0.1);
      }
      g.gain.setValueAtTime(grade === 'PERFECT' ? 0.2 : 0.14, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.17);
    }
  }

  public playXpBlip(combo: number): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const snap = this.getRhythmSnapshot();
    const chord = this.character.chords[snap.barIndex % this.character.chords.length];
    const midi = chord.notes[combo % chord.notes.length] + 12;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(midiToFreq(midi), now);
    g.gain.setValueAtTime(0.085, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  public playLevelUpFanfare(): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const chord = this.character.chords[0];
    chord.notes.slice(0, 4).forEach((midi, idx) => {
      if (!this.ctx || !this.sfxBus) return;
      const t = now + idx * 0.055;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midi + 12), t);
      g.gain.setValueAtTime(0.17, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.27);
    });
  }

  public playDamageSfx(): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.17);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.19);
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
