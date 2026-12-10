// Six drums built from oscillators and noise at the moment they are played. No sound file is loaded.
export class Drums {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private out: GainNode | null = null;

  /** Must be called from a click or key press: browsers start audio only then. */
  wake(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.out = this.ctx.createGain();
      this.out.gain.value = 0.8;
      const squash = this.ctx.createDynamicsCompressor();
      this.out.connect(squash).connect(this.ctx.destination);
      this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    void this.ctx.resume();
  }

  get awake(): boolean {
    return this.ctx?.state === 'running';
  }

  private tone(type: OscillatorType, from: number, to: number, seconds: number, level: number) {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(to, now + seconds);
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    osc.connect(gain).connect(this.out!);
    osc.start(now);
    osc.stop(now + seconds + 0.02);
  }

  private hiss(kind: BiquadFilterType, frequency: number, seconds: number, level: number) {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = kind;
    filter.frequency.value = frequency;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    source.connect(filter).connect(gain).connect(this.out!);
    source.start(now, Math.random() * 0.5, seconds + 0.02);
  }

  play(pad: string, loudness: number): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const v = 0.25 + 0.75 * loudness;
    if (pad === 'kick') { this.tone('sine', 150, 42, 0.32, v); this.hiss('lowpass', 900, 0.03, v * 0.3); }
    else if (pad === 'snare') { this.tone('triangle', 220, 150, 0.12, v * 0.6); this.hiss('highpass', 1400, 0.2, v * 0.7); }
    else if (pad === 'hat') this.hiss('highpass', 7500, 0.06, v * 0.5);
    else if (pad === 'tom') this.tone('sine', 190, 95, 0.3, v * 0.9);
    else if (pad === 'crash') { this.hiss('highpass', 4200, 1.1, v * 0.55); this.hiss('bandpass', 9000, 0.5, v * 0.3); }
    else if (pad === 'ride') { this.hiss('bandpass', 6200, 0.5, v * 0.4); this.tone('square', 5400, 5300, 0.25, v * 0.05); }
  }
}
