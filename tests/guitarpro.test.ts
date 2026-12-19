import { describe, it, expect } from 'vitest'
import { exporter, importer, Settings } from '@coderline/alphatab/core'
import { tabToScore, snapBeat } from '@/music/guitarpro'
import { flattenPart, newScore, overwrite, tempoMap } from '@/music/score'
import { scoreToMusicXml } from '@/music/musicxml'
import { decompose, drumPiece, durInfo, measureTicks, tripletBase } from '@/music/theory'
import { barMap } from '@/music/bars'
import { pitchAt } from '@/music/tab'
import { PPQ, type Part, type Score } from '@shared/types'

/** A real .gp file: written by alphaTab's Guitar Pro 7 exporter, then read back from its bytes. */
function gpFile(tex: string): Uint8Array {
  const settings = new Settings()
  return new exporter.Gp7Exporter().export(importer.ScoreLoader.loadAlphaTex(tex, settings), settings)
}
const load = (tex: string) => tabToScore(gpFile(tex), 'fallback')
const played = (s: Score, p: Part) => flattenPart(p, tempoMap(s)).map((n) => [n.tick, n.dur, n.pitch])

function checkMeasures(s: Score): void {
  const bars = barMap(s)
  for (const p of s.parts) {
    expect(p.measures.length).toBe(s.parts[0].measures.length)
    for (const [i, m] of p.measures.entries()) {
      let pos = 0
      for (const e of m.events) {
        expect(e.start).toBe(pos)
        expect(durInfo(e.dur) || tripletBase(e.dur)).toBeTruthy()
        pos += e.dur
      }
      expect(pos).toBe(bars.ticksAt(i))
    }
  }
}

const BAND = `\\title "Test Song" \\artist "The Band" \\tempo 140
\\track "Lead" \\staff {tabs} \\tuning (D4 A3 F3 C3 G2 C2) \\instrument 30
:8 0.6 3.6 5.6{h} 7.6 :4 (0.6 0.5 2.4) r | :2 5.3{v} 7.3 |
\\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument 33
:4 0.4 0.4 3.4 5.4 | :1 0.4 |
\\track "Piano" \\staff {score} \\instrument 0
:4 C4 E4 G4 C5 | :1 (C4 E4 G4) |
`

