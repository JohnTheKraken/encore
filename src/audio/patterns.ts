import type { CharacterId, ChordSpec, InstrumentId } from '../game/types';

export type StepArticulation =
  | 'drum_kick'
  | 'drum_snare'
  | 'drum_hat'
  | 'drum_hat_open'
  | 'drum_tom'
  | 'drum_crash'
  | 'bass_line'
  | 'melody_lead'
  | 'chord_stab'
  | 'brass_hit'
  | 'string_line'
  | 'sub_drop'
  | 'fx_sweep'
  | 'choir_pad';

export interface PatternNoteEvent {
  midiNotes: number[];
  velocity: number;
  accent: boolean;
  durationSteps: number;
  articulation: StepArticulation;
  triggersWeapon: boolean;
}

/**
 * Pure 16th-note musical pattern evaluator tailored per Character Theme
 * (EDM Club, Scottish Highland Bard, Classical Storm Composer).
 * Every voice strictly sticks to consonant chord tones & clean registers so
 * instruments layer harmonically with zero clashing.
 */
export function evaluateInstrumentStep(
  characterId: CharacterId,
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
      // Primary downbeat pulse (kick / bodhran / tuned timpani root!)
      const kickMidi = characterId === 'classical_maestro' ? chord.root : 36;
      const kickSteps =
        characterId === 'scottish_bard'
          ? effectiveLevel >= 2
            ? [0, 4, 6, 8, 12] // Driving Scottish reel/bodhran bounce!
            : [0, 4, 8, 12]
          : [0, 4, 8, 12];

      if (kickSteps.includes(stepInBar)) {
        events.push({
          midiNotes: [kickMidi],
          velocity: stepInBar === 0 ? 1.0 : stepInBar === 6 ? 0.72 : 0.86,
          accent: stepInBar === 0 || (characterId === 'classical_maestro' && stepInBar === 8),
          durationSteps: characterId === 'classical_maestro' ? 3 : 2,
          articulation: 'drum_kick',
          triggersWeapon: stepInBar % 4 === 0,
        });
      }

      // Lv 2+: Snare / tipper rim / concert snare on 2 & 4
      if (effectiveLevel >= 2 && (stepInBar === 4 || stepInBar === 12)) {
        events.push({
          midiNotes: [characterId === 'classical_maestro' ? chord.root + 7 : 38],
          velocity: 0.9,
          accent: true,
          durationSteps: 2,
          articulation: 'drum_snare',
          triggersWeapon: true,
        });
      }

      // Lv 3+: Hats / tambourine / cymbal shimmer
      if (effectiveLevel >= 3) {
        if (stepInBar % 4 === 2) {
          events.push({
            midiNotes: [46],
            velocity: 0.58,
            accent: false,
            durationSteps: 1.4,
            articulation: 'drum_hat_open',
            triggersWeapon: effectiveLevel >= 4,
          });
        } else if (effectiveLevel >= 4 && stepInBar % 2 === 1) {
          events.push({
            midiNotes: [42],
            velocity: 0.34,
            accent: false,
            durationSteps: 0.5,
            articulation: 'drum_hat',
            triggersWeapon: false,
          });
        }
      }

      // Lv 4+: Bar-4 dramatic drum fill / timpani roll
      if (effectiveLevel >= 4 && barIndex === 3 && (stepInBar === 13 || stepInBar === 14 || stepInBar === 15)) {
        const tomMidi =
          characterId === 'classical_maestro'
            ? stepInBar === 15
              ? chord.root + 7
              : chord.root
            : stepInBar === 13
              ? 50
              : stepInBar === 14
                ? 47
                : 43;
        events.push({
          midiNotes: [tomMidi],
          velocity: 0.85,
          accent: stepInBar === 15,
          durationSteps: 1,
          articulation: 'drum_tom',
          triggersWeapon: true,
        });
      }

      // Lv 5: Phrase downbeat crash
      if (effectiveLevel >= 5 && stepInPhrase === 0) {
        events.push({
          midiNotes: [49],
          velocity: 0.72,
          accent: true,
          durationSteps: 8,
          articulation: 'drum_crash',
          triggersWeapon: false,
        });
      }
      break;
    }

    case 'bass': {
      // EDM Acid Sub / Scottish Celtic Lute / Classical Storm Solo Cello
      const root = chord.root;
      const fifth = root + 7;
      const octave = root + 12;

      if (characterId === 'classical_maestro') {
        // Relentless Baroque 8th-note Storm Cello ostinato!
        const stride = effectiveLevel === 1 ? 4 : 2;
        if (stepInBar % stride === 0) {
          const seq = [root, root, fifth, root, octave, fifth, root, fifth];
          const note = seq[Math.floor(stepInBar / 2) % seq.length];
          events.push({
            midiNotes: [note],
            velocity: stepInBar % 4 === 0 ? 0.92 : 0.74,
            accent: stepInBar === 0 || stepInBar === 8,
            durationSteps: stride === 4 ? 3.2 : 1.7,
            articulation: 'bass_line',
            triggersWeapon: effectiveLevel <= 2 || stepInBar % 4 === 0 || (effectiveLevel >= 4 && stepInBar % 4 === 2),
          });
        }
      } else if (characterId === 'scottish_bard') {
        // Warm plucked Celtic Lute alternating root / fifth / octave tavern bounce
        const pattern: Record<number, { note: number; acc: boolean; fire: boolean }> =
          effectiveLevel === 1
            ? { 0: { note: root, acc: true, fire: true }, 8: { note: fifth, acc: false, fire: true } }
            : effectiveLevel === 2
              ? {
                  0: { note: root, acc: true, fire: true },
                  4: { note: fifth, acc: false, fire: false },
                  8: { note: octave, acc: true, fire: true },
                  12: { note: fifth, acc: false, fire: true },
                }
              : {
                  0: { note: root, acc: true, fire: true },
                  4: { note: fifth, acc: false, fire: true },
                  6: { note: octave, acc: false, fire: false },
                  8: { note: root, acc: true, fire: true },
                  10: { note: fifth, acc: false, fire: effectiveLevel >= 4 },
                  12: { note: octave, acc: false, fire: true },
                  14: { note: fifth, acc: false, fire: false },
                };
        const hit = pattern[stepInBar];
        if (hit) {
          events.push({
            midiNotes: effectiveLevel >= 5 && hit.acc ? [hit.note, hit.note + 12] : [hit.note],
            velocity: hit.acc ? 0.92 : 0.76,
            accent: hit.acc,
            durationSteps: 2.2,
            articulation: 'bass_line',
            triggersWeapon: hit.fire,
          });
        }
      } else {
        // EDM Club pumping sidechained off-beat octave bass
        const pattern: Record<number, { note: number; acc: boolean; fire: boolean }> =
          effectiveLevel === 1
            ? { 2: { note: root, acc: true, fire: true }, 10: { note: root, acc: true, fire: true } }
            : effectiveLevel === 2
              ? {
                  2: { note: root, acc: true, fire: true },
                  6: { note: octave, acc: false, fire: true },
                  10: { note: root, acc: true, fire: true },
                  14: { note: fifth, acc: false, fire: true },
                }
              : {
                  0: { note: root, acc: false, fire: false },
                  2: { note: octave, acc: true, fire: true },
                  6: { note: root, acc: false, fire: true },
                  8: { note: root, acc: false, fire: false },
                  10: { note: octave, acc: true, fire: true },
                  12: { note: fifth, acc: false, fire: effectiveLevel >= 4 },
                  14: { note: octave, acc: true, fire: true },
                };
        const hit = pattern[stepInBar];
        if (hit) {
          events.push({
            midiNotes: [hit.note],
            velocity: hit.acc ? 0.94 : 0.76,
            accent: hit.acc,
            durationSteps: 1.7,
            articulation: 'bass_line',
            triggersWeapon: hit.fire,
          });
        }
      }
      break;
    }

    case 'synth': {
      // EDM Pluck Arp / Scottish Highland Bagpipes / Classical Baroque Harpsichord
      const tones = chord.notes; // Strictly clean consonant chord tones!
      if (characterId === 'scottish_bard') {
        // Iconic Scottish Bagpipes: lilting pentatonic chanter melody over D Dorian!
        // D5=74, E5=76, F5=77, G5=79, A5=81 (always consonant with D-A drone & Dm-C-G-Dm!)
        const reelMelody: number[][] = [
          [74, 76, 77, 79, 81, 79, 77, 76], // Bar 0 (Dm)
          [72, 74, 76, 79, 76, 74, 72, 74], // Bar 1 (C)
          [74, 79, 81, 79, 74, 71, 74, 79], // Bar 2 (G)
          [77, 76, 74, 72, 74, 76, 74, 69], // Bar 3 (Dm resolve)
        ];
        const barNotes = reelMelody[barIndex % reelMelody.length];
        const stride = effectiveLevel === 1 ? 4 : effectiveLevel <= 3 ? 2 : 1;
        if (stepInBar % stride === 0) {
          const idx = Math.floor(stepInBar / 2) % barNotes.length;
          const note = barNotes[idx] + (effectiveLevel >= 5 && stepInBar % 4 === 3 ? 0 : 0);
          // On bar downbeats, include subtle low D drone cue via extra velocity/accent
          const fire = effectiveLevel <= 3 || stepInBar % 2 === 0;
          events.push({
            midiNotes: stepInBar === 0 ? [note, 50, 57] : [note],
            velocity: stepInBar % 4 === 0 ? 0.78 : 0.62,
            accent: stepInBar === 0,
            durationSteps: stride === 1 ? 1.1 : 1.9,
            articulation: 'melody_lead',
            triggersWeapon: fire,
          });
        }
      } else if (characterId === 'classical_maestro') {
        // Blistering Beethoven / Vivaldi Baroque Harpsichord arpeggio (0-1-2-3-2-1-2-3)
        const patternIdx = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 1, 0, 2];
        const stride = effectiveLevel === 1 ? 4 : effectiveLevel <= 3 ? 2 : 1;
        if (stepInBar % stride === 0) {
          const tone = tones[patternIdx[stepInBar % patternIdx.length] % tones.length] + 12;
          const fire = effectiveLevel <= 3 || stepInBar % 2 === 0;
          events.push({
            midiNotes: [tone],
            velocity: stepInBar % 4 === 0 ? 0.8 : 0.62,
            accent: stepInBar % 4 === 0,
            durationSteps: stride === 1 ? 0.95 : 1.6,
            articulation: 'melody_lead',
            triggersWeapon: fire,
          });
        }
      } else {
        // EDM Club clean plucky chord-tone arpeggiator (strictly consonant!)
        const arpOrder = [0, 1, 2, 3, 2, 1, 0, 2];
        const stride = effectiveLevel === 1 ? 4 : effectiveLevel <= 3 ? 2 : 1;
        if (stepInBar % stride === 0) {
          if (effectiveLevel === 4 && (stepInBar === 5 || stepInBar === 13)) break;
          const tone = tones[arpOrder[Math.floor(stepInBar / stride) % arpOrder.length] % tones.length] + 12;
          const fire = effectiveLevel <= 3 || stepInBar % 2 === 0;
          events.push({
            midiNotes: [tone],
            velocity: stepInBar % 4 === 0 ? 0.78 : 0.6,
            accent: stepInBar % 4 === 0,
            durationSteps: stride === 1 ? 0.9 : 1.5,
            articulation: 'melody_lead',
            triggersWeapon: fire,
          });
        }
      }
      break;
    }

    case 'keytar': {
      // EDM House Piano / Scottish Highland Harp / Classical Concert Grand Piano
      const triad = chord.notes.slice(0, 3);
      const full = chord.notes.slice(0, 4);
      const stabSteps =
        characterId === 'classical_maestro'
          ? effectiveLevel === 1
            ? [0, 8]
            : effectiveLevel === 2
              ? [0, 6, 8, 14]
              : [0, 4, 6, 8, 12, 14]
          : effectiveLevel === 1
            ? [2, 10]
            : effectiveLevel === 2
              ? [2, 6, 10, 14]
              : [0, 2, 6, 10, 14];

      if (stabSteps.includes(stepInBar)) {
        const accent = stepInBar === 0 || stepInBar === 2 || stepInBar === 10;
        events.push({
          midiNotes: effectiveLevel >= 3 ? full : triad,
          velocity: accent ? 0.8 : 0.62,
          accent,
          durationSteps: characterId === 'scottish_bard' ? 3.0 : 1.7,
          articulation: 'chord_stab',
          triggersWeapon: true,
        });
      }
      break;
    }

    case 'brass': {
      // EDM Festival Brass / Highland Carnyx Horn / Symphonic French Horns
      const hornVoicing =
        characterId === 'scottish_bard'
          ? [chord.notes[0], chord.notes[0] + 7] // Pure open-fifth Celtic horn!
          : [chord.notes[0], chord.notes[2], chord.notes[3] ?? chord.notes[0] + 12];

      const hitMap: Record<number, boolean> =
        effectiveLevel === 1
          ? { 0: true }
          : effectiveLevel === 2
            ? { 0: true, 12: true }
            : effectiveLevel === 3
              ? { 0: true, 6: true, 12: true }
              : { 0: true, 4: barIndex % 2 === 1, 8: true, 12: true };

      if (hitMap[stepInBar]) {
        const accent = stepInBar === 0 || stepInBar === 12;
        events.push({
          midiNotes: hornVoicing,
          velocity: accent ? 0.88 : 0.72,
          accent,
          durationSteps: stepInBar === 0 ? 3.5 : 1.8,
          articulation: 'brass_hit',
          triggersWeapon: true,
        });
      }
      break;
    }

    case 'strings': {
      // EDM Trance Strings / Scottish Tavern Fiddle / Classical Storm First Violins
      const highNotes = chord.notes.map((n) => n + 12);
      if (effectiveLevel === 1) {
        if (stepInBar === 0) {
          events.push({
            midiNotes: [highNotes[2]],
            velocity: 0.62,
            accent: true,
            durationSteps: 14,
            articulation: 'string_line',
            triggersWeapon: true,
          });
        }
      } else if (effectiveLevel <= 3) {
        if (stepInBar === 0 || stepInBar === 8) {
          const note = stepInBar === 0 ? highNotes[2] : highNotes[3] ?? highNotes[1];
          events.push({
            midiNotes: [note],
            velocity: 0.7,
            accent: stepInBar === 0,
            durationSteps: 7,
            articulation: 'string_line',
            triggersWeapon: true,
          });
        }
      } else {
        const runMap: Record<number, number> = {
          0: highNotes[0],
          4: highNotes[1],
          8: highNotes[2],
          12: highNotes[3] ?? highNotes[0] + 12,
          14: highNotes[2],
        };
        const note = runMap[stepInBar];
        if (note !== undefined) {
          events.push({
            midiNotes: [note],
            velocity: stepInBar === 0 || stepInBar === 12 ? 0.76 : 0.62,
            accent: stepInBar === 0,
            durationSteps: stepInBar >= 12 ? 2 : 3.5,
            articulation: 'string_line',
            triggersWeapon: stepInBar % 4 === 0,
          });
        }
      }
      break;
    }

    case 'turntable': {
      // EDM 808 Vinyl / Highland Standing Stone Stomp / Cathedral Pipe Organ
      const dropBar = effectiveLevel >= 3 ? true : barIndex % 2 === 0;
      if (stepInBar === 0 && dropBar) {
        events.push({
          midiNotes:
            characterId === 'classical_maestro'
              ? [chord.root, chord.root + 7, chord.notes[0]]
              : [chord.root - 12],
          velocity: 0.95,
          accent: true,
          durationSteps: characterId === 'classical_maestro' ? 12 : 6,
          articulation: 'sub_drop',
          triggersWeapon: true,
        });
      }
      if (effectiveLevel >= 2 && (stepInBar === 14 || (effectiveLevel >= 4 && stepInBar === 7))) {
        events.push({
          midiNotes: [60],
          velocity: 0.62,
          accent: stepInBar === 14,
          durationSteps: 1.5,
          articulation: 'fx_sweep',
          triggersWeapon: effectiveLevel >= 4,
        });
      }
      break;
    }

    case 'vocoder': {
      // EDM Vocoder / Gaelic Tavern Choir / Dramatic Opera Choir
      // Strictly clean root + fifth + third (never harsh extensions!)
      const voicing = [chord.notes[0], chord.notes[1], chord.notes[2]];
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
          midiNotes: voicing,
          velocity: stepInBar === 0 ? 0.78 : 0.62,
          accent: stepInBar === 0,
          durationSteps: effectiveLevel <= 2 ? 7 : 3.6,
          articulation: 'choir_pad',
          triggersWeapon: true,
        });
      }
      break;
    }
  }

  return events;
}
