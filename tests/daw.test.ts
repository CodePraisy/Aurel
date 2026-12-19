import { describe, it, expect, vi } from 'vitest'
import { Midi } from '@tonejs/midi'
import { PPQ } from '@shared/types'
import { fileName } from '@shared/fileName'
import { newScore, setTimeSignature } from '@/music/score'
import { scoreToMidi } from '@/music/midi'

vi.mock('@/lib/api', () => ({ api: {} }))
vi.mock('@/store/app', () => ({ useApp: {} }))
const { beginDrag, hasNotes, isOwnFile, partUnits, unitMidi } = await import('@/lib/daw')

/** A piano on two staves and a bass, one note per bar each. */
function song() {
  const s = newScore({ title: 'Song', composer: '', tempo: 140, num: 4, den: 4, keyFifths: 0, instruments: ['piano', 'bass'], measures: 4 })
  s.parts.forEach((p, k) => { p.measures = p.measures.map((_, m) => ({ events: [{ id: `${k}_${m}`, start: 0, dur: 4 * PPQ, notes: [{ pitch: 40 + k * 10 + m }], velocity: 90 }] })) })
  return s
}
const all = { from: 0, to: 3 }

describe('sending to a DAW', () => {
  it('offers a piano once, with both staves', () => {
    const s = song()
    const units = partUnits(s)
    expect(units).toHaveLength(2)
    expect(units.flatMap((u) => u.ids)).toEqual(s.parts.map((p) => p.id))
  })

  it('puts one instrument, piano included, in a single track', () => {
    const s = song()
    const u = partUnits(s)[0]
    const data = unitMidi(s, u, all)
    expect([data[9], data[11]]).toEqual([0, 1]) // type 0, one track
    const m = new Midi(data)
    expect(m.tracks.flatMap((t) => t.notes).map((n) => n.midi).sort()).toEqual([40, 41, 42, 43, 50, 51, 52, 53])
    expect(m.header.tempos[0].bpm).toBeCloseTo(140, 2)
    expect(m.tracks[0].name).toBe(s.parts[0].name)
  })

  it('keeps a track per part for the whole song', () => {
    const s = song()
    const whole = { name: 'Whole song', ids: s.parts.map((p) => p.id) }
    expect(unitMidi(s, whole, all)).toEqual(scoreToMidi(s))
    expect(new Midi(unitMidi(s, whole, all)).tracks.filter((t) => t.notes.length)).toHaveLength(3)
  })

  it('starts selected bars at zero, in their own time signature', () => {
    const s = song()
    setTimeSignature(s, { num: 3, den: 4 }, { from: 1, to: 1 })
    const m = new Midi(unitMidi(s, partUnits(s)[1], { from: 1, to: 1 }))
    expect(m.header.timeSignatures[0].timeSignature).toEqual([3, 4])
    expect(m.tracks[0].notes[0].ticks).toBe(0)
  })

  it('knows when bars are empty', () => {
    const s = song()
    s.parts[2].measures[1].events = [{ id: 'r', start: 0, dur: 4 * PPQ, notes: [], rest: true, velocity: 90 }]
    const [, bass] = partUnits(s)
    expect(hasNotes(s, bass.ids, { from: 1, to: 1 })).toBe(false)
    expect(hasNotes(s, bass.ids, all)).toBe(true)
  })

  it('recognizes its own file when it is dropped back', () => {
    vi.stubGlobal('window', { addEventListener: vi.fn() })
    beginDrag('AC/DC: Live - Bass', 'mid')
    expect(isOwnFile('AC_DC_ Live - Bass.mid')).toBe(true)
    expect(isOwnFile('other.mid')).toBe(false)
    vi.unstubAllGlobals()
  })

  it('makes names Windows accepts', () => {
    expect(fileName('AC/DC: "Live"?')).toBe('AC_DC_ _Live__')
    expect(fileName('被害者 (who are you?)')).toBe('被害者 (who are you_)')
    expect(fileName('con')).toBe('_con')
    expect(fileName(' .. ')).toBe('Untitled')
  })
})
