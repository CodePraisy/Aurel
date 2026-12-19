import type { Arpeggio, BendType, Measure, NoteEvent, NoteHead, Part, Score, InstrumentKind, Project, Technique, TimeSig } from '@shared/types'
import { PPQ } from '@shared/types'
import { barMap, barSigs, sameSig, setBarSigs, sigForTicks, type BarMap, type BarSig } from './bars'
import { decompose, durInfo, tripletBase, INSTRUMENTS, measureTicks, isFretted, spell, letterIndex, keyAccidentals } from './theory'

let idCounter = 0
export function uid(prefix = 'e'): string {
  idCounter = (idCounter + 1) % 1e6
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function restEvent(start: number, dur: number): NoteEvent {
  return { id: uid(), start, dur, rest: true, notes: [], velocity: 80 }
}

export function emptyMeasure(mt: number): Measure {
  return { events: decompose(0, mt, false).reduce<NoteEvent[]>((acc, d) => {
    const start = acc.length ? acc[acc.length - 1].start + acc[acc.length - 1].dur : 0
    acc.push(restEvent(start, d))
    return acc
  }, []) }
}

/** Techniques that lead out of a note, so they sit on the last of its tied pieces. */
const LEADS_OUT = new Set<Technique>(['slide', 'hammer', 'slideOut'])

/** One piece of a note that is written as several tied ones: each marking appears once, on the piece it belongs to. */
export function tiedPiece(e: NoteEvent, first: boolean, last: boolean): NoteEvent {
  if (first && last) return { ...e }
  const tech = e.tech?.filter((t) => (LEADS_OUT.has(t) ? last : first))
  const art = e.art?.filter((a) => (a === 'fermata' ? last : first))
  const p: NoteEvent = { ...e, id: first ? e.id : uid(), tie: last ? e.tie : true, tech: tech?.length ? tech : undefined, art: art?.length ? art : undefined }
  if (!first) for (const k of ['dynamic', 'arpeggio', 'strum', 'bend', 'bendType', 'trill', 'pick', 'grace', 'text'] as const) delete p[k]
  return p
}

/**
 * Normalize a measure: sort, clip to the bar, split non-representable notes
 * into tied pieces, and re-fill all gaps (including former rests) with rests.
 */
export function normalizeMeasure(m: Measure, mt: number): Measure {
  const notes = m.events
    .filter((e) => !e.rest && e.notes.length > 0)
    .sort((a, b) => a.start - b.start)
  const out: NoteEvent[] = []
  let pos = 0
  for (let i = 0; i < notes.length; i++) {
    const e = notes[i]
    if (e.start >= mt) break
    const start = Math.max(e.start, pos)
    const nextStart = i + 1 < notes.length ? notes[i + 1].start : mt
    const end = Math.min(e.start + e.dur, mt, Math.max(nextStart, start))
    if (end <= start) continue
    if (start > pos) for (const d of decompose(pos, start - pos, false)) { out.push(restEvent(pos, d)); pos += d }
    pos = start
    const pieces = e.written && end - start === e.dur && (durInfo(e.dur) || tripletBase(e.dur)) ? [e.dur] : decompose(start, end - start)
    pieces.forEach((d, k) => {
      const last = k === pieces.length - 1
      out.push({ ...tiedPiece(e, k === 0, last), start: pos, dur: d })
      pos += d
    })
  }
  if (pos < mt) for (const d of decompose(pos, mt - pos, false)) { out.push(restEvent(pos, d)); pos += d }
  return { events: out }
}

/** Write an event over [start, start+dur), MuseScore-style overwrite. */
export function overwrite(m: Measure, mt: number, ev: Omit<NoteEvent, 'id' | 'start' | 'dur'> & { id?: string }, start: number, dur: number): { measure: Measure; id: string } {
  const end = Math.min(start + dur, mt)
  const kept: NoteEvent[] = []
  for (const e of m.events) {
    if (e.rest) continue
    const eEnd = e.start + e.dur
    if (eEnd <= start || e.start >= end) { kept.push(e); continue }
    if (e.start < start) kept.push({ ...e, dur: start - e.start, tie: false })
    // anything after `end` that the new event covered becomes rest
  }
  const id = ev.id ?? uid()
  if (!ev.rest && ev.notes.length) kept.push({ ...ev, id, start, dur: end - start } as NoteEvent)
  return { measure: normalizeMeasure({ events: kept }, mt), id }
}

export function measureCount(score: Score): number {
  return score.parts[0]?.measures.length ?? 0
}

export function defaultPart(kind: InstrumentKind, mCount: number, mt: number | BarMap, name?: string): Part {
  const def = INSTRUMENTS[kind]
  return {
    id: uid('p'),
    name: name ?? def.label,
    kind,
    clef: def.clef,
    tuning: def.tuning ? [...def.tuning] : undefined,
    capo: isFretted(kind) ? 0 : undefined,
    volume: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    playback: 'midi',
    measures: Array.from({ length: mCount }, (_, i) => emptyMeasure(typeof mt === 'number' ? mt : mt.ticksAt(i)))
  }
}

/** Piano is written on a grand staff: two parts sharing a group. */
export function pianoParts(mCount: number, mt: number | BarMap, kind: InstrumentKind = 'piano', label?: string): Part[] {
  const group = uid('g')
  const rh = defaultPart(kind, mCount, mt, `${label ?? INSTRUMENTS[kind].label} RH`)
  const lh = defaultPart(kind, mCount, mt, `${label ?? INSTRUMENTS[kind].label} LH`)
  rh.group = group
  lh.group = group
  lh.clef = 'bass'
  return [rh, lh]
}

export function newScore(opts: { title: string; composer: string; tempo: number; num: number; den: number; keyFifths: number; instruments: InstrumentKind[]; measures?: number; pianoGrandStaff?: boolean }): Score {
  const ts = { num: opts.num, den: opts.den }
  const mt = measureTicks(ts)
  const count = opts.measures ?? 16
  const parts: Part[] = []
  for (const k of opts.instruments) {
    if (opts.pianoGrandStaff !== false && (k === 'piano' || k === 'epiano' || k === 'organ')) parts.push(...pianoParts(count, mt, k))
    else parts.push(defaultPart(k, count, mt))
  }
  return { title: opts.title, composer: opts.composer, tempo: opts.tempo, timeSig: ts, keyFifths: opts.keyFifths, parts }
}

export function setMeasureCount(score: Score, count: number): void {
  const bars = barMap(score)
  setBarSigs(score, barSigs(score, Math.max(1, count)))
  for (const p of score.parts) {
    while (p.measures.length < count) p.measures.push(emptyMeasure(bars.ticksAt(p.measures.length)))
    if (p.measures.length > count) p.measures.length = count
  }
}

/** New bars take the time signature of the bar before them. Everything tied to a later bar moves with it. */
export function insertMeasures(score: Score, at: number, n = 1): void {
  const sigs = barSigs(score, Math.max(at, measureCount(score), 1))
  const { num, den } = sigs[Math.max(0, at - 1)]
  const mt = measureTicks({ num, den })
  sigs.splice(at, 0, ...Array.from({ length: n }, () => ({ num, den })))
  setBarSigs(score, sigs)
  for (const p of score.parts) p.measures.splice(at, 0, ...Array.from({ length: n }, () => emptyMeasure(mt)))
  const shift = <T extends { measure: number }>(list: T[]) => list.map((x) => (x.measure >= at ? { ...x, measure: x.measure + n } : x))
  if (score.sections) score.sections = shift(score.sections)
  if (score.tempoChanges) score.tempoChanges = shift(score.tempoChanges)
  if (score.chords) score.chords = shift(score.chords)
}

export function deleteMeasures(score: Score, from: number, to: number): void {
  const n = to - from + 1
  const sigs = barSigs(score, measureCount(score))
  sigs.splice(from, n)
  setBarSigs(score, sigs)
  for (const p of score.parts) p.measures.splice(from, n)
  const close = <T extends { measure: number }>(list: T[]) => list.filter((x) => x.measure < from || x.measure > to).map((x) => (x.measure > to ? { ...x, measure: x.measure - n } : x))
  if (score.sections) score.sections = close(score.sections)
  if (score.chords) score.chords = close(score.chords)
  if (score.tempoChanges) {
    // the bars after the cut keep the tempo they had
    const after = [...score.tempoChanges].filter((c) => c.measure <= to + 1).sort((a, b) => a.measure - b.measure).pop()
    score.tempoChanges = close(score.tempoChanges)
    if (after && after.measure >= from && after.measure <= to) {
      if (from === 0) score.tempo = after.bpm
      else score.tempoChanges = [...score.tempoChanges, { measure: from, bpm: after.bpm }].sort((a, b) => a.measure - b.measure)
    }
  }
  if (measureCount(score) === 0) setMeasureCount(score, 1)
}

export function cloneMeasure(m: Measure): Measure {
  return { events: m.events.map((e) => ({ ...e, id: uid(), notes: e.notes.map((n) => ({ ...n })), art: e.art && [...e.art], tech: e.tech && [...e.tech] })) }
}

export function transposeEvent(e: NoteEvent, semis: number, keepFrets = false): NoteEvent {
  if (e.rest) return e
  return {
    ...e,
    notes: e.notes.map((n) => ({ pitch: Math.max(0, Math.min(127, n.pitch + semis)), ...(keepFrets && n.string ? { string: n.string } : {}) }))
  }
}

export function transposePart(p: Part, semis: number, from = 0, to = p.measures.length - 1): void {
  if (p.kind === 'drums') return
  for (let i = from; i <= to; i++) p.measures[i].events = p.measures[i].events.map((e) => transposeEvent(e, semis))
}

export function toggleIn<T>(arr: T[] | undefined, v: T): T[] {
  const a = arr ? [...arr] : []
  const i = a.indexOf(v)
  if (i >= 0) a.splice(i, 1)
  else a.push(v)
  return a
}

export function noteHeadsEqual(a: NoteHead[], b: NoteHead[]): boolean {
  if (a.length !== b.length) return false
  const pa = a.map((n) => n.pitch).sort()
  const pb = b.map((n) => n.pitch).sort()
  return pa.every((p, i) => p === pb[i])
}

// ---------- timing ----------
export interface TempoMap {
  bars: BarMap
  tickToSec: (tick: number) => number
  secToTick: (sec: number) => number
  bpmAt: (tick: number) => number
}

export function tempoMap(score: Score, speed = 1): TempoMap {
  const bars = barMap(score)
  const changes = [...(score.tempoChanges ?? [])].filter((c) => c.measure > 0).sort((a, b) => a.measure - b.measure)
  const segs: { tick: number; sec: number; bpm: number }[] = [{ tick: 0, sec: 0, bpm: score.tempo }]
  for (const c of changes) {
    const last = segs[segs.length - 1]
    const tick = bars.startOf(c.measure)
    if (tick <= last.tick) { last.bpm = c.bpm; continue }
    segs.push({ tick, sec: last.sec + ((tick - last.tick) / PPQ) * (60 / (last.bpm * speed)), bpm: c.bpm })
  }
  const segFor = (tick: number) => { let s = segs[0]; for (const x of segs) if (x.tick <= tick) s = x; return s }
  return {
    bars,
    tickToSec: (tick) => { const s = segFor(tick); return s.sec + ((tick - s.tick) / PPQ) * (60 / (s.bpm * speed)) },
    secToTick: (sec) => {
      let s = segs[0]
      for (const x of segs) if (x.sec <= sec) s = x
      return s.tick + ((sec - s.sec) * s.bpm * speed * PPQ) / 60
    },
    bpmAt: (tick) => segFor(tick).bpm
  }
}

// ---------- playback flattening ----------
export interface PlayNote {
  partId: string
  tick: number
  dur: number // ticks (ties merged)
  pitch: number
  velocity: number
  tech?: Technique[]
  bend?: number
  bendType?: BendType
  staccato?: boolean
  dead?: boolean
  strum?: 'down' | 'up'
  string?: number
  accent?: boolean
  measure: number
  eventId: string
}

const DYN_VEL: Record<string, number> = { pp: 36, p: 52, mp: 68, mf: 84, f: 100, ff: 116 }

export function flattenPart(p: Part, timing: TempoMap): PlayNote[] {
  const out: PlayNote[] = []
  const open = new Map<number, PlayNote>() // pitch -> note awaiting tie continuation
  let dynVel: number | null = null
  p.measures.forEach((m, mi) => {
    for (const e of m.events) {
      if (e.dynamic) dynVel = DYN_VEL[e.dynamic]
      const tick = timing.bars.startOf(mi) + e.start
      if (e.rest) { open.clear(); continue }
      const nextOpen = new Map<number, PlayNote>()
      const roll = p.kind !== 'drums' && e.notes.length > 1 ? e.arpeggio : undefined
      const notes = roll ? [...e.notes].sort((a, b) => (roll.direction === 'up' ? 1 : -1) * (a.pitch - b.pitch)) : e.notes
      const step = roll
        ? Math.min(arpeggioStep(roll, timing.bpmAt(tick)), Math.floor(e.dur * 0.8 / (notes.length - 1)))
        : 0
      for (const [i, n] of notes.entries()) {
        const cont = open.get(n.pitch)
        if (cont && cont.tick + cont.dur === tick) {
          cont.dur += e.dur
          if (e.tie) nextOpen.set(n.pitch, cont)
          continue
        }
        const loud = dynVel !== null ? (dynVel * e.velocity) / 84 : e.velocity
        const vel = Math.round(n.ghost ? loud * 0.55 : loud)
        const pn: PlayNote = {
          partId: p.id, tick: tick + i * step, dur: e.dur - i * step, pitch: e.tech?.includes('harmonic') ? Math.min(127, n.pitch + harmonicShift(n.fret)) : n.pitch, velocity: Math.max(1, Math.min(127, vel)),
          tech: e.tech, bend: e.bend, staccato: e.art?.includes('staccato'), accent: e.art?.includes('accent') || e.art?.includes('marcato'),
          measure: mi, eventId: e.id,
          ...(e.bendType ? { bendType: e.bendType } : {}), ...(n.dead ? { dead: true } : {}), ...(n.string ? { string: n.string } : {}),
          ...(e.strum ?? e.pick ? { strum: e.strum ?? e.pick } : {})
        }
        if (i === 0 && e.grace?.length) addGrace(out, pn, e.grace, timing)
        out.push(...repeated(pn, e, timing))
        if (e.tie) nextOpen.set(n.pitch, pn)
      }
      open.clear()
      nextOpen.forEach((v, k) => open.set(k, v))
    }
  })
  ringOn(out, timing.bars)
  return out
}

/** A harmonic sounds above the fret it is touched at: at the 12th fret the same pitch, at the 7th an octave up. */
export function harmonicShift(fret?: number): number {
  return fret === undefined ? 12 : ({ 12: 0, 24: 12, 7: 12, 19: 0, 5: 19, 9: 19, 4: 24, 16: 12, 3: 28 } as Record<number, number>)[fret] ?? 12
}

/** Grace notes are squeezed in just before the beat, taking at most a 32nd each. */
function addGrace(out: PlayNote[], main: PlayNote, grace: NoteHead[], timing: TempoMap): void {
  const each = Math.min(PPQ / 8, Math.round((0.07 * timing.bpmAt(main.tick) * PPQ) / 60))
  grace.forEach((g, i) => {
    const tick = main.tick - (grace.length - i) * each
    if (tick >= 0) out.push({ partId: main.partId, tick, dur: each, pitch: g.pitch, velocity: Math.max(1, Math.round(main.velocity * 0.8)), measure: main.measure, eventId: main.eventId, ...(g.string ? { string: g.string } : {}), ...(g.dead ? { dead: true } : {}) })
  })
}

/** Tremolo picking and trills are written as one note and played as many. */
function repeated(n: PlayNote, e: NoteEvent, timing: TempoMap): PlayNote[] {
  const trill = e.tech?.includes('trill')
  if (!trill && !e.tech?.includes('tremolo')) return [n]
  // 32nds, or 16ths when that would be faster than a hand can move
  const step = timing.bpmAt(n.tick) > 130 ? PPQ / 4 : PPQ / 8
  const count = Math.max(1, Math.floor(n.dur / step))
  // the first one is the note itself, so a tie can still lengthen the last
  const list = Array.from({ length: count }, (_, i) => ({ ...n, tick: n.tick + i * step, dur: step, pitch: n.pitch + (trill && i % 2 ? e.trill ?? 2 : 0), tech: trill && i ? (['tap'] as Technique[]) : n.tech }))
  list[count - 1].dur = n.dur - (count - 1) * step
  return list
}

/** Let ring: notes sound until their string is played again or the let-ring passage ends. */
function ringOn(notes: PlayNote[], bars: BarMap): void {
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i]
    if (!n.tech?.includes('letRing')) continue
    let end = n.tick + bars.ticksAt(n.measure)
    for (let j = i + 1; j < notes.length && notes[j].tick < end; j++) {
      const m = notes[j]
      if (m.tick <= n.tick) continue
      if (!m.tech?.includes('letRing') || (n.string && m.string ? n.string === m.string : m.pitch === n.pitch)) end = m.tick
    }
    n.dur = Math.max(n.dur, end - n.tick)
  }
}

