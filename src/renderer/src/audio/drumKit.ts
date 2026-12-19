// Drum-only helpers: which recorded take to play for a hit. Pure, so they can be tested without audio.

interface Audio { numberOfChannels: number; sampleRate: number; getChannelData(c: number): Float32Array }

/** How hard a recording was struck: its RMS over the first 40 ms, the part that tells soft from loud. */
export function attackEnergy(buf: Audio, secs = 0.04): number {
  const n = Math.max(1, Math.min(buf.getChannelData(0).length, Math.round(buf.sampleRate * secs)))
  let sum = 0
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c)
    for (let i = 0; i < n; i++) sum += d[i] * d[i]
  }
  return Math.sqrt(sum / (n * buf.numberOfChannels))
}

const ordered = new WeakMap<object, unknown[]>()
/** The takes of one drum from softest to loudest, measured rather than trusted to file order. Cached per list. */
export function bySoftness<T extends { buf: Audio }>(takes: T[]): T[] {
  const hit = ordered.get(takes) as T[] | undefined
  if (hit) return hit
  const sorted = takes.map((t) => ({ t, e: attackEnergy(t.buf) })).sort((a, b) => a.e - b.e).map((x) => x.t)
  ordered.set(takes, sorted)
  return sorted
}

/** A small deterministic random stream (mulberry32): the state in, the next state and a number in [0, 1) out. */
export function roll(state: number): [number, number] {
  const s = (state + 0x6d2b79f5) | 0
  let t = Math.imul(s ^ (s >>> 15), 1 | s)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, s]
}

/**
 * Which take to play at velocity `v` (0 to 1) of `count` takes ordered soft to loud.
 * Velocity lands between two layers and picks the nearer one more often, so neighbouring velocities can share
 * a take. On a repeat, usually step to a neighbouring layer to vary the stick noise.
 */
export function pickTake(count: number, v: number, r1: number, r2: number, last: number): number {
  if (count <= 1) return 0
  const x = Math.pow(Math.max(0, Math.min(1, v)), 1.15) * (count - 1)
  const lo = Math.floor(x)
  let i = Math.min(count - 1, r1 < x - lo ? lo + 1 : lo)
  if (i === last && r2 < 0.65) i = i > 0 ? i - 1 : i + 1
  return i
}

/** Pieces whose tone is the cymbal's shimmer: re-pitching them even slightly is heard as a different cymbal. */
export const FIXED_PITCH = new Set(['crashL', 'crashR', 'china', 'ride', 'rideBell', 'hhOpen'])
