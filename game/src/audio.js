// Tideglass Reef — audio.js
// All sound is synthesized live with WebAudio: no audio files, no network.
// Ambient music is a slow pentatonic pad + pluck loop with a soft echo,
// meant to sit far under the game. Each effect has its own timbre so the
// player can tell a pearl from a key from a jellyfish sting by ear alone.
//
// The AudioContext is created lazily in ensure() (call it from the first
// user gesture, e.g. the Play button). Every public method is a safe
// no-op before ensure() and while muted.

// ---------------------------------------------------------------------------
// Music data — C major pentatonic (C D E G A), the classic "can't play a
// wrong note" scale, over a gentle Cmaj9 – Am7 – Fmaj9 – Gadd9 loop.
// Notes are MIDI numbers; midiToFreq() converts them.
// ---------------------------------------------------------------------------

const CHORDS = [
  { root: 48, pad: [60, 64, 67, 71] }, // Cmaj9-ish: C3 | C4 E4 G4 B4
  { root: 45, pad: [57, 60, 64, 67] }, // Am7:       A2 | A3 C4 E4 G4
  { root: 41, pad: [53, 57, 60, 64] }, // Fmaj9-ish: F2 | F3 A3 C4 E4
  { root: 43, pad: [55, 59, 62, 67] }, // Gadd9-ish: G2 | G3 B3 D4 G4
];

// Pluck melody pool, two pentatonic octaves above the pad.
const PLUCK_SCALE = [72, 74, 76, 79, 81, 84, 86, 88];

// One bar of plucks: [eighth-note step, scale index]. Sparse on purpose —
// two or three droplets per bar, drifting like bubbles. The pattern shifts
// by chord so the loop never feels metronomic.
const PLUCK_PATTERNS = [
  [[0, 2], [3, 4], [6, 3]],
  [[2, 3], [5, 1]],
  [[0, 4], [4, 5], [7, 4]],
  [[1, 3], [4, 2], [6, 0]],
];

const BAR_SECONDS = 4.8; // one chord per bar, ~50 bpm in 4/4
const MASTER_VOLUME = 0.9;
const MUSIC_VOLUME = 0.55;

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// ---------------------------------------------------------------------------
// TideAudio
// ---------------------------------------------------------------------------

export class TideAudio {
  constructor() {
    this.ctx = null; // AudioContext, created in ensure()
    this.muted = false;

    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.echoSend = null; // plucks feed a feedback delay for underwater space
    this.noiseBuffer = null;

    this.wantMusic = false; // startMusic() called before ensure()
    this.musicOn = false;
    this.schedulerId = null;
    this.nextBarTime = 0;
    this.chordIndex = 0;

    this.stepAlt = false; // alternate two pitches for left/right "swim" steps
    this.lastStepAt = -Infinity;
    this.lastBumpAt = -Infinity;
  }

  // -- lifecycle ------------------------------------------------------------

