import { useState } from 'react'
import { AudioLines, Copy, FolderOpen, GripVertical, Loader2 } from 'lucide-react'
import type { ExportAudioSettings, Project } from '@shared/types'
import { api } from '@/lib/api'
import { useApp } from '@/store/app'
import { renderWav } from '@/audio/render'
import { beginDrag, bpmAt, copyNotes, hasNotes, meterAt, partUnits, unitMidi, type BarRange, type Unit } from '@/lib/daw'

/** Every part, ready to drag or copy into another program. */
export default function SendToDaw({ project, range, audio, useStems, busy, setBusy }: {
  project: Project; range: BarRange; audio: ExportAudioSettings; useStems: boolean; busy: boolean; setBusy: (s: string | null) => void
}) {
  const toast = useApp((s) => s.toast)
  const fxDefaults = useApp((s) => s.settings?.fxDefaults)
  const [working, setWorking] = useState<string | null>(null)
  const [done, setDone] = useState<{ score: object; key: string; paths: Record<string, string> }>()
  const score = project.score
  // a render is offered only while it still matches the score and the settings
  const key = JSON.stringify([range, audio, useStems, fxDefaults])
  const paths = done?.score === score && done.key === key ? done.paths : {}
  const parts = partUnits(score)
  const rows: Unit[] = parts.length > 1 ? [{ name: 'Whole song', ids: score.parts.map((p) => p.id) }, ...parts] : parts
  const title = score.title || 'Untitled'

  const render = async (id: string, u: Unit) => {
    setWorking(id)
    setBusy(`Rendering ${u.name}…`)
    try {
      const wav = await renderWav(project, { partIds: u.ids, ...range, settings: { ...audio, normalize: false }, useAudioStems: useStems })
      const path = await api.exporter.saveAudio(title, `${title} - ${u.name}`, wav)
      setDone({ score, key, paths: { ...paths, [id]: path } })
    } catch (e) { toast(`Could not render ${u.name}: ${(e as Error).message}`, 'error') } finally { setWorking(null); setBusy(null) }
  }

  return (
    <div className="card p-3 space-y-2">
      <div className="text-[12.5px] text-muted">Set your project to <b className="text-fg">{bpmAt(score, range.from)} BPM</b> and <b className="text-fg">{meterAt(score, range.from)}</b> first{score.tempoChanges?.length || score.timeSigChanges?.length ? '. This song changes tempo or time signature later on' : ''}.</div>
      <div className="max-h-[230px] overflow-auto divide-y divide-line">
        {rows.map((u, i) => {
          const id = u.ids.join()
          const path = paths[id]
          const notes = hasNotes(score, u.ids, range)
          return (
            <div key={id} data-daw-row className="flex items-center gap-1.5 py-1.5 pr-1">
              <span className="flex-1 min-w-0 truncate text-[13px]" title={u.name}>{u.name}</span>
              <div draggable={notes} aria-disabled={!notes} title={notes ? 'Drag onto a channel or the Channel Rack' : 'No notes in these bars'}
                className={notes ? 'btn-soft !h-7 !px-2 !text-[12px] cursor-grab active:cursor-grabbing' : 'btn-soft !h-7 !px-2 !text-[12px] opacity-40'}
                onDragStart={(e) => {
                  e.preventDefault()
                  const name = `${title} - ${u.name}`
                  beginDrag(name, 'mid')
                  api.exporter.dragMidi(name, unitMidi(score, u, range))
                }}><GripVertical size={13} /> Drag notes</div>
              <button className="btn-ghost !h-7 !px-2 !text-[12px]" disabled={!notes || (i === 0 && parts.length > 1)} title={i === 0 && parts.length > 1 ? 'Copy one instrument at a time, so each gets its own channel' : 'Copy the notes, then paste them in a piano roll (Ctrl+Shift+V in FL Studio)'} onClick={() => void copyNotes(project, u, range)}><Copy size={13} /> Copy notes</button>
              {path ? <>
                <div draggable className="btn-soft !h-7 !px-2 !text-[12px] w-[112px] justify-center !text-accent cursor-grab active:cursor-grabbing" title={path}
                  onDragStart={(e) => { e.preventDefault(); beginDrag(path.split(/[\\/]/).pop()!.replace(/\.wav$/, ''), 'wav'); api.exporter.dragAudio(path) }}><GripVertical size={13} /> Drag audio</div>
                <button className="icon-btn !h-7 !w-7" title="Open the folder with the audio file" onClick={() => void api.exporter.openPath(path.replace(/[\\/][^\\/]+$/, ''))}><FolderOpen size={13} /></button>
              </> : <>
                <button className="btn-soft !h-7 !px-2 !text-[12px] w-[112px]" disabled={busy} onClick={() => void render(id, u)}>{working === id ? <Loader2 size={13} className="animate-spin" /> : <AudioLines size={13} />} {working === id ? 'Rendering…' : 'Make audio'}</button>
                <span className="w-7 shrink-0" />
              </>}
            </div>
          )
        })}
      </div>
      <p className="text-[11.5px] text-faint leading-relaxed">Drop notes on the Channel Rack and audio on the Playlist. Audio files are kept in your Music folder under Aurel, because a DAW plays them from there.</p>
    </div>
  )
}
