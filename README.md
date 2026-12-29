# ENCORE

**Disco-Synth Rhythm Survivors** by **Kraken Games Studio**.

Step onto the neon dancefloor as **Vesper**, a groove-powered Bard battling endless waves of rhythm-synced Static Drones, Bass Brutes, Treble Dashers, and **DJ Null**. Every skill you draft is a live musical instrument that layers into a real-time Web Audio disco-synth track — so every single run composes its own unique song.

![ENCORE Disco-Synth Rhythm Survivors](encore.jpg)

## Features

- **Generative Multi-Track Soundtrack**: 8 playable instruments — *Four-on-the-Floor Drums*, *Funk Slap Bass*, *Arp Star Synth*, *Power-Chord Keytar*, *Disco Brass Section*, *Velvet Laser Strings*, *Sub-Bass 808 Turntable*, and *Talkbox Vocoder* — all harmonically locked to a live 4-bar chord progression (`Am9 → Fmaj7 → Dm9 → E7#9`).
- **Evolving Musical Patterns (Lv.1–5 Masterwork)**: Leveling an instrument doesn't just boost damage — it unlocks syncopated grooves, harmonic octaves, 16th-note flourishes, and Masterwork solo riffs.
- **Dead-as-Disco Active Rhythm Combat**: Instruments auto-fire on the beat while your active **Beat Accent Strike** (`LMB / J`), **Groove Dash** (`Space / Shift`), and **Encore Drop** (`E / RMB`) reward on-beat timing with combo multipliers, cooldown refunds, extra instrument accents, and Fever Overdrive.
- **Live Stem Mixer & Run Track Playback**: Watch every active instrument pulse in the live EQ HUD, solo/mute stems in the pause menu, and play back your completed run's custom track at the end of every run.

## Controls

| Keys | Action |
| --- | --- |
| `WASD / Arrows` | Move Bard |
| `LMB / J` | Beat Accent Strike (time on beat!) |
| `Space / Shift` | Groove Dash (on-beat = shockwave & cooldown refund) |
| `E / RMB` | Encore Drop (100% meter = Fever Overdrive) |
| `1 / 2 / 3` | Pick Instrument / Amp Card during Mix Tape Draft |
| `M` | Mute / Unmute Audio |
| `ESC` | Pause, Live Stem Mixer & Audio Offset Settings |

**Want all Kraken Games Studio titles in one place?** Download **[Kraken Launcher](https://github.com/JohnTheKraken/kraken-launcher)**.

<details>
<summary><strong>Development &amp; Source Scripts</strong></summary>

```bash
npm ci
npm run dev
```

- `npm run dev` — Start the Vite development server (`:5175`)
- `npm run build` — Type-check and build for production (`dist/`)
- `npm run typecheck` — Run `tsc --noEmit`
- `npm test` — Run Vitest unit tests

</details>
