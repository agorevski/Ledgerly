import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import type { Category, Transaction } from '@/core/types'
import { MerchantAvatar, TextField } from '@/ui'
import { knownPayees, suggestPayees } from './form'

export function PayeeField({ label, value, error, transactions, usualCategory, onChange }: {
  label: string
  value: string
  error?: string
  transactions: Transaction[]
  usualCategory: (payee: string) => Category | undefined
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const id = useId()
  const known = useMemo(() => knownPayees(transactions), [transactions])
  const list = useMemo(() => (open ? suggestPayees(known, value) : []), [open, known, value])
  const shown = list.length > 0 && !(list.length === 1 && list[0].payee === value)
  const pick = (payee: string) => { setOpen(false); setActive(-1); onChange(payee) }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!shown) return setOpen(true)
      const n = list.length
      setActive((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i <= 0 ? n : i) - 1))
    } else if (!shown) return
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); setActive(-1) }
    else if (e.key === 'Enter' && active >= 0 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); pick(list[active].payee) }
  }
  return (
    <div className="tx-payee">
      <TextField
        label={label} hideLabel placeholder={label} value={value} error={error} maxLength={120}
        prefix={value.trim() ? <MerchantAvatar name={value} size="sm" /> : undefined}
        role="combobox" aria-autocomplete="list" aria-expanded={shown} aria-controls={id} aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined}
        onChange={(v) => { setOpen(true); setActive(-1); onChange(v) }} onKeyDown={onKeyDown} onBlur={() => { setOpen(false); setActive(-1) }}
      />
      {shown && (
        <div id={id} role="listbox" aria-label="Suggestions" className="tx-suggest">
          {list.map((k, i) => {
            const category = usualCategory(k.payee)
            return (
              <div
                key={k.key} id={`${id}-${i}`} role="option" aria-selected={i === active} className={`option ${i === active ? 'is-active' : ''}`}
                onPointerMove={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(k.payee)}
              >
                <MerchantAvatar name={k.payee} size="sm" />
                <span className="grow truncate">{k.payee}</span>
                {category && <span className="text-3 text-sm">{category.name}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
