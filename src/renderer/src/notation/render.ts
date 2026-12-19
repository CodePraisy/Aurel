import {
  Renderer, Stave, TabStave, StaveNote, Voice, Formatter, Beam, Accidental, Dot, Articulation, Annotation,
  StaveTie, StaveConnector, GhostNote, GraceNote, GraceNoteGroup, Parenthesis, Vibrato, Fraction, Modifier, Stroke, Tuplet,
  type RenderContext, type StemmableNote, type Tickable
} from 'vexflow'
import type { NoteEvent, Part, Score, ViewMode } from '@shared/types'
import { PPQ } from '@shared/types'
import { durInfo, tripletBase, INSTRUMENTS, isFretted, spell, keyAccidentals, letterIndex, drumPiece, KEY_NAMES, WHOLE, midiName } from '@/music/theory'
import { barMap, sameSig, sigLabel, type BarMap } from '@/music/bars'
import { assignTab, tuningOf, type TabPos } from '@/music/tab'
import { drawTabRow, stepWidth, tabLanes, RHYTHM_H, STRING_GAP, type TabItem, type TabLanes } from './tab'

export interface Colors { ink: string; paper: string; staff: string; faint: string; accent: string }

export interface RowLayout {
  partId: string
  kind: 'staff' | 'tab'
  y: number // top of the stave lines
  h: number // height of the stave lines
  top: number // hit area top
  bottom: number
  events: { id: string; measure: number; start: number; dur: number; x: number; rest: boolean; glyph?: SVGElement }[]
}

export interface SystemLayout {
  top: number
  bottom: number
  measures: { index: number; x: number; w: number; noteX: number; endX: number }[]
  rows: RowLayout[]
}

export interface ScoreLayout { width: number; height: number; zoom: number; systems: SystemLayout[] }

export interface RenderOptions {
  spacing?: number
  parts: Part[]
  mode: ViewMode
  width: number // css px available
  zoom: number
  colors: Colors
  header?: boolean
  split?: boolean // one SVG per system (print: lets pages break between systems)
  systemFooter?: (firstMeasure: number, lastMeasure: number, width: number) => number
  /** chord symbols over the top staff */
  chords?: boolean
  /** strum arrows over guitar chords */
  strums?: boolean
}

/** Written value of an event: ordinary and dotted values, or a triplet written as its base value. */
function writtenDur(ticks: number): { base: number; dotted: boolean; triplet: boolean } {
  const info = durInfo(ticks)
  if (info) return { ...info, triplet: false }
  const base = tripletBase(ticks)
  return base ? { base, dotted: false, triplet: true } : { base: PPQ, dotted: false, triplet: false }
}

const DUR_CODE: Record<number, string> = { [WHOLE]: 'w', [WHOLE / 2]: 'h', [PPQ]: 'q', [PPQ / 2]: '8', [PPQ / 4]: '16', [PPQ / 8]: '32' }
const ART: Record<string, string> = { staccato: 'a.', accent: 'a>', tenuto: 'a-', marcato: 'a^', fermata: 'a@a' }

function rows(p: Part, mode: ViewMode): ('staff' | 'tab')[] {
  if (!isFretted(p.kind)) return ['staff']
  if (mode === 'staff') return ['staff']
  if (mode === 'tab') return ['tab']
  return ['staff', 'tab']
}

/** "Capo 2 · Tuning D A D G B E", or nothing for a part in standard tuning without a capo. */
export function tabSetup(p: Part): string {
  if (!isFretted(p.kind)) return ''
  const tuning = tuningOf(p), usual = INSTRUMENTS[p.kind].tuning
  const odd = !usual || usual.length !== tuning.length || usual.some((t, i) => t !== tuning[i])
  return [p.capo ? `Capo ${p.capo}` : '', odd ? `Tuning ${[...tuning].reverse().map((t) => midiName(t).replace(/-?\d+$/, '')).join(' ')}` : ''].filter(Boolean).join(' · ')
}

function clefName(p: Part): string {
  return p.clef === 'treble8' ? 'treble' : p.clef
}

