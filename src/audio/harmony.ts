import type { InstrumentId, TrackPreset, TrackPresetId } from '../game/types';

export const TRACK_PRESETS: Record<TrackPresetId, TrackPreset> = {
  club_cataclysm: {
    id: 'club_cataclysm',
    name: 'Club Cataclysm',
    subtitle: 'Classic Disco-Funk · Am9 → Fmaj7 → Dm9 → E7#9',
    bpm: 120,
    keyLabel: 'A Minor',
    rootMidi: 57, // A3
    accentColor: '#ff3d81',
    secondaryColor: '#22d3ee',
    chords: [
      {
        name: 'Am9',
        root: 45, // A2
        notes: [57, 60, 64, 67, 71], // A3 C4 E4 G4 B4
        scale: [0, 2, 3, 5, 7, 8, 10],
      },
      {
        name: 'Fmaj7',
        root: 41, // F2
        notes: [53, 57, 60, 64, 69], // F3 A3 C4 E4 A4
        scale: [0, 2, 4, 5, 7, 9, 11],
      },
      {
        name: 'Dm9',
        root: 38, // D2
        notes: [50, 53, 57, 60, 64], // D3 F3 A3 C4 E4
        scale: [0, 2, 3, 5, 7, 9, 10],
      },
      {
        name: 'E7#9',
        root: 40, // E2
        notes: [52, 56, 59, 62, 67], // E3 G#3 B3 D4 G4
        scale: [0, 1, 4, 5, 7, 8, 10],
      },
    ],
  },
  neon_overdrive: {
    id: 'neon_overdrive',
    name: 'Neon Overdrive',
    subtitle: 'High-Energy Synthwave · Fm9 → Dbmaj7 → Bbm9 → C7',
    bpm: 128,
    keyLabel: 'F Minor',
    rootMidi: 53, // F3
    accentColor: '#22d3ee',
    secondaryColor: '#a855f7',
    chords: [
      {
        name: 'Fm9',
        root: 41, // F2
        notes: [53, 56, 60, 63, 67], // F3 Ab3 C4 Eb4 G4
        scale: [0, 2, 3, 5, 7, 8, 10],
      },
      {
        name: 'Dbmaj7',
        root: 37, // Db2
        notes: [49, 53, 56, 60, 65], // Db3 F3 Ab3 C4 F4
        scale: [0, 2, 4, 5, 7, 9, 11],
      },
      {
        name: 'Bbm9',
        root: 46, // Bb2
        notes: [58, 61, 65, 68, 72], // Bb3 Db4 F4 Ab4 C5
        scale: [0, 2, 3, 5, 7, 9, 10],
      },
      {
        name: 'C7#9',
        root: 48, // C3
        notes: [55, 58, 60, 64, 67], // G3 Bb3 C4 E4 G4
        scale: [0, 1, 4, 5, 7, 8, 10],
      },
    ],
  },
  velvet_funk: {
    id: 'velvet_funk',
    name: 'Velvet Funk',
    subtitle: 'Groovy Nu-Disco · Dm9 → Bbmaj7 → Gm9 → A7',
    bpm: 112,
    keyLabel: 'D Minor',
    rootMidi: 50, // D3
    accentColor: '#facc15',
    secondaryColor: '#f472b6',
    chords: [
      {
        name: 'Dm9',
        root: 38, // D2
        notes: [50, 53, 57, 60, 64],
        scale: [0, 2, 3, 5, 7, 9, 10],
      },
      {
        name: 'Bbmaj7',
        root: 46, // Bb2
        notes: [58, 62, 65, 69, 72],
        scale: [0, 2, 4, 5, 7, 9, 11],
      },
      {
        name: 'Gm9',
        root: 43, // G2
        notes: [55, 58, 62, 65, 69],
        scale: [0, 2, 3, 5, 7, 9, 10],
      },
      {
        name: 'A7#9',
        root: 45, // A2
        notes: [57, 61, 64, 67, 72],
        scale: [0, 1, 4, 5, 7, 8, 10],
      },
    ],
  },
};

export const TRACK_PRESET_LIST: TrackPreset[] = Object.values(TRACK_PRESETS);

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const ADJECTIVES: Record<TrackPresetId, string[]> = {
  club_cataclysm: ['Midnight', 'Electric', 'Crimson', 'Mirrored', 'Afterhours'],
  neon_overdrive: ['Cyber', 'Hyper', 'Chrome', 'Starlight', 'Laser'],
  velvet_funk: ['Velvet', 'Golden', 'Silk', 'Satin', 'Groove'],
};

const INSTRUMENT_WORDS: Record<InstrumentId, string> = {
  drums: 'Heartbeat',
  bass: 'Slapline',
  synth: 'Arpeggio',
  keytar: 'Voltage',
  brass: 'Fanfare',
  strings: 'Crescendo',
  turntable: 'Vinyl Drop',
  vocoder: 'Prism Choir',
};

const SUFFIXES = ['Anthem', 'Overdrive', 'Boogie', 'Odyssey', 'Fever', 'Encore'];

/**
 * Generates a deterministic, memorable song title from the player's drafted build.
 */
export function generateTrackTitle(
  presetId: TrackPresetId,
  instruments: Array<{ id: InstrumentId; level: number }>,
  kills: number,
): string {
  const preset = TRACK_PRESETS[presetId];
  const sorted = [...instruments].sort((a, b) => b.level - a.level);
  const lead = sorted[0]?.id ?? 'drums';
  const support = sorted[1]?.id;

  const adjPool = ADJECTIVES[presetId];
  const adj = adjPool[(kills + sorted.length) % adjPool.length];
  const leadWord = INSTRUMENT_WORDS[lead];
  const suffix = SUFFIXES[(kills * 3 + (sorted[0]?.level ?? 1)) % SUFFIXES.length];

  if (support) {
    return `${adj} ${leadWord} & ${INSTRUMENT_WORDS[support]} (${preset.keyLabel})`;
  }
  return `${adj} ${leadWord} ${suffix} (${preset.keyLabel})`;
}
