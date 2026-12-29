import { describe, expect, it } from 'vitest';
import { INSTRUMENT_LIST } from '../data/instruments';
import { TRACK_PRESETS } from './harmony';
import { evaluateInstrumentStep } from './patterns';

describe('instrument musical patterns', () => {
  const preset = TRACK_PRESETS.club_cataclysm;

  it('produces playable musical events for every instrument across a 4-bar phrase', () => {
    for (const def of INSTRUMENT_LIST) {
      let lv1Notes = 0;
      let lv5Notes = 0;
      let lv5Weapons = 0;

      for (let step = 0; step < 64; step += 1) {
        const chord = preset.chords[Math.floor(step / 16)];
        const ev1 = evaluateInstrumentStep(def.id, 1, step, chord, false);
        const ev5 = evaluateInstrumentStep(def.id, 5, step, chord, false);
        lv1Notes += ev1.length;
        lv5Notes += ev5.length;
        lv5Weapons += ev5.filter((e) => e.triggersWeapon).length;
      }

      expect(lv1Notes).toBeGreaterThan(0);
      expect(lv5Notes).toBeGreaterThanOrEqual(lv1Notes);
      expect(lv5Weapons).toBeGreaterThan(0);
    }
  });

  it('elevates low-level instruments to Masterwork patterns during Fever Overdrive', () => {
    let normalEvents = 0;
    let feverEvents = 0;
    for (let step = 0; step < 64; step += 1) {
      const chord = preset.chords[Math.floor(step / 16)];
      normalEvents += evaluateInstrumentStep('drums', 1, step, chord, false).length;
      feverEvents += evaluateInstrumentStep('drums', 1, step, chord, true).length;
    }
    expect(feverEvents).toBeGreaterThan(normalEvents);
  });
});
