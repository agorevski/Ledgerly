import { CircleAlert, Info } from 'lucide-react'
import type { ReactNode } from 'react'
import { Masked } from '@/ui'
import './callout.css'

/** Inline message used by the goals, simulator and cash flow pages. */
export function Callout({ tone = 'info', title, action, children }: {
  tone?: 'info' | 'warning' | 'negative'
  title?: string
  action?: ReactNode
  children?: ReactNode
}) {
  const Glyph = tone === 'info' ? Info : CircleAlert
  return (
    <div className={`cf-callout tone-${tone}`} role={tone === 'info' ? undefined : 'status'}>
      <Glyph size={18} aria-hidden />
      <div className="grow">{title && <b><Masked>{title}</Masked></b>}{children && <div><Masked>{children}</Masked></div>}</div>
      {action}
    </div>
  )
}
