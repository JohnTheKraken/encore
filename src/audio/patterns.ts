import type { CharacterId, ChordSpec, InstrumentId } from '../game/types';

export type StepArticulation =
  | 'drum_kick'
  | 'drum_snare'
  | 'drum_hat'
  | 'drum_hat_open'
  | 'drum_tom'
  | 'drum_crash'
  | 'celtic_shaker'
  | 'orch_cymbal'
  | 'bass_line'
  | 'melody_lead'
  | 'chord_stab'
  | 'brass_hit'
  | 'string_line'
  | 'sub_drop'
  | 'celtic_war_stomp'
  | 'pipe_organ'
  | 'fx_sweep'
  | 'celtic_whistle'
  | 'orch_bell'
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
 * Pure 16th-note musical pattern evaluator tailored per Character Theme:
 *  - EDM Club (Vesper): Four-on-the-floor kick/clap/hats, pumping sidechain octave bass,
 *    house off-beat piano stabs, plucky arps, 808 sub-drops & DJ vinyl scratches.
 *  - Scottish Highland Bard (Callum): Syncopated Celtic reel bodhrán & oak tipper (no EDM hats!),
 *    plucked tavern lute, Highland bagpipes with D-A drone & grace notes, rolled Celtic harp,
 *    open-fifth Carnyx horn, lively double-stop tavern fiddle, war-stomp & tin whistle flourishes.
 *  - Classical Storm Composer (Valerius): Orchestral timpani & military snare (no club beat!),
 *    ferocious Baroque solo cello ostinato, Bach/Vivaldi Alberti harpsichord, dramatic Beethoven
 *    concert grand chords, symphonic French horns, Vivaldi Winter violins, Bach pipe organ & bells.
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
      if (characterId === 'scottish_bard') {
        // Authentic Scottish Highland Bodhrán Reel & Clan March (NO EDM 4-on-the-floor or hi-hats!)
        // Driving Celtic reel lilt: BOOM - da - BOOM - da-ka - BOOM
        const bodhranSteps =
          effectiveLevel === 1
            ? [0, 6, 8, 14]
            : effectiveLevel === 2
              ? [0, 4, 6, 8, 12, 14]
              : [0, 3, 6, 8, 11, 14];
        if (bodhranSteps.includes(stepInBar)) {
          const isDownbeat = stepInBar === 0 || stepInBar === 8;
          // Encode pitch bend / upper-skin stroke via midiNote (higher note = backhand pitch-bent stroke!)
          const skinMidi = isDownbeat ? chord.root : stepInBar === 6 || stepInBar === 14 ? chord.root + 5 : chord.root + 2;
          events.push({
            midiNotes: [skinMidi],
            velocity: isDownbeat ? 1.0 : 0.78,
            accent: isDownbeat,
            durationSteps: isDownbeat ? 2.5 : 1.6,
            articulation: 'drum_kick',
            triggersWeapon: isDownbeat || stepInBar === 4 || stepInBar === 12 || stepInBar === 6,
          });
        }

        // Lv 2+: Oak tipper / Highland marching snare rim strokes on reel accents
        const tipperSteps = effectiveLevel >= 4 ? [4, 10, 12, 15] : [4, 12];
        if (effectiveLevel >= 2 && tipperSteps.includes(stepInBar)) {
          events.push({
            midiNotes: [38],
            velocity: stepInBar === 4 || stepInBar === 12 ? 0.85 : 0.56,
            accent: stepInBar === 4 || stepInBar === 12,
            durationSteps: 1.2,
            articulation: 'drum_snare',
            triggersWeapon: stepInBar === 4 || stepInBar === 12,
          });
        }

        // Lv 3+: Folk Tambourine / Wooden Bones rattle (organic folk percussion, not EDM hi-hat!)
        if (effectiveLevel >= 3 && (stepInBar % 4 === 2 || (effectiveLevel >= 4 && stepInBar === 15))) {
          events.push({
            midiNotes: [54],
            velocity: stepInBar === 15 ? 0.65 : 0.48,
            accent: stepInBar === 15,
            durationSteps: 0.9,
            articulation: 'celtic_shaker',
            triggersWeapon: effectiveLevel >= 4 && (stepInBar === 2 || stepInBar === 10),
          });
        }

        // Lv 4+: Highland pipe-band snare & bodhrán roll into bar 1
        if (effectiveLevel >= 4 && barIndex === 3 && (stepInBar === 12 || stepInBar === 13 || stepInBar === 14 || stepInBar === 15)) {
          events.push({
            midiNotes: [43 + (15 - stepInBar) * 2],
            velocity: 0.72 + (stepInBar - 12) * 0.08,
            accent: stepInBar === 15,
            durationSteps: 1,
            articulation: 'drum_tom',
            triggersWeapon: stepInBar === 13 || stepInBar === 15,
          });
        }

        // Lv 5: Phrase downbeat clan cymbal/war-drum accent
        if (effectiveLevel >= 5 && stepInPhrase === 0) {
          events.push({
            midiNotes: [chord.root],
            velocity: 0.82,
            accent: true,
            durationSteps: 6,
            articulation: 'celtic_war_stomp',
            triggersWeapon: false,
          });
        }
      } else if (characterId === 'classical_maestro') {
        // Authentic Orchestral Timpani, Military Snare & Suspended Cymbals (NO EDM kick or hi-hats!)
        const timpSteps =
          effectiveLevel === 1
            ? [0, 8]
            : effectiveLevel === 2
              ? [0, 6, 8, 12]
              : [0, 4, 6, 8, 12, 14];
        if (timpSteps.includes(stepInBar)) {
          // Tuned to orchestral tonic (root) on strong beats, dominant fifth on pickup beats!
          const pitch = stepInBar === 6 || stepInBar === 12 || stepInBar === 14 ? chord.root + 7 : chord.root;
          events.push({
            midiNotes: [pitch],
            velocity: stepInBar === 0 ? 1.0 : stepInBar === 8 ? 0.92 : 0.74,
            accent: stepInBar === 0 || stepInBar === 8,
            durationSteps: stepInBar === 0 || stepInBar === 8 ? 4 : 2.2,
            articulation: 'drum_kick',
            triggersWeapon: stepInBar === 0 || stepInBar === 4 || stepInBar === 8 || stepInBar === 12,
          });
        }

        // Lv 2+: Classical orchestral marching snare (crisp military march rhythm, not club clap)
        const marchSteps = effectiveLevel >= 4 ? [4, 10, 12, 14] : [4, 12];
        if (effectiveLevel >= 2 && marchSteps.includes(stepInBar)) {
          events.push({
            midiNotes: [chord.root + 7],
            velocity: stepInBar === 4 || stepInBar === 12 ? 0.72 : 0.48,
            accent: stepInBar === 12,
            durationSteps: 1.5,
            articulation: 'drum_snare',
            triggersWeapon: stepInBar === 4 || stepInBar === 12,
          });
        }

        // Lv 3+: Orchestral Suspended Crash / Triangle accents on dramatic bar points (NO 808 hats!)
        if (effectiveLevel >= 3 && (stepInBar === 0 || (effectiveLevel >= 4 && stepInBar === 8))) {
          events.push({
            midiNotes: [69],
            velocity: stepInBar === 0 ? 0.56 : 0.36,
            accent: stepInBar === 0,
            durationSteps: 5,
            articulation: 'orch_cymbal',
            triggersWeapon: false,
          });
        }

        // Lv 4+: Dramatic Beethoven / Mozart Timpani thunder roll at end of bar 4!
        if (effectiveLevel >= 4 && barIndex === 3 && stepInBar >= 11) {
          const pitch = stepInBar % 2 === 0 ? chord.root : chord.root + 7;
          events.push({
            midiNotes: [pitch],
            velocity: 0.65 + (stepInBar - 11) * 0.08,
            accent: stepInBar === 15,
            durationSteps: 1.2,
            articulation: 'drum_tom',
            triggersWeapon: stepInBar === 12 || stepInBar === 14 || stepInBar === 15,
          });
        }

        // Lv 5: Phrase downbeat orchestral piatti crash
        if (effectiveLevel >= 5 && stepInPhrase === 0) {
          events.push({
            midiNotes: [60],
            velocity: 0.85,
            accent: true,
            durationSteps: 10,
            articulation: 'orch_cymbal',
            triggersWeapon: false,
          });
        }
      } else {
        // Vesper — EDM Club Four-on-the-Floor 909 Kick, Clap, Off-beat Open Hats & Tom Fills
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
        if (effectiveLevel >= 2 && (stepInBar === 4 || stepInBar === 12)) {
          events.push({
            midiNotes: [38],
            velocity: 0.9,
            accent: true,
            durationSteps: 2,
            articulation: 'drum_snare',
            triggersWeapon: true,
          });
        }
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
        if (effectiveLevel >= 4 && barIndex === 3 && (stepInBar === 13 || stepInBar === 14 || stepInBar === 15)) {
          events.push({
            midiNotes: [stepInBar === 13 ? 50 : stepInBar === 14 ? 47 : 43],
            velocity: 0.85,
            accent: stepInBar === 15,
            durationSteps: 1,
            articulation: 'drum_tom',
            triggersWeapon: true,
          });
        }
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
      }
      break;
    }

    case 'bass': {
      const root = chord.root;
      const third = chord.notes[1] - 12;
      const fifth = root + 7;
      const octave = root + 12;

      if (characterId === 'classical_maestro') {
        // Relentless Vivaldi / Beethoven Baroque Storm Solo Cello ostinato!
        const stride = effectiveLevel === 1 ? 4 : 2;
        if (stepInBar % stride === 0) {
          const seq = [root, fifth, octave, fifth, third, fifth, root, fifth];
          const note = seq[Math.floor(stepInBar / 2) % seq.length];
          events.push({
            midiNotes: effectiveLevel >= 5 && stepInBar % 8 === 0 ? [note, note + 7] : [note],
            velocity: stepInBar % 4 === 0 ? 0.94 : 0.76,
            accent: stepInBar === 0 || stepInBar === 8,
            durationSteps: stride === 4 ? 3.5 : 1.85,
            articulation: 'bass_line',
            triggersWeapon:
              effectiveLevel <= 2 || stepInBar % 4 === 0 || (effectiveLevel >= 4 && stepInBar % 4 === 2),
          });
        }
      } else if (characterId === 'scottish_bard') {
        // Warm plucked Renaissance / Celtic Lute alternating bass + strummed wooden chords
        const pattern: Record<number, { notes: number[]; acc: boolean; fire: boolean }> =
          effectiveLevel === 1
            ? {
                0: { notes: [root, root + 7], acc: true, fire: true },
                8: { notes: [fifth, octave], acc: false, fire: true },
              }
            : effectiveLevel === 2
              ? {
                  0: { notes: [root, root + 7], acc: true, fire: true },
                  4: { notes: [fifth], acc: false, fire: false },
                  6: { notes: [octave], acc: false, fire: false },
                  8: { notes: [root, octave], acc: true, fire: true },
                  12: { notes: [fifth], acc: false, fire: true },
                }
              : {
                  0: { notes: [root, fifth, octave], acc: true, fire: true },
                  4: { notes: [fifth], acc: false, fire: true },
                  6: { notes: [octave], acc: false, fire: false },
                  8: { notes: [root, octave], acc: true, fire: true },
                  10: { notes: [fifth], acc: false, fire: effectiveLevel >= 4 },
                  12: { notes: [octave, chord.notes[1]], acc: false, fire: true },
                  14: { notes: [fifth], acc: false, fire: false },
                };
        const hit = pattern[stepInBar];
        if (hit) {
          events.push({
            midiNotes: hit.notes,
            velocity: hit.acc ? 0.94 : 0.78,
            accent: hit.acc,
            durationSteps: 2.6,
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
      const tones = chord.notes;
      if (characterId === 'scottish_bard') {
        // Authentic Scottish Highland Bagpipes: singing D Dorian march/reel melody + continuous D2/A2/D3 drones!
        // Uses authentic Scotch-snap phrasing (dotted notes + grace note flicks) instead of robotic EDM arps!
        const reelBars: Array<Record<number, { note: number; dur: number; grace: boolean }>> = [
          // Bar 0 (Dm): Heroic rising Highland theme
          {
            0: { note: 74, dur: 3, grace: true }, // D5
            3: { note: 76, dur: 1, grace: false }, // E5 (Scotch snap!)
            4: { note: 77, dur: 2, grace: true }, // F5
            6: { note: 79, dur: 2, grace: false }, // G5
            8: { note: 81, dur: 4, grace: true }, // A5
            12: { note: 79, dur: 2, grace: false }, // G5
            14: { note: 77, dur: 2, grace: true }, // F5
          },
          // Bar 1 (C): Lilting Dorian answer
          {
            0: { note: 76, dur: 3, grace: true }, // E5
            3: { note: 74, dur: 1, grace: false }, // D5
            4: { note: 72, dur: 2, grace: true }, // C5
            6: { note: 74, dur: 2, grace: false }, // D5
            8: { note: 76, dur: 2, grace: true }, // E5
            10: { note: 79, dur: 2, grace: false }, // G5
            12: { note: 76, dur: 2, grace: true }, // E5
            14: { note: 74, dur: 2, grace: false }, // D5
          },
          // Bar 2 (G): Soaring glen climax
          {
            0: { note: 79, dur: 3, grace: true }, // G5
            3: { note: 81, dur: 1, grace: false }, // A5
            4: { note: 83, dur: 2, grace: true }, // B5
            6: { note: 81, dur: 2, grace: false }, // A5
            8: { note: 79, dur: 4, grace: true }, // G5
            12: { note: 76, dur: 2, grace: false }, // E5
            14: { note: 74, dur: 2, grace: true }, // D5
          },
          // Bar 3 (Dm): Triumphant cadence home to D5
          {
            0: { note: 77, dur: 2, grace: true }, // F5
            2: { note: 76, dur: 2, grace: false }, // E5
            4: { note: 74, dur: 2, grace: true }, // D5
            6: { note: 72, dur: 2, grace: false }, // C5
            8: { note: 74, dur: 6, grace: true }, // D5 (held proud!)
            14: { note: 72, dur: 2, grace: false }, // C5 pickup
          },
        ];

        const barMap = reelBars[barIndex % reelBars.length];
        const entry = barMap[stepInBar];
        // Level 1 plays strong beats (0, 4, 8, 12); Lv2+ plays the full melodic reel; Lv4+ adds lively birl ornaments!
        const allowed =
          entry &&
          (effectiveLevel >= 2 || stepInBar % 4 === 0);

        if (allowed && entry) {
          // Include D2 (38) + A2 (45) + D3 (50) Highland drones on every bar downbeat!
          const midiNotes = stepInBar === 0 ? [entry.note, 38, 45, 50] : [entry.note];
          events.push({
            midiNotes,
            velocity: stepInBar === 0 || stepInBar === 8 ? 0.86 : 0.72,
            accent: entry.grace || (effectiveLevel >= 3 && stepInBar % 4 === 0),
            durationSteps: effectiveLevel === 1 ? Math.max(3.6, entry.dur) : entry.dur + 0.15,
            articulation: 'melody_lead',
            triggersWeapon: effectiveLevel <= 3 || stepInBar % 2 === 0,
          });
        } else if (effectiveLevel >= 4 && stepInBar % 2 === 1 && barMap[stepInBar - 1]) {
          // Lv4-5 rapid Highland reel passing ornament note
          const prev = barMap[stepInBar - 1];
          events.push({
            midiNotes: [prev.note + 2],
            velocity: 0.54,
            accent: false,
            durationSteps: 0.9,
            articulation: 'melody_lead',
            triggersWeapon: false,
          });
        }
      } else if (characterId === 'classical_maestro') {
        // Authentic Bach / Vivaldi Baroque Harpsichord Alberti & Toccata broken-chord figuration!
        const baroquePattern = [0, 2, 1, 2, 3, 2, 1, 2, 0, 2, 3, 2, 1, 2, 0, 2];
        const stride = effectiveLevel === 1 ? 4 : effectiveLevel <= 3 ? 2 : 1;
        if (stepInBar % stride === 0) {
          const deg = baroquePattern[stepInBar % baroquePattern.length] % tones.length;
          const tone = tones[deg] + 12;
          const fire = effectiveLevel <= 3 || stepInBar % 2 === 0;
          events.push({
            midiNotes: effectiveLevel >= 5 && stepInBar % 4 === 0 ? [tone, tone - 12] : [tone],
            velocity: stepInBar % 4 === 0 ? 0.84 : 0.64,
            accent: stepInBar % 4 === 0,
            durationSteps: stride === 1 ? 1.05 : 1.75,
            articulation: 'melody_lead',
            triggersWeapon: fire,
          });
        }
      } else {
        // EDM Club clean plucky chord-tone arpeggiator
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
      const triad = chord.notes.slice(0, 3);
      const full = chord.notes.slice(0, 4);

      if (characterId === 'scottish_bard') {
        // Flowing rolled Highland Harp arpeggios on strong bardic beats (NOT EDM off-beat house stabs!)
        const harpSteps =
          effectiveLevel === 1
            ? [0, 8]
            : effectiveLevel === 2
              ? [0, 4, 8, 12]
              : [0, 4, 6, 8, 12, 14];
        if (harpSteps.includes(stepInBar)) {
          // Lush open Celtic harp voicing: root, 5th, octave, 3rd above
          const celticChord = [
            chord.notes[0],
            chord.notes[2],
            chord.notes[3] ?? chord.notes[0] + 12,
            ...(effectiveLevel >= 3 ? [chord.notes[1] + 12] : []),
          ];
          events.push({
            midiNotes: celticChord,
            velocity: stepInBar === 0 || stepInBar === 8 ? 0.86 : 0.68,
            accent: stepInBar === 0 || stepInBar === 8,
            durationSteps: 4.5,
            articulation: 'chord_stab',
            triggersWeapon: stepInBar % 4 === 0 || effectiveLevel >= 4,
          });
        }
      } else if (characterId === 'classical_maestro') {
        // Dramatic Beethoven / Rachmaninoff Concert Grand Piano hammer chords + wide bass octave!
        const pianoSteps =
          effectiveLevel === 1
            ? [0, 8]
            : effectiveLevel === 2
              ? [0, 6, 8, 14]
              : [0, 4, 6, 8, 12, 14];
        if (pianoSteps.includes(stepInBar)) {
          const isHeavy = stepInBar === 0 || stepInBar === 8;
          // Grand piano spans left-hand bass octave + right-hand dramatic chord!
          const grandVoicing = isHeavy
            ? [chord.root, ...full]
            : effectiveLevel >= 3
              ? full
              : triad;
          events.push({
            midiNotes: grandVoicing,
            velocity: isHeavy ? 0.92 : 0.72,
            accent: isHeavy,
            durationSteps: isHeavy ? 4.2 : 2.2,
            articulation: 'chord_stab',
            triggersWeapon: true,
          });
        }
      } else {
        // Vesper — Syncopated House Piano Stabs
        const stabSteps =
          effectiveLevel === 1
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
            durationSteps: 1.7,
            articulation: 'chord_stab',
            triggersWeapon: true,
          });
        }
      }
      break;
    }

    case 'brass': {
      const hornVoicing =
        characterId === 'scottish_bard'
          ? [chord.root + 12, chord.root + 19] // Primal open-fifth Highland Carnyx war horn!
          : characterId === 'classical_maestro'
            ? [chord.notes[0], chord.notes[1], chord.notes[2], chord.notes[3] ?? chord.notes[0] + 12]
            : [chord.notes[0], chord.notes[2], chord.notes[3] ?? chord.notes[0] + 12];

      const hitMap: Record<number, boolean> =
        characterId === 'scottish_bard'
          ? effectiveLevel === 1
            ? { 0: barIndex % 2 === 0 }
            : effectiveLevel === 2
              ? { 0: true, 12: barIndex === 3 }
              : { 0: true, 8: barIndex % 2 === 1, 12: true }
          : effectiveLevel === 1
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
          velocity: accent ? 0.9 : 0.74,
          accent,
          durationSteps:
            characterId === 'scottish_bard'
              ? 6.0
              : characterId === 'classical_maestro'
                ? stepInBar === 0
                  ? 5.5
                  : 2.8
                : stepInBar === 0
                  ? 3.5
                  : 1.8,
          articulation: 'brass_hit',
          triggersWeapon: true,
        });
      }
      break;
    }

    case 'strings': {
      const highNotes = chord.notes.map((n) => n + 12);

      if (characterId === 'scottish_bard') {
        // Spirited Scottish Tavern Fiddle playing energetic reel double-stops over open D5 (74) / A4 (69)!
        const fiddleReels: number[][] = [
          [74, 77, 81, 79, 77, 74, 76, 77], // Dm
          [72, 76, 79, 76, 74, 72, 74, 76], // C
          [79, 74, 79, 83, 81, 79, 74, 76], // G
          [77, 74, 76, 72, 74, 77, 74, 69], // Dm
        ];
        const barLine = fiddleReels[barIndex % fiddleReels.length];
        const stride = effectiveLevel === 1 ? 4 : effectiveLevel <= 3 ? 2 : 2;
        if (stepInBar % stride === 0) {
          const mel = barLine[Math.floor(stepInBar / 2) % barLine.length];
          // Classic Celtic fiddle open-string double-stop drone on strong beats!
          const doubleStop = effectiveLevel >= 3 && stepInBar % 4 === 0 ? [mel, 69] : [mel];
          events.push({
            midiNotes: doubleStop,
            velocity: stepInBar % 4 === 0 ? 0.84 : 0.68,
            accent: stepInBar % 4 === 0,
            durationSteps: stride === 4 ? 3.2 : 1.75,
            articulation: 'string_line',
            triggersWeapon: stepInBar % 4 === 0,
          });
        }
      } else if (characterId === 'classical_maestro') {
        // Urgent Vivaldi Winter / Beethoven Storm First Violins!
        const stormLines: number[][] = [
          [72, 75, 79, 75, 84, 79, 75, 79], // Cm
          [80, 79, 75, 72, 80, 75, 72, 75], // Ab
          [77, 80, 84, 80, 77, 75, 72, 77], // Fm
          [79, 83, 86, 83, 79, 77, 74, 79], // G (B natural leading tone!)
        ];
        const barLine = stormLines[barIndex % stormLines.length];
        if (effectiveLevel === 1) {
          if (stepInBar === 0 || stepInBar === 8) {
            events.push({
              midiNotes: [barLine[stepInBar === 0 ? 0 : 4]],
              velocity: 0.76,
              accent: stepInBar === 0,
              durationSteps: 7.5,
              articulation: 'string_line',
              triggersWeapon: true,
            });
          }
        } else {
          // Relentless Baroque storm 8th / 16th-note spiccato violin runs!
          const stride = effectiveLevel >= 4 ? 1 : 2;
          if (stepInBar % stride === 0) {
            const idx = Math.floor(stepInBar / 2) % barLine.length;
            const note = barLine[idx];
            events.push({
              midiNotes: effectiveLevel >= 5 && stepInBar % 4 === 0 ? [note, note - 12] : [note],
              velocity: stepInBar % 4 === 0 ? 0.84 : 0.62,
              accent: stepInBar % 4 === 0,
              durationSteps: stride === 1 ? 0.95 : 1.8,
              articulation: 'string_line',
              triggersWeapon: stepInBar % 4 === 0,
            });
          }
        }
      } else {
        // Vesper — EDM Trance Laser Strings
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
      }
      break;
    }

    case 'turntable': {
      const dropBar = effectiveLevel >= 3 ? true : barIndex % 2 === 0;
      if (characterId === 'classical_maestro') {
        // Cathedral Pipe Organ pedal + Gothic manual chords & Ominous Tubular Cathedral Bells!
        if (stepInBar === 0 && dropBar) {
          events.push({
            midiNotes: [chord.root, chord.root + 7, chord.notes[0], chord.notes[1]],
            velocity: 0.94,
            accent: true,
            durationSteps: 14,
            articulation: 'pipe_organ',
            triggersWeapon: true,
          });
        }
        if (effectiveLevel >= 2 && (stepInBar === 12 || (effectiveLevel >= 4 && stepInBar === 6))) {
          events.push({
            midiNotes: [chord.notes[0] + 12],
            velocity: 0.72,
            accent: stepInBar === 12,
            durationSteps: 6,
            articulation: 'orch_bell',
            triggersWeapon: effectiveLevel >= 4,
          });
        }
      } else if (characterId === 'scottish_bard') {
        // Standing Stone Highland War-Drum Stomp & Airy Celtic Tin Whistle Flourish (NO 808 or DJ scratch!)
        if (stepInBar === 0 && dropBar) {
          events.push({
            midiNotes: [chord.root],
            velocity: 0.95,
            accent: true,
            durationSteps: 5,
            articulation: 'celtic_war_stomp',
            triggersWeapon: true,
          });
        }
        if (effectiveLevel >= 2 && (stepInBar === 12 || (effectiveLevel >= 4 && stepInBar === 6))) {
          events.push({
            midiNotes: [chord.notes[2] + 12, chord.notes[3] + 12],
            velocity: 0.68,
            accent: stepInBar === 12,
            durationSteps: 2.5,
            articulation: 'celtic_whistle',
            triggersWeapon: effectiveLevel >= 4,
          });
        }
      } else {
        // Vesper — EDM 808 Sub-Drop & DJ Vinyl Scratch
        if (stepInBar === 0 && dropBar) {
          events.push({
            midiNotes: [chord.root - 12],
            velocity: 0.95,
            accent: true,
            durationSteps: 6,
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
      }
      break;
    }

    case 'vocoder': {
      // EDM Robotic Vocoder / Hearty Gaelic Tavern War Choir / Dramatic Classical Opera Choir
      const voicing =
        characterId === 'scottish_bard'
          ? [chord.root + 12, chord.root + 19, chord.root + 24] // Hearty open-fifth male highland chant!
          : [chord.notes[0], chord.notes[1], chord.notes[2]];

      const triggerSteps =
        characterId === 'classical_maestro' || characterId === 'scottish_bard'
          ? effectiveLevel === 1
            ? [0]
            : effectiveLevel === 2
              ? [0, 8]
              : [0, 8, 12]
          : effectiveLevel === 1
            ? [0]
            : effectiveLevel === 2
              ? [0, 8]
              : effectiveLevel === 3
                ? [0, 6, 12]
                : [0, 4, 8, 12];

      if (triggerSteps.includes(stepInBar)) {
        events.push({
          midiNotes: voicing,
          velocity: stepInBar === 0 ? 0.84 : 0.68,
          accent: stepInBar === 0,
          durationSteps:
            characterId === 'edm_club'
              ? effectiveLevel <= 2
                ? 7
                : 3.6
              : effectiveLevel <= 2
                ? 10
                : 6.5,
          articulation: 'choir_pad',
          triggersWeapon: true,
        });
      }
      break;
    }
  }

  return events;
}