describe('Guitar Pro import', () => {
  it('reads every track with its tuning, strings, frets and sounding pitch', () => {
    const { score } = load(BAND)
    checkMeasures(score)
    expect([score.title, score.composer, score.tempo]).toEqual(['Test Song', 'The Band', 140])
    expect(score.parts.map((p) => [p.name, p.kind])).toEqual([['Lead', 'distorted-guitar'], ['Bass', 'bass'], ['Piano', 'piano']])
    const [lead, bass, piano] = score.parts
    expect(lead.tuning).toEqual([62, 57, 53, 48, 43, 36])
    expect(bass.tuning).toEqual([43, 38, 33, 28])
    for (const p of [lead, bass]) for (const m of p.measures) for (const e of m.events) for (const n of e.notes) expect(pitchAt(p, n.string!, n.fret!)).toBe(n.pitch)
    expect(lead.measures[0].events[0].notes).toEqual([{ pitch: 36, string: 6, fret: 0 }])
    expect(lead.measures[0].events[4].notes).toHaveLength(3)
    expect(played(score, bass)).toEqual([[0, 480, 28], [480, 480, 28], [960, 480, 31], [1440, 480, 33], [1920, 1920, 28]])
    expect(played(score, piano).slice(0, 4).map((n) => n[2])).toEqual([60, 64, 67, 72])
  })

  it('keeps techniques', () => {
    const { score } = load(`\\track "G" \\staff {tabs} \\instrument 27
:4 5.3{h} 7.3 5.3{sl} 7.3 | 5.3{pm} 12.3{nh} 7.3{b (0 4)} 7.3{v} | 5.3{st} 5.3{ac} 5.3{x} r`)
    const tech = score.parts[0].measures.map((m) => m.events.map((e) => e.tech ?? []))
    expect(tech[0]).toEqual([['hammer'], [], ['slide'], []])
    expect(tech[1]).toEqual([['palmMute'], ['harmonic'], ['bend'], ['vibrato']])
    expect(score.parts[0].measures[1].events[2].bend).toBe(2)
    expect(score.parts[0].measures[2].events[0].art).toContain('staccato')
    expect(score.parts[0].measures[2].events[1].art).toContain('accent')
  })

  it('holds tied notes over the bar line and applies the capo', () => {
    const { score } = load(`\\track "G" \\staff {tabs} \\capo 2 \\instrument 25
:2 r 3.2 | -.2 r`)
    expect(score.parts[0].capo).toBe(2)
    expect(played(score, score.parts[0])).toEqual([[960, 1920, 64]])
  })

  it('writes out repeats', () => {
    const { score } = load(`\\track "G" \\staff {tabs} \\instrument 25
\\ro :1 0.6 | \\rc 2 3.6 | 5.6`)
    expect(played(score, score.parts[0]).map((n) => n[2])).toEqual([40, 43, 40, 43, 45])
  })

  it('writes triplets and fits other tuplets without losing notes', () => {
    const { score, warnings } = load(`\\track "G" \\staff {tabs} \\instrument 25
:8 {tu 3} 0.1 1.1 2.1 :16 {tu 5} 0.1 1.1 2.1 3.1 4.1 :4 0.1 0.1`)
    checkMeasures(score)
    const notes = played(score, score.parts[0])
    expect(notes).toHaveLength(10)
    expect(notes.slice(0, 3).map((n) => n[0])).toEqual([0, 160, 320])
    expect(warnings.join()).toContain('Unusual rhythms')
  })

  it('keeps the bars of a song that changes meter', () => {
    const { score, warnings } = load(`\\track "G" \\staff {tabs} \\instrument 25
\\ts 4 4 :4 0.1 1.1 2.1 3.1 | \\ts 3 4 5.1 6.1 7.1 | \\ts 4 4 8.1 9.1 10.1 11.1 | 0.1 0.1 0.1 0.1`)
    checkMeasures(score)
    expect(score.timeSig).toEqual({ num: 4, den: 4 })
    expect(score.timeSigChanges).toEqual([{ measure: 1, num: 3, den: 4 }, { measure: 2, num: 4, den: 4 }])
    expect(played(score, score.parts[0]).map((n) => n[0])).toEqual(Array.from({ length: 15 }, (_, i) => i * PPQ))
    expect(warnings).toEqual([])
  })

  it('reads drums as General MIDI pitches', () => {
    const { score } = load(`\\track "Drums" \\staff {score} \\instrument percussion \\articulation defaults
:4 "KickHit" "SnareHit" "KickHit" "SnareHit"`)
    expect(score.parts[0].kind).toBe('drums')
    expect(played(score, score.parts[0]).map((n) => drumPiece(n[2]).id)).toEqual(['kick', 'snare', 'kick', 'snare'])
  })

  it('follows tempo changes', () => {
    const { score } = load(`\\tempo 100
\\track "G" \\staff {tabs} \\instrument 25
:1 0.1 | \\tempo 150 0.1 | 0.1`)
    expect(score.tempo).toBe(100)
    expect(score.tempoChanges).toEqual([{ measure: 1, bpm: 150 }])
  })

  it('plays grace notes just before the beat and keeps every other note in place', () => {
    const { score, warnings } = load(`\\track "G" \\staff {tabs} \\instrument 25
:4 0.1 3.1{gr} 5.1 0.1 0.1`)
    expect(played(score, score.parts[0]).map((n) => n[0])).toEqual([0, 420, 480, 960, 1440])
    expect(warnings).toEqual([])
  })

  it('reads MusicXML written by Aurel', () => {
    const src = newScore({ title: 'Round trip', composer: 'Me', tempo: 90, num: 3, den: 4, keyFifths: 2, instruments: ['acoustic-guitar'], measures: 2 })
    src.parts[0].measures[0] = overwrite(src.parts[0].measures[0], measureTicks(src.timeSig), { notes: [{ pitch: 64 }], velocity: 84 }, 480, 480).measure
    const { score } = tabToScore(new TextEncoder().encode(scoreToMusicXml(src)), 'x')
    checkMeasures(score)
    expect([score.title, score.timeSig, score.keyFifths]).toEqual(['Round trip', { num: 3, den: 4 }, 2])
    expect(played(score, score.parts[0])).toEqual([[480, 480, 64]])
    expect(score.parts[0].tuning).toEqual(src.parts[0].tuning)
  })

  it('trusts the written pitch when a MusicXML fret disagrees with it', () => {
    const src = newScore({ title: 'x', composer: '', tempo: 90, num: 4, den: 4, keyFifths: 0, instruments: ['acoustic-guitar'], measures: 1 })
    src.parts[0].measures[0] = overwrite(src.parts[0].measures[0], measureTicks(src.timeSig), { notes: [{ pitch: 64 }], velocity: 84 }, 0, 480).measure
    const xml = scoreToMusicXml(src).replace(/<fret>\d+<\/fret>/, '<fret>9</fret>')
    const { score } = tabToScore(new TextEncoder().encode(xml), 'x')
    expect(score.parts[0].measures[0].events[0].notes).toEqual([{ pitch: 64 }])
  })

  it('splits every span on the 32nd grid into writable notes', () => {
    for (let start = 0; start < 1920; start += 60) for (let len = 60; start + len <= 1920; len += 60) {
      const pieces = decompose(start, len)
      expect(pieces.every((d) => durInfo(d))).toBe(true)
      expect(pieces.reduce((a, b) => a + b, 0)).toBe(len)
    }
  })

  it('refuses a file that is not a tab', () => {
    expect(() => tabToScore(new Uint8Array([1, 2, 3, 4]), 'x')).toThrow('not a Guitar Pro')
  })

  it('keeps up to eight onsets of a beat apart and in order', () => {
    for (let n = 1; n <= 8; n++) {
      const spots = [...snapBeat(Array.from({ length: n }, (_, i) => (i * PPQ) / n)).values()] as number[]
      expect(new Set(spots).size).toBe(n)
      expect([...spots].sort((a, b) => a - b)).toEqual(spots)
      expect(Math.max(...spots)).toBeLessThan(PPQ)
    }
  })
})
