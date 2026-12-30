import { describe, expect, it } from 'vitest';
import { CHARACTER_LIST } from '../data/characters';
import { INSTRUMENT_LIST } from '../data/instruments';
import { evaluateInstrumentStep } from './patterns';

describe('character musical patterns', () => {
  it('produces playable musical events for every instrument across all 3 characters', () => {
    for (const char of CHARACTER_LIST) {
      for (const def of INSTRUMENT_LIST) {
        let lv1Notes = 0;
        let lv5Notes = 0;
        let lv5Weapons = 0;

        for (let step = 0; step < 64; step += 1) {
          const chord = char.chords[Math.floor(step / 16)];
          const ev1 = evaluateInstrumentStep(char.id, def.id, 1, step, chord, false);
          const ev5 = evaluateInstrumentStep(char.id, def.id, 5, step, chord, false);
          lv1Notes += ev1.length;
          lv5Notes += ev5.length;
          lv5Weapons += ev5.filter((e) => e.triggersWeapon).length;
        }

        expect(lv1Notes).toBeGreaterThan(0);
        expect(lv5Notes).toBeGreaterThanOrEqual(lv1Notes);
        expect(lv5Weapons).toBeGreaterThan(0);
      }
    }
  });

  it('elevates low-level instruments to Masterwork patterns during Fever Overdrive', () => {
    for (const char of CHARACTER_LIST) {
      let normalEvents = 0;
      let feverEvents = 0;
      for (let step = 0; step < 64; step += 1) {
        const chord = char.chords[Math.floor(step / 16)];
        normalEvents += evaluateInstrumentStep(char.id, 'drums', 1, step, chord, false).length;
        feverEvents += evaluateInstrumentStep(char.id, 'drums', 1, step, chord, true).length;
      }
      expect(feverEvents).toBeGreaterThan(normalEvents);
    }
  });

  it('keeps Scottish Bard and Classical Maestro strictly free of EDM hi-hats, 808 drops, and DJ sweeps', () => {
    const edmOnlyArticulations = new Set(['drum_hat', 'drum_hat_open', 'sub_drop', 'fx_sweep']);
    for (const char of CHARACTER_LIST.filter((c) => c.id !== 'edm_club')) {
      for (const def of INSTRUMENT_LIST) {
        for (let step = 0; step < 64; step += 1) {
          const chord = char.chords[Math.floor(step / 16)];
          const evs = evaluateInstrumentStep(char.id, def.id, 5, step, chord, true);
          for (const ev of evs) {
            expect(edmOnlyArticulations.has(ev.articulation)).toBe(false);
          }
        }
      }
    }
  });
});
