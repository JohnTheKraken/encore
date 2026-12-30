import { CHARACTERS, getThemedInstrument } from '../data/characters';
import type { CharacterId, InstrumentId } from '../game/types';

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const ADJECTIVES: Record<CharacterId, string[]> = {
  edm_club: ['Neon', 'Midnight', 'Hyper', 'Mainstage', 'Afterhours'],
  scottish_bard: ['Highland', 'Emerald', 'Caledonian', 'Stormglen', 'Thistle'],
  classical_maestro: ['Tempest', 'Nocturne', 'Imperial', 'Requiem', 'Baroque'],
};

const SUFFIXES: Record<CharacterId, string[]> = {
  edm_club: ['Anthem', 'Overdrive', 'Mix', 'Drop', 'Encore'],
  scottish_bard: ['Reel', 'Ballad', 'March', 'Lament', 'Ceilidh'],
  classical_maestro: ['Concerto', 'Sonata', 'Symphony', 'Toccata', 'Opus'],
};

/**
 * Generates a deterministic, themed song title from the chosen character and drafted build.
 */
export function generateTrackTitle(
  characterId: CharacterId,
  instruments: Array<{ id: InstrumentId; level: number }>,
  kills: number,
): string {
  const char = CHARACTERS[characterId];
  const sorted = [...instruments].sort((a, b) => b.level - a.level);
  const leadId = sorted[0]?.id ?? char.defaultStarter;
  const supportId = sorted[1]?.id;

  const adjPool = ADJECTIVES[characterId];
  const sufPool = SUFFIXES[characterId];
  const adj = adjPool[(kills + sorted.length) % adjPool.length];
  const suffix = sufPool[(kills * 3 + (sorted[0]?.level ?? 1)) % sufPool.length];

  const leadName = getThemedInstrument(characterId, leadId).name;
  if (supportId) {
    const supportName = getThemedInstrument(characterId, supportId).name;
    return `${adj} ${suffix}: ${leadName} & ${supportName} in ${char.keyLabel}`;
  }
  return `${adj} ${leadName} ${suffix} in ${char.keyLabel}`;
}
