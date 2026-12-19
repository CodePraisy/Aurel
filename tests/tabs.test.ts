import { describe, it, expect } from 'vitest'
import { exporter, importer, Settings } from '@coderline/alphatab/core'
import { tabToScore } from '@/music/guitarpro'
import { deleteMeasures, flattenPart, insertMeasures, newScore, overwrite, tempoMap } from '@/music/score'
import { scoreToMusicXml } from '@/music/musicxml'
import { partToAsciiTab } from '@/music/asciitab'
import { measureTicks } from '@/music/theory'
import { MAX_CAPO, assignTab, pitchAt, setCapo } from '@/music/tab'
import { voiceNotes } from '@/audio/voicing'
import { bendLabel, stepWidth } from '@/notation/tab'
import { OLD_PACKS, RECORDED, SOUND_PACKS, packFor } from '@shared/sounds'
import { PPQ, type NoteEvent, type Part, type Score } from '@shared/types'

function load(tex: string) {
  const settings = new Settings()
  return tabToScore(new exporter.Gp7Exporter().export(importer.ScoreLoader.loadAlphaTex(tex, settings), settings), 'x')
}
const events = (p: Part) => p.measures.flatMap((m) => m.events).filter((e) => !e.rest)
const play = (s: Score, p = s.parts[0]) => flattenPart(p, tempoMap(s))

/** A guitar part with one event per entry, each a quarter note unless it says otherwise. */
function guitar(list: (Partial<NoteEvent> & { frets: [number, number][] })[], measures = 2): Score {
  const score = newScore({ title: 'T', composer: '', tempo: 120, num: 4, den: 4, keyFifths: 0, instruments: ['distorted-guitar'], measures })
  const p = score.parts[0], mt = measureTicks(score.timeSig)
  let at = 0
  for (const { frets, dur = PPQ, ...e } of list) {
    const mi = Math.floor(at / mt)
    const notes = frets.map(([string, fret]) => ({ pitch: pitchAt(p, string, fret), string, fret, ...(e.notes?.[0] ?? {}) }))
    p.measures[mi] = overwrite(p.measures[mi], mt, { velocity: 90, ...e, notes }, at % mt, dur).measure
    at += dur
  }
  return score
}

describe('tab markings from Guitar Pro', () => {
  it('reads dead and ghost notes, let ring, bends with a release and section names', () => {
    const { score } = load(`\\track "G" \\staff {tabs} \\instrument 29
\\section "Verse" :4 x.3 5.3{g} 5.2{lr} 7.2{b (0 4 4 0)} | \\section "Solo" :1 5.1 |`)
    const [dead, ghost, ring, bend] = events(score.parts[0])
    expect(dead.notes[0].dead).toBe(true)
    expect(ghost.notes[0].ghost).toBe(true)
    expect(ring.tech).toContain('letRing')
    expect([bend.tech, bend.bend, bend.bendType]).toEqual([['bend'], 2, 'bendRelease'])
    expect(score.sections).toEqual([{ measure: 0, name: 'Verse' }, { measure: 1, name: 'Solo' }])
    expect(score.parts[0].sound).toBe('drive')
  })

  it('keeps an off-beat note in one piece, as written', () => {
    const { score } = load('\\track "G" \\staff {tabs} \\instrument 29\n:16 5.3 :8 7.3 :16 5.3 :4 r r r')
    expect(score.parts[0].measures[0].events.slice(0, 3).map((e) => [e.start, e.dur, !!e.tie])).toEqual([[0, 120, false], [120, 240, false], [360, 120, false]])
  })
})

