import { createPortal } from 'react-dom'
import { AlertCircle, Check, Info } from 'lucide-react'
import { useApp } from '@/store/app'
import { cx } from './ui'

/** Short messages. On top of everything, dialogs included: they often answer a click inside one. */
export function Toasts({ className = 'bottom-4' }: { className?: string }) {
  const toasts = useApp((s) => s.toasts)
  return createPortal(
    <div data-toasts role="status" className={cx('fixed right-4 z-[150] flex flex-col gap-2 items-end pointer-events-none', className)}>
      {toasts.map((t) => (
        <div key={t.id} className="card shadow-xl pl-3 pr-2 py-2.5 flex items-center gap-2.5 max-w-[420px] animate-toast pointer-events-auto">
          {t.kind === 'ok' ? <Check size={15} className="text-ok shrink-0" /> : t.kind === 'error' ? <AlertCircle size={15} className="text-bad shrink-0" /> : <Info size={15} className="text-accent shrink-0" />}
          <span className="text-[13px]">{t.text}</span>
          {t.action && <button className="btn-soft !h-7" onClick={t.action.run}>{t.action.label}</button>}
        </div>
      ))}
    </div>, document.body
  )
}