export function scoreEndTick(score: Score): number {
  return barMap(score).startOf(measureCount(score))
}

export function newProject(score: Score, kind: Project['kind']): Project {
  const now = Date.now()
  return {
    id: uid('s'),
    kind,
    created: now,
    updated: now,
    score,
    practice: { loops: [], speed: 1 },
    view: { mode: 'both', zoom: 1, part: score.parts[0]?.id ?? 'all' }
  }
}

export function findEvent(p: Part, id: string): { mi: number; ei: number } | null {
  for (let mi = 0; mi < p.measures.length; mi++) {
    const ei = p.measures[mi].events.findIndex((e) => e.id === id)
    if (ei >= 0) return { mi, ei }
  }
  return null
}

export function ticksToBeats(t: number): number { return t / PPQ }

/** Where a time signature applies: from bar `from` through bar `to`, up to the next change (null), or to the end of the song. */
export interface MeterSpan { from: number; to: number | null | 'end' }

/**
 * Change the time signature from a bar on. Notes keep their place in time and the bar lines move
 * around them, so a recording stays in sync and no note is lost.
 *
 * Only the bars up to the next change are rewritten. If they no longer fill whole bars, the last one
 * is short (marked `fill`) and the section after it keeps its bar lines. A change too long to fit
 * before the next one takes its time from the section after.
 */