describe('capo', () => {
  const song = () => guitar([{ frets: [[5, 3], [4, 2], [2, 1]] }, { frets: [[1, 0]] }, { frets: [[3, 5]] }])

  it('keeps the shapes and moves the sound', () => {
    const score = song(), p = score.parts[0], before = events(p).map((e) => e.notes.map((n) => n.pitch))
    setCapo(p, 3, 'shapes')
    expect(p.capo).toBe(3)
    expect(events(p).map((e) => e.notes.map((n) => n.pitch))).toEqual(before.map((c) => c.map((x) => x + 3)))
    expect(events(p)[0].notes.map((n) => [n.string, n.fret])).toEqual([[5, 3], [4, 2], [2, 1]])
    setCapo(p, 0, 'shapes')
    expect(events(p).map((e) => e.notes.map((n) => n.pitch))).toEqual(before)
  })

  it('keeps the sound and rewrites the frets, with every note still playable', () => {
    const score = song(), p = score.parts[0], before = events(p).map((e) => e.notes.map((n) => n.pitch))
    setCapo(p, 2, 'sound')
    expect(events(p).map((e) => e.notes.map((n) => n.pitch))).toEqual(before)
    const tab = assignTab(p)
    for (const e of events(p)) tab.get(e.id)!.forEach((x, i) => { if (x) expect(pitchAt(p, x.string, x.fret)).toBe(e.notes[i].pitch) })
    expect(tab.get(events(p)[2].id)![0]).toMatchObject({ string: 3, fret: 3 })
  })

  it('stays on the neck', () => {
    const p = song().parts[0]
    setCapo(p, 99, 'shapes')
    expect(p.capo).toBe(MAX_CAPO)
    setCapo(p, -4, 'shapes')
    expect(p.capo).toBe(0)
  })
})

describe('ties and sections in the score', () => {
  it('writes a note over a bar line once, with its markings on the right piece', () => {
    const score = guitar([{ frets: [[3, 5]], dur: PPQ * 3 }, { frets: [[3, 7]], dur: PPQ / 2 }])
    const p = score.parts[0], mt = measureTicks(score.timeSig)
    p.measures[0] = overwrite(p.measures[0], mt, { velocity: 90, notes: [{ pitch: 62, string: 3, fret: 7 }], art: ['accent'], tech: ['slide'] }, PPQ * 1.5, PPQ * 2).measure
    const pieces = p.measures[0].events.filter((e) => e.notes[0]?.pitch === 62 && e.start >= PPQ * 1.5 && e.start < PPQ * 3.5)
    expect(pieces.filter((e) => e.art?.includes('accent'))).toHaveLength(1)
    expect(pieces.filter((e) => e.tech?.includes('slide'))).toHaveLength(1)
    expect(pieces.slice(0, -1).every((e) => e.tie)).toBe(true)
    expect(play(score).filter((n) => n.tick === PPQ * 1.5)).toHaveLength(1)
  })

  it('moves section names with the bars', () => {
    const score = guitar([], 6)
    score.sections = [{ measure: 0, name: 'A' }, { measure: 3, name: 'B' }]
    insertMeasures(score, 1, 2)
    expect(score.sections.map((s) => s.measure)).toEqual([0, 5])
    deleteMeasures(score, 1, 2)
    expect(score.sections.map((s) => s.measure)).toEqual([0, 3])
  })
})

describe('how notes are played', () => {
  it('repeats tremolo picking and lets notes ring', () => {
    const trem = play(guitar([{ frets: [[1, 5]], tech: ['tremolo'] }]))
    expect(trem.length).toBeGreaterThan(2)
    expect(trem.reduce((n, x) => n + x.dur, 0)).toBe(PPQ)
    const ring = play(guitar([{ frets: [[1, 5]], tech: ['letRing'] }, { frets: [[2, 5]], tech: ['letRing'] }, { frets: [[3, 5]] }]))
    expect(ring.map((n) => n.dur)).toEqual([PPQ * 2, PPQ, PPQ]) // until the passage ends
  })

  it('plays a natural harmonic at its sounding pitch', () => {
    expect(play(guitar([{ frets: [[1, 12]], tech: ['harmonic'] }, { frets: [[1, 7]], tech: ['harmonic'] }])).map((n) => n.pitch)).toEqual([76, 83])
  })

  it('keeps electric chords tight and lets only unmuted strings ring across a change of string', () => {
    const s = guitar([
      { frets: [[6, 0], [5, 2], [4, 2]] }, { frets: [[3, 2]] },
      { frets: [[3, 4]] }, { frets: [[5, 0]], tech: ['palmMute'] }, { frets: [[4, 2]] }
    ])
    const opts = voiceNotes(s.parts[0], play(s))
    expect(opts.slice(0, 3).every((o) => o.rhythm && o.ringAcross)).toBe(true)
    expect(opts[2].lag! - opts[0].lag!).toBeLessThan(0.006)
    expect(opts.slice(3).some((o) => o.rhythm || o.ringAcross)).toBe(false)
  })

  it('separates simultaneous guitars when tracks alternate clean and driven sounds', () => {
    const tracks = [27, 29, 26, 29].map((program, i) =>
      String.raw`\track "G${i}" \staff {tabs} \instrument ${program} :1 0.6 |`)
    const { score } = load(tracks.join('\n'))
    expect(score.parts.map((p) => p.pan)).toEqual([-0.55, -0.55, 0.55, 0.55])
  })

  it('hammers, slides and strums the same way every time', () => {
    const s = guitar([{ frets: [[3, 5]], tech: ['hammer'] }, { frets: [[3, 7]], tech: ['slide'] }, { frets: [[3, 9]] }, { frets: [[6, 0], [5, 2], [4, 2]] }])
    const v = voiceNotes(s.parts[0], play(s))
    expect(v.slice(0, 3).map((o) => [!!o.legato, o.slideTo])).toEqual([[false, undefined], [true, 2], [true, undefined]])
    const lags = v.slice(3).map((o) => o.lag!)
    expect(lags[2]).toBeGreaterThan(lags[0])
    expect(lags[2]).toBeLessThan(0.03)
    expect(voiceNotes(s.parts[0], play(s))).toEqual(v)
  })
})

