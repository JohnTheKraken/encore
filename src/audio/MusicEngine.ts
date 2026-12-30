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
  private reverbSend: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Per-instrument live GainNode buses so volume sliders & Mute/Solo react instantaneously
  private stemBuses = new Map<InstrumentId, GainNode>();
  private stemTargetGain = new Map<GainNode, number>();
  // Cached physical-model Karplus-Strong plucked string buffers (lute, harp, harpsichord)
  private pluckCache = new Map<string, AudioBuffer>();
  // Custom harmonic PeriodicWaves for realistic double-reed pipes, bowed strings & brass
  private reedWave: PeriodicWave | null = null;
  private bowWave: PeriodicWave | null = null;
  private brassWave: PeriodicWave | null = null;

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
    this.applyCharacterAcoustics();
  }

  public getCharacter(): CharacterTheme {
    return this.character;
  }

  public setInstruments(list: InstrumentRuntimeState[]): void {
    this.instruments.clear();
    for (const item of list) {
      this.instruments.set(item.id, item);
    }
    this.refreshStemBusGains();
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
   * Gently softens the mix while paused or drafting so players can still clearly audition
   * every instrument when adjusting per-instrument volume sliders in the Stem Mixer.
   */
  public setMenuMuffle(muffled: boolean): void {
    this.filterMuffled = muffled;
    if (this.ctx && this.djFilter && this.musicBus) {
      const now = this.ctx.currentTime;
      this.djFilter.frequency.cancelScheduledValues(now);
      this.djFilter.frequency.setTargetAtTime(muffled ? 4200 : 19000, now, 0.08);
      this.djFilter.Q.setTargetAtTime(0.7, now, 0.08);
      this.musicBus.gain.setTargetAtTime(muffled ? 0.68 : 0.88, now, 0.08);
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
      compressor.threshold.value = -15;
      compressor.knee.value = 18;
      compressor.ratio.value = 4.0;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.16;

      this.djFilter = this.ctx.createBiquadFilter();
      this.djFilter.type = 'lowpass';
      this.djFilter.frequency.value = 19000;
      this.djFilter.Q.value = 0.7;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;

      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = 0.88;

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = this.sfxVolume;

      // 1. Rhythmic Club Stereo Delay (used heavily for EDM, nearly off for acoustic worlds)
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

      // 2. Warm Stereo Acoustic Hall / Tavern Reverb (brings Celtic & Classical instruments to life!)
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.28;
      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = this.createReverbImpulse(this.ctx, 2.2, 2.8);
      const reverbHp = this.ctx.createBiquadFilter();
      reverbHp.type = 'highpass';
      reverbHp.frequency.value = 210;
      const reverbLp = this.ctx.createBiquadFilter();
      reverbLp.type = 'lowpass';
      reverbLp.frequency.value = 5200;

      this.reverbSend.connect(this.reverbNode);
      this.reverbNode.connect(reverbHp);
      reverbHp.connect(reverbLp);
      reverbLp.connect(this.djFilter);

      this.musicBus.connect(this.djFilter);
      this.djFilter.connect(compressor);
      this.sfxBus.connect(compressor);
      compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
      this.buildCustomWaves(this.ctx);
      this.applyCharacterAcoustics();
      this.refreshStemBusGains();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private applyCharacterAcoustics(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const id = this.character.id;
    if (this.delayNode) {
      this.delayNode.delayTime.setTargetAtTime((60 / this.character.bpm) * 0.75, now, 0.04);
    }
    if (this.delaySend) {
      // EDM gets signature club echo; Celtic & Classical stay pure acoustic!
      const delayAmt = id === 'edm_club' ? 0.25 : id === 'scottish_bard' ? 0.03 : 0.0;
      this.delaySend.gain.setTargetAtTime(delayAmt, now, 0.05);
    }
    if (this.reverbSend) {
      // Classical gets grand cathedral hall; Scottish gets warm stone tavern/glen; EDM stays tight!
      const revAmt = id === 'classical_maestro' ? 0.48 : id === 'scottish_bard' ? 0.34 : 0.14;
      this.reverbSend.gain.setTargetAtTime(revAmt, now, 0.05);
    }
  }

  private getStemBus(instId: InstrumentId): GainNode {
    if (!this.ctx || !this.musicBus) {
      throw new Error('AudioContext not initialized');
    }
    let bus = this.stemBuses.get(instId);
    if (!bus) {
      bus = this.ctx.createGain();
      const inst = this.instruments.get(instId);
      const target = inst ? this.computeStemGain(inst) : 1;
      bus.gain.value = target;
      bus.connect(this.musicBus);
      this.stemBuses.set(instId, bus);
      this.stemTargetGain.set(bus, target);
    }
    return bus;
  }

  private computeStemGain(inst: InstrumentRuntimeState): number {
    if (!this.isInstrumentAudible(inst)) return 0;
    const vol = typeof inst.volume === 'number' ? inst.volume : 1;
    return Math.max(0, Math.min(1, vol));
  }

  private refreshStemBusGains(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const [id, bus] of this.stemBuses.entries()) {
      const inst = this.instruments.get(id);
      const target = inst ? this.computeStemGain(inst) : 1;
      this.stemTargetGain.set(bus, target);
      bus.gain.setTargetAtTime(target, now, 0.02);
    }
  }

  private routeToBus(node: AudioNode, stemBus: GainNode, reverbWeight = 0.4, delayWeight = 0): void {
    node.connect(stemBus);
    if (!this.ctx) return;
    const stemVol = this.stemTargetGain.get(stemBus) ?? 1;
    if (reverbWeight > 0 && this.reverbSend && stemVol > 0.001) {
      const revTap = this.ctx.createGain();
      revTap.gain.value = reverbWeight * stemVol;
      node.connect(revTap);
      revTap.connect(this.reverbSend);
    }
    if (delayWeight > 0 && this.delaySend && stemVol > 0.001) {
      const delTap = this.ctx.createGain();
      delTap.gain.value = delayWeight * stemVol;
      node.connect(delTap);
      delTap.connect(this.delaySend);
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

    // Subtle genre-authentic pulse anchor ONLY when player hasn't drafted Drums yet
    const hasDrums = this.instruments.has('drums');
    if (this.ctx && this.musicBus && audioTime > 0 && !hasDrums) {
      if (charId === 'scottish_bard') {
        // Gentle Highland bodhrán frame-drum anchor (NO EDM hi-hats!)
        if (stepInBar === 0 || stepInBar === 8) {
          this.synthBodhran(audioTime, midiToFreq(chord.root), 0.28, stepInBar === 0, this.musicBus);
        } else if (stepInBar === 6 || stepInBar === 14) {
          this.synthBodhran(audioTime, midiToFreq(chord.root + 5), 0.16, false, this.musicBus);
        }
      } else if (charId === 'classical_maestro') {
        // Subtle orchestral timpani beat-1 & beat-3 anchor (NO club kick or hi-hats!)
        if (stepInBar === 0 || stepInBar === 8) {
          this.synthTimpani(audioTime, midiToFreq(chord.root), 0.28, stepInBar === 0, this.musicBus);
        }
      } else {
        // EDM club pulse anchor
        if (stepInBar % 4 === 0) {
          this.synthClubKick(audioTime, 0.3, false, this.musicBus);
        }
        if (stepInBar % 4 === 2 && this.grooveTier >= 2) {
          this.synthHiHat(audioTime, 0.11, false, this.musicBus);
        }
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

      const audible = this.isInstrumentAudible(inst) && (inst.volume ?? 1) > 0.005;
      const stemBus = audible && this.ctx ? this.getStemBus(inst.id) : null;

      for (const note of notes) {
        if (audible && stemBus && this.ctx && audioTime > 0) {
          this.playThemedNote(charId, audioTime, stepDur, note, stemBus);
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
    bus: GainNode,
  ): void {
    const dur = Math.max(0.05, note.durationSteps * stepDur);

    switch (note.articulation) {
      case 'drum_kick':
        if (charId === 'scottish_bard') {
          this.synthBodhran(time, midiToFreq(note.midiNotes[0] ?? 38), note.velocity * 0.85, note.accent, bus);
        } else if (charId === 'classical_maestro') {
          this.synthTimpani(time, midiToFreq(note.midiNotes[0] ?? 36), note.velocity * 0.86, note.accent, bus);
        } else {
          this.synthClubKick(time, note.velocity * 0.85, note.accent, bus);
        }
        break;
      case 'drum_snare':
        if (charId === 'scottish_bard') {
          this.synthWoodTipper(time, note.velocity * 0.65, note.accent, bus);
        } else if (charId === 'classical_maestro') {
          this.synthOrchSnare(time, note.velocity * 0.56, note.accent, bus);
        } else {
          this.synthClubClapSnare(time, note.velocity * 0.62, bus);
        }
        break;
      case 'drum_hat':
        this.synthHiHat(time, note.velocity * 0.24, false, bus);
        break;
      case 'drum_hat_open':
        this.synthHiHat(time, note.velocity * 0.28, true, bus);
        break;
      case 'celtic_shaker':
        this.synthCelticShaker(time, note.velocity * 0.36, note.accent, bus);
        break;
      case 'orch_cymbal':
        this.synthOrchCymbal(time, dur, note.velocity * 0.28, note.accent, bus);
        break;
      case 'drum_tom':
        if (charId === 'classical_maestro') {
          this.synthTimpani(time, midiToFreq(note.midiNotes[0] ?? 43), note.velocity * 0.72, true, bus);
        } else if (charId === 'scottish_bard') {
          this.synthBodhran(time, midiToFreq(note.midiNotes[0] ?? 45), note.velocity * 0.74, note.accent, bus);
        } else {
          this.synthTom(time, midiToFreq(note.midiNotes[0] ?? 48), note.velocity * 0.52, bus);
        }
        break;
      case 'drum_crash':
        this.synthCrash(time, note.velocity * 0.25, bus);
        break;
      case 'bass_line':
        if (charId === 'scottish_bard') {
          this.synthCelticLute(time, note.midiNotes, dur, note.velocity * 0.62, bus);
        } else if (charId === 'classical_maestro') {
          this.synthSoloCello(time, note.midiNotes, dur, note.velocity * 0.48, note.accent, bus);
        } else {
          this.synthEdmSubBass(time, note.midiNotes, dur, note.velocity * 0.48, note.accent, bus);
        }
        break;
      case 'melody_lead':
        if (charId === 'scottish_bard') {
          this.synthBagpipes(time, note.midiNotes, dur, note.velocity * 0.3, note.accent, bus);
        } else if (charId === 'classical_maestro') {
          this.synthHarpsichord(time, note.midiNotes, dur, note.velocity * 0.46, bus);
        } else {
          this.synthEdmPluckArp(time, note.midiNotes, dur, note.velocity * 0.24, note.accent, bus);
        }
        break;
      case 'chord_stab':
        if (charId === 'scottish_bard') {
          this.synthCelticHarp(time, note.midiNotes, dur, note.velocity * 0.46, bus);
        } else if (charId === 'classical_maestro') {
          this.synthGrandPiano(time, note.midiNotes, dur, note.velocity * 0.38, note.accent, bus);
        } else {
          this.synthHousePiano(time, note.midiNotes, dur, note.velocity * 0.23, bus);
        }
        break;
      case 'brass_hit':
        if (charId === 'scottish_bard') {
          this.synthCarnyxHorn(time, note.midiNotes, dur, note.velocity * 0.36, bus);
        } else if (charId === 'classical_maestro') {
          this.synthOrchBrass(time, note.midiNotes, dur, note.velocity * 0.3, bus);
        } else {
          this.synthEdmBrass(time, note.midiNotes, dur, note.velocity * 0.24, bus);
        }
        break;
      case 'string_line':
        if (charId === 'scottish_bard') {
          this.synthTavernFiddle(time, note.midiNotes, dur, note.velocity * 0.32, note.accent, bus);
        } else if (charId === 'classical_maestro') {
          this.synthConcertViolins(time, note.midiNotes, dur, note.velocity * 0.28, note.accent, bus);
        } else {
          this.synthEdmStrings(time, note.midiNotes, dur, note.velocity * 0.2, bus);
        }
        break;
      case 'pipe_organ':
        this.synthPipeOrgan(time, note.midiNotes, dur, note.velocity * 0.36, bus);
        break;
      case 'celtic_war_stomp':
        this.synthCelticWarStomp(time, midiToFreq(note.midiNotes[0] ?? 38), dur, note.velocity * 0.78, bus);
        break;
      case 'sub_drop':
        this.synthSubDrop(time, midiToFreq(note.midiNotes[0] ?? 36), dur, note.velocity * 0.56, bus);
        break;
      case 'fx_sweep':
        this.synthFxSweep(time, dur, note.velocity * 0.28, bus);
        break;
      case 'celtic_whistle':
        this.synthCelticWhistle(time, note.midiNotes, dur, note.velocity * 0.24, bus);
        break;
      case 'orch_bell':
        this.synthOrchBell(time, note.midiNotes[0] ?? 60, dur, note.velocity * 0.34, bus);
        break;
      case 'choir_pad':
        this.synthChoir(time, note.midiNotes, dur, note.velocity * 0.28, charId, bus);
        break;
    }
  }

  // ==================== CUSTOM ACOUSTIC HARMONIC WAVES & KARPLUS-STRONG ====================

  private buildCustomWaves(ctx: AudioContext): void {
    // 1. Conical double-reed wave (Highland bagpipe chanter & drones — nasal warm odd+even spectrum)
    const reedReal = new Float32Array(12);
    const reedImag = new Float32Array([0, 0.85, 0.92, 0.78, 0.62, 0.5, 0.32, 0.22, 0.14, 0.08, 0.05, 0.03]);
    this.reedWave = ctx.createPeriodicWave(reedReal, reedImag, { disableNormalization: false });

    // 2. Bowed violin/cello string wave (rich natural Helmholtz saw with gentler upper harmonics)
    const bowReal = new Float32Array(14);
    const bowImag = new Float32Array([0, 1.0, 0.62, 0.44, 0.3, 0.22, 0.16, 0.12, 0.09, 0.07, 0.05, 0.035, 0.02, 0.015]);
    this.bowWave = ctx.createPeriodicWave(bowReal, bowImag, { disableNormalization: false });

    // 3. Orchestral French Horn / Carnyx brass wave (strong fundamental + 2nd–5th warm brass sheen)
    const brassReal = new Float32Array(10);
    const brassImag = new Float32Array([0, 1.0, 0.82, 0.58, 0.38, 0.24, 0.14, 0.08, 0.04, 0.02]);
    this.brassWave = ctx.createPeriodicWave(brassReal, brassImag, { disableNormalization: false });
  }

  /**
   * Physical-model Karplus-Strong plucked string synthesizer!
   * Produces unmistakably acoustic wooden Celtic Lute, crystalline Highland Harp,
   * and brass-wire Baroque Harpsichord plucks with zero synth buzziness.
   */
  private getPluckedStringBuffer(
    timbre: 'lute' | 'harp' | 'harpsichord',
    midi: number,
  ): AudioBuffer | null {
    if (!this.ctx) return null;
    const key = `${timbre}:${midi}`;
    const cached = this.pluckCache.get(key);
    if (cached) return cached;

    const sr = this.ctx.sampleRate;
    const freq = midiToFreq(midi);
    const durSec = timbre === 'harp' ? 1.45 : timbre === 'lute' ? 0.95 : 0.72;
    const totalSamples = Math.floor(sr * durSec);
    const period = Math.max(8, Math.round(sr / freq));

    const buf = this.ctx.createBuffer(1, totalSamples, sr);
    const out = buf.getChannelData(0);

    // Deterministic seeded noise so the pluck sounds warm and consistent
    let seed = (midi * 2654435761 + (timbre === 'lute' ? 13 : timbre === 'harp' ? 97 : 251)) >>> 0;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    const ring = new Float32Array(period);
    // Pluck position comb filter shapes authentic pick/finger/quill harmonic color!
    const pluckPos = timbre === 'harpsichord' ? 0.12 : timbre === 'lute' ? 0.27 : 0.45;
    const pickOffset = Math.max(1, Math.floor(period * pluckPos));

    // Seed ring with smoothed acoustic excitation burst
    let prev = 0;
    const smooth = timbre === 'harpsichord' ? 0.22 : timbre === 'lute' ? 0.62 : 0.52;
    for (let i = 0; i < period; i += 1) {
      const raw = nextRand();
      prev = raw * (1 - smooth) + prev * smooth;
      ring[i] = prev;
    }
    // Apply pick-position comb notch (authentic plucked string physics!)
    const shaped = new Float32Array(period);
    for (let i = 0; i < period; i += 1) {
      const offsetIdx = (i + pickOffset) % period;
      shaped[i] = ring[i] - ring[offsetIdx] * 0.75;
    }
    ring.set(shaped);

    // Waveguide low-pass feedback loop (string stiffness & body damping)
    const decay = timbre === 'harp' ? 0.9978 : timbre === 'lute' ? 0.9945 : 0.9935;
    const lpBlend = timbre === 'harpsichord' ? 0.22 : timbre === 'lute' ? 0.52 : 0.36;
    let ptr = 0;
    let lastOut = 0;
    for (let n = 0; n < totalSamples; n += 1) {
      const cur = ring[ptr];
      const nextPtr = (ptr + 1) % period;
      const next = ring[nextPtr];
      // Weighted averaging = frequency-dependent acoustic string damping
      const filtered = cur * (1 - lpBlend) + next * lpBlend;
      const sample = filtered * decay;
      ring[ptr] = sample;

      // Subtle quill click / wood finger attack in the first 3ms
      const attackMix = n < 90 && timbre === 'harpsichord' ? nextRand() * (1 - n / 90) * 0.16 : 0;
      const val = sample + attackMix;
      // Gentle DC blocker
      out[n] = val - lastOut * 0.02;
      lastOut = val;
      ptr = nextPtr;
    }

    // Normalize peak cleanly
    let peak = 0.001;
    for (let n = 0; n < Math.min(totalSamples, 4096); n += 1) {
      peak = Math.max(peak, Math.abs(out[n]));
    }
    const norm = 0.85 / peak;
    for (let n = 0; n < totalSamples; n += 1) {
      out[n] *= norm;
    }

    if (this.pluckCache.size < 240) {
      this.pluckCache.set(key, buf);
    }
    return buf;
  }

  // ==================== PERCUSSION VOICES ====================

  private synthClubKick(time: number, gainAmt: number, punchy: boolean, bus: GainNode): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(punchy ? 160 : 138, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.08);
    osc.frequency.exponentialRampToValueAtTime(34, time + 0.22);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(time);
    osc.stop(time + 0.25);
  }

  private synthBodhran(
    time: number,
    skinFreq: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Authentic Scottish goatskin frame drum: resonant membrane + hand-pitch bend + leather tipper thud!
    const base = Math.max(68, Math.min(138, skinFreq * 1.15));
    const osc = this.ctx.createOscillator();
    const overtone = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    overtone.type = 'sine';
    if (accent) {
      // Open low booming goatskin hit
      osc.frequency.setValueAtTime(base * 1.24, time);
      osc.frequency.exponentialRampToValueAtTime(base, time + 0.08);
      overtone.frequency.setValueAtTime(base * 1.62, time);
    } else {
      // Characteristic Celtic bodhrán hand-pressed upward pitch bend!
      osc.frequency.setValueAtTime(base * 1.05, time);
      osc.frequency.exponentialRampToValueAtTime(base * 1.38, time + 0.09);
      overtone.frequency.setValueAtTime(base * 2.1, time);
    }

    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(accent ? 440 : 620, time);
    lp.frequency.exponentialRampToValueAtTime(210, time + 0.22);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(gainAmt, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, time + (accent ? 0.28 : 0.17));

    osc.connect(lp);
    overtone.connect(lp);
    lp.connect(gain);
    this.routeToBus(gain, bus, 0.24, 0);

    // Soft skin-and-wood tipper slap transient
    const slap = this.ctx.createBufferSource();
    slap.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = accent ? 480 : 880;
    bp.Q.value = 2.0;
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(gainAmt * 0.26, time);
    sg.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
    slap.connect(bp);
    bp.connect(sg);
    sg.connect(bus);

    osc.start(time);
    overtone.start(time);
    slap.start(time);
    osc.stop(time + 0.3);
    overtone.stop(time + 0.3);
    slap.stop(time + 0.05);
  }

  private synthWoodTipper(time: number, gainAmt: number, accent: boolean, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Wooden oak rim-click & Highland folk snare rattle (zero EDM clap!)
    const wood = this.ctx.createOscillator();
    const wg = this.ctx.createGain();
    wood.type = 'triangle';
    wood.frequency.setValueAtTime(accent ? 760 : 920, time);
    wood.frequency.exponentialRampToValueAtTime(380, time + 0.04);
    wg.gain.setValueAtTime(gainAmt * 0.45, time);
    wg.gain.exponentialRampToValueAtTime(0.001, time + 0.055);
    wood.connect(wg);
    this.routeToBus(wg, bus, 0.2, 0);
    wood.start(time);
    wood.stop(time + 0.06);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1650;
    bp.Q.value = 2.8;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt * 0.55, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.08);
    src.connect(bp);
    bp.connect(gain);
    this.routeToBus(gain, bus, 0.22, 0);
    src.start(time);
    src.stop(time + 0.09);
  }

  private synthCelticShaker(time: number, gainAmt: number, accent: boolean, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Organic folk tambourine jingle & wooden bones (not an 808 hi-hat!)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = accent ? 6200 : 4900;
    bp.Q.value = 2.4;

    const g = this.ctx.createGain();
    const dur = accent ? 0.14 : 0.085;
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + 0.012); // soft shake swell!
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);

    src.connect(bp);
    bp.connect(g);
    this.routeToBus(g, bus, 0.25, 0);
    src.start(time);
    src.stop(time + dur + 0.02);
  }

  private synthTimpani(
    time: number,
    freq: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Concert Kettle Timpani: modal drumhead ratios (1.0, 1.504, 1.98) + soft felt-mallet thud + hall boom!
    const baseFreq = Math.max(58, Math.min(165, freq));
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(accent ? 760 : 520, time);
    lp.frequency.exponentialRampToValueAtTime(160, time + 0.62);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(gainAmt, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, time + (accent ? 0.72 : 0.48));

    lp.connect(gain);
    this.routeToBus(gain, bus, 0.45, 0);

    const ratios: [number, number, OscillatorType][] = [
      [1.0, 0.75, 'sine'],
      [1.504, 0.34, 'triangle'],
      [1.98, 0.16, 'sine'],
    ];
    for (const [ratio, level, type] of ratios) {
      const osc = this.ctx.createOscillator();
      const pg = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(baseFreq * ratio * 1.07, time);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * ratio, time + 0.065);
      pg.gain.value = level;
      osc.connect(pg);
      pg.connect(lp);
      osc.start(time);
      osc.stop(time + 0.75);
    }

    // Soft felt mallet strike thud
    const mallet = this.ctx.createBufferSource();
    mallet.buffer = this.noiseBuffer;
    const mlp = this.ctx.createBiquadFilter();
    mlp.type = 'lowpass';
    mlp.frequency.value = 380;
    const mg = this.ctx.createGain();
    mg.gain.setValueAtTime(gainAmt * 0.3, time);
    mg.gain.exponentialRampToValueAtTime(0.001, time + 0.035);
    mallet.connect(mlp);
    mlp.connect(mg);
    mg.connect(bus);
    mallet.start(time);
    mallet.stop(time + 0.04);
  }

  private synthOrchSnare(time: number, gainAmt: number, accent: boolean, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Crisp classical military concert snare (short dry gut-wire buzz + warm shell, reverberant hall!)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2400;
    bp.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainAmt * 0.58, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + (accent ? 0.12 : 0.08));
    src.connect(bp);
    bp.connect(gain);
    this.routeToBus(gain, bus, 0.42, 0);
    src.start(time);
    src.stop(time + 0.13);

    const shell = this.ctx.createOscillator();
    const sg = this.ctx.createGain();
    shell.type = 'triangle';
    shell.frequency.setValueAtTime(245, time);
    shell.frequency.exponentialRampToValueAtTime(165, time + 0.05);
    sg.gain.setValueAtTime(gainAmt * 0.32, time);
    sg.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
    shell.connect(sg);
    this.routeToBus(sg, bus, 0.3, 0);
    shell.start(time);
    shell.stop(time + 0.07);
  }

  private synthOrchCymbal(
    time: number,
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Shimmering Orchestral Piatti / Suspended Cymbal in a concert hall (metallic ratios + silky air!)
    const tail = Math.min(1.6, Math.max(0.55, dur));
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 4200;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.value = 6800;
    bp.gain.value = 4;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + (accent ? 0.015 : 0.045));
    g.gain.exponentialRampToValueAtTime(0.001, time + tail);

    src.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    this.routeToBus(g, bus, 0.55, 0);
    src.start(time);
    src.stop(time + tail + 0.04);

    // Subtle metallic bronze shimmer partials
    const partials = [3120, 4480, 5890];
    for (const f of partials) {
      const osc = this.ctx.createOscillator();
      const pg = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      pg.gain.setValueAtTime(gainAmt * 0.08, time);
      pg.gain.exponentialRampToValueAtTime(0.001, time + tail * 0.65);
      osc.connect(pg);
      this.routeToBus(pg, bus, 0.4, 0);
      osc.start(time);
      osc.stop(time + tail * 0.7);
    }
  }

  private synthClubClapSnare(time: number, gainAmt: number, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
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
    gain.connect(bus);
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
    bg.connect(bus);
    osc.start(time);
    osc.stop(time + 0.1);
  }

  private synthHiHat(time: number, gainAmt: number, open: boolean, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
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
    gain.connect(bus);
    src.start(time);
    src.stop(time + decay + 0.01);
  }

  private synthTom(time: number, freq: number, gainAmt: number, bus: GainNode): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.4, time);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.75, time + 0.15);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.17);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(time);
    osc.stop(time + 0.18);
  }

  private synthCrash(time: number, gainAmt: number, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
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
    gain.connect(bus);
    src.start(time);
    src.stop(time + 0.8);
  }

  // ==================== BASS / LOW-END VOICES ====================

  private synthEdmSubBass(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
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
      gain.connect(bus);
      osc.start(time);
      sub.start(time);
      osc.stop(time + dur + 0.04);
      sub.stop(time + dur + 0.04);
    }
  }

  private synthCelticLute(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    // Physical-model Karplus-Strong wooden Celtic Lute with pear-body warmth & micro-strum!
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    midiNotes.forEach((midi, idx) => {
      if (!this.ctx) return;
      const playMidi = midi < 48 ? midi + 12 : midi; // natural acoustic lute register (D3–A4)
      const buf = this.getPluckedStringBuffer('lute', playMidi);
      if (!buf) return;

      const t = time + idx * 0.014; // natural hand strum across strings
      const src = this.ctx.createBufferSource();
      src.buffer = buf;

      // Wooden lute pear-body resonance
      const body = this.ctx.createBiquadFilter();
      body.type = 'peaking';
      body.frequency.value = 230;
      body.Q.value = 1.4;
      body.gain.value = 5.5;

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;

      const g = this.ctx.createGain();
      const ring = Math.max(0.42, Math.min(0.92, dur * 1.4));
      g.gain.setValueAtTime(amp, t);
      g.gain.setValueAtTime(amp * 0.85, t + ring * 0.55);
      g.gain.exponentialRampToValueAtTime(0.001, t + ring);

      src.connect(body);
      body.connect(lp);
      lp.connect(g);
      this.routeToBus(g, bus, 0.34, 0);
      src.start(t);
      src.stop(t + ring + 0.03);
    });
  }

  private synthSoloCello(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Authentic Bowed Concert Cello: Helmholtz bow wave + wood chest formants + rosin bow bite + vibrato!
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    for (const midi of midiNotes) {
      const freq = midiToFreq(midi);
      const osc = this.ctx.createOscillator();
      if (this.bowWave) {
        osc.setPeriodicWave(this.bowWave);
      } else {
        osc.type = 'sawtooth';
      }
      osc.frequency.setValueAtTime(freq, time);

      // Expressive cellist vibrato
      const vib = this.ctx.createOscillator();
      const vibGain = this.ctx.createGain();
      vib.frequency.value = 5.2;
      vibGain.gain.setValueAtTime(0, time);
      vibGain.gain.linearRampToValueAtTime(freq * 0.006, time + Math.min(0.18, dur * 0.6));
      vib.connect(vibGain);
      vibGain.connect(osc.frequency);

      // Wooden cello body resonances (140Hz air resonance + 280Hz top plate + warm bow cutoff)
      const chest = this.ctx.createBiquadFilter();
      chest.type = 'peaking';
      chest.frequency.value = 180;
      chest.Q.value = 1.6;
      chest.gain.value = 5;

      const bridge = this.ctx.createBiquadFilter();
      bridge.type = 'peaking';
      bridge.frequency.value = 780;
      bridge.Q.value = 1.5;
      bridge.gain.value = 3;

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(accent ? 1950 : 1400, time);
      lp.frequency.exponentialRampToValueAtTime(750, time + dur);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(amp, time + (accent ? 0.022 : 0.038));
      g.gain.setValueAtTime(amp * 0.85, time + dur * 0.8);
      g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.06);

      osc.connect(chest);
      chest.connect(bridge);
      bridge.connect(lp);
      lp.connect(g);
      this.routeToBus(g, bus, 0.42, 0);

      // Subtle rosin bow-hair attack bite
      const rosin = this.ctx.createBufferSource();
      rosin.buffer = this.noiseBuffer;
      const rbp = this.ctx.createBiquadFilter();
      rbp.type = 'bandpass';
      rbp.frequency.value = 1600;
      rbp.Q.value = 2.6;
      const rg = this.ctx.createGain();
      rg.gain.setValueAtTime(amp * 0.14, time);
      rg.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
      rosin.connect(rbp);
      rbp.connect(rg);
      rg.connect(bus);

      osc.start(time);
      vib.start(time);
      rosin.start(time);
      osc.stop(time + dur + 0.08);
      vib.stop(time + dur + 0.08);
      rosin.stop(time + 0.04);
    }
  }

  // ==================== MELODY / LEAD VOICES ====================

  private synthEdmPluckArp(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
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
      this.routeToBus(gain, bus, 0.16, 0.65);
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
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    const chanterMidi = midiNotes[0] ?? 74;
    const droneMidis = midiNotes.slice(1); // D2 + A2 + D3 Highland drone pipes!

    // 1. Authentic Highland Great Bagpipe Chanter (double-reed wave + twin nasal formants + Scottish grace note!)
    const chanter = this.ctx.createOscillator();
    if (this.reedWave) {
      chanter.setPeriodicWave(this.reedWave);
    } else {
      chanter.type = 'sawtooth';
    }

    const targetFreq = midiToFreq(chanterMidi);
    if (accent) {
      // Iconic Scottish high-G / A bagpipe grace-note ornament flick!
      chanter.frequency.setValueAtTime(midiToFreq(chanterMidi + 3), time);
      chanter.frequency.setValueAtTime(targetFreq, time + 0.022);
    } else {
      chanter.frequency.setValueAtTime(targetFreq, time);
    }

    // Subtle organic bag-air pressure shimmer
    const vib = this.ctx.createOscillator();
    const vibG = this.ctx.createGain();
    vib.frequency.value = 5.8;
    vibG.gain.value = targetFreq * 0.0035;
    vib.connect(vibG);
    vibG.connect(chanter.frequency);

    // Conical double-reed twin vocal-like formants (signature Scottish bagpipe timber!)
    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'peaking';
    f1.frequency.value = 1080;
    f1.Q.value = 3.2;
    f1.gain.value = 8;

    const f2 = this.ctx.createBiquadFilter();
    f2.type = 'peaking';
    f2.frequency.value = 2350;
    f2.Q.value = 2.6;
    f2.gain.value = 6;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 420;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3400;

    const g = this.ctx.createGain();
    // Bagpipes never drop to zero abruptly between notes — continuous windbag legato!
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + 0.014);
    g.gain.setValueAtTime(gainAmt * 0.94, time + dur * 0.9);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.045);

    chanter.connect(hp);
    hp.connect(f1);
    f1.connect(f2);
    f2.connect(lp);
    lp.connect(g);
    this.routeToBus(g, bus, 0.42, 0);

    chanter.start(time);
    vib.start(time);
    chanter.stop(time + dur + 0.06);
    vib.stop(time + dur + 0.06);

    // 2. Continuous Warm Highland D2 + A2 + D3 Drone Pipes (triggered seamlessly every bar)
    if (droneMidis.length > 0) {
      const droneDur = (60 / this.character.bpm) * 4.05;
      const droneFormant = this.ctx.createBiquadFilter();
      droneFormant.type = 'peaking';
      droneFormant.frequency.value = 640;
      droneFormant.Q.value = 2.2;
      droneFormant.gain.value = 5;

      const droneLp = this.ctx.createBiquadFilter();
      droneLp.type = 'lowpass';
      droneLp.frequency.value = 820;

      const droneGain = this.ctx.createGain();
      droneGain.gain.setValueAtTime(0.001, time);
      droneGain.gain.linearRampToValueAtTime(0.11, time + 0.14);
      droneGain.gain.setValueAtTime(0.105, time + droneDur - 0.14);
      droneGain.gain.exponentialRampToValueAtTime(0.001, time + droneDur);

      droneFormant.connect(droneLp);
      droneLp.connect(droneGain);
      this.routeToBus(droneGain, bus, 0.38, 0);

      droneMidis.forEach((dm, idx) => {
        if (!this.ctx) return;
        const dOsc = this.ctx.createOscillator();
        if (this.reedWave) {
          dOsc.setPeriodicWave(this.reedWave);
        } else {
          dOsc.type = 'sawtooth';
        }
        dOsc.frequency.setValueAtTime(midiToFreq(dm), time);
        dOsc.detune.value = idx === 0 ? -3 : idx === 1 ? 2 : 4;
        dOsc.connect(droneFormant);
        dOsc.start(time);
        dOsc.stop(time + droneDur + 0.05);
      });
    }
  }

  private synthHarpsichord(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    // Authentic Karplus-Strong quill-plucked brass-string Baroque Harpsichord!
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    for (const midi of midiNotes) {
      const buf = this.getPluckedStringBuffer('harpsichord', midi);
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;

      // Signature Baroque soundboard sparkle & thin low end
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 340;

      const presence = this.ctx.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 2800;
      presence.Q.value = 1.2;
      presence.gain.value = 4.5;

      const g = this.ctx.createGain();
      const noteLen = Math.min(0.68, Math.max(0.24, dur * 1.15));
      g.gain.setValueAtTime(amp, time);
      g.gain.setValueAtTime(amp * 0.72, time + noteLen * 0.75);
      // Abrupt authentic harpsichord felt-jack damper release!
      g.gain.exponentialRampToValueAtTime(0.001, time + noteLen);

      src.connect(hp);
      hp.connect(presence);
      presence.connect(g);
      this.routeToBus(g, bus, 0.4, 0);
      src.start(time);
      src.stop(time + noteLen + 0.02);
    }
  }

  // ==================== CHORD / HARMONY VOICES ====================

  private synthHousePiano(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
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
    this.routeToBus(g, bus, 0.16, 0.5);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midi), time);
      osc.connect(hp);
      osc.start(time);
      osc.stop(time + dur + 0.06);
    }
  }

  private synthCelticHarp(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    // Sparkling Karplus-Strong rolled Highland Celtic Harp arpeggio!
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    midiNotes.forEach((midi, idx) => {
      if (!this.ctx) return;
      const t = time + idx * 0.032; // lush rolled harp sweep
      const buf = this.getPluckedStringBuffer('harp', midi + 12);
      if (!buf) return;

      const src = this.ctx.createBufferSource();
      src.buffer = buf;

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 4400;

      const g = this.ctx.createGain();
      const ring = Math.min(1.4, Math.max(0.75, dur * 1.35));
      g.gain.setValueAtTime(amp, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + ring);

      src.connect(lp);
      lp.connect(g);
      this.routeToBus(g, bus, 0.45, 0);
      src.start(t);
      src.stop(t + ring + 0.03);
    });
  }

  private synthGrandPiano(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Authentic Acoustic Concert Grand Piano: stretched piano harmonics + felt hammer thump + concert hall!
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    const sustain = Math.min(1.45, Math.max(0.55, dur * 1.3));

    const soundboard = this.ctx.createBiquadFilter();
    soundboard.type = 'peaking';
    soundboard.frequency.value = 260;
    soundboard.Q.value = 1.1;
    soundboard.gain.value = 3.5;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(accent ? 4400 : 3000, time);
    lp.frequency.exponentialRampToValueAtTime(780, time + sustain);

    soundboard.connect(lp);
    this.routeToBus(lp, bus, 0.52, 0);

    // Subtle acoustic felt-hammer impact on chord attack
    const hammer = this.ctx.createBufferSource();
    hammer.buffer = this.noiseBuffer;
    const hlp = this.ctx.createBiquadFilter();
    hlp.type = 'lowpass';
    hlp.frequency.value = 620;
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(amp * 0.25, time);
    hg.gain.exponentialRampToValueAtTime(0.001, time + 0.022);
    hammer.connect(hlp);
    hlp.connect(hg);
    hg.connect(soundboard);
    hammer.start(time);
    hammer.stop(time + 0.028);

    // Multi-partial struck steel strings with realistic piano stretch & faster upper-partial decay
    const partials: [number, number, number][] = [
      [1.0, 0.62, 1.0],
      [2.0008, 0.26, 0.72],
      [3.0022, 0.14, 0.48],
      [4.0045, 0.07, 0.3],
    ];

    midiNotes.forEach((midi, idx) => {
      if (!this.ctx) return;
      const t = time + idx * 0.006; // organic pianist finger roll
      const f = midiToFreq(midi);
      for (const [mult, weight, decayMul] of partials) {
        if (f * mult > 7500) continue;
        const osc = this.ctx.createOscillator();
        const pg = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f * mult, t);
        if (mult === 1.0) osc.detune.value = idx % 2 === 0 ? -1.8 : 1.8;

        const pDur = Math.max(0.14, sustain * decayMul);
        pg.gain.setValueAtTime(0.001, t);
        pg.gain.linearRampToValueAtTime(amp * weight, t + 0.005);
        pg.gain.exponentialRampToValueAtTime(0.001, t + pDur);

        osc.connect(pg);
        pg.connect(soundboard);
        osc.start(t);
        osc.stop(t + pDur + 0.03);
      }
    });
  }

  // ==================== BRASS / STRINGS / ORGAN / BELLS / CHOIR ====================

  private synthCarnyxHorn(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Primal Highland Bronze Carnyx Battle Horn: deep hollow bronze roar + breathy attack!
    const bronze = this.ctx.createBiquadFilter();
    bronze.type = 'peaking';
    bronze.frequency.value = 540;
    bronze.Q.value = 2.6;
    bronze.gain.value = 7;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(340, time);
    lp.frequency.exponentialRampToValueAtTime(1350, time + 0.14);
    lp.frequency.exponentialRampToValueAtTime(620, time + dur);

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.11);
    g.gain.setValueAtTime(amp * 0.88, time + dur * 0.72);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.14);

    bronze.connect(lp);
    lp.connect(g);
    this.routeToBus(g, bus, 0.52, 0);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi - 12); // deep resonant bronze register
      const osc = this.ctx.createOscillator();
      if (this.brassWave) {
        osc.setPeriodicWave(this.brassWave);
      } else {
        osc.type = 'sawtooth';
      }
      // Authentic lip-buzz pitch scoop into the horn fundamental!
      osc.frequency.setValueAtTime(f * 0.94, time);
      osc.frequency.exponentialRampToValueAtTime(f, time + 0.09);
      osc.connect(bronze);
      osc.start(time);
      osc.stop(time + dur + 0.16);
    }

    // Breathy air blast on horn onset
    const breath = this.ctx.createBufferSource();
    breath.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 720;
    bp.Q.value = 2.0;
    const bg = this.ctx.createGain();
    bg.gain.setValueAtTime(0.001, time);
    bg.gain.linearRampToValueAtTime(amp * 0.18, time + 0.08);
    bg.gain.exponentialRampToValueAtTime(0.001, time + 0.28);
    breath.connect(bp);
    bp.connect(bg);
    this.routeToBus(bg, bus, 0.4, 0);
    breath.start(time);
    breath.stop(time + 0.3);
  }

  private synthOrchBrass(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    // Symphonic French Horns & Trombones: warm velvety bloom in a grand concert hall!
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.1;
    lp.frequency.setValueAtTime(420, time);
    lp.frequency.exponentialRampToValueAtTime(2200, time + 0.12);
    lp.frequency.exponentialRampToValueAtTime(980, time + dur);

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.085);
    g.gain.setValueAtTime(amp * 0.88, time + dur * 0.78);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.14);

    lp.connect(g);
    this.routeToBus(g, bus, 0.56, 0);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const det of [-4.5, 4.5]) {
        const osc = this.ctx.createOscillator();
        if (this.brassWave) {
          osc.setPeriodicWave(this.brassWave);
        } else {
          osc.type = 'sawtooth';
        }
        osc.frequency.setValueAtTime(f * 0.992, time);
        osc.frequency.exponentialRampToValueAtTime(f, time + 0.05);
        osc.detune.value = det;
        osc.connect(lp);
        osc.start(time);
        osc.stop(time + dur + 0.16);
      }
    }
  }

  private synthEdmBrass(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.4;
    lp.frequency.setValueAtTime(480, time);
    lp.frequency.exponentialRampToValueAtTime(3000, time + 0.045);
    lp.frequency.exponentialRampToValueAtTime(950, time + dur);

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.06);

    lp.connect(g);
    this.routeToBus(g, bus, 0.18, 0.35);

    for (const midi of midiNotes) {
      const osc = this.ctx.createOscillator();
      const targetFreq = midiToFreq(midi);
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(targetFreq * 0.985, time);
      osc.frequency.exponentialRampToValueAtTime(targetFreq, time + 0.035);
      osc.connect(lp);
      osc.start(time);
      osc.stop(time + dur + 0.08);
    }
  }

  private synthTavernFiddle(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Spirited Scottish Folk Fiddle: woody body resonances + brisk bow-rosin bite + lively Celtic vibrato!
    const amp = gainAmt / Math.sqrt(midiNotes.length);

    const body1 = this.ctx.createBiquadFilter();
    body1.type = 'peaking';
    body1.frequency.value = 520;
    body1.Q.value = 1.8;
    body1.gain.value = 5;

    const body2 = this.ctx.createBiquadFilter();
    body2.type = 'peaking';
    body2.frequency.value = 2450;
    body2.Q.value = 2.0;
    body2.gain.value = 4.5;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 280;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3900;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + (accent ? 0.018 : 0.028));
    g.gain.setValueAtTime(amp * 0.85, time + dur * 0.78);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.05);

    hp.connect(body1);
    body1.connect(body2);
    body2.connect(lp);
    lp.connect(g);
    this.routeToBus(g, bus, 0.36, 0);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      const osc = this.ctx.createOscillator();
      if (this.bowWave) {
        osc.setPeriodicWave(this.bowWave);
      } else {
        osc.type = 'sawtooth';
      }
      // Subtle folk fiddle slide-in on accented reel notes!
      if (accent) {
        osc.frequency.setValueAtTime(f * 0.965, time);
        osc.frequency.exponentialRampToValueAtTime(f, time + 0.028);
      } else {
        osc.frequency.setValueAtTime(f, time);
      }

      const vib = this.ctx.createOscillator();
      const vibG = this.ctx.createGain();
      vib.frequency.value = 6.2;
      vibG.gain.value = f * 0.0065;
      vib.connect(vibG);
      vibG.connect(osc.frequency);

      osc.connect(hp);
      osc.start(time);
      vib.start(time);
      osc.stop(time + dur + 0.07);
      vib.stop(time + dur + 0.07);
    }

    // Crisp fiddle bow rosin bite
    const rosin = this.ctx.createBufferSource();
    rosin.buffer = this.noiseBuffer;
    const rbp = this.ctx.createBiquadFilter();
    rbp.type = 'bandpass';
    rbp.frequency.value = 2800;
    rbp.Q.value = 2.5;
    const rg = this.ctx.createGain();
    rg.gain.setValueAtTime(amp * 0.18, time);
    rg.gain.exponentialRampToValueAtTime(0.001, time + 0.026);
    rosin.connect(rbp);
    rbp.connect(rg);
    rg.connect(bus);
    rosin.start(time);
    rosin.stop(time + 0.032);
  }

  private synthConcertViolins(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    accent: boolean,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Symphonic Vivaldi / Beethoven First Violins Section: 3-player ensemble + wood body + hall reverb!
    const amp = gainAmt / Math.sqrt(midiNotes.length * 2.5);

    const body = this.ctx.createBiquadFilter();
    body.type = 'peaking';
    body.frequency.value = 2550;
    body.Q.value = 1.6;
    body.gain.value = 4.5;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 380;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4400;

    const g = this.ctx.createGain();
    const atk = dur < 0.2 ? 0.016 : accent ? 0.025 : 0.045;
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + Math.min(atk, dur * 0.3));
    g.gain.setValueAtTime(amp * 0.88, time + dur * 0.8);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.07);

    hp.connect(body);
    body.connect(lp);
    lp.connect(g);
    this.routeToBus(g, bus, 0.54, 0);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const [det, vibRate] of [
        [-6, 5.4],
        [0, 5.9],
        [6, 5.1],
      ] as const) {
        const osc = this.ctx.createOscillator();
        if (this.bowWave) {
          osc.setPeriodicWave(this.bowWave);
        } else {
          osc.type = 'sawtooth';
        }
        osc.frequency.setValueAtTime(f, time);
        osc.detune.value = det;

        const vib = this.ctx.createOscillator();
        const vibG = this.ctx.createGain();
        vib.frequency.value = vibRate;
        vibG.gain.setValueAtTime(0, time);
        vibG.gain.linearRampToValueAtTime(f * 0.0055, time + Math.min(0.14, dur * 0.5));
        vib.connect(vibG);
        vibG.connect(osc.frequency);

        osc.connect(hp);
        osc.start(time);
        vib.start(time);
        osc.stop(time + dur + 0.09);
        vib.stop(time + dur + 0.09);
      }
    }
  }

  private synthEdmStrings(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 480;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4200;

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + Math.min(0.09, dur * 0.35));
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.08);

    hp.connect(lp);
    lp.connect(g);
    this.routeToBus(g, bus, 0.2, 0.45);

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const detune of [-7, 7]) {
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

  private synthPipeOrgan(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Authentic Bach Cathedral Pipe Organ: 16' + 8' + 4' + 2-2/3' Nasard mutation + pipe-mouth chiff!
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2500;

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length * 2.4);
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + 0.045);
    g.gain.setValueAtTime(amp * 0.92, time + dur * 0.85);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.22);

    lp.connect(g);
    this.routeToBus(g, bus, 0.65, 0);

    // Pipe-mouth air chiff on onset
    const chiff = this.ctx.createBufferSource();
    chiff.buffer = this.noiseBuffer;
    const cbp = this.ctx.createBiquadFilter();
    cbp.type = 'bandpass';
    cbp.frequency.value = 1800;
    cbp.Q.value = 3.0;
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.001, time);
    cg.gain.linearRampToValueAtTime(amp * 0.28, time + 0.015);
    cg.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
    chiff.connect(cbp);
    cbp.connect(cg);
    cg.connect(lp);
    chiff.start(time);
    chiff.stop(time + 0.07);

    // Drawbar organ stops: 8' fundamental, 4' octave, 2⅔' cathedral fifth mutation
    const stops: [number, number, OscillatorType][] = [
      [1, 0.72, 'triangle'],
      [2, 0.45, 'sine'],
      [3, 0.2, 'sine'],
    ];
    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      for (const [mult, w, type] of stops) {
        const osc = this.ctx.createOscillator();
        const sg = this.ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(f * mult, time);
        sg.gain.value = w;
        osc.connect(sg);
        sg.connect(lp);
        osc.start(time);
        osc.stop(time + dur + 0.24);
      }
    }
  }

  private synthCelticWarStomp(
    time: number,
    freq: number,
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Giant Highland Clan War-Drum / Standing Stone Resonance (earthy wooden membrane, NOT 808 synth!)
    const base = Math.max(52, Math.min(92, freq));
    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(base * 1.45, time);
    osc.frequency.exponentialRampToValueAtTime(base, time + 0.11);
    lp.type = 'lowpass';
    lp.frequency.value = 260;
    g.gain.setValueAtTime(gainAmt, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + Math.min(dur, 0.55));

    osc.connect(lp);
    lp.connect(g);
    this.routeToBus(g, bus, 0.45, 0);
    osc.start(time);
    osc.stop(time + 0.58);

    // Earthy stomp thump
    const thud = this.ctx.createBufferSource();
    thud.buffer = this.noiseBuffer;
    const tlp = this.ctx.createBiquadFilter();
    tlp.type = 'lowpass';
    tlp.frequency.value = 320;
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(gainAmt * 0.42, time);
    tg.gain.exponentialRampToValueAtTime(0.001, time + 0.08);
    thud.connect(tlp);
    tlp.connect(tg);
    this.routeToBus(tg, bus, 0.35, 0);
    thud.start(time);
    thud.stop(time + 0.09);
  }

  private synthCelticWhistle(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    // Airy Irish/Scottish Tin Whistle grace flourish (pure breathy flute, NOT DJ vinyl scratch!)
    const f1 = midiToFreq(midiNotes[0] ?? 79);
    const f2 = midiToFreq(midiNotes[1] ?? (midiNotes[0] ?? 79) + 2);

    const osc = this.ctx.createOscillator();
    const overtone = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    osc.type = 'sine';
    overtone.type = 'sine';
    osc.frequency.setValueAtTime(f1, time);
    osc.frequency.setValueAtTime(f2, time + dur * 0.45);
    overtone.frequency.setValueAtTime(f1 * 2, time);
    overtone.frequency.setValueAtTime(f2 * 2, time + dur * 0.45);

    const og = this.ctx.createGain();
    og.gain.value = 0.22;

    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.06);

    osc.connect(g);
    overtone.connect(og);
    og.connect(g);
    this.routeToBus(g, bus, 0.48, 0);

    // Flute air breathiness
    const air = this.ctx.createBufferSource();
    air.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f1 * 2;
    bp.Q.value = 5.0;
    const ag = this.ctx.createGain();
    ag.gain.setValueAtTime(gainAmt * 0.2, time);
    ag.gain.exponentialRampToValueAtTime(0.001, time + dur * 0.7);
    air.connect(bp);
    bp.connect(ag);
    this.routeToBus(ag, bus, 0.4, 0);

    osc.start(time);
    overtone.start(time);
    air.start(time);
    osc.stop(time + dur + 0.08);
    overtone.stop(time + dur + 0.08);
    air.stop(time + dur + 0.02);
  }

  private synthOrchBell(
    time: number,
    midi: number,
    dur: number,
    gainAmt: number,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    // Ominous Gothic Cathedral Tubular Bell (inharmonic bronze bell partials + cathedral hall!)
    const f = midiToFreq(midi);
    const tail = Math.min(2.2, Math.max(1.0, dur));
    const partials: [number, number, number][] = [
      [1.0, 0.65, 1.0],
      [2.0, 0.35, 0.78],
      [2.4, 0.25, 0.65], // minor-third bronze bell hum!
      [3.0, 0.16, 0.48],
      [4.2, 0.1, 0.32],
    ];
    for (const [ratio, w, decayMul] of partials) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f * ratio, time);
      const pDur = tail * decayMul;
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(gainAmt * w, time + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, time + pDur);
      osc.connect(g);
      this.routeToBus(g, bus, 0.62, 0);
      osc.start(time);
      osc.stop(time + pDur + 0.03);
    }
  }

  private synthSubDrop(time: number, freq: number, dur: number, gainAmt: number, bus: GainNode): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const clampedFreq = Math.max(38, Math.min(72, freq));
    osc.frequency.setValueAtTime(clampedFreq * 1.38, time);
    osc.frequency.exponentialRampToValueAtTime(clampedFreq, time + 0.14);
    gain.gain.setValueAtTime(gainAmt, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + Math.min(dur, 0.6));
    osc.connect(gain);
    gain.connect(bus);
    osc.start(time);
    osc.stop(time + Math.min(dur, 0.64));
  }

  private synthFxSweep(time: number, dur: number, gainAmt: number, bus: GainNode): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 4.8;
    bp.frequency.setValueAtTime(850, time);
    bp.frequency.exponentialRampToValueAtTime(2600, time + dur * 0.5);
    bp.frequency.exponentialRampToValueAtTime(550, time + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(gainAmt, time + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(bus);
    src.start(time);
    src.stop(time + dur + 0.02);
  }

  private synthChoir(
    time: number,
    midiNotes: number[],
    dur: number,
    gainAmt: number,
    charId: CharacterId,
    bus: GainNode,
  ): void {
    if (!this.ctx) return;
    // 3-Formant Vocal Tract Choir:
    //  - Scottish Bard: hearty baritone "OH" Gaelic tavern chant
    //  - Classical Maestro: soaring cathedral SATB "AAH" Requiem opera chorus
    //  - EDM Club: crisp robotic formant vocoder
    const formants: [number, number, number] =
      charId === 'scottish_bard'
        ? [520, 1020, 2400] // rich hearty male "OH"
        : charId === 'classical_maestro'
          ? [680, 1180, 2650] // dramatic cathedral "AAH"
          : [740, 1850, 2850]; // crisp electronic vocoder

    const g = this.ctx.createGain();
    const amp = gainAmt / Math.sqrt(midiNotes.length);
    const atk = charId === 'edm_club' ? 0.04 : 0.14;
    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(amp, time + Math.min(atk, dur * 0.35));
    g.gain.setValueAtTime(amp * 0.88, time + dur * 0.78);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur + 0.16);

    const revW = charId === 'edm_club' ? 0.2 : 0.6;
    const delW = charId === 'edm_club' ? 0.45 : 0;
    this.routeToBus(g, bus, revW, delW);

    const filters = formants.map((hz, idx) => {
      const f = this.ctx!.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = hz;
      f.Q.value = idx === 0 ? 4.2 : idx === 1 ? 4.8 : 5.5;
      const fg = this.ctx!.createGain();
      fg.gain.value = idx === 0 ? 1.0 : idx === 1 ? 0.7 : 0.35;
      f.connect(fg);
      fg.connect(g);
      return f;
    });

    for (const midi of midiNotes) {
      const f = midiToFreq(midi);
      const voices = charId === 'edm_club' ? [0] : [-5, 5];
      for (const det of voices) {
        const osc = this.ctx.createOscillator();
        if (charId === 'edm_club') {
          osc.type = 'sawtooth';
        } else if (this.bowWave) {
          osc.setPeriodicWave(this.bowWave);
        } else {
          osc.type = 'triangle';
        }
        osc.frequency.setValueAtTime(f, time);
        osc.detune.value = det;

        if (charId !== 'edm_club') {
          const vib = this.ctx.createOscillator();
          const vg = this.ctx.createGain();
          vib.frequency.value = 5.3;
          vg.gain.value = f * 0.006;
          vib.connect(vg);
          vg.connect(osc.frequency);
          vib.start(time);
          vib.stop(time + dur + 0.18);
        }

        for (const flt of filters) {
          osc.connect(flt);
        }
        osc.start(time);
        osc.stop(time + dur + 0.18);
      }
    }
  }

  // ==================== ACTIVE COMBAT & UI SFX ====================

  public playBeatActionSfx(grade: BeatGrade, kind: 'strike' | 'dash' | 'drop'): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const snap = this.getRhythmSnapshot();
    const chord = this.character.chords[snap.barIndex % this.character.chords.length];
    const charId = this.character.id;

    if (kind === 'drop') {
      const notes = [...chord.notes, chord.notes[0] + 12];
      if (charId === 'scottish_bard') {
        this.synthCelticWarStomp(now, midiToFreq(chord.root), 0.7, 0.85, this.sfxBus);
        this.synthCarnyxHorn(now, [chord.root + 12, chord.root + 19], 0.9, 0.42, this.sfxBus);
      } else if (charId === 'classical_maestro') {
        this.synthTimpani(now, midiToFreq(chord.root), 0.85, true, this.sfxBus);
        this.synthGrandPiano(now, notes, 0.9, 0.42, true, this.sfxBus);
      } else {
        for (const midi of notes) {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(midiToFreq(midi), now);
          g.gain.setValueAtTime(0.11, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
          osc.connect(g);
          g.connect(this.sfxBus);
          osc.start(now);
          osc.stop(now + 0.68);
        }
        this.synthClubKick(now, 0.85, true, this.sfxBus);
      }
      return;
    }

    if (grade === 'MISS') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(155, now);
      osc.frequency.exponentialRampToValueAtTime(84, now + 0.1);
      g.gain.setValueAtTime(0.18, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.12);
      return;
    }

    // Theme-matched on-beat accent chime (harp/lute pluck for Callum, piano/bell for Valerius, synth ping for Vesper)
    const root = chord.notes[grade === 'PERFECT' ? 2 : 0] + (kind === 'strike' ? 12 : 0);
    const notes = grade === 'PERFECT' ? [root, root + 7] : [root];
    if (charId === 'scottish_bard' && kind === 'strike') {
      this.synthCelticHarp(now, notes.map((n) => n - 12), 0.25, grade === 'PERFECT' ? 0.36 : 0.24, this.sfxBus);
      return;
    }
    if (charId === 'classical_maestro' && kind === 'strike') {
      this.synthHarpsichord(now, notes, 0.22, grade === 'PERFECT' ? 0.32 : 0.2, this.sfxBus);
      return;
    }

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
    g.gain.setValueAtTime(0.08, now);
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
    if (this.character.id === 'scottish_bard') {
      this.synthCelticHarp(now, chord.notes.slice(0, 4), 0.7, 0.45, this.sfxBus);
      return;
    }
    if (this.character.id === 'classical_maestro') {
      this.synthGrandPiano(now, chord.notes.slice(0, 4), 0.8, 0.42, true, this.sfxBus);
      return;
    }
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

  /**
   * Generates a warm stereo acoustic hall / stone tavern impulse response
   * for ConvolverNode so classical & Celtic instruments sound genuinely acoustic!
   */
  private createReverbImpulse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i += 1) {
        const env = Math.pow(1 - i / length, decay);
        const white = Math.random() * 2 - 1;
        // Progressive air-absorption damping over time
        lp = lp * 0.45 + white * 0.55;
        data[i] = lp * env * 0.6;
      }
    }
    return impulse;
  }
}