export function setTimeSignature(score: Score, sig: TimeSig, span: MeterSpan = { from: 0, to: 'end' }, keepTime = false): void {
  const count = measureCount(score)
  const next: BarSig = { num: sig.num, den: sig.den }
  if (!count) { setBarSigs(score, [next]); return }
  const sigs = barSigs(score, count)
  const before: Score = { ...score, timeSig: { ...score.timeSig } }
  const old = barMap(before)
  const newLen = measureTicks(next)
  // the section a bar belongs to: short closing bars count as part of the section before them
  const main = (m: number): BarSig => { while (m > 0 && sigs[m].fill) m--; return { num: sigs[m].num, den: sigs[m].den } }
  const nextChange = (m: number) => { let i = m + 1; while (i < count && sameSig(main(i), main(i - 1))) i++; return i }

  let from = Math.max(0, Math.min(count - 1, span.from))
  const toEnd = span.to === 'end'
  const to = span.to === null || span.to === 'end' ? null : Math.max(from, Math.min(count - 1, span.to))
  // going back to the previous section's meter also takes back the short bar that closed it
  if (to === null && from > 0 && sameSig(main(from - 1), next)) while (from > 0 && sigs[from - 1].fill) from--
  const t0 = old.startOf(from)
  let end = toEnd ? count : nextChange(to ?? from)
  let bars = to === null ? Infinity : to - from + 1
  if (to === null && old.startOf(end) - t0 < newLen && end < count) bars = 1
  while (bars !== Infinity && end < count && old.startOf(end) - t0 < bars * newLen) end = nextChange(end)
  const resume = main(bars === Infinity ? from : end - 1)
  const trailing = bars === Infinity ? next : resume
  while (end < count && sameSig(main(end), trailing)) end = nextChange(end)

  const total = old.startOf(end) - t0
  const made: BarSig[] = []
  // the last sounding moment: a part-bar of silence at the end of the song is dropped, not padded to a full bar
  let sounding = 0
  for (const p of score.parts) p.measures.forEach((m, i) => { for (const e of m.events) if (!e.rest) sounding = Math.max(sounding, old.startOf(i) + e.start + e.dur) })
  for (let pos = 0; pos < total;) {
    const s = made.length < bars ? next : resume
    const len = measureTicks(s)
    if (pos + len > total && end < count) { made.push({ ...sigForTicks(total - pos, s), fill: true }); break }
    if (pos + len > total && !keepTime && made.length && (bars === Infinity || made.length >= bars) && sounding <= t0 + pos) break
    made.push(s)
    pos += len
  }
  setBarSigs(score, [...sigs.slice(0, from), ...made, ...sigs.slice(end)])

  const now = barMap(score)
  for (const part of score.parts) {
    const notes = part.measures.slice(from, end).flatMap((m, i) => m.events.filter((e) => !e.rest && e.notes.length).map((e) => ({ at: old.startOf(from + i) + e.start, e })))
    part.measures.splice(from, end - from, ...layBars(now, notes, from, made.length))
  }

  const place = <T extends { measure: number }>(list: T[], move: (x: T) => T) => [...new Map(list.map(move).map((x) => [x.measure, x])).values()].sort((a, b) => a.measure - b.measure)
  if (score.sections) score.sections = place(score.sections, (s) => ({ ...s, measure: now.barAt(old.startOf(s.measure)) }))
  if (score.chords) score.chords = score.chords.map((c) => {
    const tick = old.startOf(c.measure) + c.tick
    const measure = now.barAt(tick)
    return { ...c, measure, tick: tick - now.startOf(measure) }
  })
  if (score.tempoChanges?.length) {
    score.tempoChanges = keepTime ? retime(before, score, from) : place(score.tempoChanges, (c) => {
      const tick = old.startOf(c.measure), m = now.barAt(tick)
      return { ...c, measure: Math.max(1, tick - now.startOf(m) > now.ticksAt(m) / 2 ? m + 1 : m) }
    }).filter((c) => c.measure < measureCount(score))
  }
}

