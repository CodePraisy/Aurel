import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { Part } from '@shared/types'
import { useProject } from '@/store/project'
import { MAX_CAPO, setCapo, tuningOf } from '@/music/tab'
import { midiName } from '@/music/theory'
import { cx } from '@/components/ui'

/** Put a capo on a guitar or bass part, keeping either the fingering or the sound. */
export function CapoControl({ part }: { part: Part }) {
  const [keep, setKeep] = useState<'shapes' | 'sound'>('shapes')
  const edit = useProject((s) => s.edit)
  const capo = part.capo ?? 0
  const put = (n: number) => edit((s) => setCapo(s.parts.find((p) => p.id === part.id)!, n, keep))
  const open = [...tuningOf(part)].reverse().map((t) => midiName(t + capo).replace(/-?\d+$/, '')).join(' ')
  return (
    <div className="p-2 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="label">Capo</span>
        <div className="flex items-center gap-1">
          <button className="icon-btn !h-7 !w-7" aria-label="Capo one fret lower" disabled={capo <= 0} onClick={() => put(capo - 1)}><Minus size={14} /></button>
          <span className="w-14 text-center text-[13px] tabular-nums" aria-live="polite">{capo ? `Fret ${capo}` : 'None'}</span>
          <button className="icon-btn !h-7 !w-7" aria-label="Capo one fret higher" disabled={capo >= MAX_CAPO} onClick={() => put(capo + 1)}><Plus size={14} /></button>
        </div>
      </div>
      <div className="seg w-full" role="group" aria-label="What stays the same">
        <button className={cx('flex-1', keep === 'shapes' && 'on')} aria-pressed={keep === 'shapes'} onClick={() => setKeep('shapes')}>Keep shapes</button>
        <button className={cx('flex-1', keep === 'sound' && 'on')} aria-pressed={keep === 'sound'} onClick={() => setKeep('sound')}>Keep sound</button>
      </div>
      <p className="text-[11.5px] text-faint leading-relaxed">
        {keep === 'shapes' ? 'The fret numbers stay and the part sounds higher or lower.' : 'The notes stay and the fret numbers are written from the capo.'}
        {capo > 0 && <> Open strings now sound {open}.</>}
      </p>
    </div>
  )
}
