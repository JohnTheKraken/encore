import type { GameSettings } from './types';

const SETTINGS_KEY = 'kraken.encore.settings.v1';
const BEST_RUN_KEY = 'kraken.encore.bestRun.v1';

export interface BestRunRecord {
  highScore: number;
  maxCombo: number;
  bestTimeSec: number;
  victories: number;
  lastTrackTitle: string;
}

export function createDefaultSettings(): GameSettings {
  return {
    masterVolume: 0.75,
    sfxVolume: 0.85,
    audioOffsetMs: 0,
    lenientTiming: false,
    screenShake: true,
    reducedFlash: false,
    showBeatRing: true,
    psxMode: 'crisp',
    crtScanlines: true,
  };
}

export function loadSettings(): GameSettings {
  const defaults = createDefaultSettings();
  if (typeof window === 'undefined' || !window.localStorage) return defaults;
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    const psxMode =
      parsed.psxMode === 'classic' || parsed.psxMode === 'crisp' || parsed.psxMode === 'hd'
        ? parsed.psxMode
        : defaults.psxMode;
    return {
      masterVolume: typeof parsed.masterVolume === 'number' ? clamp(parsed.masterVolume, 0, 1) : defaults.masterVolume,
      sfxVolume: typeof parsed.sfxVolume === 'number' ? clamp(parsed.sfxVolume, 0, 1) : defaults.sfxVolume,
      audioOffsetMs:
        typeof parsed.audioOffsetMs === 'number' ? clamp(parsed.audioOffsetMs, -150, 150) : defaults.audioOffsetMs,
      lenientTiming: typeof parsed.lenientTiming === 'boolean' ? parsed.lenientTiming : defaults.lenientTiming,
      screenShake: typeof parsed.screenShake === 'boolean' ? parsed.screenShake : defaults.screenShake,
      reducedFlash: typeof parsed.reducedFlash === 'boolean' ? parsed.reducedFlash : defaults.reducedFlash,
      showBeatRing: typeof parsed.showBeatRing === 'boolean' ? parsed.showBeatRing : defaults.showBeatRing,
      psxMode,
      crtScanlines: typeof parsed.crtScanlines === 'boolean' ? parsed.crtScanlines : defaults.crtScanlines,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: GameSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadBestRun(): BestRunRecord {
  const fallback: BestRunRecord = {
    highScore: 0,
    maxCombo: 0,
    bestTimeSec: 0,
    victories: 0,
    lastTrackTitle: '',
  };
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(BEST_RUN_KEY);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<BestRunRecord>) };
  } catch {
    return fallback;
  }
}

export function updateBestRun(candidate: {
  score: number;
  maxCombo: number;
  elapsedSec: number;
  victory: boolean;
  trackTitle: string;
}): BestRunRecord {
  const prev = loadBestRun();
  const next: BestRunRecord = {
    highScore: Math.max(prev.highScore, Math.round(candidate.score)),
    maxCombo: Math.max(prev.maxCombo, candidate.maxCombo),
    bestTimeSec: Math.max(prev.bestTimeSec, candidate.elapsedSec),
    victories: prev.victories + (candidate.victory ? 1 : 0),
    lastTrackTitle: candidate.trackTitle,
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(BEST_RUN_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