describe('writing tabs', () => {
  const s = guitar([{ frets: [[3, 5]], notes: [{ pitch: 0, dead: true }] }, { frets: [[3, 7]], notes: [{ pitch: 0, ghost: true }] }, { frets: [[2, 8]], tech: ['bend'], bend: 2, bendType: 'bendRelease' }, { frets: [[1, 5]], pick: 'up', text: 'loud & clear' }])
  for (const e of events(s.parts[0])) e.notes = e.notes.map((n) => ({ ...n, pitch: pitchAt(s.parts[0], n.string!, n.fret!) }))
  s.sections = [{ measure: 0, name: 'Intro' }]

  it('puts the markings in MusicXML', () => {
    const xml = scoreToMusicXml(s)
    for (const part of ['<notehead>x</notehead>', '<notehead parentheses="yes">normal</notehead>', '<bend-alter>2</bend-alter>', '<release/>', '<up-bow/>', 'loud &amp; clear', '<rehearsal>Intro</rehearsal>']) expect(xml).toContain(part)
  })

  it('puts the markings in text tab', () => {
    const tab = partToAsciiTab(s, s.parts[0])
    for (const cell of ['x-', '(7)', '8br']) expect(tab).toContain(cell)
  })

  it('gives longer notes more room, and names bends', () => {
    const widths = [60, 120, 240, 480, 960, 1920].map(stepWidth)
    expect([...widths].sort((a, b) => a - b)).toEqual(widths)
    expect(new Set(widths).size).toBe(widths.length)
    expect([1, 2, 3].map(bendLabel)).toEqual(['½', 'full', '1½'])
  })
})

describe('recorded instruments', () => {
  it('has a recorded hammer and three picked takes at every additional guitar root', () => {
    const files = packFor('guitarTouch')!.files
    for (let root = 40; root <= 85; root += 3) {
      const takes = files.filter((f) => f.note === root)
      expect(takes.filter((f) => f.art === 'hammer')).toHaveLength(1)
      expect(takes.filter((f) => !f.art).map((f) => f.layer)).toEqual([0, 1, 1])
    }
  })

  it('lists files that can be downloaded and stored safely', () => {
    for (const p of [...SOUND_PACKS, ...OLD_PACKS]) {
      expect(new Set(p.files.map((f) => f.file)).size).toBe(p.files.length)
      for (const f of p.files) {
        expect(f.file).toMatch(/^[\w-]+\.(mp3|wav|flac)$/)
        expect(f.url).toMatch(/^https:\/\/[^\s#]+$/)
      }
    }
    for (const [sound, pack] of Object.entries(RECORDED)) {
      expect(SOUND_PACKS.some((p) => p.id === pack)).toBe(true)
      if (sound === 'guitarDI' || sound === 'bassDI') {
        // A pre-amplified MIDI fallback would put two amps in series.
        expect(packFor(sound)).toBeUndefined()
        expect(pack).toBe(sound === 'guitarDI' ? 'eguitar' : 'growly')
      } else expect(packFor(sound)).toBeTruthy() // the older set still plays until the recordings are here
      expect(SOUND_PACKS.some((p) => p.id === sound)).toBe(false)
    }
  })
})
