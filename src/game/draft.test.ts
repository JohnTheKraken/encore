import { describe, expect, it } from 'vitest';
import type { AmpId, InstrumentId } from './types';
import { generateDraftOptions, MAX_INSTRUMENT_LEVEL, MAX_INSTRUMENT_SLOTS } from './draft';

describe('Mix Tape Draft generator', () => {
  it('offers 3 unique cards and guarantees a new instrument early on', () => {
    const owned = new Map<InstrumentId, number>([['drums', 1]]);
    const amps = new Map<AmpId, number>();
    const options = generateDraftOptions(owned, amps, () => 0.25);

    expect(options).toHaveLength(3);
    const keys = new Set(options.map((o) => `${o.kind}:${o.id}`));
    expect(keys.size).toBe(3);
    expect(options.some((o) => o.kind === 'instrument' && o.isNew)).toBe(true);
  });

  it('respects MAX_INSTRUMENT_SLOTS and flags Lv.5 Masterwork upgrades', () => {
    const owned = new Map<InstrumentId, number>([
      ['drums', 4],
      ['bass', MAX_INSTRUMENT_LEVEL],
      ['synth', MAX_INSTRUMENT_LEVEL],
      ['keytar', MAX_INSTRUMENT_LEVEL],
      ['brass', MAX_INSTRUMENT_LEVEL],
      ['strings', MAX_INSTRUMENT_LEVEL],
    ]);
    expect(owned.size).toBe(MAX_INSTRUMENT_SLOTS);

    const options = generateDraftOptions(owned, new Map(), () => 0.1);
    expect(options.every((o) => !(o.kind === 'instrument' && o.isNew))).toBe(true);
    const drumsCard = options.find((o) => o.kind === 'instrument' && o.id === 'drums');
    expect(drumsCard?.isMasterwork).toBe(true);
    expect(drumsCard?.nextLevel).toBe(5);
  });
});
