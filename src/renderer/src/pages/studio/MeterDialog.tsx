import { useState } from 'react'
import { X } from 'lucide-react'
import type { Project, TimeSig } from '@shared/types'
import { cx, Modal } from '@/components/ui'
import { barMap, barSigs, sigLabel } from '@/music/bars'
import { measureCount, type MeterSpan } from '@/music/score'
import TimeSignaturePicker, { parseTimeSignature } from './TimeSignaturePicker'

type Scope = 'from' | 'bars' | 'song'

/** Change the time signature from a bar on, for a few bars only, or for the whole song. */
export default function MeterDialog({ project, at, onClose, onApply }: {
  project: Project; at: { from: number; to: number } | null; onClose: () => void; onApply: (sig: TimeSig, span: MeterSpan) => void
}) {
  const score = project.score
  const count = measureCount(score)
  const bars = barMap(score)
  const [scope, setScope] = useState<Scope>(!at || !count ? 'song' : at.to > at.from ? 'bars' : 'from')
  const [from, setFrom] = useState(String((at?.from ?? 0) + 1))
  const [to, setTo] = useState(String((at?.to ?? 0) + 1))
  const [meter, setMeter] = useState(sigLabel(bars.sigAt(at?.from ?? 0)))
  const sig = parseTimeSignature(meter)
  const bar = (v: string) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : null }
  const a = bar(from), b = bar(to)
  const valid = !!sig && (scope === 'song' || (a !== null && (scope === 'from' || (b !== null && b >= a))))
  const changes = (score.timeSigChanges ?? []).filter((c) => !c.fill)
  const apply = () => {
    if (!sig || !valid) return
    onApply(sig, scope === 'song' ? { from: 0, to: 'end' } : { from: a!, to: scope === 'bars' ? b : null })
    onClose()
  }
  const remove = (measure: number) => {
    // back to the meter of the section before it
    const sigs = barSigs(score, count)
    let m = measure - 1
    while (m > 0 && sigs[m].fill) m--
    onApply({ num: sigs[m].num, den: sigs[m].den }, { from: measure, to: null })
    onClose()
  }
  const number = (label: string, value: string, set: (v: string) => void) => (
    <label className="block"><div className="label mb-1">{label}</div><input className="field" type="number" min={1} max={count} step={1} value={value} onChange={(e) => set(e.target.value)} required /></label>
  )
  return (
    <Modal open onClose={onClose} title="Change time signature" width={360}>
      <form onSubmit={(e) => { e.preventDefault(); apply() }} className="space-y-3">
        <div><div className="label mb-1.5">Beats per measure / note value</div><TimeSignaturePicker value={meter} onChange={setMeter} /></div>
        {count > 0 && <>
          <div>
            <div className="label mb-1.5">Apply to</div>
            <div className="seg" role="group" aria-label="Apply to">
              {([['from', 'From a bar on'], ['bars', 'Some bars'], ['song', 'Whole song']] as [Scope, string][]).map(([id, label]) => (
                <button key={id} type="button" className={cx(scope === id && 'on')} aria-pressed={scope === id} onClick={() => setScope(id)}>{label}</button>
              ))}
            </div>
          </div>
          {scope === 'from' && number('Starts at bar', from, setFrom)}
          {scope === 'bars' && <div className="grid grid-cols-2 gap-2">{number('First bar', from, setFrom)}{number('Last bar', to, setTo)}</div>}
          <p className="text-[12px] text-muted">
            {scope === 'from' ? 'Lasts until the next time signature change, or the end of the song.' : scope === 'bars' ? 'The time signature goes back afterwards.' : 'Replaces every time signature in the song.'}
            {' '}Notes keep their place in time; the bar lines move around them.
          </p>
          {changes.length > 0 && (
            <div>
              <div className="label mb-1.5">Changes in this song</div>
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-auto">
                <span className="chip !h-7">Bar 1 · {sigLabel(score.timeSig)}</span>
                {changes.map((c) => (
                  <span key={c.measure} className="chip !h-7 gap-1">Bar {c.measure + 1} · {sigLabel(c)}
                    <button type="button" className="hover:text-bad" aria-label={`Remove the change at bar ${c.measure + 1}`} title="Remove this change" onClick={() => remove(c.measure)}><X size={12} /></button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={!valid}>Apply</button>
        </div>
      </form>
    </Modal>
  )
}
