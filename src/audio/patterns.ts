import type { ChordSpec, InstrumentId } from '../game/types';

export type StepArticulation =
  | 'drum_kick'
  | 'drum_snare'
  | 'drum_hat'
  | 'drum_hat_open'
  | 'drum_tom'
  | 'drum_crash'
  | 'slap_bass'
  | 'arp_lead'
  | 'keytar_chord'
  | 'brass_stab'
  | 'disco_string'
  | 'sub_drop'
  | 'vinyl_scratch'
  | 'vocoder_chord';

export interface PatternNoteEvent {
  midiNotes: number[];
  velocity: number;
  accent: boolean;
  durationSteps: number;
  articulation: StepArticulation;
  triggersWeapon: boolean;
}

/**
 * Pure 16th-note pattern evaluator for every instrument across levels 1..5.
 * Each level adds genuine musical richness (syncopation, harmony, fills, solos)
 * while staying locked to the active chord progression.
 */
export function evaluateInstrumentStep(
  instrumentId: InstrumentId,
  level: number,
  stepInPhrase: number, // 0..63
  chord: ChordSpec,
  feverActive: boolean,
): PatternNoteEvent[] {
  const effectiveLevel = feverActive ? 5 : Math.max(1, Math.min(5, level));
  const stepInBar = stepInPhrase % 16; // 0..15
  const barIndex = Math.floor(stepInPhrase / 16); // 0..3
  const events: PatternNoteEvent[] = [];

  switch (instrumentId) {
    case 'drums': {
      // Lv 1: 4-on-the-floor kick
      if (stepInBar % 4 === 0) {
        events.push({
          midiNotes: [36],
          velocity: stepInBar === 0 ? 1.0 : 0.88,
          accent: stepInBar === 0,
          durationSteps: 2,
          articulation: 'drum_kick',
          triggersWeapon: true,
        });
      }
      // Lv 2+: Snappy clap-snare on beats 2 & 4
      if (effectiveLevel >= 2 && (stepInBar === 4 || stepInBar === 12)) {
        events.push({
          midiNotes: [38],
          velocity: 0.95,
          accent: true,
          durationSteps: 2,
          articulation: 'drum_snare',
          triggersWeapon: true,
        });
      }
      // Lv 3+: Driving off-beat open disco hi-hat & closed hats
      if (effectiveLevel >= 3) {
        if (stepInBar % 4 === 2) {
          events.push({
            midiNotes: [46],
            velocity: 0.65,
            accent: false,
            durationSteps: 1.5,
            articulation: 'drum_hat_open',
            triggersWeapon: effectiveLevel >= 4,
          });
        } else if (effectiveLevel >= 4 && stepInBar % 2 === 1) {
          events.push({
            midiNotes: [42],
            velocity: 0.42,
            accent: false,
            durationSteps: 0.5,
            articulation: 'drum_hat',
            triggersWeapon: false,
          });
        }
      }
      // Lv 4+: Funky bar-end tom fills
      if (effectiveLevel >= 4 && barIndex === 3 && (stepInBar === 13 || stepInBar === 14 || stepInBar === 15)) {
        const tomMidi = stepInBar === 13 ? 50 : stepInBar === 14 ? 47 : 43;
        events.push({
          midiNotes: [tomMidi],
          velocity: 0.85,
          accent: stepInBar === 15,
          durationSteps: 1,
          articulation: 'drum_tom',
          triggersWeapon: true,
        });
      }
      // Lv 5: Bar 0 downbeat crash
      if (effectiveLevel >= 5 && stepInPhrase === 0) {
        events.push({
          midiNotes: [49],
          velocity: 0.8,
          accent: true,
          durationSteps: 8,
          articulation: 'drum_crash',
          triggersWeapon: false,
        });
      }
      break;
    }

    case 'bass': {
      const root = chord.root;
      const octave = root + 12;
      const fifth = root + 7;
      const minorSeventh = root + 10;

      // Classic disco-funk octave & syncopated slap patterns
      if (effectiveLevel === 1) {
        if (stepInBar === 0 || stepInBar === 8) {
          events.push({
            midiNotes: [root],
            velocity: 0.9,
            accent: stepInBar === 0,
            durationSteps: 3,
            articulation: 'slap_bass',
            triggersWeapon: true,
          });
        }
      } else if (effectiveLevel === 2) {
        const map: Record<number, { note: number; acc: boolean }> = {
          0: { note: root, acc: true },
          6: { note: octave, acc: false },
          8: { note: root, acc: true },
          14: { note: fifth, acc: false },
        };
        const hit = map[stepInBar];
        if (hit) {
          events.push({
            midiNotes: [hit.note],
            velocity: hit.acc ? 0.95 : 0.8,
            accent: hit.acc,
            durationSteps: 2,
            articulation: 'slap_bass',
            triggersWeapon: true,
          });
        }
      } else if (effectiveLevel === 3) {
        const map: Record<number, { note: number; acc: boolean }> = {
          0: { note: root, acc: true },
          2: { note: octave, acc: false },
          6: { note: root, acc: false },
          8: { note: fifth, acc: true },
          10: { note: octave, acc: false },
          14: { note: minorSeventh, acc: false },
        };
        const hit = map[stepInBar];
        if (hit) {
          events.push({
            midiNotes: [hit.note],
            velocity: hit.acc ? 0.95 : 0.78,
            accent: hit.acc,
            durationSteps: 1.8,
            articulation: 'slap_bass',
            triggersWeapon: true,
          });
        }
      } else {
        // Lv 4 & 5: Full Bootsy/Daft-Punk disco slap groove!
        const map: Record<number, { note: number; acc: boolean; fire: boolean }> = {
          0: { note: root, acc: true, fire: true },
          2: { note: octave, acc: false, fire: true },
          3: { note: root, acc: false, fire: false },
          6: { note: octave, acc: true, fire: true },
          8: { note: root, acc: true, fire: true },
          10: { note: fifth, acc: false, fire: true },
          12: { note: minorSeventh, acc: false, fire: effectiveLevel >= 5 },
          14: { note: octave, acc: true, fire: true },
          15: { note: root + (barIndex === 3 ? 11 : 5), acc: false, fire: false },
        };
        const hit = map[stepInBar];
        if (hit) {
          events.push({
            midiNotes: effectiveLevel >= 5 && hit.acc ? [hit.note, hit.note - 12] : [hit.note],
            velocity: hit.acc ? 1.0 : 0.78,
            accent: hit.acc,
            durationSteps: 1.4,
            articulation: 'slap_bass',
            triggersWeapon: hit.fire,
          });
        }
      }
      break;
    }

    case 'synth': {
      const tones = chord.notes;
      // Lv 1: Quarter-note glowing arp
      // Lv 2: 8th-note climbing arp
      // Lv 3: 8th-note syncopated + octave
      // Lv 4-5: 16th-note shimmering synthwave cascade
      const stride = effectiveLevel === 1 ? 4 : effectiveLevel <= 3 ? 2 : 1;
      if (stepInBar % stride === 0) {
        // Leave occasional breathing space on Lv4 so it grooves rather than machine-guns
        if (effectiveLevel === 4 && (stepInBar === 5 || stepInBar === 13)) {
          break;
        }
        const idx = Math.floor(stepInPhrase / stride) % tones.length;
        const octaveLift =
          effectiveLevel >= 2 && (Math.floor(stepInBar / 4) % 2 === 1 || stepInBar >= 12) ? 12 : 0;
        const mainNote = tones[idx] + octaveLift;
        const fire =
          effectiveLevel <= 3 || stepInBar % 2 === 0 || (effectiveLevel === 5 && stepInBar % 4 === 3);

        events.push({
          midiNotes: effectiveLevel >= 5 && stepInBar % 4 === 0 ? [mainNote, mainNote + 7] : [mainNote],
          velocity: stepInBar % 4 === 0 ? 0.82 : 0.64,
          accent: stepInBar % 4 === 0,
          durationSteps: stride === 1 ? 1.1 : 1.8,
          articulation: 'arp_lead',
          triggersWeapon: fire,
        });
      }
      break;
    }

    case 'keytar': {
      // Classic Nile Rodgers / disco rhythm guitar & keytar off-beat chord stabs
      const voicing =
        effectiveLevel >= 2 ? chord.notes.slice(0, 4) : chord.notes.slice(0, 3);
      const stabSteps =
        effectiveLevel === 1
          ? [2, 10]
          : effectiveLevel === 2
            ? [2, 6, 10, 14]
            : effectiveLevel === 3
              ? [0, 2, 6, 10, 14]
              : [0, 2, 3, 6, 10, 11, 14];

      if (stabSteps.includes(stepInBar)) {
        const accent = stepInBar === 2 || stepInBar === 10 || (effectiveLevel >= 5 && stepInBar === 0);
        const notes = effectiveLevel >= 5 && accent ? [...voicing, voicing[0] + 12] : voicing;
        events.push({
          midiNotes: notes,
          velocity: accent ? 0.85 : 0.62,
          accent,
          durationSteps: stepInBar === 3 || stepInBar === 11 ? 0.7 : 1.5,
          articulation: 'keytar_chord',
          triggersWeapon: stepInBar !== 3 && stepInBar !== 11,
        });
      }
      break;
    }

    case 'brass': {
      const topTriad = [chord.notes[0], chord.notes[2], chord.notes[3] ?? chord.notes[1] + 12];
      const hitMap: Record<number, boolean> =
        effectiveLevel === 1
          ? { 0: true }
          : effectiveLevel === 2
            ? { 0: true, 12: true }
            : effectiveLevel === 3
              ? { 0: true, 6: true, 12: true }
              : { 0: true, 3: true, 6: true, 12: true, 14: barIndex % 2 === 1 };

      if (hitMap[stepInBar]) {
        const accent = stepInBar === 0 || stepInBar === 12;
        events.push({
          midiNotes: effectiveLevel >= 4 ? [...topTriad, topTriad[0] + 12] : topTriad,
          velocity: accent ? 0.92 : 0.75,
          accent,
          durationSteps: stepInBar === 0 ? 3.5 : 1.6,
          articulation: 'brass_stab',
          triggersWeapon: true,
        });
      }
      break;
    }

    case 'strings': {
      // Sweeping Philadelphia disco violins!
      const highNotes = chord.notes.map((n) => n + 12);
      if (effectiveLevel === 1) {
        if (stepInBar === 0) {
          events.push({
            midiNotes: [highNotes[2], highNotes[4] ?? highNotes[0] + 12],
            velocity: 0.62,
            accent: true,
            durationSteps: 14,
            articulation: 'disco_string',
            triggersWeapon: true,
          });
        }
      } else if (effectiveLevel <= 3) {
        if (stepInBar === 0 || stepInBar === 8) {
          const noteA = stepInBar === 0 ? highNotes[2] : highNotes[3] ?? highNotes[1];
          const noteB = stepInBar === 0 ? highNotes[4] ?? highNotes[0] + 12 : highNotes[2] + 12;
          events.push({
            midiNotes: [noteA, noteB],
            velocity: 0.72,
            accent: stepInBar === 0,
            durationSteps: 7,
            articulation: 'disco_string',
            triggersWeapon: true,
          });
        }
      } else {
        // Lv 4-5: Soaring disco run on steps 0, 4, 8, 12, 14
        const runSteps: Record<number, number> = {
          0: highNotes[0],
          4: highNotes[1],
          8: highNotes[2],
          12: highNotes[3] ?? highNotes[2] + 3,
          14: highNotes[4] ?? highNotes[0] + 12,
        };
        const note = runSteps[stepInBar];
        if (note !== undefined) {
          events.push({
            midiNotes: effectiveLevel >= 5 ? [note, note - 12] : [note],
            velocity: stepInBar === 0 || stepInBar === 14 ? 0.8 : 0.65,
            accent: stepInBar === 0 || stepInBar === 14,
            durationSteps: stepInBar >= 12 ? 2 : 3.5,
            articulation: 'disco_string',
            triggersWeapon: stepInBar % 4 === 0,
          });
        }
      }
      break;
    }

    case 'turntable': {
      // 808 sub-drop on bar downbeats + DJ vinyl scratch turnaround
      const dropBar = effectiveLevel >= 3 ? true : barIndex % 2 === 0;
      if (stepInBar === 0 && dropBar) {
        events.push({
          midiNotes: [chord.root - 12],
          velocity: 1.0,
          accent: true,
          durationSteps: 6,
          articulation: 'sub_drop',
          triggersWeapon: true,
        });
      }
      if (effectiveLevel >= 2 && (stepInBar === 14 || (effectiveLevel >= 4 && stepInBar === 7))) {
        events.push({
          midiNotes: [60],
          velocity: 0.75,
          accent: stepInBar === 14,
          durationSteps: 1.5,
          articulation: 'vinyl_scratch',
          triggersWeapon: effectiveLevel >= 4,
        });
      }
      break;
    }

    case 'vocoder': {
      // Daft-Punk style formant robotic choir phrases
      const chordVoicing = chord.notes.slice(0, 4);
      const triggerSteps =
        effectiveLevel === 1
          ? [0]
          : effectiveLevel === 2
            ? [0, 8]
            : effectiveLevel === 3
              ? [0, 6, 12]
              : [0, 4, 8, 12];

      if (triggerSteps.includes(stepInBar)) {
        events.push({
          midiNotes: chordVoicing,
          velocity: stepInBar === 0 ? 0.85 : 0.68,
          accent: stepInBar === 0,
          durationSteps: effectiveLevel <= 2 ? 6 : 3.5,
          articulation: 'vocoder_chord',
          triggersWeapon: true,
        });
      }
      break;
    }
  }

  return events;
}
