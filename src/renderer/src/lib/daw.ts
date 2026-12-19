import type { Project, Score } from '@shared/types'
import { fileName } from '@shared/fileName'
import { api } from './api'
import { useApp } from '@/store/app'
import { barMap } from '@/music/bars'
import { scoreToMidi } from '@/music/midi'

export interface Unit { name: string; ids: string[] }
export interface BarRange { from: number; to: number }

/** The part, with both staves of a piano. */
export function partUnit(score: Score, id: string): Unit {
  const p = score.parts.find((x) => x.id === id)
  if (!p?.group) return { name: p?.name ?? 'Part', ids: [id] }
  return { name: p.name.replace(/ (RH|LH)$/, ''), ids: score.parts.filter((x) => x.group === p.group).map((x) => x.id) }
}

/** Every instrument of the score, a piano counted once. */
export function partUnits(score: Score): Unit[] {
  return score.parts.filter((p) => !p.group || score.parts.find((x) => x.group === p.group) === p).map((p) => partUnit(score, p.id))
}

export function hasNotes(score: Score, ids: string[], r: BarRange): boolean {
  return score.parts.some((p) => ids.includes(p.id) && p.measures.slice(r.from, r.to + 1).some((m) => m.events.some((e) => !e.rest && e.notes.length)))
}

/** One instrument becomes a single track, so a DAW has nothing to ask about; a whole song keeps its tracks. */
export function unitMidi(score: Score, u: Unit, r: BarRange): Uint8Array {
  return scoreToMidi(score, { partIds: u.ids, ...r, oneTrack: partUnits(score).filter((x) => u.ids.includes(x.ids[0])).length === 1 })
}

export async function copyNotes(project: Project, u: Unit, r?: BarRange): Promise<void> {
  const toast = useApp.getState().toast
  const score = project.score
  const range = r ?? { from: 0, to: Math.max(0, ...score.parts.map((p) => p.measures.length - 1)) }
  if (!hasNotes(score, u.ids, range)) return toast(`${u.name} has no notes ${r ? 'in these bars' : 'yet'}.`, 'error')
  try {
    await api.exporter.copyMidi(unitMidi(score, u, range))
    toast(`Notes copied: ${u.name}. In FL Studio, open a channel’s piano roll and press Ctrl+Shift+V.`, 'ok')
  } catch (e) { toast(`Could not copy the notes: ${(e as Error).message}`, 'error') }
}

/** Tempo at the first bar that is sent. */
export function bpmAt(score: Score, bar: number): number {
  return (score.tempoChanges ?? []).filter((c) => c.measure <= bar).pop()?.bpm ?? score.tempo
}
export const meterAt = (score: Score, bar: number): string => { const s = barMap(score).sigAt(bar); return `${s.num}/${s.den}` }

// A file let go inside Aurel came from Aurel: it must not be imported as a new song.
let own: string | null = null
export const beginDrag = (name: string, ext: 'mid' | 'wav'): void => markDrag(`${fileName(name)}.${ext}`)
/** Also called in the other windows, where the file may be let go. */
export function markDrag(file: string): void {
  own = file
  window.addEventListener('pointerdown', () => { own = null }, { once: true, capture: true })
}
export const dragging = (): boolean => own !== null
export const isOwnFile = (name: string): boolean => name === own
