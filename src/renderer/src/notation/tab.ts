import type { RenderContext } from 'vexflow'
import type { NoteEvent, Part, ViewMode } from '@shared/types'
import { PPQ } from '@shared/types'
import { durInfo, tripletBase } from '@/music/theory'
import type { TabPos } from '@/music/tab'
import type { Colors } from './render'

/** Distance between tab strings, in score pixels. */
export const STRING_GAP = 15
const DIGIT = 12.5 // fret number size
const UI = 'Inter Variable, sans-serif'

/** The written length of one step of music grows with its duration, so rhythm can be read from the spacing. */
export const stepWidth = (ticks: number): number => Math.max(21, 31 * Math.pow(ticks / (PPQ / 4), 0.62))

export interface TabItem { e: NoteEvent; pos: (TabPos | null)[]; x: number; measure: number }
type Lane = 'marks' | 'bend' | 'vibrato' | 'mute' | 'ring' | 'text'
const LANES: [Lane, number][] = [['marks', 12], ['bend', 24], ['vibrato', 11], ['mute', 13], ['ring', 13], ['text', 14]]
export interface TabLanes { y: Partial<Record<Lane, number>>; above: number }

const has = (e: NoteEvent, t: NonNullable<NoteEvent['tech']>[number]) => !!e.tech?.includes(t)

/** Room needed over one line of tab: only the kinds of marking that occur in it take space. */
export function tabLanes(p: Part, measures: number[], mode: ViewMode): TabLanes {
  const used = new Set<Lane>()
  for (const mi of measures) for (const e of p.measures[mi]?.events ?? []) {
    if (e.rest) continue
    if (e.pick || (mode === 'tab' && e.art?.length) || has(e, 'tap')) used.add('marks')
    if (has(e, 'bend')) used.add('bend')
    if (has(e, 'vibrato') || has(e, 'trill')) used.add('vibrato')
    if (has(e, 'palmMute')) used.add('mute')
    if (has(e, 'letRing')) used.add('ring')
    if (e.text) used.add('text')
  }
  const y: TabLanes['y'] = {}
  let up = 9
  for (const [lane, h] of LANES) if (used.has(lane)) { y[lane] = up; up += h }
  return { y, above: used.size ? up - 2 : 0 }
}

/** Room needed under the tab for the rhythm (tab-only view). */
export const RHYTHM_H = 46

export const bendLabel = (semis: number): string => {
  const q = Math.round(semis * 2) // quarter tones
  if (q === 4) return 'full'
  const whole = Math.floor(q / 4)
  return `${whole || ''}${['', '¼', '½', '¾'][q % 4]}` || '0'
}

export interface TabRowInput {
  part: Part
  items: TabItem[] // sounding notes of this line, in order
  y: number // top string
  x0: number // where notes may start
  x1: number // end of the last bar
  before?: NoteEvent // the event just before this line and the one just after it
  after?: NoteEvent
  lanes: TabLanes
  mode: ViewMode
  strums: boolean
  colors: Colors
  beat: (measure: number) => number // ticks in a beam group
  /** x of the first thing written after each item, for markings that span time */
  nextX: (i: number) => number
}