/** Tempo changes sit on bar lines. When those move, give each bar the tempo that keeps it in time with the recording. */
function retime(before: Score, score: Score, from: number): NonNullable<Score['tempoChanges']> {
  const then = tempoMap(before)
  const bars = barMap(score)
  const changes = before.tempoChanges!.filter((c) => c.measure < from)
  let written = then.bpmAt(Math.max(0, bars.startOf(from) - 1))
  let start = then.tickToSec(bars.startOf(from))
  for (let m = from; m < measureCount(score); m++) {
    const quarters = bars.ticksAt(m) / PPQ
    const actual = then.tickToSec(bars.startOf(m + 1))
    if (m > 0 && Math.abs(start + (quarters * 60) / written - actual) > 0.01) {
      const bpm = Math.round(((quarters * 60) / (actual - start)) * 10) / 10
      if (Math.abs(bpm - written) >= 0.1) { changes.push({ measure: m, bpm }); written = bpm }
    }
    start += (quarters * 60) / written
  }
  return changes
}

/** Ticks between the notes of a rolled chord (older projects stored milliseconds). */
export function arpeggioStep(roll: Arpeggio, bpm: number): number {
  if (roll.beats !== undefined) return Math.max(0, Math.round(roll.beats * PPQ))
  return Math.max(0, Math.round((roll.delayMs ?? 0) * bpm * PPQ / 60_000))
}

