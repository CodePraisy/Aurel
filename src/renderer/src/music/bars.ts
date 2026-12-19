import type { Score, TimeSig } from '@shared/types'
import { WHOLE, beatTicks, measureTicks } from './theory'

/**
 * Where every bar starts and how long it is. Bars have different lengths once the time signature
 * changes, so nothing may multiply a bar number by one bar length: ask the map instead.
 * Bars past the end of the song continue in the last time signature.
 */
export interface BarMap {
  sigAt: (measure: number) => TimeSig
  /** Length of a bar in ticks. */
  ticksAt: (measure: number) => number
  /** Tick a bar starts at. */
  startOf: (measure: number) => number
  /** Bar that contains a tick. */
  barAt: (tick: number) => number
}

type Metered = Pick<Score, 'timeSig' | 'timeSigChanges'>

export const sameSig = (a: TimeSig, b: TimeSig): boolean => a.num === b.num && a.den === b.den
export const sigLabel = (s: TimeSig): string => `${s.num}/${s.den}`

export function barMap(score: Metered): BarMap {
  const segs = [{ measure: 0, tick: 0, sig: score.timeSig, len: measureTicks(score.timeSig) }]
  for (const c of [...(score.timeSigChanges ?? [])].filter((x) => x.measure > 0).sort((a, b) => a.measure - b.measure)) {
    const last = segs[segs.length - 1]
    segs.push({ measure: c.measure, tick: last.tick + (c.measure - last.measure) * last.len, sig: { num: c.num, den: c.den }, len: measureTicks(c) })
  }
  const find = (test: (s: (typeof segs)[number]) => boolean) => {
    let i = segs.length - 1
    while (i > 0 && !test(segs[i])) i--
    return segs[i]
  }
  const at = (measure: number) => find((s) => s.measure <= measure)
  return {
    sigAt: (measure) => at(measure).sig,
    ticksAt: (measure) => at(measure).len,
    startOf: (measure) => { const s = at(measure); return s.tick + (measure - s.measure) * s.len },
    barAt: (tick) => { const s = find((x) => x.tick <= tick); return s.measure + Math.floor((tick - s.tick) / s.len) }
  }
}

/** One bar's time signature. `fill` marks a short bar that only closes the gap before the next section. */
export interface BarSig extends TimeSig { fill?: boolean }

/** The time signature of every bar, written out. */
export function barSigs(score: Metered, count: number): BarSig[] {
  const changes = new Map((score.timeSigChanges ?? []).map((c) => [c.measure, c]))
  let now: BarSig = { ...score.timeSig }
  return Array.from({ length: count }, (_, i) => {
    const c = i ? changes.get(i) : undefined
    if (c) now = { num: c.num, den: c.den, ...(c.fill ? { fill: true } : {}) }
    return now
  })
}

/** Store a time signature per bar as the opening one plus its changes. */
export function setBarSigs(score: Metered, sigs: BarSig[]): void {
  if (!sigs.length) { delete score.timeSigChanges; return }
  score.timeSig = { num: sigs[0].num, den: sigs[0].den }
  const changes = sigs.flatMap((s, i) => (i && (!sameSig(s, sigs[i - 1]) || !!s.fill !== !!sigs[i - 1].fill)
    ? [{ measure: i, num: s.num, den: s.den, ...(s.fill ? { fill: true } : {}) }] : []))
  if (changes.length) score.timeSigChanges = changes
  else delete score.timeSigChanges
}

/** The time signature of a bar this long, with the note value of `like` where that fits. */
export function sigForTicks(ticks: number, like: TimeSig): TimeSig {
  let den = like.den
  while (den < 128 && ticks % (WHOLE / den)) den *= 2
  return { num: Math.max(1, Math.round(ticks / (WHOLE / den))), den }
}

/** Every beat from `from` up to `to`, for the metronome. */
export function beatsBetween(bars: BarMap, from: number, to: number): { tick: number; strong: boolean }[] {
  const out: { tick: number; strong: boolean }[] = []
  for (let m = Math.max(0, bars.barAt(from)); bars.startOf(m) < to; m++) {
    const start = bars.startOf(m), end = Math.min(to, bars.startOf(m + 1)), beat = beatTicks(bars.sigAt(m))
    for (let t = start; t < end; t += beat) if (t >= from) out.push({ tick: t, strong: t === start })
  }
  return out
}

/** "4/4", or "4/4, 3/4 from bar 9, 4/4 from bar 13" when it changes. */
export function describeMeter(score: Metered): string {
  return [sigLabel(score.timeSig), ...(score.timeSigChanges ?? []).map((c) => `${sigLabel(c)} from bar ${c.measure + 1}`)].join(', ')
}