/** Every moment something starts in a bar, with the room it needs before the next one. */
function measureSteps(score: Score, bars: BarMap, parts: Part[], mi: number, mode: ViewMode): { tick: number; left: number; gap: number }[] {
  const mt = bars.ticksAt(mi)
  const left = new Map<number, number>()
  const acc = keyAccidentals(score.keyFifths)
  for (const p of parts) {
    const onStaff = p.kind !== 'drums' && rows(p, mode).includes('staff')
    const shown = new Set<number>() // an accidental is written once per bar
    for (const e of p.measures[mi]?.events ?? []) {
      let w = (e.arpeggio && e.notes.length > 1 ? 10 : 0) + (e.strum ? 8 : 0) + (e.grace?.length ?? 0) * 10 + (e.tech?.includes('slideIn') ? 10 : 0)
      if (onStaff) {
        const marks = e.notes.filter((n) => { const sp = spell(n.pitch, score.keyFifths); return acc[letterIndex(sp.step)] !== sp.alter && !shown.has(n.pitch) })
        marks.forEach((n) => shown.add(n.pitch))
        w += Math.min(3, marks.length) * 10 // stacked accidentals take up to three columns
      }
      left.set(e.start, Math.max(left.get(e.start) ?? 0, w))
    }
  }
  const ticks = [...left.keys()].sort((a, b) => a - b)
  if (ticks[0] !== 0) { ticks.unshift(0); left.set(0, 0) }
  return ticks.map((tick, i) => ({ tick, left: left.get(tick)!, gap: stepWidth((ticks[i + 1] ?? mt) - tick) }))
}

const BAR_PAD = 20 // from the bar line to the first note
function measureMinWidth(score: Score, bars: BarMap, parts: Part[], mi: number, mode: ViewMode): number {
  return Math.max(84, BAR_PAD + measureSteps(score, bars, parts, mi, mode).reduce((w, x) => w + x.left + x.gap, 0))
}

function staffOverflow(part: Part, measures: number[], key: number): { above: number; below: number } {
  if (part.kind === 'drums') return { above: 18, below: 0 } // cymbal stems
  const bass = part.clef === 'bass'
  const bottom = bass ? 2 * 7 + letterIndex('G') : 4 * 7 + letterIndex('E')
  const top = bottom + 8
  const shift = INSTRUMENTS[part.kind].displayShift
  let above = 0, below = 0
  for (const index of measures) {
    for (const event of part.measures[index]?.events ?? []) {
      if (event.rest) continue
      for (const note of event.notes) {
        const { octave, step } = spell(note.pitch + shift, key)
        const line = octave * 7 + letterIndex(step)
        if (line > top) above = Math.max(above, (line - top) * 5 + 12)
        if (line < bottom) below = Math.max(below, (bottom - line) * 5 + 12)
      }
    }
  }
  return { above, below }
}