// ---------- editing across barlines ----------
interface Placed { at: number; e: NoteEvent }

/** Every note of a part on one timeline (absolute ticks). Rests are left out. */
export function partTimeline(part: Part, bars: BarMap): Placed[] {
  return part.measures.flatMap((m, mi) => m.events.filter((e) => !e.rest && e.notes.length).map((e) => ({ at: bars.startOf(mi) + e.start, e })))
}

/** Write a timeline into `count` bars starting at bar `from`, tying notes over barlines. */
function layBars(bars: BarMap, list: Placed[], from: number, count: number): Measure[] {
  const raw: NoteEvent[][] = Array.from({ length: count }, () => [])
  const first0 = bars.startOf(from)
  for (const { at, e } of [...list].sort((a, b) => a.at - b.at)) {
    let t = Math.max(first0, at)
    let left = e.dur - (t - at)
    let first = true
    while (left > 0) {
      const mi = bars.barAt(t)
      if (mi >= from + count) break
      const start = bars.startOf(mi)
      const end = Math.min(t + left, bars.startOf(mi + 1))
      raw[mi - from].push({ ...e, id: first ? e.id : uid(), start: t - start, dur: end - t, tie: end < t + left ? true : e.tie, arpeggio: first ? e.arpeggio : undefined, dynamic: first ? e.dynamic : undefined })
      left -= end - t
      t = end
      first = false
    }
  }
  return raw.map((events, i) => normalizeMeasure({ events }, bars.ticksAt(from + i)))
}

