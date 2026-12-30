import { describe, expect, it } from 'vitest';
import { generateTrackTitle, midiToFreq } from './harmony';
import {
  computeGrooveMultiplier,
  computeRhythmSnapshot,
  evaluateBeatTiming,
} from './rhythmClock';

describe('rhythmClock & harmony', () => {
  it('converts MIDI notes to standard A440 frequencies', () => {
    expect(midiToFreq(69)).toBeCloseTo(440, 5);
    expect(midiToFreq(57)).toBeCloseTo(220, 5);
    expect(midiToFreq(81)).toBeCloseTo(880, 5);
  });

  it('computes accurate beat phase, bar index, and 16th-note step at 120 BPM', () => {
    const snap = computeRhythmSnapshot(2.25, 120);
    expect(snap.beatIndex).toBe(4);
    expect(snap.beatPhase).toBeCloseTo(0.5, 4);
    expect(snap.barIndex).toBe(1);
    expect(snap.stepInPhrase).toBe(18);
  });

  it('judges PERFECT, GOOD, and MISS timing windows accurately', () => {
    expect(evaluateBeatTiming(1.0, 120).grade).toBe('PERFECT');
    expect(evaluateBeatTiming(1.05, 120).grade).toBe('PERFECT');
    expect(evaluateBeatTiming(1.11, 120).grade).toBe('GOOD');
    expect(evaluateBeatTiming(1.24, 120).grade).toBe('MISS');

    expect(evaluateBeatTiming(1.09, 120, 80).grade).toBe('PERFECT');
    expect(evaluateBeatTiming(1.17, 120, 0, false).grade).toBe('MISS');
    expect(evaluateBeatTiming(1.17, 120, 0, true).grade).toBe('GOOD');
  });

  it('scales groove tiers and Fever Overdrive multiplier', () => {
    expect(computeGrooveMultiplier(0, false).tier).toBe(1);
    expect(computeGrooveMultiplier(8, false).tier).toBe(2);
    expect(computeGrooveMultiplier(20, false).tier).toBe(3);
    expect(computeGrooveMultiplier(35, false).tier).toBe(4);
    expect(computeGrooveMultiplier(0, true)).toMatchObject({
      tier: 4,
      label: 'FEVER OVERDRIVE',
      multiplier: 2.0,
    });
  });

  it('generates character-themed song titles from the drafted build', () => {
    const scottishTitle = generateTrackTitle(
      'scottish_bard',
      [
        { id: 'synth', level: 5 },
        { id: 'bass', level: 3 },
      ],
      42,
    );
    expect(scottishTitle).toContain('Highland Bagpipes');
    expect(scottishTitle).toContain('Celtic Lute');
    expect(scottishTitle).toContain('D Dorian');

    const classicalTitle = generateTrackTitle(
      'classical_maestro',
      [{ id: 'turntable', level: 4 }],
      12,
    );
    expect(classicalTitle).toContain('Cathedral Pipe Organ');
    expect(classicalTitle).toContain('C Minor');
  });
});
