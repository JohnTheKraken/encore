import type { BeatGrade, BeatJudgementResult } from '../game/types';

export interface TimingWindows {
  perfectMs: number;
  goodMs: number;
}

export const STANDARD_WINDOWS: TimingWindows = {
  perfectMs: 78,
  goodMs: 145,
};

export const LENIENT_WINDOWS: TimingWindows = {
  perfectMs: 110,
  goodMs: 195,
};

export interface RhythmSnapshot {
  bpm: number;
  beatDurationSec: number;
  stepDurationSec: number;
  totalBeats: number;
  beatIndex: number;
  beatPhase: number; // 0..1 within current quarter-note beat
  barIndex: number; // 0..3 within 4-bar chord loop
  stepInPhrase: number; // 0..63 within 4-bar 16th-note loop
  pulse: number; // 1 on the beat, decaying smoothly to 0
}

export function getTimingWindows(lenient: boolean): TimingWindows {
  return lenient ? LENIENT_WINDOWS : STANDARD_WINDOWS;
}

export function computeRhythmSnapshot(songTimeSec: number, bpm: number): RhythmSnapshot {
  const clampedTime = Math.max(0, songTimeSec);
  const beatDurationSec = 60 / bpm;
  const stepDurationSec = beatDurationSec / 4;
  const totalBeats = clampedTime / beatDurationSec;
  const beatIndex = Math.floor(totalBeats);
  const beatPhase = totalBeats - beatIndex;
  const totalSteps = Math.floor(clampedTime / stepDurationSec);
  const stepInPhrase = ((totalSteps % 64) + 64) % 64;
  const barIndex = Math.floor(stepInPhrase / 16);
  const pulse = Math.pow(1 - beatPhase, 2.4);

  return {
    bpm,
    beatDurationSec,
    stepDurationSec,
    totalBeats,
    beatIndex,
    beatPhase,
    barIndex,
    stepInPhrase,
    pulse,
  };
}

/**
 * Evaluates a player input timestamp against the musical beat grid.
 * Applies optional user audio-offset calibration (in ms).
 */
export function evaluateBeatTiming(
  songTimeSec: number,
  bpm: number,
  audioOffsetMs = 0,
  lenient = false,
): BeatJudgementResult {
  const beatDurationSec = 60 / bpm;
  const adjustedTime = songTimeSec - audioOffsetMs / 1000;
  const beatPos = adjustedTime / beatDurationSec;
  const nearestBeat = Math.round(beatPos);
  const deltaSec = (beatPos - nearestBeat) * beatDurationSec;
  const deltaMs = deltaSec * 1000;
  const absDeltaMs = Math.abs(deltaMs);

  const windows = getTimingWindows(lenient);
  let grade: BeatGrade = 'MISS';
  let comboDelta = 0;
  let powerMultiplier = 0.6;

  if (absDeltaMs <= windows.perfectMs) {
    grade = 'PERFECT';
    comboDelta = 2;
    powerMultiplier = 1.65;
  } else if (absDeltaMs <= windows.goodMs) {
    grade = 'GOOD';
    comboDelta = 1;
    powerMultiplier = 1.2;
  }

  return {
    grade,
    deltaMs,
    nearestBeat,
    comboDelta,
    powerMultiplier,
  };
}

/**
 * Computes groove tier (1..4) and damage multiplier from current rhythm combo.
 */
export function computeGrooveMultiplier(combo: number, feverActive: boolean): {
  tier: 1 | 2 | 3 | 4;
  label: string;
  multiplier: number;
} {
  if (feverActive) {
    return { tier: 4, label: 'FEVER OVERDRIVE', multiplier: 2.0 };
  }
  if (combo >= 30) {
    return { tier: 4, label: 'GROOVE S', multiplier: 1.6 };
  }
  if (combo >= 16) {
    return { tier: 3, label: 'GROOVE A', multiplier: 1.35 };
  }
  if (combo >= 6) {
    return { tier: 2, label: 'GROOVE B', multiplier: 1.15 };
  }
  return { tier: 1, label: 'GROOVE C', multiplier: 1.0 };
}