/** Write a timeline back into the part's bars; the bar count stays the same. */
export function placeTimeline(part: Part, bars: BarMap, list: Placed[]): void {
  part.measures = layBars(bars, list, 0, part.measures.length)
}

/**
 * Delete events and pull everything after each one back by its length (Guitar Pro "shift back").
 * Works for notes and rests; the freed time at the end of the part becomes rest.
 */
export function rippleDelete(part: Part, bars: BarMap, ids: Set<string>): void {
  const gaps: { at: number; dur: number }[] = []
  part.measures.forEach((m, mi) => { for (const e of m.events) if (ids.has(e.id)) gaps.push({ at: bars.startOf(mi) + e.start, dur: e.dur }) })
  if (!gaps.length) return
  const kept = partTimeline(part, bars).filter((x) => !ids.has(x.e.id))
  placeTimeline(part, bars, kept.map(({ at, e }) => ({ at: at - gaps.reduce((sum, g) => sum + (g.at < at ? g.dur : 0), 0), e })))
}

/** `pitch` moved `steps` staff positions (lines and spaces), taking the key signature's sharps or flats. */
export function diatonicShift(pitch: number, steps: number, keyFifths: number): number {
  if (!steps) return pitch
  const NATURAL = [0, 2, 4, 5, 7, 9, 11]
  const sp = spell(pitch, keyFifths)
  const pos = (sp.octave + 1) * 7 + letterIndex(sp.step) + steps
  const letter = ((pos % 7) + 7) % 7
  return Math.floor(pos / 7) * 12 + NATURAL[letter] + keyAccidentals(keyFifths)[letter]
}

