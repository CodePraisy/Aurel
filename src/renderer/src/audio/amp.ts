// Guitar and bass amplifiers. The string recordings are direct (straight from the pickup), so the
// amp, speaker and microphone are added here. All notes of a part share one amp: a chord pushes it
// harder than a single note and its notes distort together, which is what makes it sound like one guitar.

export type AmpId = 'clean' | 'drive' | 'dist' | 'bass'

interface Filter { type: 'lowpass' | 'highpass' | 'peaking' | 'lowshelf' | 'highshelf'; f: number; q?: number; g?: number }

/** One second-order filter (RBJ cookbook) over a buffer, in place. */
function biquad(d: Float32Array, sr: number, { type, f, q = 0.707, g = 0 }: Filter): void {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = Math.pow(10, g / 40), r = 2 * Math.sqrt(A) * al
  const [b0, b1, b2, a0, a1, a2] =
    type === 'lowpass' ? [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al]
    : type === 'highpass' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al]
    : type === 'peaking' ? [1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A]
    : type === 'lowshelf' ? [A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r), A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r]
    : [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r), A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r]
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < d.length; i++) {
    const x = d[i], y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
    x2 = x1; x1 = x; y2 = y1; y1 = y; d[i] = y
  }
}

/** Response of a guitar speaker with a microphone close to the cone. */
const CABS: Record<AmpId, Filter[]> = {
  clean: [ // open-back 1x12: wide and bright
    { type: 'highpass', f: 70, q: 0.8 }, { type: 'peaking', f: 125, q: 1.1, g: 2.5 }, { type: 'peaking', f: 420, q: 0.9, g: -3.5 },
    { type: 'peaking', f: 2600, q: 0.8, g: 4 }, { type: 'lowpass', f: 5600, q: 0.9 }, { type: 'lowpass', f: 7200 }
  ],
  drive: [ // closed 4x12, British speakers
    { type: 'highpass', f: 78, q: 0.9 }, { type: 'peaking', f: 115, q: 1.3, g: 3.5 }, { type: 'peaking', f: 380, q: 0.8, g: -4 },
    { type: 'peaking', f: 1500, q: 0.9, g: -3 }, { type: 'peaking', f: 2900, q: 1.1, g: 3.5 }, { type: 'peaking', f: 3900, q: 3, g: -3 },
    { type: 'lowpass', f: 4900, q: 1.05 }, { type: 'lowpass', f: 5600, q: 0.8 }
  ],
  dist: [
    { type: 'highpass', f: 82, q: 1 }, { type: 'peaking', f: 110, q: 1.4, g: 4.5 }, { type: 'peaking', f: 450, q: 0.8, g: -5 },
    { type: 'peaking', f: 1500, q: 0.9, g: -2.5 }, { type: 'peaking', f: 2700, q: 1.1, g: 3.5 }, { type: 'peaking', f: 3600, q: 3, g: -2.5 },
    { type: 'lowpass', f: 4700, q: 1.05 }, { type: 'lowpass', f: 5400, q: 0.8 }
  ],
  bass: [ // 8x10
    { type: 'highpass', f: 38 }, { type: 'peaking', f: 90, q: 0.9, g: 3 }, { type: 'peaking', f: 450, q: 0.9, g: -3 },
    { type: 'peaking', f: 1800, q: 1, g: 2.5 }, { type: 'lowpass', f: 4200, q: 0.8 }, { type: 'lowpass', f: 6500 }
  ]
}

const irs = new Map<string, AudioBuffer>()
/** The speaker as an impulse response. Left and right are two microphone positions, so one guitar has some width. */
function cabinet(ctx: BaseAudioContext, id: AmpId): AudioBuffer {
  const sr = ctx.sampleRate, key = `${id}:${sr}`
  const hit = irs.get(key)
  if (hit) return hit
  const b = ctx.createBuffer(2, Math.floor(sr * 0.045), sr)
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch)
    d[0] = 1
    if (id !== 'bass') {
      // reflections inside the cabinet and off the floor give a real speaker its uneven response
      for (const [ms, g] of ch ? [[0.31, 0.16], [0.92, -0.11], [2.6, 0.08], [6.1, 0.05]] : [[0.36, 0.15], [1.07, -0.12], [2.2, 0.09], [5.3, 0.05]]) d[Math.round((ms / 1000) * sr)] += g
    }
    const shift = id === 'bass' ? 1 : ch ? 1.035 : 0.97
    for (const f of CABS[id]) biquad(d, sr, { ...f, f: f.type === 'highpass' ? f.f : f.f * shift })
    const fade = Math.floor(d.length * 0.4)
    for (let i = 0; i < fade; i++) d[d.length - 1 - i] *= i / fade
  }
  irs.set(key, b)
  return b
}

