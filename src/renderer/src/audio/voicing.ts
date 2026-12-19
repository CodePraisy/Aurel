import type { Part } from '@shared/types'
import { PPQ } from '@shared/types'
import type { PlayNote } from '@/music/score'
import { INSTRUMENTS } from '@/music/theory'
import type { NoteOpts } from './synth'

/** A number from -1 to 1 that is always the same for the same note, so live playback and export match. */
function vary(tick: number, pitch: number, salt: number): number {
  let h = (Math.imul(Math.round(tick) + 1, 374761393) ^ Math.imul(pitch + 1, 668265263) ^ Math.imul(salt + 1, 2246822519)) >>> 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1
}

const CYMBALS = new Set([42, 46, 51])

/**
 * How each note of a part is played: what it slides into, whether it is picked or hammered, the
 * strings of a chord struck one after another, and the small unevenness of a person playing.
 * Used by live playback and by export alike. `notes` are in order of time.
 */
export function voiceNotes(part: Part, notes: PlayNote[]): NoteOpts[] {
  const family = INSTRUMENTS[part.kind].family
  const electric = part.kind === 'clean-guitar' || part.kind === 'distorted-guitar'
  const strings = family === 'guitar' || family === 'bass'
  const drums = part.kind === 'drums'
  const out: NoteOpts[] = notes.map((n) => ({ tech: n.tech, bend: n.bend, bendType: n.bendType, staccato: n.staccato, accent: n.accent, dead: n.dead }))
  // notes struck together, lowest first
  const groups: { start: number; end: number; notes: number[] }[] = []
  notes.forEach((n, i) => {
    const g = groups[groups.length - 1]
    if (g && g.start === n.tick) { g.notes.push(i); g.end = Math.max(g.end, n.tick + n.dur) } else groups.push({ start: n.tick, end: n.tick + n.dur, notes: [i] })
  })
  for (const g of groups) g.notes.sort((a, b) => notes[a].pitch - notes[b].pitch)

  groups.forEach((g, gi) => {
    const prev = groups[gi - 1], next = groups[gi + 1]
    g.notes.forEach((i, rank) => {
      const n = notes[i], o = out[i]
      /** The note of another chord on the same string, or the one in the same place in the chord. */
      const partner = (other: typeof g) => {
        const same = n.string ? other.notes.find((j) => notes[j].string === n.string) : undefined
        return notes[same ?? other.notes[Math.min(other.notes.length - 1, rank)]]
      }
      if (n.tech?.includes('slide') && next && next.start <= g.end + 1) o.slideTo = partner(next).pitch - n.pitch
      if (n.tech?.includes('tap')) o.legato = true
      if (prev && prev.end >= g.start - 1) {
        const from = partner(prev)
        if ((from.tech?.includes('hammer') || from.tech?.includes('slide')) && from.pitch !== n.pitch) o.legato = true
      }
      if (!strings && !drums) return
      // a chord is strummed across the strings, low to high on a down stroke
      const place = n.strum === 'up' ? g.notes.length - 1 - rank : rank
      if (strings) {
        o.rhythm = g.notes.length > 1
        o.connected = !!next && next.start === n.tick + n.dur
        // When the hand moves across strings, the previous string can still
        // resonate under the next attack. Keep rests and muted strokes dry.
        if (o.connected && n.string && !n.staccato && !n.dead && !n.tech?.some((t) => ['palmMute', 'slide', 'hammer'].includes(t))) {
          o.ringAcross = next.notes.every((j) => notes[j].string && notes[j].string !== n.string && !notes[j].dead && !notes[j].tech?.includes('palmMute'))
        }
      }
      // The pick crosses an electric chord in one quick movement. Keep the
      // attack together, especially on muted sixteenths and power chords.
      const gap = electric ? (n.strum ? 0.004 : 0.0022) : n.strum ? 0.011 : 0.006
      o.lag = (strings ? place * gap : 0) + 0.002 + 0.002 * vary(n.tick, drums || electric ? 0 : n.pitch, 1)
      o.swell = 1 + 0.06 * vary(n.tick, n.pitch, 2)
      // a drummer leans on the beat
      if (drums && CYMBALS.has(n.pitch)) o.swell *= n.tick % PPQ === 0 ? 1 : n.tick % (PPQ / 2) === 0 ? 0.9 : 0.8
    })
  })
  return out
}
