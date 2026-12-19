import { importer, midi, model, Settings } from '@coderline/alphatab/core'
import { PPQ, type ChordSymbol, type Dynamic, type InstrumentKind, type NoteEvent, type NoteHead, type Part, type BendType, type Score, type Section, type Technique, type TempoChange } from '@shared/types'
import { programKind } from './midi'
import { defaultPart, emptyMeasure, normalizeMeasure, tiedPiece, uid } from './score'
import { INSTRUMENTS, isFretted, measureTicks } from './theory'
import { barMap, setBarSigs, sigForTicks, type BarMap, type BarSig } from './bars'

/** Guitar Pro 3-8 and MusicXML files, read with alphaTab and rewritten into Aurel's score model. */
export interface TabImport { score: Score; warnings: string[] }

const SCALE = PPQ / 960 // alphaTab counts 960 ticks per quarter
const BINARY = PPQ / 8
const TRIPLET = PPQ / 6

interface Bar { start: number; end: number; master: model.MasterBar; tempos: { tick: number; tempo: number }[] }
interface Raw { tick: number; end: number; notes: { head: NoteHead; tied: boolean }[]; event: Partial<NoteEvent> }

/** The bars in the order they are played: repeats, endings and jumps written out. */
function playedBars(gp: model.Score, settings: Settings): Bar[] {
  const generator = new midi.MidiFileGenerator(gp, settings, new midi.AlphaSynthMidiFileHandler(new midi.MidiFile()))
  generator.generate()
  return generator.tickLookup.masterBars.map((b) => ({
    start: b.start * SCALE, end: b.end * SCALE, master: b.masterBar,
    tempos: b.tempoChanges.map((t) => ({ tick: t.tick * SCALE, tempo: t.tempo }))
  }))
}

/**
 * Fit the onsets of one beat onto 32nds or triplet 16ths, whichever is closer, keeping them apart.
 * Returns null for onsets that do not fit (a beat holds at most eight).
 */
export function snapBeat(ticks: number[]): Map<number, number | null> {
  const fit = (grid: number) => {
    const slots = PPQ / grid
    const pos: number[] = []
    const kept = ticks.slice(0, slots)
    for (const t of kept) pos.push(Math.min(slots - 1, Math.max(Math.round(t / grid), pos.length ? pos[pos.length - 1] + 1 : 0)))
    for (let i = pos.length - 2; i >= 0; i--) pos[i] = Math.min(pos[i], pos[i + 1] - 1)
    const cost = kept.reduce((sum, t, i) => sum + Math.abs(pos[i] * grid - t), 0) + (ticks.length - kept.length) * 1e4
    return { grid, pos, cost }
  }
  const a = fit(BINARY), b = fit(TRIPLET)
  const best = b.cost < a.cost ? b : a
  return new Map(ticks.map((t, i) => [t, i < best.pos.length ? best.pos[i] * best.grid : null]))
}

function dynamicOf(v: model.DynamicValue): Dynamic | null {
  const names: Partial<Record<model.DynamicValue, Dynamic>> = {
    [model.DynamicValue.PPP]: 'pp', [model.DynamicValue.PP]: 'pp', [model.DynamicValue.P]: 'p', [model.DynamicValue.MP]: 'mp',
    [model.DynamicValue.MF]: 'mf', [model.DynamicValue.F]: 'f', [model.DynamicValue.FF]: 'ff', [model.DynamicValue.FFF]: 'ff'
  }
  return names[v] ?? null
}

function kindOf(track: model.Track, staff: model.Staff): InstrumentKind {
  if (staff.isPercussion) return 'drums'
  if (/\b(vocals?|vox|voice|singer|singing)\b/i.test(clean(track.name))) return 'singer'
  const program = track.playbackInfo.program
  // banjo, sitar and friends have no kind of their own; keep their tab
  if (staff.isStringed && program >= 104 && program <= 107) return 'acoustic-guitar'
  return programKind(program, false)
}

/** Guitar Pro programs that have their own sound in Aurel. */
const PROGRAM_SOUND: Record<number, string> = { 24: 'nylon', 25: 'steel', 29: 'drive', 30: 'dist' }