const RANGE = 8
const curves = new Map<number, Float32Array<ArrayBuffer>>()
/** A tube stage: soft on one side, harder on the other, so it adds even and odd harmonics. */
function tube(bias: number): Float32Array<ArrayBuffer> {
  let c = curves.get(bias)
  if (!c) {
    c = new Float32Array(8193)
    const zero = Math.tanh(bias)
    for (let i = 0; i < c.length; i++) { const x = ((i / (c.length - 1)) * 2 - 1) * RANGE; c[i] = (Math.tanh(x + bias) - zero) / (1 + Math.abs(zero)) }
    curves.set(bias, c)
  }
  return c
}

const MODELS: Record<AmpId, { low: number; gain1: number; gain2: number; bias: number; tone: Filter[]; level: number }> = {
  clean: { low: 60, gain1: 1.1, gain2: 0.9, bias: 0.15, tone: [{ type: 'highshelf', f: 2200, g: 3 }], level: 0.72 },
  drive: { low: 110, gain1: 7, gain2: 2.2, bias: 0.32, tone: [{ type: 'lowshelf', f: 180, g: 1 }, { type: 'peaking', f: 750, q: 0.7, g: 2.5 }, { type: 'highshelf', f: 3000, g: 1 }], level: 0.145 },
  dist: { low: 140, gain1: 18, gain2: 4, bias: 0.25, tone: [{ type: 'lowshelf', f: 160, g: 3 }, { type: 'peaking', f: 650, q: 0.8, g: -2.5 }, { type: 'highshelf', f: 2800, g: 2 }], level: 0.12 },
  bass: { low: 30, gain1: 1, gain2: 1, bias: 0.2, tone: [], level: 0.8 }
}

/** Build the amp in front of `out`; returns its input. */
export function buildAmp(ctx: BaseAudioContext, id: AmpId, out: AudioNode): AudioNode {
  const m = MODELS[id]
  const filter = (f: Filter) => { const n = ctx.createBiquadFilter(); n.type = f.type; n.frequency.value = f.f; n.Q.value = f.q ?? 0.707; n.gain.value = f.g ?? 0; return n }
  const gain = (v: number) => { const n = ctx.createGain(); n.gain.value = v; return n }
  // the curve covers ±RANGE, so signals are scaled down on the way in
  const stage = (drive: number, bias: number) => {
    const g = gain(drive / RANGE), ws = ctx.createWaveShaper()
    ws.curve = tube(bias)
    ws.oversample = '4x'
    g.connect(ws)
    return [g, ws] as const
  }
  const input = filter({ type: 'highpass', f: m.low })
  const cab = ctx.createConvolver()
  cab.normalize = false
  cab.buffer = cabinet(ctx, id)
  cab.connect(gain(m.level)).connect(out)

  if (id === 'bass') {
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -20; comp.ratio.value = 3.5; comp.attack.value = 0.008; comp.release.value = 0.14; comp.knee.value = 10
    input.connect(comp)
    comp.connect(cab)
    // some grit from the upper strings only, so the low end stays firm
    const [g, ws] = stage(9, 0.3)
    comp.connect(filter({ type: 'highpass', f: 600 })).connect(g)
    ws.connect(gain(0.16)).connect(cab)
    return input
  }
  const [g1, s1] = stage(m.gain1, m.bias)
  const [g2, s2] = stage(m.gain2, -m.bias * 0.6)
  input.connect(g1)
  // between the stages: drop the offset of the first and the fizz it made
  s1.connect(filter({ type: 'highpass', f: 45 })).connect(filter({ type: 'lowpass', f: id === 'clean' ? 9000 : 6800 })).connect(g2)
  let node: AudioNode = s2.connect(filter({ type: 'highpass', f: 30 }))
  for (const t of m.tone) node = node.connect(filter(t))
  node.connect(cab)
  return input
}

/** Drum bus: the kit recorded together, gently held together by a compressor. */
export function buildKitBus(ctx: BaseAudioContext, out: AudioNode): AudioNode {
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -16; comp.ratio.value = 2.5; comp.attack.value = 0.015; comp.release.value = 0.11; comp.knee.value = 8
  const air = ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 7000; air.gain.value = 1.5
  const mud = ctx.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 350; mud.Q.value = 0.8; mud.gain.value = -2.5
  mud.connect(air).connect(comp).connect(out)
  return mud
}
