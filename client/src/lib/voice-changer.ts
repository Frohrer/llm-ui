// Changes the owner's voice in the page, before any audio leaves the browser.
// The call publishes `track` as its microphone instead of the real one.
//
// Chain: mic (echo cancellation on: the persona must not hear itself)
//   -> highpass 80 Hz -> pitch shifter -> timbre tilt -> limiter -> track
//
// Use headphones. On speakers, echo cancellation takes the owner's own voice
// for echo of what is playing back and cuts it out.
//
// The pitch shifter overlap-adds Hann-windowed grains, a new one every half
// grain, each read from the recent input at `ratio` times real speed. Every
// grain starts near the same distance behind the input, so the output keeps
// real time. A grain's exact start is picked, within a few ms, where its
// first half best matches the half of the previous grain it overlaps:
// unaligned grains cancel each other and the voice drops out or sounds hollow.
// It shifts formants along with pitch; the timbre tilt pushes the spectrum back.

const WORKLET = `
class Shifter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    this.G = Math.round(sampleRate * 0.04) & ~1;
    this.H = this.G / 2;
    this.S = Math.round(sampleRate * 0.01);
    this.len = 1 << Math.ceil(Math.log2(this.G * 3 + this.S * 3 + 8));
    this.mask = this.len - 1;
    this.buf = new Float32Array(this.len);
    this.win = new Float32Array(this.G);
    for (let i = 0; i < this.G; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.G);
    this.prev = new Float32Array(Math.ceil(this.H / 4));
    this.grains = [];
    this.w = 0;
    this.next = 0;
  }
  read(pos) {
    const i = Math.floor(pos);
    const a = this.buf[i & this.mask];
    return a + (this.buf[(i + 1) & this.mask] - a) * (pos - i);
  }
  start(r) {
    const { H, S } = this;
    // Far enough back that everything compared below, and everything a grain
    // later plays, has already been written: the new grain's first half (H*r
    // ahead) and the previous grain's second half (up to H*(2r-1) ahead).
    const base = this.w - (S + 2 + Math.ceil(H * Math.max(r, 2 * r - 1)));
    const last = this.grains[this.grains.length - 1];
    let best = 0;
    if (last) {
      const p = this.prev;
      for (let j = 0; j < p.length; j++) p[j] = this.read(last.pos + 4 * j * r);
      let bestScore = -Infinity;
      for (let off = -S; off <= S; off += 2) {
        let dot = 0, energy = 1e-9;
        for (let j = 0; j < p.length; j++) {
          const v = this.read(base + off + 4 * j * r);
          dot += p[j] * v;
          energy += v * v;
        }
        const score = dot / Math.sqrt(energy);
        if (score > bestScore) { bestScore = score; best = off; }
      }
    }
    this.grains.push({ pos: base + best, age: 0 });
  }
  process(inputs, outputs, params) {
    const input = inputs[0][0];
    const out = outputs[0];
    const r = params.ratio[0];
    for (let k = 0; k < out[0].length; k++) {
      this.buf[this.w & this.mask] = input ? input[k] : 0;
      if (this.next <= 0) { this.start(r); this.next = this.H; }
      this.next--;
      let y = 0;
      for (const g of this.grains) {
        y += this.win[g.age] * this.read(g.pos);
        g.pos += r;
        g.age++;
      }
      if (this.grains[0].age >= this.G) this.grains.shift();
      for (const ch of out) ch[k] = y;
      this.w++;
    }
    return true;
  }
}
registerProcessor('voice-shifter', Shifter);
`;

export interface VoiceSettings { semitones: number; timbre: number }
export const VOICE_DEFAULTS: VoiceSettings = { semitones: -3, timbre: 4 };

export interface VoiceChanger {
  /** The changed voice: the only audio that may leave the page. */
  track: MediaStreamTrack;
  set(next: Partial<VoiceSettings>): void;
  close(): Promise<void>;
}

export async function createVoiceChanger(settings: VoiceSettings = VOICE_DEFAULTS): Promise<VoiceChanger> {
  const raw = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (e) {
    raw.getTracks().forEach((t) => t.stop());
    await ctx.close();
    throw e;
  }

  const src = ctx.createMediaStreamSource(raw);
  const highpass = new BiquadFilterNode(ctx, { type: "highpass", frequency: 80 });
  const shifter = new AudioWorkletNode(ctx, "voice-shifter", { outputChannelCount: [1] });
  const low = new BiquadFilterNode(ctx, { type: "lowshelf", frequency: 300 });
  const high = new BiquadFilterNode(ctx, { type: "highshelf", frequency: 2500 });
  const limiter = new DynamicsCompressorNode(ctx, { threshold: -6, knee: 0, ratio: 20, attack: 0.003, release: 0.1 });
  const dest = ctx.createMediaStreamDestination();
  src.connect(highpass).connect(shifter).connect(low).connect(high).connect(limiter).connect(dest);

  let current = { ...VOICE_DEFAULTS };
  function set(next: Partial<VoiceSettings>) {
    current = { ...current, ...next };
    const t = ctx.currentTime;
    shifter.parameters.get("ratio")!.setValueAtTime(2 ** (current.semitones / 12), t);
    low.gain.setTargetAtTime(-current.timbre / 2, t, 0.02);
    high.gain.setTargetAtTime(current.timbre, t, 0.02);
  }
  set(settings);

  return {
    track: dest.stream.getAudioTracks()[0],
    set,
    async close() {
      raw.getTracks().forEach((t) => t.stop());
      dest.stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
    },
  };
}