const BENDS: Partial<Record<model.BendType, BendType>> = {
  [model.BendType.Release]: 'release', [model.BendType.BendRelease]: 'bendRelease',
  [model.BendType.Prebend]: 'prebend', [model.BendType.PrebendBend]: 'prebend', [model.BendType.PrebendRelease]: 'prebendRelease'
}

function headOf(n: model.Note, staff: model.Staff, fretted: boolean): NoteHead {
  const head: NoteHead = { pitch: Math.max(0, Math.min(127, Math.round(n.realValueWithoutHarmonic))) }
  // alphaTab numbers strings from the lowest, Aurel from the highest
  if (fretted && n.isStringed) { head.string = staff.tuning.length - n.string + 1; head.fret = n.fret }
  // MusicXML gives the pitch as well as the fret; if they disagree, the pitch is right
  const written = n.isStringed && n.octave >= 0 ? n.octave * 12 + n.tone - staff.transpositionPitch : head.pitch
  const out: NoteHead = written !== head.pitch && written >= 0 && written <= 127 ? { pitch: written } : head
  if (n.isGhost) out.ghost = true
  if (n.isDead && !n.isPercussion) out.dead = true
  return out
}

function readBeat(beat: model.Beat, staff: model.Staff, fretted: boolean): Pick<Raw, 'notes' | 'event'> {
  const tech = new Set<Technique>()
  const art = new Set<NonNullable<NoteEvent['art']>[number]>()
  let bend = 0
  let bendType: BendType | undefined
  let trill = 0
  const notes = beat.notes.map((n) => {
    if (n.hasBend) { tech.add('bend'); bend = Math.max(bend, (n.maxBendPoint?.value ?? 0) / 2); bendType = BENDS[n.bendType] ?? bendType }
    const out = n.slideOutType
    if (out === model.SlideOutType.Shift || out === model.SlideOutType.Legato) tech.add('slide')
    else if (out !== model.SlideOutType.None) tech.add('slideOut')
    if (n.slideInType !== model.SlideInType.None) tech.add('slideIn')
    if (n.isLetRing) tech.add('letRing')
    if (n.isLeftHandTapped) tech.add('tap')
    if (n.isTrill) { tech.add('trill'); trill = Math.max(1, Math.abs(n.trillValue - n.realValue) || 2) }
    if (n.isHammerPullOrigin) tech.add('hammer')
    if (n.isPalmMute) tech.add('palmMute')
    if (n.isHarmonic) tech.add('harmonic')
    if (n.vibrato !== model.VibratoType.None || beat.vibrato !== model.VibratoType.None) tech.add('vibrato')
    if (n.isStaccato) art.add('staccato')
    if (n.accentuated === model.AccentuationType.Normal) art.add('accent')
    if (n.accentuated === model.AccentuationType.Heavy) art.add('marcato')
    if (n.accentuated === model.AccentuationType.Tenuto) art.add('tenuto')
    return { head: headOf(n, staff, fretted), tied: n.isTieDestination }
  })
  if (beat.isTremolo) tech.add('tremolo')
  if (beat.tap) tech.add('tap')
  const event: Partial<NoteEvent> = {}
  if (tech.size) event.tech = [...tech]
  if (bend) event.bend = bend
  if (bend && bendType) event.bendType = bendType
  if (trill) event.trill = trill
  if (beat.pickStroke === model.PickStroke.Down) event.pick = 'down'
  if (beat.pickStroke === model.PickStroke.Up) event.pick = 'up'
  if (beat.text) event.text = clean(beat.text)
  if (art.size) event.art = [...art]
  if (beat.brushType === model.BrushType.BrushDown) event.strum = 'down'
  if (beat.brushType === model.BrushType.BrushUp) event.strum = 'up'
  if (beat.brushType === model.BrushType.ArpeggioUp) event.arpeggio = { direction: 'up' }
  if (beat.brushType === model.BrushType.ArpeggioDown) event.arpeggio = { direction: 'down' }
  return { notes, event }
}

/**
 * A notation staff can have 5 lines and still list 6 strings (Aurel writes guitar parts this way).
 * alphaTab sizes the tuning by the lines, so give it a line for every string.
 */
