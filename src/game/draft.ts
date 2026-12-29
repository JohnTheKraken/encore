import { AMP_LIST, INSTRUMENT_LIST } from '../data/instruments';
import type { AmpId, DraftOption, InstrumentId } from './types';

export const MAX_INSTRUMENT_SLOTS = 6;
export const MAX_INSTRUMENT_LEVEL = 5;
export const MAX_AMP_SLOTS = 6;

/**
 * Generates up to 3 balanced upgrade choices for the Mix Tape Draft screen.
 * Strongly favors offering at least one new instrument early on so the player's
 * song rapidly layers into a rich multi-track groove.
 */
export function generateDraftOptions(
  ownedInstruments: Map<InstrumentId, number>,
  ownedAmps: Map<AmpId, number>,
  rng: () => number = Math.random,
): DraftOption[] {
  const newInstruments: DraftOption[] = [];
  const upgradeInstruments: DraftOption[] = [];
  const ampOptions: DraftOption[] = [];

  for (const def of INSTRUMENT_LIST) {
    const currentLevel = ownedInstruments.get(def.id) ?? 0;
    if (currentLevel === 0) {
      if (ownedInstruments.size < MAX_INSTRUMENT_SLOTS) {
        newInstruments.push({
          kind: 'instrument',
          id: def.id,
          nextLevel: 1,
          isNew: true,
          isMasterwork: false,
        });
      }
    } else if (currentLevel < MAX_INSTRUMENT_LEVEL) {
      upgradeInstruments.push({
        kind: 'instrument',
        id: def.id,
        nextLevel: currentLevel + 1,
        isNew: false,
        isMasterwork: currentLevel + 1 === MAX_INSTRUMENT_LEVEL,
      });
    }
  }

  for (const amp of AMP_LIST) {
    const currentLevel = ownedAmps.get(amp.id) ?? 0;
    if (currentLevel === 0) {
      if (ownedAmps.size < MAX_AMP_SLOTS) {
        ampOptions.push({
          kind: 'amp',
          id: amp.id,
          nextLevel: 1,
          isNew: true,
          isMasterwork: false,
        });
      }
    } else if (currentLevel < amp.maxLevel) {
      ampOptions.push({
        kind: 'amp',
        id: amp.id,
        nextLevel: currentLevel + 1,
        isNew: false,
        isMasterwork: currentLevel + 1 === amp.maxLevel,
      });
    }
  }

  const pickRandom = <T>(arr: T[]): T | null => {
    if (arr.length === 0) return null;
    const idx = Math.floor(rng() * arr.length);
    return arr.splice(idx, 1)[0] ?? null;
  };

  const chosen: DraftOption[] = [];

  // Early runs (< 4 instruments): guarantee a fresh instrument slot so the song grows!
  if (ownedInstruments.size < 4 && newInstruments.length > 0) {
    const first = pickRandom(newInstruments);
    if (first) chosen.push(first);
  }

  // Always try to include an instrument upgrade if owned
  if (upgradeInstruments.length > 0 && chosen.length < 3) {
    const up = pickRandom(upgradeInstruments);
    if (up) chosen.push(up);
  }

  // Fill remaining slots from weighted combined pool
  const remainingPool: DraftOption[] = [
    ...newInstruments,
    ...upgradeInstruments,
    ...ampOptions,
  ];

  while (chosen.length < 3 && remainingPool.length > 0) {
    const next = pickRandom(remainingPool);
    if (next) chosen.push(next);
  }

  return chosen;
}
