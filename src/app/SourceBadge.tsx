import { FileDown, PenLine, RefreshCw, TriangleAlert } from 'lucide-react'
import { Badge } from '@/ui'
import type { AccountOrigin } from './sources'

const LOOK = {
  manual: { label: 'Manual', tone: 'neutral', Icon: PenLine },
  imported: { label: 'Imported', tone: 'info', Icon: FileDown },
  synced: { label: 'Synced', tone: 'positive', Icon: RefreshCw },
} as const

/** How an account gets its data. The wording says it, so colour is only a help. */
export function SourceBadge({ value }: { value: AccountOrigin | undefined }) {
  if (!value) return null
  const { label, tone, Icon } = LOOK[value.origin]
  const status = value.connection?.status
  if (status === 'needs-login') return <Badge tone="warning" icon={<TriangleAlert aria-hidden />}>Synced, sign in again</Badge>
  if (status === 'error') return <Badge tone="warning" icon={<TriangleAlert aria-hidden />}>Synced, last update failed</Badge>
  return <Badge tone={tone} icon={<Icon aria-hidden />}>{label}</Badge>
}
