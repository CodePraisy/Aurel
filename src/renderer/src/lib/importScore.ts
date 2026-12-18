import { api } from '@/lib/api'
import { midiToScore } from '@/music/midi'
import { newProject } from '@/music/score'
import { useApp } from '@/store/app'
import type { Score } from '@shared/types'

const SCORE_FILE = /\.(gp|gp3|gp4|gp5|gpx|musicxml|mxl|xml|midi?)$/i

export function isScoreFile(name: string): boolean { return SCORE_FILE.test(name) }

/** Open a tab, MusicXML or MIDI file as a new composition. */
export async function importScoreFile(name: string, data: ArrayBuffer): Promise<void> {
  const { toast, refreshLibrary, go, settings } = useApp.getState()
  try {
    const title = name.replace(SCORE_FILE, '')
    let score: Score
    let warnings: string[] = []
    let mode = settings?.defaultView ?? 'both'
    if (/\.midi?$/i.test(name)) score = midiToScore(data, title)
    else {
      // the parser is large, so it is loaded the first time it is needed
      const { tabToScore } = await import('@/music/guitarpro')
      ;({ score, warnings } = tabToScore(new Uint8Array(data), title))
      if (/\.gp[345x]?$/i.test(name)) mode = 'tab'
    }
    const project = newProject(score, 'composition')
    project.view = { ...project.view!, mode }
    await api.project.create(project)
    await refreshLibrary()
    go({ name: 'studio', projectId: project.id })
    for (const warning of warnings) toast(warning)
  } catch (e) {
    toast(`Could not read ${name}: ${(e as Error).message}`, 'error')
  }
}

export async function pickScoreFile(): Promise<void> {
  const file = await api.media.pickScore()
  if (file) await importScoreFile(file.name, file.data)
}
