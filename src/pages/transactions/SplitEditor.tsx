import { Plus, X } from 'lucide-react'
import { newId } from '@/core/store'
import type { Cents } from '@/core/types'
import { Button, IconButton, Money, MoneyInput, Select, type SelectOption } from '@/ui'
import type { FormSplit } from './form'

export function SplitEditor({ splits, left, options, error, onChange, onRemove }: {
  splits: FormSplit[]
  left: Cents
  options: SelectOption[]
  error?: string
  onChange: (splits: FormSplit[]) => void
  onRemove: () => void
}) {
  const update = (id: string, patch: Partial<FormSplit>) => onChange(splits.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  const target = [...splits].reverse().find((s) => !s.amount) ?? splits[splits.length - 1]
  return (
    <fieldset className="tx-splits" aria-describedby={error ? 'tx-split-error' : undefined}>
      <legend className="between">
        <span className="field-label">Split across categories</span>
        <button type="button" className="link text-sm" onClick={onRemove}>Remove split</button>
      </legend>
      {splits.map((s, i) => (
        <div key={s.id}>
          <div className="tx-split">
            <Select label={`Category for line ${i + 1}`} hideLabel placeholder="Category" value={s.categoryId || null} options={options} onChange={(categoryId) => update(s.id, { categoryId })} />
            <MoneyInput label={`Amount for line ${i + 1}`} hideLabel allowNegative value={s.amount} onChange={(amount) => update(s.id, { amount })} />
            <IconButton size="sm" label={`Remove line ${i + 1}`} icon={<X size={16} />} disabled={splits.length < 3} onClick={() => onChange(splits.filter((x) => x.id !== s.id))} />
          </div>
          {s.note && <div className="hint">{s.note}</div>}
        </div>
      ))}
      <div className="between">
        <Button size="sm" variant="ghost" icon={<Plus size={15} />} onClick={() => onChange([...splits, { id: newId(), categoryId: '', amount: null }])}>Add line</Button>
        <span className="tx-left" aria-live="polite">
          {left === 0 ? <span className="text-positive">Fully assigned</span> : (
            <>
              <span className="text-2">{left > 0 ? 'Left to assign' : 'Over by'} <Money value={left} sign="never" className="strong" /></span>
              <button type="button" className="link" onClick={(e) => { e.currentTarget.closest('fieldset')?.querySelector<HTMLElement>('.btn')?.focus(); update(target.id, { amount: (target.amount ?? 0) + left }) }}>{left > 0 ? 'Add to last line' : 'Take from last line'}</button>
            </>
          )}
        </span>
      </div>
      {error && <div id="tx-split-error" className="field-error" role="alert">{error}</div>}
    </fieldset>
  )
}
