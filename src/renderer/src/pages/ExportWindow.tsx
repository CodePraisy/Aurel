import { useEffect, useState } from 'react'
import type { Project } from '@shared/types'
import type { ExportWindowParams } from '@shared/api'
import { api } from '@/lib/api'
import { applySettings } from '@/lib/applySettings'
import { markDrag } from '@/lib/daw'
import { useApp } from '@/store/app'
import { Toasts } from '@/components/Toasts'
import ExportDialog from './studio/ExportDialog'

/** The export panel in its own window. It follows the song as it is saved in the main window. */
export default function ExportWindow() {
  const settings = useApp((s) => s.settings)
  const [project, setProject] = useState<Project>()
  const [params, setParams] = useState<ExportWindowParams>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let latest = 0
    const load = async () => {
      const request = ++latest
      try {
        const p = await api.exporter.windowParams()
        if (!p) return
        const [next, s] = await Promise.all([api.project.load(p.projectId), api.settings.get()])
        if (request !== latest) return
        applySettings(s)
        useApp.setState({ settings: s })
        setParams(p)
        // a save that left the music alone keeps the audio already made from it
        setProject((old) => (old && JSON.stringify(old.score) === JSON.stringify(next.score) ? { ...next, score: old.score } : next))
        document.title = `Export · ${next.score.title}`
      } catch (e) { if (request === latest) setError((e as Error).message) }
    }
    void load()
    const off = api.exporter.onEvent((e) => { if (e.type === 'changed') void load(); else markDrag(e.name) })
    const ignore = (e: DragEvent) => e.preventDefault() // a dropped file must not replace the page
    window.addEventListener('dragover', ignore)
    window.addEventListener('drop', ignore)
    return () => { off(); window.removeEventListener('dragover', ignore); window.removeEventListener('drop', ignore) }
  }, [])

  if (error) return <div className="h-full bg-bg p-6 text-muted">Could not open this song: {error}</div>
  if (!settings || !project || !params) return <div className="h-full bg-bg" />
  return <>
    <ExportDialog project={project} open detached={params} onClose={() => window.close()} />
    <Toasts className="bottom-[72px]" />
  </>
}
