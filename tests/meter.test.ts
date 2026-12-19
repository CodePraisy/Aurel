import { describe, it, expect } from 'vitest'
import { Midi } from '@tonejs/midi'
import { PPQ, type Score } from '@shared/types'
import { barMap, barSigs, beatsBetween, sigLabel } from '@/music/bars'
import { deleteMeasures, flattenPart, insertMeasures, measureCount, newScore, scoreEndTick, setMeasureCount, setTimeSignature, tempoMap } from '@/music/score'
import { midiToScore, scoreToMidi } from '@/music/midi'
import { scoreToMusicXml } from '@/music/musicxml'
import { tabToScore } from '@/music/guitarpro'
import { durInfo, measureTicks, tripletBase } from '@/music/theory'

/** Quarter notes all the way through, so any note that moves or goes missing shows up. */
function song(measures = 8): Score {
  const s = newScore({ title: 'T', composer: '', tempo: 120, num: 4, den: 4, keyFifths: 0, instruments: ['acoustic-guitar'], measures })
  s.parts[0].measures = s.parts[0].measures.map((_, m) => ({
    events: [0, 1, 2, 3].map((q) => ({ id: `n${m}_${q}`, start: q * PPQ, dur: PPQ, notes: [{ pitch: 52 + ((m * 4 + q) % 12) }], velocity: 84 }))
  }))
  return s
}
const sigs = (s: Score) => barSigs(s, measureCount(s)).map(sigLabel)
const notes = (s: Score) => flattenPart(s.parts[0], tempoMap(s)).map((n) => [n.tick, n.dur, n.pitch])
const THREE = { num: 3, den: 4 }, FOUR = { num: 4, den: 4 }, TWO = { num: 2, den: 4 }

function checkBars(s: Score): void {
  const bars = barMap(s)
  for (const p of s.parts) p.measures.forEach((m, i) => {
    let pos = 0
    for (const e of m.events) { expect(e.start).toBe(pos); expect(durInfo(e.dur) || tripletBase(e.dur)).toBeTruthy(); pos += e.dur }
    expect(pos).toBe(bars.ticksAt(i))
  })
  expect(scoreEndTick(s)).toBe(bars.startOf(measureCount(s)))
}