  // Create (or resume) the AudioContext. Safe to call repeatedly; call it
  // from a user gesture so the browser allows sound to start.
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return; // very old browser: stay silent, never throw
    try {
      this.ctx = new AudioCtor();
    } catch (err) {
      this.ctx = null;
      return;
    }
    this.buildGraph();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (this.wantMusic) this.startMusic();
  }

  // master <- music, sfx; a gentle compressor keeps stacked effects tame.
  buildGraph() {
    const ctx = this.ctx;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 24;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.24;
    compressor.connect(ctx.destination);

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : MASTER_VOLUME;
    this.masterGain.connect(compressor);

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0; // faded in by startMusic()
    this.musicGain.connect(this.masterGain);

    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = 0.9;
    this.sfxGain.connect(this.masterGain);

    // Feedback echo: delay -> lowpass (each repeat darker) -> back to delay,
    // with a tap into the music bus. This is what makes plucks feel submerged.
    const delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.42;
    const echoFilter = ctx.createBiquadFilter();
    echoFilter.type = 'lowpass';
    echoFilter.frequency.value = 1600;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.34;
    const echoOut = ctx.createGain();
    echoOut.gain.value = 0.5;
    delay.connect(echoFilter);
    echoFilter.connect(feedback);
    feedback.connect(delay);
    echoFilter.connect(echoOut);
    echoOut.connect(this.musicGain);
    this.echoSend = delay;

    // One shared white-noise buffer, reused by every noise-based effect.
    const length = Math.floor(ctx.sampleRate * 1.0);
    this.noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  }

  // Flip mute and return the new state. Music keeps scheduling while muted
  // (master gain is 0), so unmuting resumes mid-phrase instead of restarting.
  toggleMute() {
    this.muted = !this.muted;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : MASTER_VOLUME, now, 0.03);
    }
    return this.muted;
  }

  // -- ambient music ----------------------------------------------------------

  startMusic() {
    this.wantMusic = true;
    if (!this.ctx || this.musicOn) return; // ensure() will start it later
    this.musicOn = true;
    const now = this.ctx.currentTime;
    this.musicGain.gain.cancelScheduledValues(now);
    this.musicGain.gain.setTargetAtTime(MUSIC_VOLUME, now, 0.8); // slow fade-in
    this.nextBarTime = now + 0.1;
    // Lookahead scheduler: wake often, schedule bars a little ahead of time
    // so pad attacks land exactly on the bar line.
    this.schedulerId = setInterval(() => this.scheduleAhead(), 120);
    this.scheduleAhead();
  }

  stopMusic() {
    this.wantMusic = false;
    if (!this.ctx || !this.musicOn) return;
    this.musicOn = false;
    if (this.schedulerId !== null) {
      clearInterval(this.schedulerId);
      this.schedulerId = null;
    }
    const now = this.ctx.currentTime;
    this.musicGain.gain.cancelScheduledValues(now);
    this.musicGain.gain.setTargetAtTime(0, now, 0.25); // fade the tail out
  }

  scheduleAhead() {
    if (!this.musicOn || !this.ctx) return;
    // If the tab was hidden, setInterval stalls while the audio clock runs
    // on. Skip the missed bars instead of stacking them all into "now".
    if (this.nextBarTime < this.ctx.currentTime - 0.1) {
      this.nextBarTime = this.ctx.currentTime + 0.1;
    }
    while (this.nextBarTime < this.ctx.currentTime + 0.6) {
      this.scheduleBar(this.nextBarTime, this.chordIndex);
      this.chordIndex = (this.chordIndex + 1) % CHORDS.length;
      this.nextBarTime += BAR_SECONDS;
    }
  }

  // One bar: a soft root note, a detuned pad chord swelling in and out,
  // and a few sparse pentatonic plucks sent through the echo.
  scheduleBar(startTime, chordIndex) {
    const chord = CHORDS[chordIndex];

    // Root: a low sine heartbeat, barely there.
    this.tone({
      freq: midiToFreq(chord.root), type: 'sine', at: startTime,
      duration: BAR_SECONDS, volume: 0.10, attack: 0.6,
      release: 1.6, destination: this.musicGain,
    });

    // Pad: two slightly detuned triangles per chord tone through one
    // lowpass, so the chord breathes instead of buzzing.
    const padFilter = this.ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 900;
    padFilter.Q.value = 0.4;
    padFilter.connect(this.musicGain);
    for (const midi of chord.pad) {
      for (const detune of [-5, 5]) { // cents
        this.tone({
          freq: midiToFreq(midi), type: 'triangle', detune, at: startTime,
          duration: BAR_SECONDS + 0.8, volume: 0.028, attack: 1.4,
          release: 2.0, destination: padFilter,
        });
      }
    }

    // Plucks: droplet notes on eighth-note steps, each with a quiet
    // octave harmonic, fed dry + into the echo.
    const eighth = BAR_SECONDS / 8;
    for (const [step, scaleIndex] of PLUCK_PATTERNS[chordIndex]) {
      const at = startTime + step * eighth;
      const freq = midiToFreq(PLUCK_SCALE[scaleIndex]);
      this.tone({
        freq, type: 'sine', at, duration: 1.4, volume: 0.11,
        attack: 0.005, release: 1.3, destination: this.musicGain,
        echo: true,
      });
      this.tone({
        freq: freq * 2, type: 'sine', at, duration: 0.7, volume: 0.03,
        attack: 0.005, release: 0.6, destination: this.musicGain,
        echo: true,
      });
    }
  }

  // -- sound effects ----------------------------------------------------------
  // Each effect guards on ready() so calls before ensure() / while muted
  // are silent no-ops.

  ready() {
    return this.ctx !== null && !this.muted;
  }

  // A soft swim-stroke: alternating bubble blips with a breath of water.
  step() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    if (now - this.lastStepAt < 0.05) return; // don't machine-gun on fast moves
    this.lastStepAt = now;
    this.stepAlt = !this.stepAlt;
    const base = this.stepAlt ? 330 : 262;
    this.tone({
      freq: base, freqEnd: base * 0.55, type: 'sine', at: now,
      duration: 0.1, volume: 0.05, attack: 0.008, release: 0.08,
    });
    this.noise({
      at: now, duration: 0.07, volume: 0.014,
      filterType: 'bandpass', filterFreq: 750, filterFreqEnd: 420, q: 1.2,
    });
  }

  // Swimming into a wall: a dull, low thud. Unmistakably "blocked".
  bump() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBumpAt < 0.08) return;
    this.lastBumpAt = now;
    this.tone({
      freq: 112, freqEnd: 52, type: 'sine', at: now,
      duration: 0.18, volume: 0.16, attack: 0.004, release: 0.15,
    });
    this.noise({
      at: now, duration: 0.1, volume: 0.09,
      filterType: 'lowpass', filterFreq: 320, filterFreqEnd: 140,
    });
  }

  // Pearl pickup: a bright two-note harp sparkle (E5 -> A5 -> C6).
  pearl() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    [76, 81, 84].forEach((midi, i) => {
      const at = now + i * 0.06;
      this.tone({
        freq: midiToFreq(midi), type: 'sine', at,
        duration: 0.55, volume: 0.11, attack: 0.004, release: 0.5,
      });
      this.tone({ // glassy octave shimmer on top
        freq: midiToFreq(midi) * 2, type: 'sine', at,
        duration: 0.3, volume: 0.025, attack: 0.004, release: 0.26,
      });
    });
  }

  // Tide key pickup: metallic chime — inharmonic partials (x2.76) and a
  // tiny clink of high noise make it read as "metal", unlike the pearl.
  key() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    [79, 84, 88].forEach((midi, i) => { // G5 -> C6 -> E6
      const at = now + i * 0.08;
      const freq = midiToFreq(midi);
      this.tone({
        freq, type: 'triangle', at,
        duration: 0.7, volume: 0.1, attack: 0.003, release: 0.62,
      });
      this.tone({
        freq: freq * 2.76, type: 'sine', at,
        duration: 0.35, volume: 0.03, attack: 0.003, release: 0.3,
      });
    });
    this.noise({
      at: now, duration: 0.05, volume: 0.03,
      filterType: 'highpass', filterFreq: 5200,
    });
  }

  // Jellyfish sting: a queasy descending buzz, two detuned saws a semitone
  // apart sliding down through a lowpass. Deliberately unpleasant.
  hurt() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    const stingFilter = this.ctx.createBiquadFilter();
    stingFilter.type = 'lowpass';
    stingFilter.frequency.setValueAtTime(1400, now);
    stingFilter.frequency.exponentialRampToValueAtTime(380, now + 0.32);
    stingFilter.connect(this.sfxGain);
    for (const midi of [67, 68]) { // G4 + Ab4: the semitone clash is the sting
      this.tone({
        freq: midiToFreq(midi), freqEnd: midiToFreq(midi - 12),
        type: 'sawtooth', at: now, duration: 0.36, volume: 0.055,
        attack: 0.006, release: 0.3, destination: stingFilter,
      });
    }
    this.noise({ // a fizz of bubbles as you recoil
      at: now, duration: 0.22, volume: 0.035,
      filterType: 'bandpass', filterFreq: 1900, filterFreqEnd: 700, q: 2,
    });
  }

  // Exit gate unlocks: a rising arpeggio that blooms into a warm chord,
  // with a shimmer of high noise like light spilling through the gate.
  unlock() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    [72, 76, 79, 84].forEach((midi, i) => { // C5 E5 G5 C6
      this.tone({
        freq: midiToFreq(midi), type: 'triangle', at: now + i * 0.09,
        duration: 0.9, volume: 0.1, attack: 0.006, release: 0.8,
      });
    });
    for (const midi of [60, 64, 67, 72]) { // the gate chord underneath
      this.tone({
        freq: midiToFreq(midi), type: 'sine', at: now + 0.27,
        duration: 1.3, volume: 0.045, attack: 0.25, release: 1.0,
      });
    }
    this.noise({
      at: now + 0.2, duration: 0.7, volume: 0.02,
      filterType: 'highpass', filterFreq: 3800, filterFreqEnd: 6500,
    });
  }

  // Level complete: a little pentatonic fanfare (C E G A C') over a final
  // Cmaj9 chord that rings out. The biggest sound in the game.
  win() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    [72, 76, 79, 81, 84].forEach((midi, i) => {
      const at = now + i * 0.15;
      this.tone({
        freq: midiToFreq(midi), type: 'triangle', at,
        duration: 0.8, volume: 0.12, attack: 0.006, release: 0.7,
      });
      this.tone({
        freq: midiToFreq(midi) * 2, type: 'sine', at,
        duration: 0.45, volume: 0.03, attack: 0.006, release: 0.4,
      });
    });
    for (const midi of [48, 60, 64, 67, 71]) { // final chord, root included
      this.tone({
        freq: midiToFreq(midi), type: 'sine', at: now + 0.6,
        duration: 1.9, volume: 0.05, attack: 0.3, release: 1.5,
      });
    }
    // A scatter of rising bubbles to celebrate.
    for (let i = 0; i < 5; i++) {
      const base = 520 + i * 130;
      this.tone({
        freq: base, freqEnd: base * 1.7, type: 'sine',
        at: now + 0.55 + i * 0.09, duration: 0.16, volume: 0.035,
        attack: 0.01, release: 0.13,
      });
    }
  }

  // UI button: one short, dry tick. Quiet enough to never annoy.
  click() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    this.tone({
      freq: 880, freqEnd: 660, type: 'triangle', at: now,
      duration: 0.055, volume: 0.055, attack: 0.003, release: 0.045,
    });
  }

  // -- road rewards & penalties -----------------------------------------------
  // Corridor tiles: bonuses sing, traps thud, so the risk-vs-reward choice
  // is audible before the HUD chip is even read. Each timbre is kept clear
  // of the pearl, key, sting, and bump sounds above.

  // Bonus tile collected (starfish, sonar, heart, hourglass): a warm
  // four-note major arpeggio (G4 B4 D5 G5) — lower and rounder than the
  // pearl's glassy sparkle, so a road bonus never sounds like a pearl.
  reward() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    [67, 71, 74, 79].forEach((midi, i) => {
      const at = now + i * 0.055;
      const isFinal = i === 3;
      this.tone({
        freq: midiToFreq(midi), type: 'triangle', at,
        duration: isFinal ? 0.75 : 0.45, volume: 0.085,
        attack: 0.005, release: isFinal ? 0.65 : 0.38,
      });
      this.tone({ // soft octave glow, quieter than the pearl's shimmer
        freq: midiToFreq(midi) * 2, type: 'sine', at,
        duration: 0.3, volume: 0.018, attack: 0.005, release: 0.26,
      });
    });
  }

  // Tailwind Current: the water itself shoves you forward — a bandpass
  // noise whoosh sweeping upward, a sine glissando riding it (C4 -> G5)
  // with a faint octave harmonic, and three rising bubbles trailing.
  boost() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    this.noise({
      at: now, duration: 0.55, volume: 0.065,
      filterType: 'bandpass', filterFreq: 420, filterFreqEnd: 2300, q: 1.1,
    });
    this.tone({
      freq: midiToFreq(60), freqEnd: midiToFreq(79), type: 'sine', at: now,
      duration: 0.5, volume: 0.07, attack: 0.09, release: 0.32,
    });
    this.tone({ // octave harmonic keeps the glide bright but watery
      freq: midiToFreq(72), freqEnd: midiToFreq(91), type: 'sine', at: now,
      duration: 0.5, volume: 0.02, attack: 0.09, release: 0.32,
    });
    for (let i = 0; i < 3; i++) {
      const base = 620 + i * 210;
      this.tone({
        freq: base, freqEnd: base * 1.45, type: 'sine',
        at: now + 0.18 + i * 0.09, duration: 0.13, volume: 0.028,
        attack: 0.01, release: 0.1,
      });
    }
  }

  // Whirlpool warp: a diminished spiral of descending bubble blips, each
  // bending down as it circles (alternating detune makes it wobble),
  // over a low sine drain (A3 -> A1) and a noise sweep falling with it.
  // You hear yourself being pulled backwards toward the start.
  warp() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    [880, 740, 622, 523, 440, 370, 311].forEach((freq, i) => {
      this.tone({
        freq, freqEnd: freq * 0.78, type: 'sine', at: now + i * 0.065,
        detune: i % 2 === 0 ? -16 : 16,
        duration: 0.16, volume: 0.07 - i * 0.006,
        attack: 0.008, release: 0.12,
      });
    });
    this.tone({
      freq: 220, freqEnd: 55, type: 'sine', at: now,
      duration: 0.62, volume: 0.08, attack: 0.03, release: 0.45,
    });
    this.noise({
      at: now, duration: 0.6, volume: 0.04,
      filterType: 'bandpass', filterFreq: 1700, filterFreqEnd: 320, q: 2,
    });
  }

  // Trap tile (urchin, kelp, ink): a low, dull, dissonant thud — two
  // triangle tones a semitone apart (G2 + Ab2) sagging downward through
  // a closing lowpass, plus a muffled noise knock. Shorter and heavier
  // than the jellyfish sting; unmistakably "that cost you".
  penalty() {
    if (!this.ready()) return;
    const now = this.ctx.currentTime;
    const trapFilter = this.ctx.createBiquadFilter();
    trapFilter.type = 'lowpass';
    trapFilter.frequency.setValueAtTime(520, now);
    trapFilter.frequency.exponentialRampToValueAtTime(170, now + 0.3);
    trapFilter.connect(this.sfxGain);
    for (const midi of [43, 44]) { // G2 + Ab2: the semitone is the trap
      this.tone({
        freq: midiToFreq(midi), freqEnd: midiToFreq(midi - 5),
        type: 'triangle', at: now, duration: 0.34, volume: 0.09,
        attack: 0.005, release: 0.28, destination: trapFilter,
      });
    }
    this.noise({
      at: now, duration: 0.16, volume: 0.07,
      filterType: 'lowpass', filterFreq: 280, filterFreqEnd: 100,
    });
  }

  // -- synthesis primitives ---------------------------------------------------

  // One oscillator voice with an attack/decay envelope and optional pitch
  // glide. Defaults to the SFX bus; music passes its own destination.
  tone({
    freq, freqEnd = null, type = 'sine', detune = 0, at,
    duration, volume, attack = 0.01, release = null,
    destination = null, echo = false,
  }) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (freqEnd !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 1), at + duration);
    }
    if (detune) osc.detune.value = detune;

    const env = ctx.createGain();
    const releaseTime = release === null ? duration * 0.8 : release;
    const sustainEnd = Math.max(at + attack, at + duration - releaseTime);
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(volume, at + attack);
    env.gain.setValueAtTime(volume, sustainEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, at + duration);

    osc.connect(env);
    env.connect(destination || this.sfxGain);
    if (echo && this.echoSend) env.connect(this.echoSend);
    osc.start(at);
    osc.stop(at + duration + 0.05);
    osc.onended = () => { osc.disconnect(); env.disconnect(); };
  }

  // One burst of filtered noise (water, thuds, clinks, shimmer).
  noise({
    at, duration, volume, filterType = 'lowpass',
    filterFreq, filterFreqEnd = null, q = 0.7,
  }) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFreq, at);
    if (filterFreqEnd !== null) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(filterFreqEnd, 10), at + duration);
    }
    filter.Q.value = q;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(volume, at + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, at + duration);

    source.connect(filter);
    filter.connect(env);
    env.connect(this.sfxGain);
    source.start(at, Math.random() * 0.5); // random offset: no two bursts alike
    source.stop(at + duration + 0.05);
    source.onended = () => {
      source.disconnect(); filter.disconnect(); env.disconnect();
    };
  }
}
