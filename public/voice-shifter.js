// The voice changer's pitch shifter (client/src/lib/voice-changer.ts explains it).
// A file of its own because the page's CSP allows scripts only from 'self':
// a blob: module is refused, which Firefox reports as "The operation was aborted".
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
