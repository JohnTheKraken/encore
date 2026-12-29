import { describe, expect, it } from 'vitest';
import { GameEngine, type InputState } from './GameEngine';

const IDLE_INPUT: InputState = {
  up: false,
  down: false,
  left: false,
  right: false,
  mouseScreenX: 640,
  mouseScreenY: 360,
  mouseActive: false,
};

describe('GameEngine rhythm-survivors simulation', () => {
  it('starts a run with the chosen starter instrument and initial enemies', () => {
    const engine = new GameEngine();
    engine.startNewRun('neon_overdrive', 'synth');

    expect(engine.screen).toBe('playing');
    expect(engine.instruments.get('synth')?.level).toBe(1);
    expect(engine.enemies.length).toBeGreaterThanOrEqual(8);
    engine.music.stop();
  });

  it('supports adding/upgrading stems, muting, soloing, and triggering Encore Drop', () => {
    const engine = new GameEngine();
    engine.startNewRun('club_cataclysm', 'drums');

    engine.addOrUpgradeInstrument('bass');
    engine.addOrUpgradeInstrument('bass');
    expect(engine.instruments.get('bass')?.level).toBe(2);

    engine.toggleStemMute('bass');
    expect(engine.instruments.get('bass')?.muted).toBe(true);

    engine.toggleStemSolo('drums');
    expect(engine.instruments.get('drums')?.solo).toBe(true);

    // Charge and trigger Encore Drop
    engine.player.encoreMeter = 100;
    engine.triggerEncoreDrop();
    expect(engine.player.encoreMeter).toBe(0);
    expect(engine.player.feverTimer).toBeGreaterThan(0);
    expect(engine.stats.encoreDropsUsed).toBe(1);

    // Advance simulation frames safely
    for (let i = 0; i < 10; i += 1) {
      engine.update(0.016, IDLE_INPUT, 1280, 720);
    }
    expect(engine.stats.elapsedSec).toBeGreaterThan(0.1);
    engine.music.stop();
  });
});