/**
 * Move (or copy) an event to a new place: its old spot becomes rest, and it overwrites
 * whatever is at the new spot. Notes are moved `steps` staff positions up or down.
 */
export function moveEvent(part: Part, bars: BarMap, id: string, to: number, opts: { steps?: number; keyFifths?: number; copy?: boolean } = {}): string | null {
  const list = partTimeline(part, bars)
  const item = list.find((x) => x.e.id === id)
  if (!item) return null
  const total = bars.startOf(part.measures.length)
  const at = Math.max(0, Math.min(total - item.e.dur, to))
  const steps = opts.steps ?? 0
  const moved: NoteEvent = {
    ...item.e, id: opts.copy ? uid() : item.e.id,
    notes: item.e.notes.map((n) => steps ? { pitch: diatonicShift(n.pitch, steps, opts.keyFifths ?? 0) } : { ...n })
  }
  const end = at + moved.dur
  const rest = list.filter((x) => opts.copy || x.e.id !== id).flatMap((x): Placed[] => {
    const xEnd = x.at + x.e.dur
    if (xEnd <= at || x.at >= end) return [x]
    // cut what the moved note now covers
    const out: Placed[] = []
    if (x.at < at) out.push({ at: x.at, e: { ...x.e, dur: at - x.at, tie: false } })
    if (xEnd > end) out.push({ at: end, e: { ...x.e, id: uid(), dur: xEnd - end } })
    return out
  })
  placeTimeline(part, bars, [...rest, { at, e: moved }])
  return moved.id
}
