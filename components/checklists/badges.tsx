import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type { ChecklistStatus, ItemStatus } from '@/lib/checklists/types'

const CHECKLIST: Record<ChecklistStatus, { label: string; className: string }> = {
  open: { label: 'In progress', className: 'border-transparent bg-secondary text-secondary-foreground' },
  declined: { label: 'Declined', className: 'border-transparent bg-warning text-warning-foreground' },
  approved: { label: 'Approved', className: 'border-transparent bg-success text-success-foreground' },
}

const ITEM: Record<ItemStatus, { label: string; className: string }> = {
  open: { label: 'Open', className: 'text-muted-foreground' },
  done: { label: 'Done', className: 'border-transparent bg-success-subtle text-success' },
  not_applicable: { label: 'Not applicable', className: 'text-muted-foreground' },
  flagged: { label: 'Flagged', className: 'border-transparent bg-warning-subtle text-warning' },
}

export function ChecklistStatusBadge({ status }: { status: ChecklistStatus }) {
  const s = CHECKLIST[status]
  return <Badge variant="outline" className={cn('font-medium', s.className)}>{s.label}</Badge>
}

export function ItemStatusBadge({ status }: { status: ItemStatus }) {
  const s = ITEM[status]
  return <Badge variant="outline" className={cn('font-medium', s.className)}>{s.label}</Badge>
}

/** "4 of 6", counting not-applicable items as settled. */
export function progressLabel(c: { total: number; done: number; notApplicable: number }): string {
  return `${c.done + c.notApplicable} of ${c.total}`
}

export const VIA_LABEL: Record<string, string> = {
  web: 'in the app',
  mcp: 'through an assistant',
  api: 'through the API',
  automatic: 'by an automatic check',
}