function fixStaffLines(data: Uint8Array): Uint8Array {
  if (data[0] === 0x50 && data[1] === 0x4b) return data // zip: .gp or .mxl
  const text = new TextDecoder().decode(data)
  if (!text.includes('<staff-tuning')) return data
  return new TextEncoder().encode(text.replace(/<staff-details[\s\S]*?<\/staff-details>/g, (block) => {
    const strings = block.match(/<staff-tuning/g)?.length ?? 0
    return block.replace(/<staff-lines>(\d+)<\/staff-lines>/, (all, n) => (strings > +n ? `<staff-lines>${strings}</staff-lines>` : all))
  }))
}

export function tabToScore(data: Uint8Array, fallbackTitle: string): TabImport {
  const settings = new Settings()
  let gp: model.Score
  try { gp = importer.ScoreLoader.loadScoreFromBytes(fixStaffLines(data), settings) } catch {
    throw new Error('it is damaged, or not a Guitar Pro or MusicXML file.')
  }
  return fromAlphaTab(gp, settings, fallbackTitle)
}

export function fromAlphaTab(gp: model.Score, settings: Settings, fallbackTitle: string): TabImport {
  const bars = playedBars(gp, settings)
  if (!bars.length) throw new Error('This file has no bars.')

  const sigOf = (b: Bar) => ({ num: b.master.timeSignatureNumerator, den: b.master.timeSignatureDenominator })
  // a short first bar is a pickup, marked as one or not: it goes at the end of a full first measure
  const lead = Math.max(0, measureTicks(sigOf(bars[0])) - (bars[0].end - bars[0].start))
  const shift = lead - bars[0].start
  // every bar keeps its own time signature; one that is not full (a repeated pickup) is written as long as it plays
  const meter: Pick<Score, 'timeSig' | 'timeSigChanges'> = { timeSig: sigOf(bars[0]) }
  setBarSigs(meter, bars.map((b, i): BarSig => {
    const sig = sigOf(b), ticks = Math.round(b.end - b.start)
    return i === 0 || ticks === measureTicks(sig) ? sig : sigForTicks(ticks, sig)
  }))
  const map = barMap(meter)
  const count = bars.length

  const lost = { grace: 0, crowded: 0, rounded: 0, voices: 0 }
  const parts: Part[] = []
  const chords: ChordSymbol[] = []

  for (const track of gp.tracks) {
    const made: Part[] = []
    for (const staff of track.staves) {
      const kind = kindOf(track, staff)
      const fretted = isFretted(kind) && staff.isStringed
      const raw: Raw[] = []
      const wantChords = chords.length === 0
      const found: ChordSymbol[] = []
      for (const b of bars) {
        const bar = staff.bars[b.master.index]
        if (!bar) continue
        let voices = 0
        for (const voice of bar.voices) {
          let sounding = false
          let grace: NoteHead[] = []
          for (const beat of voice.beats) {
            if (beat.graceType !== model.GraceType.None) { for (const n of beat.notes) grace.push(headOf(n, staff, fretted)); continue }
            // display times are the written ones: no swing and no room taken by grace notes
            const tick = b.start + shift + beat.displayStart * SCALE
            if (wantChords && beat.chord?.name) found.push({ measure: map.barAt(tick), tick: Math.round(tick - map.startOf(map.barAt(tick))), name: clean(beat.chord.name) })
            if (beat.isRest || !beat.notes.length) { lost.grace += grace.length; grace = []; continue }
            sounding = true
            const read = readBeat(beat, staff, fretted)
            const dynamic = dynamicOf(beat.dynamics)
            raw.push({ tick, end: tick + beat.displayDuration * SCALE, notes: read.notes, event: { ...read.event, ...(dynamic ? { dynamic } : {}), ...(grace.length ? { grace } : {}) } })
            grace = []
          }
          if (sounding) voices++
        }
        if (voices > 1) lost.voices++
      }
      if (!raw.length) continue
      for (const c of found) if (chords[chords.length - 1]?.name !== c.name) chords.push(c)

      const part = defaultPart(kind, 0, map, clean(track.name) || INSTRUMENTS[kind].label)
      if (fretted && PROGRAM_SOUND[track.playbackInfo.program]) part.sound = PROGRAM_SOUND[track.playbackInfo.program]
      if (fretted) {
        part.tuning = staff.tuning.map((t) => t - staff.transpositionPitch)
        part.capo = staff.capo
      } else if (kind !== 'drums') {
        part.clef = staff.bars[0]?.clef === model.Clef.F4 ? 'bass' : 'treble'
      }
      part.volume = Math.max(0, Math.min(1, track.playbackInfo.volume / 16))
      part.pan = Math.max(-1, Math.min(1, (track.playbackInfo.balance - 8) / 8))
      part.mute = track.playbackInfo.isMute
      part.solo = track.playbackInfo.isSolo
      part.measures = toMeasures(raw, map, count, lost, kind === 'drums')
      made.push(part)
    }
    if (made.length === 2) {
      const group = uid('g')
      made.forEach((p, i) => { p.group = group; p.name += i ? ' LH' : ' RH' })
    }
    parts.push(...made)
  }
  if (!parts.length) throw new Error('This file has no notes.')
  spreadGuitars(parts)

  const tempos = bars.flatMap((b) => b.tempos)
  const tempo = round1(tempos[0]?.tempo ?? gp.tempo ?? 120)
  const byMeasure = new Map<number, number>()
  let inside = false
  for (const t of tempos.slice(1)) {
    const tick = t.tick + shift, m = map.barAt(tick + 1e-6)
    const part = (tick - map.startOf(m)) / map.ticksAt(m)
    if (part > 1e-6) inside = true
    byMeasure.set(part > 0.5 ? m + 1 : m, round1(t.tempo))
  }
  const tempoChanges: TempoChange[] = []
  let current = tempo
  for (const [measure, bpm] of [...byMeasure].sort((a, b) => a[0] - b[0])) {
    if (measure <= 0 || measure >= count || bpm === current) continue
    tempoChanges.push({ measure, bpm })
    current = bpm
  }

  const sections: Section[] = []
  for (const b of bars) {
    const name = clean(b.master.section?.text || b.master.section?.marker || '')
    if (name) sections.push({ measure: Math.max(0, map.barAt(b.start + shift)), name })
  }

  const warnings: string[] = []
  if (bars.some((b) => b.master.tripletFeel !== model.TripletFeel.NoTripletFeel)) warnings.push('The swing feel is written and played straight.')
  if (inside) warnings.push('Tempo changes inside a bar moved to the nearest bar line.')
  if (lost.grace) warnings.push(`${lost.grace} grace ${lost.grace === 1 ? 'note was' : 'notes were'} left out.`)
  if (lost.crowded) warnings.push(`${lost.crowded} very fast ${lost.crowded === 1 ? 'note was' : 'notes were'} left out.`)
  if (lost.rounded) warnings.push('Unusual rhythms were moved to the nearest 32nd or triplet.')
  if (lost.voices) warnings.push('Overlapping voices were combined, so some held notes are shorter.')

  return {
    score: {
      title: clean(gp.title) || fallbackTitle, composer: clean(gp.artist) || clean(gp.music), tempo, ...meter,
      keyFifths: Math.max(-7, Math.min(7, bars[0].master.keySignature)), parts,
      ...(tempoChanges.length ? { tempoChanges } : {}), ...(chords.length ? { chords } : {}), ...(sections.length ? { sections } : {})
    },
    warnings
  }
}

