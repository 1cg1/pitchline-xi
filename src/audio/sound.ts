import type { MatchEvent } from '../types/game';

/**
 * Pure Web Audio API procedural sound synthesizer — zero external audio assets.
 * Unlocked automatically on first user gesture.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private crowdGain: GainNode | null = null;
  private muted: boolean = false;
  private unlocked: boolean = false;

  constructor(muted: boolean = false) {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.crowdGain && this.ctx) {
      this.crowdGain.gain.setTargetAtTime(muted ? 0 : 0.045, this.ctx.currentTime, 0.15);
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.unlocked = true;

      // Create reusable 2-second white noise buffer
      const sr = this.ctx.sampleRate;
      const len = sr * 2;
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      // Soft stadium crowd ambience bed
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 540;
      filter.Q.value = 0.7;

      this.crowdGain = this.ctx.createGain();
      this.crowdGain.gain.value = this.muted ? 0 : 0.042;

      src.connect(filter);
      filter.connect(this.crowdGain);
      this.crowdGain.connect(this.ctx.destination);
      src.start();
    } catch {
      // Audio unavailable (e.g., restricted browser policy)
    }
  }

  playEvents(events: MatchEvent[]): void {
    if (this.muted || !this.ctx || !this.unlocked) return;
    for (const ev of events) {
      switch (ev.type) {
        case 'KICK':
          this.playKick(ev.power ?? 0.6, false);
          break;
        case 'SHOT':
          this.playKick(ev.power ?? 0.95, true);
          break;
        case 'TACKLE':
          this.playTackle();
          break;
        case 'POST_HIT':
          this.playPostClang();
          this.swellCrowd(0.14, 1.0);
          break;
        case 'SAVE':
          this.playKick(0.5, false);
          this.swellCrowd(0.12, 0.9);
          break;
        case 'CROWD_OH':
          this.swellCrowd(0.14, 0.85);
          break;
        case 'GOAL':
          this.playNetSwish();
          this.swellCrowd(0.28, 2.8);
          this.playGoalHorn();
          break;
        case 'WHISTLE':
          this.playWhistle(ev.text === 'FULL TIME' ? 3 : 1);
          break;
        case 'SLOMO_ENTER':
          this.playSlowMoShimmer();
          break;
        default:
          break;
      }
    }
  }

  playDrawTick(): void {
    if (this.muted || !this.ctx || !this.unlocked) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.04);
    g.gain.setValueAtTime(0.028, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  private playKick(power: number, isShot: boolean): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Sub thump punch
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isShot ? 165 : 135, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.11);
    const amp = 0.18 + power * 0.18;
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);

    // Crisp leather slap transient
    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = isShot ? 1600 : 1050;
    f.Q.value = 1.4;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.09 * power, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    n.connect(f);
    f.connect(ng);
    ng.connect(this.ctx.destination);
    n.start(now);
    n.stop(now + 0.06);
  }

  private playTackle(): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(900, now);
    f.frequency.exponentialRampToValueAtTime(220, now + 0.14);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    n.connect(f);
    f.connect(g);
    g.connect(this.ctx.destination);
    n.start(now);
    n.stop(now + 0.16);
  }

  private playPostClang(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const freqs = [440, 882, 1345];
    freqs.forEach((fr, idx) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(fr, now);
      osc.frequency.exponentialRampToValueAtTime(fr * 0.96, now + 0.45);
      g.gain.setValueAtTime(0.12 / (idx + 1), now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      osc.connect(g);
      g.connect(this.ctx!.destination);
      osc.start(now);
      osc.stop(now + 0.5);
    });
  }

  private playNetSwish(): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 1800;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    n.connect(f);
    f.connect(g);
    g.connect(this.ctx.destination);
    n.start(now);
    n.stop(now + 0.35);
  }

  private playGoalHorn(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [261.6, 329.6, 392.0, 523.2];
    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'sawtooth';
      const filter = this.ctx!.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1100;
      const t0 = now + i * 0.085;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.06, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.52);
      osc.connect(filter);
      filter.connect(g);
      g.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.55);
    });
  }

  private playWhistle(blasts: number): void {
    if (!this.ctx) return;
    const baseNow = this.ctx.currentTime;
    for (let b = 0; b < blasts; b++) {
      const start = baseNow + b * 0.28;
      const dur = b === blasts - 1 && blasts > 1 ? 0.36 : 0.18;
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      const g = this.ctx.createGain();

      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(2820, start);
      osc2.frequency.setValueAtTime(2915, start);

      lfo.frequency.value = 38;
      lfoGain.gain.value = 48;
      lfo.connect(lfoGain);
      lfoGain.connect(osc1.frequency);

      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.095, start + 0.02);
      g.gain.setValueAtTime(0.085, start + dur - 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, start + dur);

      osc1.connect(g);
      osc2.connect(g);
      g.connect(this.ctx.destination);
      osc1.start(start);
      osc2.start(start);
      lfo.start(start);
      osc1.stop(start + dur + 0.02);
      osc2.stop(start + dur + 0.02);
      lfo.stop(start + dur + 0.02);
    }
  }

  private playSlowMoShimmer(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(160, now + 0.22);
    g.gain.setValueAtTime(0.032, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  private swellCrowd(peak: number, duration: number): void {
    if (!this.ctx || !this.crowdGain) return;
    const now = this.ctx.currentTime;
    this.crowdGain.gain.cancelScheduledValues(now);
    this.crowdGain.gain.setValueAtTime(Math.max(0.042, this.crowdGain.gain.value), now);
    this.crowdGain.gain.linearRampToValueAtTime(peak, now + 0.14);
    this.crowdGain.gain.exponentialRampToValueAtTime(0.042, now + duration);
  }
}
