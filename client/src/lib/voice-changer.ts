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
// The worklet itself is public/voice-shifter.js.


export interface VoiceSettings { semitones: number; timbre: number }
export const VOICE_DEFAULTS: VoiceSettings = { semitones: -3, timbre: 4 };

export interface VoiceChanger {
  /** The changed voice: the only audio that may leave the page. */
  track: MediaStreamTrack;
  set(next: Partial<VoiceSettings>): void;
  close(): Promise<void>;
}

export async function createVoiceChanger(settings: VoiceSettings = VOICE_DEFAULTS): Promise<VoiceChanger> {
  // Browsers expose the microphone only on secure pages.
  if (!window.isSecureContext || !navigator.mediaDevices) throw new Error("Needs HTTPS");
  const raw = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    // Served from public/: the page's CSP refuses blob: scripts.
    await ctx.audioWorklet.addModule("/voice-shifter.js");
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