/** Draw one line of tab over its empty staff. Returns the drawn group of each event for highlighting. */
export function drawTabRow(ctx: RenderContext, r: TabRowInput): Map<string, SVGElement> {
  const { items, colors, lanes } = r
  const out = new Map<string, SVGElement>()
  const ink = r.part.color && /^#[0-9a-f]{6}$/i.test(r.part.color) ? r.part.color : colors.ink
  const strings = r.part.tuning?.length ?? 6
  const bottom = r.y + (strings - 1) * STRING_GAP
  const sy = (s: number) => r.y + (s - 1) * STRING_GAP
  const cx = (i: number) => items[i].x + 5
  const line = (pts: [number, number][], width = 1.1, color = colors.ink) => {
    ctx.save(); ctx.setStrokeStyle(color); ctx.setLineWidth(width); ctx.beginPath()
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.stroke(); ctx.restore()
  }
  const text = (s: string, x: number, y: number, size = 9.5, weight = 'bold', align: 'left' | 'center' = 'center', style = 'normal') => {
    ctx.setFont(UI, size, weight, style)
    ctx.setFillStyle(colors.ink)
    ctx.fillText(s, align === 'center' ? x - ctx.measureText(s).width / 2 : x, y)
  }
  /** A tie or slur: a filled crescent, thin at the ends. */
  const arc = (a: number, b: number, y: number, up = true, h = Math.min(9, 3.5 + (b - a) * 0.06)) => {
    const s = up ? -1 : 1, m = (a + b) / 2
    ctx.save(); ctx.setFillStyle(ink); ctx.beginPath()
    ctx.moveTo(a, y); ctx.quadraticCurveTo(m, y + s * h * 2, b, y); ctx.quadraticCurveTo(m, y + s * (h * 2 - 2.6), a, y)
    ctx.closePath(); ctx.fill(); ctx.restore()
  }
  const arrow = (x: number, y: number, dir: 1 | -1) => {
    ctx.save(); ctx.setFillStyle(colors.ink); ctx.beginPath()
    ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y); ctx.lineTo(x, y + dir * 5); ctx.closePath(); ctx.fill(); ctx.restore()
  }

  // strings whose note is held over from the previous event
  const heldFrom = (prev: NoteEvent | undefined, e: NoteEvent) => e.notes.map((n) => !!prev?.tie && !prev.rest && prev.notes.some((m) => m.pitch === n.pitch))
  const held = items.map((it, i) => heldFrom(i ? items[i - 1].e : r.before, it.e))
  const widths: number[] = [] // half width of the widest number, so curves start beside it

  // ---- fret numbers
  items.forEach((it, i) => {
    const g = ctx.openGroup('tabnote') as SVGElement | undefined
    if (g && ink !== colors.ink) { g.classList.add('part-colored'); g.style.setProperty('--part-ink', ink) }
    let half = 5
    it.pos.forEach((p, k) => {
      if (!p) return
      const n = it.e.notes[k]
      let s = n.dead ? '×' : String(p.fret)
      if (has(it.e, 'harmonic')) s = `‹${s}›`
      if (n.ghost || held[i][k]) s = `(${s})`
      ctx.setFont(UI, n.dead ? DIGIT + 2.5 : DIGIT, held[i][k] ? 'normal' : 'bold')
      const w = ctx.measureText(s).width
      half = Math.max(half, w / 2)
      ctx.setFillStyle(colors.paper)
      ctx.fillRect(cx(i) - w / 2 - 1.5, sy(p.string) - 6.5, w + 3, 13)
      ctx.setFillStyle(ink)
      ctx.fillText(s, cx(i) - w / 2, sy(p.string) + 4.5)
    })
    ctx.closeGroup()
    if (g) out.set(it.e.id, g)
    widths.push(half)

    // grace notes: small numbers slurred into the note
    it.e.grace?.forEach((n, k, all) => {
      if (n.string === undefined || n.fret === undefined) return
      const x = cx(i) - half - 8 - (all.length - 1 - k) * 10
      ctx.openGroup('tabgrace')
      ctx.setFont(UI, 9, 'bold')
      const s = n.dead ? '×' : String(n.fret), w = ctx.measureText(s).width
      ctx.setFillStyle(colors.paper); ctx.fillRect(x - w / 2 - 1, sy(n.string) - 5, w + 2, 10)
      ctx.setFillStyle(ink); ctx.fillText(s, x - w / 2, sy(n.string) + 3.2)
      ctx.closeGroup()
      if (k === all.length - 1 && it.pos.some((p) => p?.string === n.string)) arc(x, cx(i) - 1, sy(n.string) - 6, true, 2.5)
    })
  })

  ctx.openGroup('tabmarks')
  // ---- curves and lines between neighbours
  const joins = (a: TabItem, b: TabItem) => {
    const list: { string: number; from: number; to: number }[] = []
    a.pos.forEach((p) => { const q = p && b.pos.find((x) => x?.string === p.string); if (p && q) list.push({ string: p.string, from: p.fret, to: q.fret }) })
    return list
  }
  items.forEach((it, i) => {
    const next = items[i + 1]
    const left = cx(i) + widths[i] * 0.55
    const edge = r.x1 - 5
    if (it.e.tie) {
      const target = next?.e ?? r.after
      it.pos.forEach((p, k) => {
        if (!p || !target || target.rest || !target.notes.some((n) => n.pitch === it.e.notes[k].pitch)) return
        arc(left, next ? cx(i + 1) - widths[i + 1] * 0.55 : edge, sy(p.string) - 6)
      })
    }
    if (!next) {
      if (has(it.e, 'hammer') && r.after && !r.after.rest) { const p = it.pos.find(Boolean); if (p) arc(left, edge, sy(p.string) - 6) }
      return
    }
    const right = cx(i + 1) - widths[i + 1] * 0.55
    if (has(it.e, 'hammer')) {
      const moved = joins(it, next).filter((j) => j.from !== j.to)
      for (const j of moved) arc(left, right, sy(j.string) - 6)
      const top = moved.sort((a, b) => a.string - b.string)[0]
      if (top) text(top.to > top.from ? 'H' : 'P', (left + right) / 2, sy(top.string) - 15, 8)
      else { const p = it.pos.find(Boolean), q = next.pos.find(Boolean); if (p && q) arc(left, right, Math.min(sy(p.string), sy(q.string)) - 6) }
    }
    if (has(it.e, 'slide')) for (const j of joins(it, next)) {
      if (j.from === j.to) continue
      const up = j.to > j.from ? 1 : -1, a = cx(i) + widths[i] + 3, b = cx(i + 1) - widths[i + 1] - 3
      if (b - a > 3) line([[a, sy(j.string) + 3.5 * up], [b, sy(j.string) - 3.5 * up]], 1.4, ink)
    }
  })
  // ties that began on the line above
  if (items[0]) held[0].forEach((h, k) => { const p = items[0].pos[k]; if (h && p) arc(Math.min(r.x0, cx(0) - 22), cx(0) - widths[0] * 0.55, sy(p.string) - 6) })

  // ---- markings of single notes
  items.forEach((it, i) => {
    const e = it.e, x = cx(i), end = r.nextX(i)
    const pos = it.pos.filter((p): p is TabPos => !!p).sort((a, b) => a.string - b.string)
    if (!pos.length) return
    for (const p of pos) {
      if (has(e, 'slideIn')) line([[x - widths[i] - 11, sy(p.string) + 4], [x - widths[i] - 2, sy(p.string) - 2]], 1.4, ink)
      if (has(e, 'slideOut')) line([[x + widths[i] + 2, sy(p.string) - 2], [x + widths[i] + 12, sy(p.string) + 4]], 1.4, ink)
    }
    if (pos.length > 1 && (e.arpeggio || (e.strum && r.strums))) {
      const ax = x - widths[i] - 5, a = sy(pos[0].string) - 5, b = sy(pos[pos.length - 1].string) + 5
      // down strokes run from the low strings to the high ones, which is up the page
      const up = e.arpeggio ? e.arpeggio.direction === 'up' : e.strum === 'down'
      if (e.arpeggio) { const pts: [number, number][] = []; for (let yy = a, s = 1; yy <= b; yy += 3, s = -s) pts.push([ax + s * 1.6, yy]); line(pts, 1.1) } else line([[ax, a], [ax, b]], 1.1)
      arrow(ax, up ? a : b, up ? -1 : 1)
    }
    if (has(e, 'bend') && lanes.y.bend !== undefined) {
      const top = r.y - lanes.y.bend - 8, y0 = sy(pos[0].string), type = e.bendType ?? 'bend', a = x + widths[i] + 2
      const room = Math.max(16, Math.min(60, end - a - 4))
      const rise = type.startsWith('prebend') ? 0 : type === 'release' ? -1 : type === 'bend' ? Math.min(18, room) : room * 0.45
      const curve = (xa: number, ya: number, xb: number, yb: number, horizontalFirst: boolean) => {
        ctx.save(); ctx.setStrokeStyle(colors.ink); ctx.setLineWidth(1.1); ctx.beginPath(); ctx.moveTo(xa, ya)
        ctx.quadraticCurveTo(horizontalFirst ? xb : xa + (xb - xa) * 0.9, horizontalFirst ? ya : yb, xb, yb); ctx.stroke(); ctx.restore()
      }
      let peak = a
      if (rise === 0) { peak = x; line([[x, y0 - 7], [x, top + 4]]) } else if (rise > 0) { peak = a + rise; curve(a, y0, peak, top + 4, true) }
      if (rise >= 0) { arrow(peak, top + 4, -1); text(bendLabel(e.bend ?? 2), peak, top - 4, 9) }
      if (/elease/.test(type)) { const b = Math.max(peak + 10, a + room * 0.95); curve(peak, top + 1, b, y0 - 6, true); arrow(b, y0 - 7, 1) }
    }
    if (has(e, 'vibrato') || has(e, 'trill')) {
      const y = r.y - lanes.y.vibrato! - 3
      let a = x - 4
      if (has(e, 'trill')) { text('tr', a, y + 2, 10, 'bold', 'left', 'italic'); a += 12 }
      const pts: [number, number][] = []
      for (let xx = a, k = 0; xx <= Math.max(a + 14, Math.min(a + 70, end - 8)); xx += 3, k++) pts.push([xx, y + (k % 2 ? -2 : 2)])
      line(pts, 1.5)
    }
    if (lanes.y.marks !== undefined) {
      const y = r.y - lanes.y.marks
      const marks: string[] = []
      if (has(e, 'tap')) marks.push('T')
      if (r.mode === 'tab') for (const a of e.art ?? []) marks.push({ staccato: '•', accent: '>', tenuto: '–', marcato: '^', fermata: '𝄐' }[a])
      const w = (marks.length + (e.pick ? 1 : 0)) * 8
      marks.forEach((m, k) => text(m, x - w / 2 + 4 + k * 8, y, 10))
      if (e.pick) {
        const px = x + w / 2 - 4
        if (e.pick === 'down') { line([[px - 3, y], [px - 3, y - 7], [px + 3, y - 7], [px + 3, y]], 1.1); line([[px - 3.4, y - 6.3], [px + 3.4, y - 6.3]], 2.2) } else line([[px - 3, y - 8], [px, y], [px + 3, y - 8]], 1.2)
      }
    }
    if (e.text && lanes.y.text !== undefined) text(e.text.length > 60 ? `${e.text.slice(0, 59)}…` : e.text, x - 5, r.y - lanes.y.text, 10, 'normal', 'left', 'italic')
  })

  // ---- passages: P.M. and let ring, one label and a dashed line for the whole run
  const span = (lane: 'mute' | 'ring', label: string, on: (i: number) => boolean) => {
    const y = r.y - (lanes.y[lane] ?? 0)
    for (let i = 0; i < items.length; i++) {
      if (!on(i)) continue
      let j = i
      while (j + 1 < items.length && (on(j + 1) || held[j + 1].some(Boolean))) j++
      while (j > i && !on(j)) j--
      text(label, cx(i) - 5, y, 9, 'bold', 'left')
      const a = cx(i) - 2 + ctx.measureText(label).width, b = lane === 'ring' ? Math.max(cx(j) + 6, r.nextX(j) - 8) : cx(j) + 6
      if (b > a + 4) {
        for (let x = a; x < b - 1; x += 7) line([[x, y - 3], [Math.min(x + 4, b), y - 3]], 1)
        line([[b, y - 6.5], [b, y + 0.5]], 1)
      }
      i = j
    }
  }
  if (lanes.y.mute !== undefined) span('mute', 'P.M.', (i) => has(items[i].e, 'palmMute'))
  if (lanes.y.ring !== undefined) span('ring', 'let ring', (i) => has(items[i].e, 'letRing'))

  if (r.mode === 'tab') drawRhythm(ctx, r, bottom, line, text, cx)
  ctx.closeGroup()
  return out
}

