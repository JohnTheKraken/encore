import { computeGrooveMultiplier } from '../audio/rhythmClock';
import { CHARACTER_LIST, CHARACTERS, getThemedInstrument } from '../data/characters';
import { AMPS, STARTER_INSTRUMENTS } from '../data/instruments';
import type { GameEngine } from '../game/GameEngine';
import { loadBestRun } from '../game/settingsStore';
import type { AmpId, CharacterId, InstrumentId } from '../game/types';

export class OverlayManager {
  private lastOverlaySignature = '';

  constructor(
    private hudRoot: HTMLElement,
    private overlayRoot: HTMLElement,
    private engine: GameEngine,
  ) {}

  public applyThemeToDocument(): void {
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.theme = this.engine.characterId;
    }
  }

  public renderOverlay(force = false): void {
    this.applyThemeToDocument();
    const sig = this.computeOverlaySignature();
    if (!force && sig === this.lastOverlaySignature) return;
    this.lastOverlaySignature = sig;

    if (this.engine.screen === 'playing') {
      this.overlayRoot.innerHTML = '';
      return;
    }

    if (this.engine.screen === 'title') {
      this.renderTitleScreen();
    } else if (this.engine.screen === 'draft') {
      this.renderDraftScreen();
    } else if (this.engine.screen === 'paused') {
      this.renderPauseScreen();
    } else {
      this.renderSummaryScreen(this.engine.screen === 'victory');
    }
  }

  public renderHud(): void {
    if (this.engine.screen !== 'playing' && this.engine.screen !== 'draft' && this.engine.screen !== 'paused') {
      this.hudRoot.innerHTML = '';
      return;
    }

    const p = this.engine.player;
    const stats = this.engine.stats;
    const char = CHARACTERS[this.engine.characterId];
    const snap = this.engine.music.getRhythmSnapshot();
    const chord = char.chords[snap.barIndex % char.chords.length];
    const groove = computeGrooveMultiplier(stats.combo, p.feverTimer > 0);
    const xpPct = Math.min(100, (p.xp / Math.max(1, p.xpToNext)) * 100);
    const hpPct = Math.min(100, (p.hp / Math.max(1, p.maxHp)) * 100);
    const encoreReady = p.encoreMeter >= 100;

    const stemsHtml = this.engine
      .getOwnedInstrumentList()
      .map((inst) => {
        const def = getThemedInstrument(this.engine.characterId, inst.id);
        const eq = inst.muted ? 0.08 : Math.max(0.14, inst.eqLevel);
        const h1 = Math.round(3 + eq * 13);
        const h2 = Math.round(3 + Math.min(1, eq * 1.15) * 13);
        const h3 = Math.round(3 + eq * 10);
        const lvlLabel = inst.level >= 5 ? '★MAX' : `Lv.${inst.level}`;
        return `
          <div class="stem-strip" style="--stem-color: ${def.color}; opacity: ${inst.muted ? 0.45 : 1}">
            <span>${def.icon}</span>
            <span class="stem-name">${def.name}</span>
            <div class="stem-eq">
              <div class="stem-eq-bar" style="height:${h1}px"></div>
              <div class="stem-eq-bar" style="height:${h2}px"></div>
              <div class="stem-eq-bar" style="height:${h3}px"></div>
            </div>
            <span class="stem-lvl">${lvlLabel}</span>
          </div>
        `;
      })
      .join('');

    const boss = this.engine.activeBoss;
    const bossHtml = boss
      ? `
        <div class="boss-bar">
          <div class="boss-bar-title">
            <span>👑 ${boss.name ?? 'HEADLINER'}</span>
            <span>${Math.max(0, Math.ceil(boss.hp))} / ${boss.maxHp}</span>
          </div>
          <div class="boss-bar-track">
            <div class="boss-bar-fill" style="width:${Math.max(0, (boss.hp / boss.maxHp) * 100)}%"></div>
          </div>
        </div>
      `
      : '';

    this.hudRoot.innerHTML = `
      <div class="xp-bar-top"><div class="xp-bar-fill" style="width:${xpPct.toFixed(1)}%"></div></div>
      <div class="hud-top">
        <div class="hud-card hud-vitals">
          <div class="hp-row">
            <span>${char.name} · HP ${Math.ceil(p.hp)} / ${p.maxHp}</span>
            <span style="color:var(--gold)">LVL ${p.level}</span>
          </div>
          <div class="hp-track"><div class="hp-fill" style="width:${hpPct.toFixed(1)}%"></div></div>
          <div class="hud-subrow">
            <span>KILLS <strong>${stats.kills}</strong></span>
            <span>SCORE <strong>${stats.score.toLocaleString()}</strong></span>
            <span>BEAT <strong>${this.engine.getAccuracyPercent()}%</strong></span>
          </div>
        </div>

        <div class="hud-card hud-center">
          <div class="hud-clock">${formatClock(stats.elapsedSec)}</div>
          <div class="hud-chord-row">
            <span>${char.bpm} BPM</span>
            <span class="chord-pill">${chord.name}</span>
            <span>${this.engine.instruments.size}/6 STEMS</span>
          </div>
        </div>

        <div class="hud-card hud-groove">
          <div class="combo-num">${stats.combo}x</div>
          <div class="groove-tier">${groove.label} · ${groove.multiplier.toFixed(2)}× DMG</div>
          <div class="encore-wrap">
            <div class="encore-label ${encoreReady ? 'ready' : ''}">
              <span>${p.feverTimer > 0 ? `${char.encoreVerb} ${p.feverTimer.toFixed(1)}s` : encoreReady ? `PRESS [E] — ${char.encoreVerb}!` : char.encoreVerb}</span>
              <span>${p.feverTimer > 0 ? 'MAX' : `${Math.floor(p.encoreMeter)}%`}</span>
            </div>
            <div class="encore-track">
              <div class="encore-fill" style="width:${p.feverTimer > 0 ? (p.feverTimer / 9) * 100 : p.encoreMeter}%"></div>
            </div>
          </div>
        </div>
      </div>

      ${bossHtml}

      <div class="stem-hud">
        <div class="stem-hud-title">LIVE TRACK STEMS · ${char.title.toUpperCase()}</div>
        ${stemsHtml}
      </div>

      <div class="hud-hints">
        <div class="hud-hint-pill"><kbd>LMB / J</kbd> Beat Strike · <kbd>SPACE</kbd> Groove Dash</div>
        <div class="hud-hint-pill"><kbd>E / RMB</kbd> ${char.encoreVerb} · <kbd>ESC</kbd> Stem Mixer</div>
      </div>
    `;
  }

  private renderTitleScreen(): void {
    const best = loadBestRun();
    const activeChar = CHARACTERS[this.engine.characterId];

    const charsHtml = CHARACTER_LIST.map((c) => {
      const selected = c.id === this.engine.characterId;
      const previewIcons = (['drums', 'bass', 'synth', 'keytar'] as InstrumentId[])
        .map((id) => `${c.instruments[id].icon} ${c.instruments[id].name}`)
        .join(' · ');
      return `
        <button
          class="character-card ${selected ? 'selected' : ''}"
          data-character="${c.id}"
          style="--char-accent:${c.uiTheme.accent}; --char-gold:${c.uiTheme.gold}"
        >
          <div class="character-portrait-wrap">
            <img class="character-portrait" src="${c.portraitUrl}" alt="${c.name} — ${c.title}" />
            <div class="character-portrait-scrim"></div>
            <span class="character-genre-pill">${c.genreTag}</span>
            ${selected ? '<span class="character-selected-badge">SELECTED</span>' : ''}
          </div>
          <div class="character-card-body">
            <div class="character-name-row">
              <span class="character-name">${c.name}</span>
              <span class="character-role">${c.title}</span>
            </div>
            <div class="character-desc">${c.description}</div>
            <div class="character-instruments-preview">${previewIcons}</div>
          </div>
        </button>
      `;
    }).join('');

    const startersHtml = STARTER_INSTRUMENTS.map((baseInst) => {
      const themed = getThemedInstrument(this.engine.characterId, baseInst.id);
      const selected = baseInst.id === this.engine.starterInstrument ? 'selected' : '';
      return `
        <button class="choice-btn ${selected}" data-starter="${baseInst.id}">
          <div class="choice-title">
            <span>${themed.icon}</span>
            <span>${themed.name}</span>
          </div>
          <div class="choice-meta">${themed.subtitle}</div>
        </button>
      `;
    }).join('');

    const bestLine =
      best.highScore > 0
        ? `<div style="margin-top:10px;font-size:12px;color:var(--muted)">
          BEST SCORE <strong style="color:var(--gold)">${best.highScore.toLocaleString()}</strong> ·
          MAX COMBO <strong style="color:var(--secondary)">${best.maxCombo}x</strong> ·
          VICTORIES <strong style="color:var(--green)">${best.victories}</strong>
          ${best.lastTrackTitle ? ` · LAST TRACK: <em>"${best.lastTrackTitle}"</em>` : ''}
        </div>`
        : '';

    this.overlayRoot.innerHTML = `
      <div class="overlay-backdrop">
        <div class="modal-panel">
          <div class="title-header-row">
            <div>
              <div class="studio-badge">✦ KRAKEN GAMES STUDIO // RHYTHM SURVIVORS</div>
              <h1 class="title-logo">ENCORE</h1>
            </div>
            <div style="text-align:right;font-size:12px;color:var(--muted)">
              <strong style="color:var(--gold)">${activeChar.keyLabel}</strong> · ${activeChar.progressionLabel}
            </div>
          </div>
          <p class="title-subtitle">
            Choose your musical virtuoso. Each character transforms the <strong>world, UI theme, enemies, and 8-instrument live soundtrack</strong>.
            Every skill you draft adds a new live musical layer to your run!
          </p>

          <div class="section-heading">1. Select Your Virtuoso &amp; Theme</div>
          <div class="character-grid">${charsHtml}</div>

          <div class="section-heading">2. Opening Instrument for ${activeChar.name}</div>
          <div class="choice-grid">${startersHtml}</div>

          <button class="primary-cta" id="btn-start-run">▶ TAKE THE STAGE AS ${activeChar.name}</button>

          <div class="controls-strip">
            <div class="control-chip"><strong>WASD / Arrows</strong>Move</div>
            <div class="control-chip"><strong>LMB / J</strong>Beat Accent Strike</div>
            <div class="control-chip"><strong>Space / Shift</strong>Groove Dash</div>
            <div class="control-chip"><strong>E / RMB</strong>${activeChar.encoreVerb}</div>
            <div class="control-chip"><strong>ESC</strong>Pause &amp; Live Stem Mixer</div>
          </div>
          ${bestLine}
        </div>
      </div>
    `;

    this.overlayRoot.querySelectorAll<HTMLButtonElement>('[data-character]').forEach((btn) => {
      btn.onclick = () => {
        this.engine.selectCharacter(btn.dataset.character as CharacterId);
        this.renderOverlay(true);
      };
    });
    this.overlayRoot.querySelectorAll<HTMLButtonElement>('[data-starter]').forEach((btn) => {
      btn.onclick = () => {
        this.engine.starterInstrument = btn.dataset.starter as InstrumentId;
        this.renderOverlay(true);
      };
    });
    const startBtn = this.overlayRoot.querySelector<HTMLButtonElement>('#btn-start-run');
    if (startBtn) {
      startBtn.onclick = () => this.engine.startNewRun();
    }
  }

  private renderDraftScreen(): void {
    const cardsHtml = this.engine.draftOptions
      .map((opt, idx) => {
        if (opt.kind === 'instrument') {
          const def = getThemedInstrument(this.engine.characterId, opt.id as InstrumentId);
          const badgeClass = opt.isMasterwork ? 'masterwork' : opt.isNew ? 'new' : '';
          const badgeText = opt.isMasterwork
            ? '★ LV.5 MASTERWORK'
            : opt.isNew
              ? `+ NEW ${def.role} STEM`
              : `LV.${opt.nextLevel - 1} → LV.${opt.nextLevel}`;
          return `
            <button class="draft-card" data-draft="${idx}" style="--card-color:${def.color}">
              <div class="draft-card-top">
                <span class="draft-key">KEY ${idx + 1}</span>
                <span class="draft-badge ${badgeClass}">${badgeText}</span>
              </div>
              <div class="draft-icon">${def.icon}</div>
              <h3 class="draft-name">${def.name}</h3>
              <div class="draft-sub">${def.subtitle}</div>
              <div class="draft-music-box">
                <span>♫ SONG LAYER UNLOCKED</span>
                ${def.musicLayers[opt.nextLevel - 1]}
              </div>
              <div class="draft-combat">${def.levelDescriptions[opt.nextLevel - 1]}</div>
            </button>
          `;
        }

        const amp = AMPS[opt.id as AmpId];
        return `
          <button class="draft-card" data-draft="${idx}" style="--card-color:${amp.color}">
            <div class="draft-card-top">
              <span class="draft-key">KEY ${idx + 1}</span>
              <span class="draft-badge">${opt.isNew ? '+ STAGE AMP' : `LV.${opt.nextLevel - 1} → LV.${opt.nextLevel}`}</span>
            </div>
            <div class="draft-icon">${amp.icon}</div>
            <h3 class="draft-name">${amp.name}</h3>
            <div class="draft-sub">Passive Stage Upgrade</div>
            <div class="draft-music-box">
              <span>⚡ BONUS</span>
              ${amp.perLevelLabel}
            </div>
            <div class="draft-combat">${amp.summary}</div>
          </button>
        `;
      })
      .join('');

    this.overlayRoot.innerHTML = `
      <div class="overlay-backdrop">
        <div class="modal-panel">
          <div class="studio-badge">♫ LEVEL ${this.engine.player.level} // LIVE ARRANGEMENT DRAFT</div>
          <h2 style="margin:0;font-family:var(--font-display);font-size:28px;font-weight:900">LAYER YOUR NEXT INSTRUMENT</h2>
          <p style="margin:6px 0 0;color:var(--muted);font-size:14px">
            Pick an instrument to add to your live arrangement, or upgrade your stage power. Press <strong>1 / 2 / 3</strong> or click a card.
          </p>
          <div class="draft-grid">${cardsHtml}</div>
        </div>
      </div>
    `;

    this.overlayRoot.querySelectorAll<HTMLButtonElement>('[data-draft]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.draft);
        this.engine.selectDraftOption(idx);
      };
    });
  }

  private renderStemMixerRow(inst: { id: InstrumentId; level: number; volume: number; muted: boolean; solo: boolean }, extraMeta = ''): string {
    const def = getThemedInstrument(this.engine.characterId, inst.id);
    const volPct = Math.round((inst.volume ?? 1) * 100);
    return `
      <div class="mixer-row" style="--stem-color:${def.color}">
        <div class="mixer-row-top">
          <div>
            <strong>${def.icon} ${def.name}</strong>
            <span style="color:var(--gold);font-size:11px;margin-left:6px">Lv.${inst.level}</span>
            ${extraMeta}
          </div>
          <div style="display:flex;gap:6px">
            <button class="mixer-btn ${inst.muted ? 'active-mute' : ''}" data-mute="${inst.id}" title="Mute stem">M</button>
            <button class="mixer-btn ${inst.solo ? 'active-solo' : ''}" data-solo="${inst.id}" title="Solo stem">S</button>
          </div>
        </div>
        <div class="mixer-vol-row">
          <span class="mixer-vol-icon" aria-hidden="true">🔊</span>
          <input
            type="range"
            class="stem-vol-slider"
            data-stem-vol="${inst.id}"
            min="0"
            max="100"
            value="${volPct}"
            aria-label="${def.name} volume"
          />
          <span class="mixer-vol-val" data-stem-vol-label="${inst.id}">${volPct}%</span>
        </div>
      </div>
    `;
  }

  private renderPauseScreen(): void {
    const s = this.engine.settings;
    const mixerHtml = this.engine
      .getOwnedInstrumentList()
      .map((inst) => this.renderStemMixerRow(inst))
      .join('');

    this.overlayRoot.innerHTML = `
      <div class="overlay-backdrop">
        <div class="modal-panel">
          <div class="studio-badge">⏸ PAUSED // LIVE STEM MIXER &amp; SETTINGS</div>
          <h2 style="margin:0;font-family:var(--font-display);font-size:28px;font-weight:900">ARRANGEMENT MIXER &amp; CALIBRATION</h2>

          <div class="two-col">
            <div>
              <div class="section-heading">Active Track Stems (Volume · Mute · Solo)</div>
              ${mixerHtml || '<div style="color:var(--muted);font-size:13px">No stems active.</div>'}
            </div>

            <div>
              <div class="section-heading">Audio, Rhythm &amp; Graphics Settings</div>
              <div class="setting-row">
                <span id="lbl-master">Master Volume (${Math.round(s.masterVolume * 100)}%)</span>
                <input type="range" id="set-master" min="0" max="100" value="${Math.round(s.masterVolume * 100)}" />
              </div>
              <div class="setting-row">
                <span id="lbl-sfx">SFX Volume (${Math.round(s.sfxVolume * 100)}%)</span>
                <input type="range" id="set-sfx" min="0" max="100" value="${Math.round(s.sfxVolume * 100)}" />
              </div>
              <div class="setting-row">
                <span id="lbl-offset">Beat Audio Offset (${s.audioOffsetMs >= 0 ? '+' : ''}${s.audioOffsetMs}ms)</span>
                <input type="range" id="set-offset" min="-150" max="150" step="5" value="${s.audioOffsetMs}" />
              </div>
              <div class="setting-row">
                <span>Lenient Beat Window (Accessibility)</span>
                <input type="checkbox" id="set-lenient" ${s.lenientTiming ? 'checked' : ''} />
              </div>
              <div class="setting-row">
                <span>Diegetic Beat Ring Around Hero</span>
                <input type="checkbox" id="set-ring" ${s.showBeatRing ? 'checked' : ''} />
              </div>
              <div class="setting-row">
                <span>Screen Shake</span>
                <input type="checkbox" id="set-shake" ${s.screenShake ? 'checked' : ''} />
              </div>
              <div class="setting-row">
                <span>PS1 Graphics Mode</span>
                <select id="set-psx-mode" class="setting-select">
                  <option value="crisp" ${s.psxMode === 'crisp' ? 'selected' : ''}>PS1 Crisp (288p + Dither)</option>
                  <option value="classic" ${s.psxMode === 'classic' ? 'selected' : ''}>PS1 Classic (192p Chunky)</option>
                  <option value="hd" ${s.psxMode === 'hd' ? 'selected' : ''}>High-Res 3D</option>
                </select>
              </div>
              <div class="setting-row">
                <span>CRT Scanlines</span>
                <input type="checkbox" id="set-scanlines" ${s.crtScanlines ? 'checked' : ''} />
              </div>
              <div class="setting-row">
                <span>Reduced Floor Flashing</span>
                <input type="checkbox" id="set-flash" ${s.reducedFlash ? 'checked' : ''} />
              </div>
            </div>
          </div>

          <div class="btn-row">
            <button class="primary-cta" style="margin-top:0;flex:1" id="btn-resume">▶ RESUME SET (ESC)</button>
            <button class="secondary-btn" id="btn-restart">↻ Restart Run</button>
            <button class="secondary-btn" id="btn-quit">⌂ Character Select</button>
          </div>
        </div>
      </div>
    `;

    this.bindMixerButtons();
    this.overlayRoot.querySelector<HTMLInputElement>('#set-master')?.addEventListener('input', (e) => {
      const pct = Number((e.target as HTMLInputElement).value);
      const lbl = this.overlayRoot.querySelector('#lbl-master');
      if (lbl) lbl.textContent = `Master Volume (${pct}%)`;
      this.engine.updateSettings({ masterVolume: pct / 100 }, false);
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-sfx')?.addEventListener('input', (e) => {
      const pct = Number((e.target as HTMLInputElement).value);
      const lbl = this.overlayRoot.querySelector('#lbl-sfx');
      if (lbl) lbl.textContent = `SFX Volume (${pct}%)`;
      this.engine.updateSettings({ sfxVolume: pct / 100 }, false);
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-offset')?.addEventListener('input', (e) => {
      const ms = Number((e.target as HTMLInputElement).value);
      const lbl = this.overlayRoot.querySelector('#lbl-offset');
      if (lbl) lbl.textContent = `Beat Audio Offset (${ms >= 0 ? '+' : ''}${ms}ms)`;
      this.engine.updateSettings({ audioOffsetMs: ms }, false);
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-lenient')?.addEventListener('change', (e) => {
      this.engine.updateSettings({ lenientTiming: (e.target as HTMLInputElement).checked });
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-ring')?.addEventListener('change', (e) => {
      this.engine.updateSettings({ showBeatRing: (e.target as HTMLInputElement).checked });
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-shake')?.addEventListener('change', (e) => {
      this.engine.updateSettings({ screenShake: (e.target as HTMLInputElement).checked });
    });
    this.overlayRoot.querySelector<HTMLSelectElement>('#set-psx-mode')?.addEventListener('change', (e) => {
      const mode = (e.target as HTMLSelectElement).value as 'classic' | 'crisp' | 'hd';
      this.engine.updateSettings({ psxMode: mode });
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-scanlines')?.addEventListener('change', (e) => {
      this.engine.updateSettings({ crtScanlines: (e.target as HTMLInputElement).checked });
    });
    this.overlayRoot.querySelector<HTMLInputElement>('#set-flash')?.addEventListener('change', (e) => {
      this.engine.updateSettings({ reducedFlash: (e.target as HTMLInputElement).checked });
    });

    this.overlayRoot.querySelector('#btn-resume')?.addEventListener('click', () => this.engine.togglePause());
    this.overlayRoot.querySelector('#btn-restart')?.addEventListener('click', () => this.engine.startNewRun());
    this.overlayRoot.querySelector('#btn-quit')?.addEventListener('click', () => this.engine.returnToTitle());
  }

  private renderSummaryScreen(victory: boolean): void {
    const st = this.engine.stats;
    const char = CHARACTERS[this.engine.characterId];
    const stemsHtml = this.engine
      .getOwnedInstrumentList()
      .map((inst) => {
        const dmg = st.damageByInstrument[inst.id] ?? 0;
        return this.renderStemMixerRow(
          inst,
          `<span style="color:var(--muted);font-size:11px;margin-left:8px">${dmg.toLocaleString()} dmg</span>`,
        );
      })
      .join('');

    this.overlayRoot.innerHTML = `
      <div class="overlay-backdrop">
        <div class="modal-panel">
          <div class="studio-badge">${victory ? `★ ${char.name} TRIUMPHS // ENCORE COMPLETE` : '✦ SET ENDED // TRACK RECORDED'}</div>
          <h2 style="margin:0;font-family:var(--font-display);font-size:34px;font-weight:950;color:${victory ? 'var(--gold)' : 'var(--accent)'}">
            ${victory ? 'STANDING OVATION!' : 'THE CURTAIN FALLS'}
          </h2>

          <div class="track-banner">
            <div style="font-size:11px;font-weight:800;letter-spacing:0.14em;color:var(--gold)">
              ♫ NOW PLAYING ${char.name}'S CUSTOM ARRANGEMENT (${char.bpm} BPM · ${char.keyLabel})
            </div>
            <div style="font-family:var(--font-display);font-size:20px;font-weight:900;margin-top:4px">"${this.engine.finalTrackTitle}"</div>
            <div style="font-size:12px;color:var(--muted);margin-top:3px">
              Adjust each instrument's <strong>volume slider</strong> or use <strong>M</strong> / <strong>S</strong> below to remix the song you built this run!
            </div>
          </div>

          <div class="stat-grid">
            <div class="stat-box"><div class="stat-box-label">Score</div><div class="stat-box-val" style="color:var(--gold)">${st.score.toLocaleString()}</div></div>
            <div class="stat-box"><div class="stat-box-label">Time</div><div class="stat-box-val">${formatClock(st.elapsedSec)}</div></div>
            <div class="stat-box"><div class="stat-box-label">Kills</div><div class="stat-box-val">${st.kills}</div></div>
            <div class="stat-box"><div class="stat-box-label">Max Combo</div><div class="stat-box-val" style="color:var(--secondary)">${st.maxCombo}x</div></div>
            <div class="stat-box"><div class="stat-box-label">On-Beat Acc</div><div class="stat-box-val" style="color:var(--green)">${this.engine.getAccuracyPercent()}%</div></div>
            <div class="stat-box"><div class="stat-box-label">${char.encoreVerb}s</div><div class="stat-box-val">${st.encoreDropsUsed}</div></div>
          </div>

          <div class="section-heading">Your Track's Instrument Stems</div>
          ${stemsHtml}

          <div class="btn-row">
            <button class="primary-cta" style="margin-top:0;flex:1" id="btn-play-again">▶ PLAY AGAIN AS ${char.name}</button>
            <button class="secondary-btn" id="btn-toggle-jam">${this.engine.music.isMuted() ? '🔊 Unmute Track' : '🔇 Mute Track'}</button>
            <button class="secondary-btn" id="btn-back-title">⌂ Character Select</button>
          </div>
        </div>
      </div>
    `;

    this.bindMixerButtons();
    this.overlayRoot.querySelector('#btn-play-again')?.addEventListener('click', () => this.engine.startNewRun());
    this.overlayRoot.querySelector('#btn-back-title')?.addEventListener('click', () => this.engine.returnToTitle());
    this.overlayRoot.querySelector('#btn-toggle-jam')?.addEventListener('click', () => {
      this.engine.music.setMuted(!this.engine.music.isMuted());
      this.renderOverlay(true);
    });
  }

  private bindMixerButtons(): void {
    this.overlayRoot.querySelectorAll<HTMLButtonElement>('[data-mute]').forEach((btn) => {
      btn.onclick = () => this.engine.toggleStemMute(btn.dataset.mute as InstrumentId);
    });
    this.overlayRoot.querySelectorAll<HTMLButtonElement>('[data-solo]').forEach((btn) => {
      btn.onclick = () => this.engine.toggleStemSolo(btn.dataset.solo as InstrumentId);
    });
    this.overlayRoot.querySelectorAll<HTMLInputElement>('[data-stem-vol]').forEach((slider) => {
      slider.addEventListener('input', () => {
        const id = slider.dataset.stemVol as InstrumentId;
        const pct = Number(slider.value);
        this.engine.setStemVolume(id, pct / 100, false);
        const lbl = this.overlayRoot.querySelector(`[data-stem-vol-label="${id}"]`);
        if (lbl) lbl.textContent = `${pct}%`;
        if (pct > 0) {
          this.overlayRoot.querySelector(`[data-mute="${id}"]`)?.classList.remove('active-mute');
        }
      });
    });
  }

  private computeOverlaySignature(): string {
    const instSig = this.engine
      .getOwnedInstrumentList()
      .map((i) => `${i.id}:${i.level}:${i.muted ? 1 : 0}:${i.solo ? 1 : 0}`)
      .join(',');
    return [
      this.engine.screen,
      this.engine.characterId,
      this.engine.starterInstrument,
      this.engine.player.level,
      instSig,
      JSON.stringify(this.engine.settings),
      this.engine.music.isMuted() ? 'm' : 'u',
    ].join('|');
  }
}

export function formatClock(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}
