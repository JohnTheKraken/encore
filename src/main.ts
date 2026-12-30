import './style.css';
import { GameEngine, type InputState } from './game/GameEngine';
import { ThreeRenderer } from './render/ThreeRenderer';
import { OverlayManager } from './ui/OverlayManager';

function bootstrap(): void {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const fxCanvas = document.getElementById('fx-canvas') as HTMLCanvasElement | null;
  const hudRoot = document.getElementById('hud-root');
  const overlayRoot = document.getElementById('overlay-root');

  if (!canvas || !fxCanvas || !hudRoot || !overlayRoot) {
    throw new Error('Missing required ENCORE DOM containers');
  }

  const renderer = new ThreeRenderer(canvas, fxCanvas);
  const engine = new GameEngine();
  const overlays = new OverlayManager(hudRoot, overlayRoot, engine);

  engine.setOnStateChange(() => {
    overlays.renderOverlay(true);
    overlays.renderHud();
  });

  const input: InputState = {
    up: false,
    down: false,
    left: false,
    right: false,
    mouseScreenX: window.innerWidth * 0.5,
    mouseScreenY: window.innerHeight * 0.5,
    mouseActive: false,
  };

  window.addEventListener('resize', () => renderer.resize());

  window.addEventListener('mousemove', (e) => {
    input.mouseScreenX = e.clientX;
    input.mouseScreenY = e.clientY;
    input.mouseActive = true;
  });

  window.addEventListener('mousedown', (e) => {
    if (engine.screen !== 'playing') return;
    if (e.button === 0) {
      engine.triggerBeatStrike();
    } else if (e.button === 2) {
      engine.triggerEncoreDrop();
    }
  });

  window.addEventListener('contextmenu', (e) => {
    if (engine.screen === 'playing') {
      e.preventDefault();
    }
  });

  window.addEventListener('keydown', (e) => {
    const code = e.code;

    if (code === 'KeyW' || code === 'ArrowUp') input.up = true;
    if (code === 'KeyS' || code === 'ArrowDown') input.down = true;
    if (code === 'KeyA' || code === 'ArrowLeft') input.left = true;
    if (code === 'KeyD' || code === 'ArrowRight') input.right = true;

    if (e.repeat) return;

    if (code === 'KeyM') {
      engine.music.setMuted(!engine.music.isMuted());
      overlays.renderOverlay(true);
      return;
    }

    if (engine.screen === 'title' && (code === 'Enter' || code === 'Space')) {
      e.preventDefault();
      engine.startNewRun();
      return;
    }

    if (engine.screen === 'draft') {
      if (code === 'Digit1') engine.selectDraftOption(0);
      if (code === 'Digit2') engine.selectDraftOption(1);
      if (code === 'Digit3') engine.selectDraftOption(2);
      return;
    }

    if (code === 'Escape') {
      if (engine.screen === 'playing' || engine.screen === 'paused') {
        engine.togglePause();
      }
      return;
    }

    if (engine.screen !== 'playing') return;

    if (code === 'Space' || code === 'ShiftLeft' || code === 'ShiftRight') {
      e.preventDefault();
      engine.triggerGrooveDash(input);
    } else if (code === 'KeyJ' || code === 'KeyF') {
      engine.triggerBeatStrike();
    } else if (code === 'KeyE' || code === 'KeyK' || code === 'KeyQ') {
      engine.triggerEncoreDrop();
    }
  });

  window.addEventListener('keyup', (e) => {
    const code = e.code;
    if (code === 'KeyW' || code === 'ArrowUp') input.up = false;
    if (code === 'KeyS' || code === 'ArrowDown') input.down = false;
    if (code === 'KeyA' || code === 'ArrowLeft') input.left = false;
    if (code === 'KeyD' || code === 'ArrowRight') input.right = false;
  });

  overlays.renderOverlay(true);

  let lastTimeMs = performance.now();
  let hudAccum = 0;

  const frame = (nowMs: number) => {
    const dt = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;

    if (input.mouseActive && engine.screen === 'playing') {
      const hit = renderer.screenToSimWorld(input.mouseScreenX, input.mouseScreenY);
      if (hit) {
        input.mouseWorldX = hit.x;
        input.mouseWorldY = hit.y;
      }
    }

    const { width, height } = renderer.getSize();
    engine.update(dt, input, width, height);
    renderer.render(engine, nowMs / 1000, dt);

    hudAccum += dt;
    if (hudAccum >= 0.05) {
      hudAccum = 0;
      overlays.renderHud();
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

bootstrap();