/** Most tabs leave every track in the middle. Two or more guitars are then spread out, as on a record. */
function spreadGuitars(parts: Part[]): void {
  if (parts.some((p) => p.pan)) return
  const guitars = parts.filter((p) => INSTRUMENTS[p.kind].family === 'guitar')
  if (guitars.length < 2) return
  // Clean and driven versions of a part often alternate. Keep simultaneous
  // guitars on opposite sides even when the file groups tracks by player.
  const ordered = [...guitars].sort((a, b) => a.kind.localeCompare(b.kind))
  ordered.forEach((p, i) => { p.pan = i >= 2 && i === guitars.length - 1 && i % 2 === 0 ? 0 : i % 2 ? 0.55 : -0.55 })
}

/** alphaTab turns the spaces of MusicXML text into non-breaking ones. */
const clean = (text: string) => text.replace(/\u00a0/g, ' ').trim()
const round1 = (n: number) => Math.round(n * 10) / 10

function toMeasures(raw: Raw[], bars: BarMap, count: number, lost: { crowded: number; rounded: number }, drums: boolean): Part['measures'] {
  // quarters are counted from the bar line: after a 5/8 or 7/8 bar they no longer fall on whole quarters of the song
  const quarterOf = (tick: number) => { const start = bars.startOf(bars.barAt(tick + 1e-6)); return start + Math.floor((tick - start) / PPQ + 1e-6) * PPQ }
  // onsets first: every distinct time in a beat gets its own place on that beat's grid
  const beats = new Map<number, Set<number>>()
  for (const r of raw) {
    const q = quarterOf(r.tick)
    const set = beats.get(q) ?? new Set<number>()
    set.add(r.tick - q)
    beats.set(q, set)
  }
  const snapped = new Map<number, number | null>()
  for (const [q, set] of beats) {
    for (const [from, to] of snapBeat([...set].sort((a, b) => a - b))) {
      snapped.set(q + from, to === null ? null : q + to)
      if (to !== null && Math.abs(to - from) > 0.01) lost.rounded++
    }
  }
  const snapEnd = (end: number): number => {
    const known = snapped.get(end)
    if (known) return known
    const q = quarterOf(end)
    const near = (grid: number) => q + Math.round((end - q) / grid) * grid
    return Math.abs(near(TRIPLET) - end) < Math.abs(near(BINARY) - end) ? near(TRIPLET) : near(BINARY)
  }

  const merged = new Map<number, Raw>()
  for (const r of raw) {
    const tick = snapped.get(r.tick)
    if (tick === null || tick === undefined) { lost.crowded += r.notes.length; continue }
    const end = Math.max(tick + BINARY, snapEnd(r.end))
    const same = merged.get(tick)
    if (!same) { merged.set(tick, { tick, end, notes: [...r.notes], event: { ...r.event } }); continue }
    // a second voice starting at the same time joins the chord
    same.end = Math.max(same.end, end)
    for (const n of r.notes) if (!same.notes.some((x) => x.head.pitch === n.head.pitch)) same.notes.push(n)
    const tech = [...new Set([...(same.event.tech ?? []), ...(r.event.tech ?? [])])]
    const art = [...new Set([...(same.event.art ?? []), ...(r.event.art ?? [])])]
    same.event = { ...r.event, ...same.event, ...(tech.length ? { tech } : {}), ...(art.length ? { art } : {}) }
  }

  const list = [...merged.values()].sort((a, b) => a.tick - b.tick)
  const events: NoteEvent[][] = Array.from({ length: count }, () => [])
  let dynamic: Dynamic | undefined
  list.forEach((r, i) => {
    const next = list[i + 1]
    const end = Math.min(r.end, next?.tick ?? Infinity, bars.startOf(count))
    const pitches = new Set(r.notes.map((n) => n.head.pitch))
    const shared = next && next.tick === end ? next.notes.filter((n) => pitches.has(n.head.pitch)) : []
    const tie = !drums && shared.length > 0 && shared.every((n) => n.tied)
    const { dynamic: marked, ...rest } = r.event
    const changed = marked && marked !== dynamic ? marked : undefined
    if (marked) dynamic = marked
    for (let t = r.tick; t < end;) {
      const mi = bars.barAt(t)
      const stop = Math.min(end, bars.startOf(mi + 1))
      const first = t === r.tick, last = stop === end
      events[mi].push(tiedPiece({
        ...rest, id: uid(), start: t - bars.startOf(mi), dur: stop - t, written: true, notes: r.notes.map((n) => ({ ...n.head })), velocity: 84,
        ...(tie ? { tie: true } : {}), ...(changed ? { dynamic: changed } : {})
      }, first, last))
      t = stop
    }
  })
  return events.map((e, i) => (e.length ? normalizeMeasure({ events: e }, bars.ticksAt(i)) : emptyMeasure(bars.ticksAt(i))))
}