describe('time signature changes', () => {
  it('changes from a bar on without moving a note', () => {
    const s = song(), before = notes(s)
    setTimeSignature(s, THREE, { from: 4, to: null })
    checkBars(s)
    expect(sigs(s)).toEqual(['4/4', '4/4', '4/4', '4/4', '3/4', '3/4', '3/4', '3/4', '3/4', '3/4'])
    expect(notes(s)).toEqual(before)
  })

  it('writes one odd bar and goes back', () => {
    const s = song(), before = notes(s)
    setTimeSignature(s, TWO, { from: 2, to: 2 })
    checkBars(s)
    expect(sigs(s).slice(0, 5)).toEqual(['4/4', '4/4', '2/4', '4/4', '4/4'])
    expect(s.timeSigChanges).toHaveLength(2)
    expect(notes(s)).toEqual(before)
  })

  it('closes a section with a short bar so the next one keeps its bar lines', () => {
    const s = song(12)
    setTimeSignature(s, THREE, { from: 8, to: null })
    const chorus = barMap(s).startOf(8)
    setTimeSignature(s, { num: 5, den: 4 }, { from: 0, to: null })
    checkBars(s)
    expect(sigs(s).slice(0, 8)).toEqual(['5/4', '5/4', '5/4', '5/4', '5/4', '5/4', '2/4', '3/4'])
    expect(barMap(s).startOf(7)).toBe(chorus)
  })

  it('takes a change back completely, short bar included', () => {
    for (const span of [{ from: 2, to: null }, { from: 2, to: 2 }, { from: 2, to: 4 }]) {
      const s = song(), before = notes(s)
      setTimeSignature(s, TWO, span)
      setTimeSignature(s, FOUR, { from: 2, to: null })
      expect(sigs(s)).toEqual(Array(8).fill('4/4'))
      expect(s.timeSigChanges).toBeUndefined()
      expect(notes(s)).toEqual(before)
    }
    const s = song(12)
    setTimeSignature(s, { num: 6, den: 8 }, { from: 8, to: null })
    setTimeSignature(s, THREE, { from: 4, to: null }) // leaves a short bar before bar of 6/8
    expect(s.timeSigChanges!.some((c) => c.fill)).toBe(true)
    setTimeSignature(s, FOUR, { from: 4, to: null })
    expect(s.timeSigChanges).toEqual([{ measure: 8, num: 6, den: 8 }])
  })

  it('lets a single odd bar grow by taking time from the next section', () => {
    const s = song(), before = notes(s)
    setTimeSignature(s, TWO, { from: 2, to: 2 })
    setTimeSignature(s, THREE, { from: 2, to: null })
    checkBars(s)
    expect(sigs(s).slice(0, 5)).toEqual(['4/4', '4/4', '3/4', '4/4', '4/4'])
    expect(notes(s)).toEqual(before)
  })

  it('replaces every change for the whole song', () => {
    const s = song()
    setTimeSignature(s, TWO, { from: 2, to: 3 })
    setTimeSignature(s, THREE)
    expect(new Set(sigs(s))).toEqual(new Set(['3/4']))
    checkBars(s)
  })

  it('moves sections, chords and tempo changes with the music', () => {
    const s = song()
    s.sections = [{ measure: 6, name: 'Chorus' }]
    s.chords = [{ measure: 6, tick: PPQ, name: 'Am' }]
    s.tempoChanges = [{ measure: 6, bpm: 90 }]
    setTimeSignature(s, TWO, { from: 0, to: null })
    expect([s.sections[0].measure, s.chords[0], s.tempoChanges[0].measure]).toEqual([12, { measure: 12, tick: PPQ, name: 'Am' }, 12])
  })

  it('stays in time with a recording whose tempo drifts', () => {
    const s = song(16)
    s.tempoChanges = [{ measure: 3, bpm: 122.4 }, { measure: 5, bpm: 118.1 }, { measure: 9, bpm: 125 }]
    const old = tempoMap(s), end = scoreEndTick(s)
    setTimeSignature(s, { num: 7, den: 8 }, { from: 2, to: null }, true)
    const now = tempoMap(s)
    for (let m = 0; now.bars.startOf(m) <= end; m++) expect(Math.abs(now.tickToSec(now.bars.startOf(m)) - old.tickToSec(now.bars.startOf(m)))).toBeLessThan(0.02)
  })

  it('keeps meters in place when bars are added and removed', () => {
    const s = song()
    setTimeSignature(s, THREE, { from: 4, to: null })
    insertMeasures(s, 2, 2)
    expect(s.timeSigChanges).toEqual([{ measure: 6, num: 3, den: 4 }])
    deleteMeasures(s, 5, 6) // takes out the bar the change sat on
    expect(s.timeSigChanges).toEqual([{ measure: 5, num: 3, den: 4 }])
    setMeasureCount(s, 20)
    checkBars(s)
    setMeasureCount(s, 3)
    expect(s.timeSigChanges).toBeUndefined()
    checkBars(s)
  })

  it('accents the first beat of every bar', () => {
    const s = song(4)
    setTimeSignature(s, THREE, { from: 1, to: 1 })
    const beats = beatsBetween(barMap(s), 0, 11 * PPQ)
    expect(beats.map((b) => b.tick / PPQ)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(beats.filter((b) => b.strong).map((b) => b.tick / PPQ)).toEqual([0, 4, 7])
    // the player asks in small slices: together they give the same beats, none twice
    const sliced = Array.from({ length: 111 }, (_, i) => beatsBetween(barMap(s), i * 47.7, (i + 1) * 47.7)).flat().filter((b) => b.tick < 11 * PPQ)
    expect(sliced).toEqual(beats)
  })

  it('survives MIDI, and exports a range with the right meter', () => {
    const s = song()
    setTimeSignature(s, THREE, { from: 2, to: 3 })
    const back = midiToScore(scoreToMidi(s).buffer as ArrayBuffer, 'x')
    expect(sigs(back)).toEqual(sigs(s).slice(0, measureCount(back)))
    expect(notes(back).map((n) => n[0])).toEqual(notes(s).map((n) => n[0]))
    const part = new Midi(scoreToMidi(s, { from: 3, to: 5 }))
    expect(part.header.timeSignatures.map((t) => [t.ticks, t.timeSignature])).toEqual([[0, [3, 4]], [3 * PPQ, [4, 4]]])
  })

  it('survives MusicXML', () => {
    const s = song()
    setTimeSignature(s, { num: 7, den: 8 }, { from: 2, to: 3 })
    const { score, warnings } = tabToScore(new TextEncoder().encode(scoreToMusicXml(s)), 'x')
    expect(sigs(score)).toEqual(sigs(s))
    expect(notes(score)).toEqual(notes(s))
    expect(warnings).toEqual([])
    expect(measureTicks(barMap(score).sigAt(2))).toBe(PPQ * 3.5)
  })

  it('ends every tie it starts in MusicXML, note by note', () => {
    const s = song(3)
    const whole = (m: number, pitches: number[], tie: boolean) => ({ events: [{ id: `t${m}`, start: 0, dur: 4 * PPQ, notes: pitches.map((pitch) => ({ pitch })), velocity: 84, tie }] })
    // E3 rings through all three bars; B3 stops after the first
    s.parts[0].measures = [whole(0, [52, 59], true), whole(1, [52], true), whole(2, [52, 64], false)]
    const ties = (xml: string) => [...xml.matchAll(/<note>.*?<\/note>/g)].map(([n]) => {
      const of = (tag: string) => [...n.matchAll(new RegExp(`<${tag} type="(\\w+)"/>`, 'g'))].map((x) => x[1]).join('+')
      expect(of('tied')).toBe(of('tie'))
      return of('tie')
    })
    const xml = scoreToMusicXml(s)
    expect(ties(xml)).toEqual(['start', '', 'stop+start', 'stop', ''])
    expect(notes(tabToScore(new TextEncoder().encode(xml), 'x').score)).toEqual(notes(s))
    // a range that cuts through the tie leaves no loose ends
    expect(ties(scoreToMusicXml(s, { from: 1, to: 1 }))).toEqual([''])
  })
})