export function renderScore(el: HTMLElement, score: Score, o: RenderOptions): ScoreLayout {
  el.innerHTML = ''
  const parts = o.parts
  const zoom = o.zoom
  const W = Math.max(400, o.width / zoom)
  const count = parts[0]?.measures.length ?? 0
  const multi = parts.length > 1
  const marginL = multi ? 100 : 18
  const marginR = 14
  const bars = barMap(score)
  // the time signature is written at the start and wherever it changes
  const showsTime = (mi: number) => mi === 0 || !sameSig(bars.sigAt(mi), bars.sigAt(mi - 1))
  const keyW = Math.abs(score.keyFifths) * 10
  const headerW = (first: boolean, hasTime: boolean) => (first ? 38 + (o.mode === 'tab' && parts.every((p) => isFretted(p.kind)) ? 0 : keyW) + (hasTime ? 28 : 0) + 8 : hasTime ? 34 : 0)
  const tabs = new Map<string, Map<string, (TabPos | null)[]>>()
  for (const p of parts) if (isFretted(p.kind)) tabs.set(p.id, assignTab(p))

  // ---- pack measures into systems
  const systemsIdx: number[][] = []
  let line: number[] = []
  let used = 0
  for (let mi = 0; mi < count; mi++) {
    const w = (measureMinWidth(score, bars, parts, mi, o.mode) * (o.spacing ?? 1)) + headerW(line.length === 0, showsTime(mi))
    if (line.length && used + w > W - marginL - marginR) { systemsIdx.push(line); line = []; used = 0 }
    used += line.length === 0 ? (measureMinWidth(score, bars, parts, mi, o.mode) * (o.spacing ?? 1)) + headerW(true, showsTime(mi)) : w
    line.push(mi)
  }
  if (line.length) systemsIdx.push(line)

  // ---- vertical metrics
  const STAFF_H = 40
  const rowSpec = parts.flatMap((p) => rows(p, o.mode).map((k) => ({ p, k })))
  const rowGap = (k: 'staff' | 'tab', prev: 'staff' | 'tab' | null, samePart: boolean) => (prev === null ? 0 : samePart ? 34 : k === 'tab' ? 40 : 48)
  const tabH = (p: Part) => (tuningOf(p).length - 1) * STRING_GAP
  const headerH = o.header ? 90 : 18
  const chordsOn = o.chords !== false && !!score.chords?.length
  const chordsByMeasure = new Map<number, { tick: number; name: string }[]>()
  if (chordsOn) for (const c of score.chords!) (chordsByMeasure.get(c.measure) ?? chordsByMeasure.set(c.measure, []).get(c.measure)!).push(c)
  const changes = new Map((score.tempoChanges ?? []).map((c) => [c.measure, c.bpm]))
  const sections = new Map((score.sections ?? []).map((c) => [c.measure, c.name]))
  const labelled = (measures: number[]) => measures.some((m) => changes.has(m) || sections.has(m))
  const systemBottom = o.mode === 'tab' && rowSpec.at(-1)?.k === 'tab' ? 26 : 46
  let y = headerH
  const layoutSystems: SystemLayout[] = []
  const systemMetrics = systemsIdx.map((measures) => {
    const top = y
    let rowY = top + (chordsOn ? 50 : 34) + (labelled(measures) ? 18 : 0)
    let previous: { p: Part; k: 'staff' | 'tab'; below: number } | undefined
    const placedRows = rowSpec.map(({ p, k }) => {
      const lanes: TabLanes = k === 'tab' ? tabLanes(p, measures, o.mode) : { y: {}, above: 0 }
      const { above, below } = k === 'staff' ? staffOverflow(p, measures, score.keyFifths) : { above: lanes.above, below: o.mode === 'tab' ? RHYTHM_H : 0 }
      rowY += rowGap(k, previous?.k ?? null, previous?.p === p) + above + (previous?.below ?? 0)
      const h = k === 'staff' ? STAFF_H : tabH(p)
      const placed = { p, k, y: rowY, h, above, below, lanes }
      rowY += h
      previous = placed
      return placed
    })
    const bottom = rowY + (placedRows.at(-1)?.below ?? 0)
    y = bottom + systemBottom + (o.systemFooter?.(measures[0], measures.at(-1)!, W - marginL - marginR) ?? 0)
    return { top, bottom, rows: placedRows }
  })
  const totalH = y + 10

  type Ctx = RenderContext & { setBackgroundFillStyle?: (s: string) => void; setViewBox?: (x: number, y: number, w: number, h: number) => void }
  const makeCtx = (host: HTMLElement, top: number, h: number): Ctx => {
    const r = new Renderer(host as HTMLDivElement, Renderer.Backends.SVG)
    r.resize(W * zoom, h * zoom)
    const c = r.getContext() as Ctx
    c.scale(zoom, zoom)
    if (top) c.setViewBox?.(0, top, W, h)
    c.setFillStyle(o.colors.ink)
    c.setStrokeStyle(o.colors.ink)
    c.setBackgroundFillStyle?.(o.colors.paper)
    return c
  }
  const chunk = (top: number, h: number): Ctx => {
    const d = document.createElement('div')
    d.style.breakInside = 'avoid'
    el.appendChild(d)
    return makeCtx(d, top, h)
  }
  let ctx: Ctx = o.split ? chunk(0, (systemMetrics[1]?.top ?? totalH) - 0) : makeCtx(el, 0, totalH)

  if (o.header) {
    ctx.save()
    ctx.setFont('Fraunces Variable, Georgia, serif', 26, 'normal')
    const tw = ctx.measureText(score.title).width
    ctx.fillText(score.title, (W - tw) / 2, 44)
    ctx.setFont('Inter Variable, sans-serif', 11, 'normal')
    if (score.composer) { const cw = ctx.measureText(score.composer).width; ctx.fillText(score.composer, (W - cw) / 2, 64) }
    ctx.fillText(`♩ = ${score.tempo}`, marginL, 72)
    const setup = multi ? '' : tabSetup(parts[0] ?? ({ kind: 'piano' } as Part))
    if (setup) { ctx.setFont('Inter Variable, sans-serif', 12, 'bold'); ctx.fillText(setup, marginL + 64, 72) }
    ctx.restore()
  }

  const pendingTie = new Map<string, { note: StaveNote | null; pitches: number[] }>()

  systemsIdx.forEach((mis, si) => {
    const { top: sy, bottom, rows: rowYs } = systemMetrics[si]
    if (o.split && si > 0) ctx = chunk(sy, (systemMetrics[si + 1]?.top ?? totalH) - sy)
    const firstSystem = si === 0
    // widths: stretch to fill (last system only if it's at least 60% full)
    const mins = mis.map((mi, k) => (measureMinWidth(score, bars, parts, mi, o.mode) * (o.spacing ?? 1)) + headerW(k === 0, showsTime(mi)))
    const avail = W - marginL - marginR
    const total = mins.reduce((a, b) => a + b, 0)
    const last = si === systemsIdx.length - 1
    const stretch = last && total < avail * 0.6 ? 1 : avail / total
    const widths = mins.map((w) => w * stretch)

    const sys: SystemLayout = {
      top: sy, bottom: bottom + 28, measures: [],
      rows: rowYs.map((r) => ({ partId: r.p.id, kind: r.k, y: r.y, h: r.h, top: r.y - r.above - 26, bottom: r.y + r.h + r.below + 26, events: [] }))
    }

    // part labels
    if (multi) {
      ctx.save()
      ctx.setFont('Inter Variable, sans-serif', 10, firstSystem ? 'bold' : 'normal')
      ctx.setFillStyle(o.colors.faint)
      const seenGroup = new Set<string>()
      for (const r of rowYs) {
        if (r.k === 'tab' && rows(r.p, o.mode).length > 1) continue
        const label = r.p.group ? r.p.name.replace(/\s+(RH|LH)$/, '') : r.p.name
        if (r.p.group) { if (seenGroup.has(r.p.group)) continue; seenGroup.add(r.p.group) }
        const short = firstSystem ? label : label.length > 5 ? `${label.slice(0, 5)}.${label.match(/ \d+$/)?.[0] ?? ''}` : label
        const groupRows = r.p.group ? rowYs.filter((x) => x.p.group === r.p.group) : [r]
        const mid = (groupRows[0].y + groupRows[groupRows.length - 1].y + groupRows[groupRows.length - 1].h) / 2
        ctx.fillText(short.length > 12 ? short.slice(0, 11) + '…' : short, 6, mid + 3)
        const setup = firstSystem ? tabSetup(r.p) : ''
        if (setup) {
          ctx.setFont('Inter Variable, sans-serif', 9, 'normal')
          setup.split(' · ').forEach((t, i) => ctx.fillText(t.replace('Tuning ', ''), 6, mid + 15 + i * 11))
          ctx.setFont('Inter Variable, sans-serif', 10, 'bold')
        }
      }
      ctx.restore()
    }

    let x = marginL
    const tabItems = new Map<RowLayout, TabItem[]>()
    const starts: number[] = [] // x of everything written in this line, in order
    let firstX = 0
    mis.forEach((mi, k) => {
      const w = widths[k]
      const sig = bars.sigAt(mi)
      const staves: (Stave | TabStave)[] = []
      rowYs.forEach((r) => {
        const isTab = r.k === 'tab'
        const st = isTab
          ? new TabStave(x, r.y - 4 * STRING_GAP, w, { num_lines: tuningOf(r.p).length, spacing_between_lines_px: STRING_GAP, fill_style: o.colors.staff })
          : new Stave(x, r.y - 40, w, { fill_style: o.colors.staff })
        if (k === 0) {
          if (!isTab) {
            st.addClef(clefName(r.p), 'default', r.p.clef === 'treble8' || (r.p.kind === 'bass' && r.p.clef === 'bass') ? '8vb' : undefined)
            if (r.p.kind !== 'drums') st.addKeySignature(KEY_NAMES[score.keyFifths + 7])
          }
        }
        if (!isTab && showsTime(mi)) st.addTimeSignature(sigLabel(sig))
        if (mi === count - 1) st.setEndBarType(3)
        staves.push(st)
      })
      Stave.formatBegModifiers(staves)
      // room for the TAB letters, set last because bar lines reset the start
      if (k === 0) staves.forEach((st, i) => { if (rowYs[i].k === 'tab') st.setNoteStartX(Math.max(st.getNoteStartX(), x + 30)) })
      staves.forEach((st) => st.setContext(ctx).draw())
      if (rowYs.length) {
        const top = rowYs[0]
        ctx.save()
        ctx.setFont('Inter Variable, sans-serif', 9.5, 'bold')
        ctx.setFillStyle(o.colors.faint)
        ctx.openGroup('barnumber')
        ctx.fillText(String(mi + 1), x + (k ? 2 : 0), top.y - (top.k === 'tab' ? 9 : k ? 7 : 20))
        ctx.closeGroup()
        if (k === 0) for (const r of rowYs) {
          if (r.k !== 'tab') continue
          const size = Math.min(18, r.h * 0.3)
          ctx.setFont('Inter Variable, sans-serif', size, '800')
          ctx.setFillStyle(o.colors.ink)
          ;['T', 'A', 'B'].forEach((c, i) => ctx.fillText(c, x + 13 - ctx.measureText(c).width / 2, r.y + r.h / 2 + (i - 1) * size + size * 0.36))
        }
        // section names and tempo changes
        const name = sections.get(mi), bpm = mi ? changes.get(mi) : undefined
        ctx.setFillStyle(o.colors.ink)
        let lx = x
        const ly = top.y - top.above - (chordsOn ? 44 : top.k === 'staff' ? 36 : 28)
        if (name) { ctx.setFont('Inter Variable, sans-serif', 13, 'bold'); ctx.fillText(name, lx, ly); lx += ctx.measureText(name).width + 14 }
        if (bpm) { ctx.setFont('Inter Variable, sans-serif', 11, 'normal'); ctx.fillText(`♩ = ${bpm}`, lx, ly) }
        // the tab view shows the meter too
        if (showsTime(mi) && top.k === 'tab' && o.mode === 'tab') rowYs.forEach((r, ri) => {
          if (r.k !== 'tab') return
          const tx = x + (k ? 8 : 32), mid = r.y + r.h / 2
          ctx.setFont('Inter Variable, sans-serif', Math.min(24, r.h * 0.42), '800')
          ;[sig.num, sig.den].forEach((n, i) => ctx.fillText(String(n), tx + 8 - ctx.measureText(String(n)).width / 2, mid + (i ? Math.min(20, r.h * 0.4) : -2)))
        })
        ctx.restore()
      }
      if (rowYs.length > 1) {
        const top = staves[0]
        const bottom = staves[staves.length - 1]
        new StaveConnector(top, bottom).setType(StaveConnector.type.SINGLE_RIGHT).setContext(ctx).draw()
        if (k === 0) new StaveConnector(top, bottom).setType(StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw()
      }
      if (k === 0) {
        // braces for grand staff groups
        const groups = new Map<string, number[]>()
        rowYs.forEach((r, i) => { if (r.p.group) groups.set(r.p.group, [...(groups.get(r.p.group) ?? []), i]) })
        for (const idx of groups.values()) if (idx.length > 1) new StaveConnector(staves[idx[0]], staves[idx[idx.length - 1]]).setType(StaveConnector.type.BRACE).setContext(ctx).draw()
      }

      // ---- notes
      const voices: Voice[] = []
      const drawLater: (() => void)[] = []
      const recorded: { row: RowLayout; e: NoteEvent; note: Tickable }[] = []
      rowYs.forEach((r, ri) => {
        const part = r.p
        const m = part.measures[mi]
        if (!m) return
        const isTab = r.k === 'tab'
        const accState = keyAccidentals(part.kind === 'drums' ? 0 : score.keyFifths)
        const measAcc = new Map<string, number>()
        const notes: Tickable[] = []
        const beamable: StemmableNote[] = []
        const triplets = new Map<number, Tickable[]>() // beat -> the triplet notes in it
        const shift = INSTRUMENTS[part.kind].displayShift
        for (const e of m.events) {
          const info = writtenDur(e.dur)
          const code = DUR_CODE[info.base] ?? 'q'
          const dur = code + (info.dotted ? 'd' : '')
          let note: Tickable
          if (isTab) {
            // the numbers are drawn afterwards, line by line; here they only take their place in the bar
            if (o.mode === 'tab' && e.rest) {
              note = new StaveNote({ keys: ['b/4'], duration: code + 'r' + (info.dotted ? 'd' : ''), clef: 'treble' })
              if (info.dotted) Dot.buildAndAttach([note as StaveNote], { all: true })
            } else note = new GhostNote({ duration: dur })
          } else if (e.rest || !e.notes.length) {
            const restKey = part.clef === 'bass' ? 'd/3' : 'b/4'
            const sn = new StaveNote({ keys: [restKey], duration: code + 'r', clef: clefName(part) })
            if (info.dotted) Dot.buildAndAttach([sn], { all: true })
            note = sn
            pendingTie.delete(part.id)
          } else {
            const sorted = [...e.notes].sort((a, b) => a.pitch - b.pitch)
            let keys: string[]
            const accs: (string | null)[] = []
            if (part.kind === 'drums') {
              const uniq = [...new Map(sorted.map((n) => [drumPiece(n.pitch).id, drumPiece(n.pitch)])).values()]
              keys = uniq.map((d) => d.key + (d.head === 'x' ? '/x2' : d.head === 'circle-x' ? '/x3' : ''))
              uniq.forEach(() => accs.push(null))
            } else {
              keys = sorted.map((n) => {
                const sp = spell(n.pitch + shift, score.keyFifths)
                const li = letterIndex(sp.step)
                const k2 = `${sp.step}${sp.octave}`
                const cur = measAcc.has(k2) ? measAcc.get(k2)! : accState[li]
                accs.push(cur === sp.alter ? null : sp.alter === 1 ? '#' : sp.alter === -1 ? 'b' : 'n')
                measAcc.set(k2, sp.alter)
                return `${sp.step.toLowerCase()}/${sp.octave}${n.dead ? '/x2' : ''}`
              })
            }
            const sn = new StaveNote({ keys, duration: dur, clef: clefName(part), auto_stem: part.kind !== 'drums', stem_direction: part.kind === 'drums' ? 1 : undefined })
            if (e.notes.some((n) => n.ghost)) { try { Parenthesis.buildAndAttach([sn]) } catch { /* no room */ } }
            if (e.grace?.length) {
              const small = e.grace.map((n) => { const sp = spell(n.pitch + shift, score.keyFifths); return new GraceNote({ keys: [part.kind === 'drums' ? drumPiece(n.pitch).key : `${sp.step.toLowerCase()}/${sp.octave}`], duration: e.grace!.length > 1 ? '16' : '8', slash: e.grace!.length === 1, clef: clefName(part) }) })
              const group = new GraceNoteGroup(small, true)
              if (small.length > 1) group.beamNotes()
              sn.addModifier(group, 0)
            }
            if (e.arpeggio && keys.length > 1 && part.kind !== 'drums') sn.addModifier(new Stroke(e.arpeggio.direction === 'up' ? Stroke.Type.ROLL_UP : Stroke.Type.ROLL_DOWN, { all_voices: false }), 0)
            else if (e.strum && o.strums !== false && keys.length > 1 && o.mode === 'staff' && isFretted(part.kind)) sn.addModifier(new Stroke(e.strum === 'down' ? Stroke.Type.BRUSH_DOWN : Stroke.Type.BRUSH_UP, { all_voices: false }), 0)
            accs.forEach((a, i) => { if (a) sn.addModifier(new Accidental(a), i) })
            if (info.dotted) Dot.buildAndAttach([sn], { all: true })
            for (const a of e.art ?? []) sn.addModifier(new Articulation(ART[a]).setPosition(a === 'fermata' ? Modifier.Position.ABOVE : sn.getStemDirection() === 1 ? Modifier.Position.BELOW : Modifier.Position.ABOVE), 0)
            if (e.dynamic) sn.addModifier(new Annotation(e.dynamic).setFont('Fraunces Variable, Georgia, serif', 13, 'bold', 'italic').setVerticalJustification(Annotation.VerticalJustify.BOTTOM), 0)
            if (e.tech?.includes('palmMute') && o.mode === 'staff') sn.addModifier(new Annotation('P.M.').setFont('Inter Variable', 9).setVerticalJustification(Annotation.VerticalJustify.TOP), 0)
            if (e.tech?.includes('vibrato')) sn.addModifier(new Vibrato(), 0)
            // ties
            const pt = pendingTie.get(part.id)
            if (pt && part.kind !== 'drums') {
              const fi: number[] = [], li: number[] = []
              pt.pitches.forEach((p, i) => { const j = sorted.findIndex((n) => n.pitch === p); if (j >= 0) { fi.push(i); li.push(j) } })
              const first = pt.note
              if (fi.length) drawLater.push(() => new StaveTie(first ? { first_note: first, last_note: sn, first_indices: fi, last_indices: li } : { first_note: undefined as unknown as StaveNote, last_note: sn, first_indices: li, last_indices: li }).setContext(ctx).draw())
            }
            if (e.tie) pendingTie.set(part.id, { note: sn, pitches: sorted.map((n) => n.pitch) })
            else pendingTie.delete(part.id)
            note = sn
            if (info.base < PPQ) beamable.push(sn)
          }
          if (part.color && /^#[0-9a-f]{6}$/i.test(part.color)) note.setStyle({ fillStyle: part.color, strokeStyle: part.color })
          notes.push(note)
          recorded.push({ row: sys.rows[ri], e, note })
          if (info.triplet) {
            const beat = Math.floor(e.start / PPQ)
            ;(triplets.get(beat) ?? triplets.set(beat, []).get(beat)!).push(note)
          }
        }
        // triplets: each beat's triplet notes share one bracket (made before the voice counts ticks)
        for (const group of triplets.values()) {
          try {
            const tuplet = new Tuplet(group as StaveNote[], { num_notes: 3, notes_occupied: 2, bracketed: !(group.length === 3 && group.every((n) => n instanceof StaveNote && n.getDuration() === '8')) })
            if (!isTab) drawLater.push(() => tuplet.setContext(ctx).draw())
          } catch (err) { console.warn('tuplet', err) }
        }
        const voice = new Voice({ num_beats: sig.num, beat_value: sig.den }).setMode(Voice.Mode.SOFT)
        voice.addTickables(notes)
        voice.setStave(staves[ri])
        voices.push(voice)
        if (!isTab && beamable.length > 1) {
          const groups = sig.den === 8 && sig.num % 3 === 0 ? [new Fraction(3, 8)] : sig.den === 8 ? [new Fraction(2, 8)] : [new Fraction(1, 4)]
          const stavenotes = notes.filter((n): n is StaveNote => n instanceof StaveNote)
          const beams = Beam.generateBeams(stavenotes, { groups, ...(part.kind === 'drums' ? { stem_direction: 1, maintain_stem_directions: false } : {}) })
          drawLater.unshift(() => beams.forEach((b) => {
            if (part.color && /^#[0-9a-f]{6}$/i.test(part.color)) b.setStyle({ fillStyle: part.color, strokeStyle: part.color })
            b.setContext(ctx).draw()
          }))
        }
        // close ties that cross into the next system
        if (k === mis.length - 1) {
          const pt = pendingTie.get(part.id)
          if (pt?.note && mi < count - 1) {
            const first = pt.note
            const idx = pt.pitches.map((_, i) => i)
            drawLater.push(() => new StaveTie({ first_note: first, last_note: undefined as unknown as StaveNote, first_indices: idx, last_indices: idx }).setContext(ctx).draw())
            pendingTie.set(part.id, { note: null, pitches: pt.pitches })
          }
        }
      })
      const startX = Math.max(...staves.map((s) => s.getNoteStartX())) + (showsTime(mi) && o.mode === 'tab' && rowYs[0]?.k === 'tab' ? 30 : 0)
      staves.forEach((s) => s.setNoteStartX(startX))
      const fmt = new Formatter()
      voices.forEach((v) => fmt.joinVoices([v]))
      const noteW = x + w - startX - 14
      try { fmt.format(voices, Math.max(20, noteW)) } catch { /* degenerate measure */ }
      // place every note by its length in the music, the same in all parts
      const steps = measureSteps(score, bars, parts, mi, o.mode)
      const fixed = steps.reduce((a, t) => a + t.left, 0), flexible = steps.reduce((a, t) => a + t.gap, 0)
      const room = x + w - startX - 12 // VexFlow starts notes 12 px after the bar line
      const scale = Math.max(0.35, (room - fixed) / flexible)
      const at = new Map<number, number>()
      let pen = 0
      for (const t of steps) { pen += t.left; at.set(t.tick, pen); pen += t.gap * scale }
      const contexts = fmt.getTickContexts()
      for (const tick of contexts?.list ?? []) {
        const c = contexts!.map[tick]
        const px = at.get(Math.round((tick / (contexts!.resolutionMultiplier || 1)) * PPQ / 4096))
        if (px !== undefined) c.setX(px)
      }
      voices.forEach((v, i) => { try { v.draw(ctx, staves[i]) } catch (err) { console.warn('draw voice', err) } })
      drawLater.forEach((f) => { try { f() } catch (err) { console.warn('draw extra', err) } })
      for (const r of recorded) {
        const nx = (r.note as StaveNote).getAbsoluteX?.() ?? startX
        const glyph = r.note.getSVGElement()
        const color = parts.find((part) => part.id === r.row.partId)?.color
        if (glyph && color && /^#[0-9a-f]{6}$/i.test(color)) {
          glyph.classList.add('part-colored')
          glyph.style.setProperty('--part-ink', color)
        }
        r.row.events.push({ id: r.e.id, measure: mi, start: r.e.start, dur: r.e.dur, x: nx, rest: !!r.e.rest, glyph })
        starts.push(nx)
        if (r.row.kind === 'tab' && !r.e.rest && r.e.notes.length) {
          const list = tabItems.get(r.row) ?? tabItems.set(r.row, []).get(r.row)!
          list.push({ e: r.e, pos: tabs.get(r.row.partId)?.get(r.e.id) ?? [], x: nx, measure: mi })
        }
      }
      // chord symbols over the top row, at the note (or beat) they start on
      const chords = chordsByMeasure.get(mi)
      if (chords && rowYs.length) {
        const top = rowYs[0]
        const evs = recorded.filter((r) => r.row === sys.rows[0])
        ctx.save()
        ctx.setFont('Inter Variable, sans-serif', 12, 'bold')
        ctx.setFillStyle(o.colors.ink)
        let lastRight = -Infinity
        for (const c of chords) {
          const at = evs.find((r) => r.e.start === c.tick) ?? [...evs].reverse().find((r) => r.e.start <= c.tick)
          const nx = at ? ((at.note as StaveNote).getAbsoluteX?.() ?? startX) + (at.e.start === c.tick ? 0 : 6) : startX
          const cx = Math.max(nx - 2, lastRight + 6)
          const label = c.name.replace(/([A-G])b/g, '$1♭').replace(/#/g, '♯')
          ctx.fillText(label, cx, top.y - top.above - 26)
          lastRight = cx + ctx.measureText(label).width
        }
        ctx.restore()
      }
      if (k === 0) firstX = startX
      sys.measures.push({ index: mi, x, w, noteX: startX, endX: x + w })
      x += w
    })

    starts.sort((a, b) => a - b)
    const beat = (mi: number) => { const { num, den } = bars.sigAt(mi); return den === 8 && num % 3 === 0 ? PPQ * 1.5 : PPQ }
    sys.rows.forEach((row, ri) => {
      const items = tabItems.get(row)
      if (!items) return
      const part = rowYs[ri].p
      const glyphs = drawTabRow(ctx, {
        part, items, y: row.y, x0: firstX, x1: x, lanes: rowYs[ri].lanes, mode: o.mode, strums: o.strums !== false, colors: o.colors, beat,
        before: part.measures[mis[0] - 1]?.events.at(-1), after: part.measures[mis[mis.length - 1] + 1]?.events[0],
        nextX: (i) => starts.find((v) => v > items[i].x + 1) ?? x
      })
      for (const ev of row.events) ev.glyph = glyphs.get(ev.id) ?? ev.glyph
    })
    layoutSystems.push(sys)
  })
  return { width: W, height: totalH, zoom, systems: layoutSystems }
}

/** Playback waypoints span the whole system so the playhead glides across barlines. */
export function playbackWaypoints(sys: SystemLayout, bars: BarMap): [number, number][] {
  const points = new Map<number, number>()
  for (const row of sys.rows) {
    for (const event of row.events) {
      const tick = bars.startOf(event.measure) + event.start
      // notes first: where a note and a rest share a beat, the note's position wins
      if (!event.rest && !points.has(tick)) points.set(tick, event.x + 5)
    }
  }
  // rests too, so the cursor keeps time across them instead of gliding to the next note
  for (const row of sys.rows) for (const event of row.events) {
    const tick = bars.startOf(event.measure) + event.start
    if (event.rest && !points.has(tick)) points.set(tick, event.x + 5)
  }
  for (const measure of sys.measures) {
    const tick = bars.startOf(measure.index)
    if (!points.has(tick)) points.set(tick, measure.noteX + 5)
  }
  const last = sys.measures.at(-1)!
  points.set(bars.startOf(last.index + 1), last.endX)
  return [...points].sort((a, b) => a[0] - b[0])
}

export function playbackX(points: [number, number][], tick: number): number {
  let low = 0, high = points.length - 1
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (points[middle][0] <= tick) low = middle
    else high = middle
  }
  const [t0, x0] = points[low], [t1, x1] = points[high]
  const fraction = Math.max(0, Math.min(1, (tick - t0) / (t1 - t0)))
  return x0 + (x1 - x0) * fraction
}

/** Interpolated x position for a tick within a measure of a system. */
export function xForTick(sys: SystemLayout, mi: number, tick: number, mt: number): number | null {
  const m = sys.measures.find((x) => x.index === mi)
  if (!m) return null
  const pts = new Map<number, number>()
  for (const r of sys.rows) for (const e of r.events) if (e.measure === mi && !pts.has(e.start)) pts.set(e.start, e.x)
  const arr = [...pts.entries()].sort((a, b) => a[0] - b[0])
  if (!arr.length || arr[0][0] > 0) arr.unshift([0, m.noteX])
  arr.push([mt, m.endX - 6])
  for (let i = 0; i < arr.length - 1; i++) {
    const [t0, x0] = arr[i]
    const [t1, x1] = arr[i + 1]
    if (tick >= t0 && tick <= t1) return x0 + ((x1 - x0) * (tick - t0)) / Math.max(1, t1 - t0)
  }
  return arr[arr.length - 1][1]
}

export function systemForMeasure(layout: ScoreLayout, mi: number): SystemLayout | undefined {
  return layout.systems.find((s) => s.measures.some((m) => m.index === mi))
}
