// Guitar and bass amplifiers. The string recordings are direct (straight from the pickup), so the
// amp, speaker and microphone are added here. All notes of a part share one amp: a chord pushes it
// harder than a single note and its notes distort together, which is what makes it sound like one guitar.

import impulses from './cabinets.json'

export type AmpId = 'clean' | 'drive' | 'dist' | 'bass'

interface Filter { type: 'lowpass' | 'highpass' | 'peaking' | 'lowshelf' | 'highshelf'; f: number; q?: number; g?: number }

// Mono 16-bit taps at 44.1 kHz. See docs/cabinets.md for source recordings.
// A mono response convolves the two sides independently, preserving separate takes.
const irs = new Map<string, AudioBuffer>()
function cabinet(ctx: BaseAudioContext, id: keyof typeof impulses): AudioBuffer {
  const sr = ctx.sampleRate, key = `${id}:${sr}`
  const hit = irs.get(key)
  if (hit) return hit
  const taps = impulses[id]
  const step = 44100 / sr
  const buf = ctx.createBuffer(1, Math.ceil(taps.length / step), sr)
  const d = buf.getChannelData(0)
  // Windowed sinc, once per cabinet and device rate. Preserve the filter's gain
  // (area under the impulse) when rendering at 48 or 96 kHz.
  const cutoff = Math.min(1, 1 / step)
  for (let i = 0; i < d.length; i++) {
    const pos = i * step
    for (let j = Math.max(0, Math.ceil(pos - 16)); j <= Math.min(taps.length - 1, pos + 16); j++) {
      const x = Math.PI * (pos - j)
      const sinc = x === 0 ? cutoff : Math.sin(x * cutoff) / x
      d[i] += taps[j] / 32767 * step * sinc * (0.5 + 0.5 * Math.cos(x / 16))
    }
  }
  irs.set(key, buf)
  return buf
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

type GuitarAmp = Exclude<AmpId, 'bass'>
const MODELS: Record<GuitarAmp, { low: number; gain1: number; gain2: number; bias: number; tone: Filter[]; level: number }> = {
  clean: {
    low: 64, gain1: 1.1, gain2: 1.1, bias: 0.13, level: 0.102,
    tone: [{ type: 'peaking', f: 350, q: 0.75, g: 1.5 }, { type: 'highshelf', f: 1600, g: -3 }]
  },
  drive: {
    low: 112, gain1: 5.2, gain2: 2.4, bias: 0.3, level: 0.036,
    tone: [{ type: 'lowshelf', f: 275, g: -3 }, { type: 'peaking', f: 950, q: 0.85, g: 2 }]
  },
  dist: {
    low: 110, gain1: 15, gain2: 4.4, bias: 0.13, level: 0.03,
    tone: [{ type: 'lowshelf', f: 265, g: -2.5 }, { type: 'peaking', f: 770, q: 0.68, g: -5.5 },
      { type: 'peaking', f: 3100, q: 0.85, g: 3.5 }, { type: 'lowpass', f: 5800 }]
  }
}

/** Build the amp in front of `out`; returns its input. */
export function buildAmp(ctx: BaseAudioContext, id: AmpId, out: AudioNode): AudioNode {
  const filter = (f: Filter) => { const n = ctx.createBiquadFilter(); n.type = f.type; n.frequency.value = f.f; n.Q.value = f.q ?? (f.type === 'lowpass' || f.type === 'highpass' ? -3 : 0.707); n.gain.value = f.g ?? 0; return n }
  const gain = (v: number) => { const n = ctx.createGain(); n.gain.value = v; return n }
  // the curve covers ±RANGE, so signals are scaled down on the way in
  const stage = (drive: number, bias: number) => {
    const g = gain(drive / RANGE), ws = ctx.createWaveShaper()
    ws.curve = tube(bias)
    ws.oversample = '2x'
    g.connect(ws)
    return [g, ws] as const
  }
  if (id === 'bass') {
    const input = filter({ type: 'highpass', f: 27, q: -3 })
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -21; comp.ratio.value = 3.5; comp.attack.value = 0.012; comp.release.value = 0.12; comp.knee.value = 10
    const cab = filter({ type: 'lowpass', f: 3900, q: -3 })
    cab.connect(gain(0.62)).connect(out)
    input.connect(filter({ type: 'lowshelf', f: 145, g: 3.5 })).connect(comp)
    comp.connect(filter({ type: 'peaking', f: 380, g: -2 })).connect(cab)
    // The dirty parallel path carries string definition without clipping the fundamentals.
    const [g, ws] = stage(7, 0.22)
    comp.connect(filter({ type: 'highpass', f: 480, q: -3 })).connect(g)
    ws.connect(filter({ type: 'highpass', f: 300, q: -3 })).connect(gain(0.09)).connect(cab)
    return input
  }
  const m = MODELS[id]
  const input = filter({ type: 'highpass', f: m.low, q: -3 })
  const cab = ctx.createConvolver()
  cab.normalize = false
  cab.buffer = cabinet(ctx, id)
  cab.connect(gain(m.level)).connect(out)

  // Shape the pickup before saturation. Bass-heavy chords otherwise drive both
  // stages into a square wave, burying the pick and the intervals above the root.
  let pickup: AudioNode = input
  if (id === 'clean') {
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -17; comp.knee.value = 8; comp.ratio.value = 2.5
    comp.attack.value = 0.009; comp.release.value = 0.15
    pickup = input.connect(comp)
  } else {
    pickup = input.connect(filter({ type: 'peaking', f: 960, q: 0.6, g: id === 'dist' ? 3 : 2 }))
  }
  const [g1, s1] = stage(m.gain1, m.bias)
  const [g2, s2] = stage(m.gain2, -m.bias * 0.6)
  pickup.connect(g1)
  s1.connect(filter({ type: 'highpass', f: id === 'dist' ? 68 : 48, q: -3 }))
    .connect(filter({ type: 'lowpass', f: id === 'clean' ? 7000 : 4500, q: -3 })).connect(g2)
  let node: AudioNode = s2.connect(filter({ type: 'highpass', f: 55, q: -3 }))
  for (const t of m.tone) node = node.connect(filter(t))
  node.connect(cab)
  return input
}

/** Drum bus: the kit recorded together, gently held together by a compressor. */
export function buildKitBus(ctx: BaseAudioContext, out: AudioNode): AudioNode {
  const comp = ctx.createDynamicsCompressor()
  // a slower attack lets each stick and beater transient through before the compressor grips the body
  comp.threshold.value = -17; comp.ratio.value = 2.5; comp.attack.value = 0.022; comp.release.value = 0.13; comp.knee.value = 10
  const air = ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 7500; air.gain.value = 1.2
  const mud = ctx.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 350; mud.Q.value = 0.8; mud.gain.value = -2.5
  const rumble = ctx.createBiquadFilter(); rumble.type = 'highpass'; rumble.frequency.value = 30; rumble.Q.value = -3
  const crack = ctx.createBiquadFilter(); crack.type = 'peaking'; crack.frequency.value = 3800; crack.Q.value = 0.9; crack.gain.value = 1.2
  const level = ctx.createGain()
  level.gain.value = 0.81
  rumble.connect(mud).connect(crack).connect(air).connect(comp).connect(level).connect(out)
  return rumble
}