/** Stems, beams, dots and triplets under the tab. Beams join the notes of one beat. */
function drawRhythm(ctx: RenderContext, r: TabRowInput, bottom: number,
  line: (pts: [number, number][], width?: number) => void,
  text: (s: string, x: number, y: number, size?: number, weight?: string, align?: 'left' | 'center', style?: string) => void,
  cx: (i: number) => number): void {
  const y0 = bottom + 13, y1 = y0 + 22
  const info = r.items.map(({ e }) => {
    const d = durInfo(e.dur)
    const base = d?.base ?? tripletBase(e.dur) ?? PPQ
    return { base, dotted: !!d?.dotted, triplet: !d && !!tripletBase(e.dur), level: base >= PPQ ? 0 : Math.round(Math.log2(PPQ / base)) }
  })
  const bar = (a: number, b: number, level: number) => {
    ctx.setFillStyle(r.colors.ink)
    ctx.fillRect(a - 0.6, y1 - 3 - level * 5.5, b - a + 1.2, 3)
  }
  r.items.forEach(({ e }, i) => {
    const n = info[i], x = cx(i)
    if (n.base < PPQ * 4) line([[x, n.base >= PPQ * 2 ? y0 + 11 : y0], [x, y1]], 1.2)
    if (n.dotted) { ctx.setFillStyle(r.colors.ink); ctx.beginPath(); ctx.arc(x + 5, y1 - 3 - Math.max(1, n.level) * 5.5 - 1, 1.5, 0, Math.PI * 2, false); ctx.fill() }
    if (e.tech?.includes('tremolo')) for (let k = 0; k < 3; k++) line([[x - 4, y0 + 6 + k * 4], [x + 4, y0 + 3 + k * 4]], 1.6)
    if (e.dynamic) text(e.dynamic, x, y1 + 18, 13, 'bold', 'center', 'italic')
  })
  // groups of neighbouring short notes inside one beat
  const beatOf = (i: number) => r.items[i].measure * 1e4 + Math.floor(r.items[i].e.start / r.beat(r.items[i].measure))
  const touching = (i: number) => r.items[i].measure === r.items[i + 1].measure && r.items[i].e.start + r.items[i].e.dur === r.items[i + 1].e.start
  for (let i = 0; i < r.items.length;) {
    let j = i
    while (j + 1 < r.items.length && info[j].level && info[j + 1].level && beatOf(i) === beatOf(j + 1) && touching(j)) j++
    if (info[i].level) {
      for (let l = 0; l < 3; l++) for (let k = i; k <= j; k++) {
        if (info[k].level <= l) continue
        if (k < j && info[k + 1].level > l) bar(cx(k), cx(k + 1), l)
        else if (!(k > i && info[k - 1].level > l)) { const dir = k > i ? -1 : 1; bar(Math.min(cx(k), cx(k) + dir * 8), Math.max(cx(k), cx(k) + dir * 8), l) }
      }
    }
    i = j + 1
  }
  // one 3 per beat of triplets
  for (let i = 0; i < r.items.length; i++) {
    if (!info[i].triplet) continue
    const beat = (k: number) => r.items[k].measure * 1e4 + Math.floor(r.items[k].e.start / PPQ)
    let j = i
    while (j + 1 < r.items.length && info[j + 1].triplet && beat(j + 1) === beat(i)) j++
    const a = cx(i), b = cx(j), m = (a + b) / 2
    text('3', m, y1 + 11, 9.5, 'bold', 'center', 'italic')
    if (b - a > 20) { line([[a, y1 + 4], [a, y1 + 8], [m - 6, y1 + 8]], 0.9); line([[m + 6, y1 + 8], [b, y1 + 8], [b, y1 + 4]], 0.9) }
    i = j
  }
}
