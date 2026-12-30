import { createContext, useContext, useEffect, useId, useState } from 'react'
import { numberText, parseNumber } from '@/app'
import { currencySymbol } from '@/core/money'
import { assumptionField, type RetirementAssumptions } from '@/core/retirement'
import { Button, TextField, usePrivacy } from '@/ui'

export const FieldValidity = createContext<(id: string, invalid: boolean) => void>(() => {})

interface Props {
  label: string
  value: number
  onChange: (value: number) => void
  money?: boolean
  min?: number
  max?: number
  whole?: boolean
}

export function planFields(plan: RetirementAssumptions, change: (patch: Partial<RetirementAssumptions>) => void) {
  return (key: keyof RetirementAssumptions, label: string) =>
    <Field key={key} {...assumptionField(key)} label={label} value={plan[key]} onChange={(n) => change({ [key]: n })} />
}

export function Field({ label, value, onChange, money, min = 0, max = 1e13, whole = true }: Props) {
  const report = useContext(FieldValidity)
  const id = useId()
  const privacy = usePrivacy()
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => () => report(id, false), [id, report])
  const reset = () => {
    report(id, false)
    setDraft(null)
    setError(null)
  }
  const parse = (text: string) => {
    const n = money && /%/.test(text) ? null : parseNumber(text)
    if (n === null) return 'Enter a number, or 0 for none.'
    const units = money ? Math.round(n * 100) : n
    if (money && (!Number.isSafeInteger(units) || Math.abs(n * 100 - units) > 1e-6)) return 'Enter a valid amount with at most two decimal places.'
    if (!money && whole && !Number.isInteger(n)) return 'Enter a whole number.'
    if (units < min || units > max) return money ? 'Amount outside the allowed range.' : `Enter a value from ${min} to ${max}.`
    return units
  }
  return <div>
    <TextField label={label} inputMode={!money && whole ? 'numeric' : 'decimal'} prefix={money ? currencySymbol() : undefined}
      className={money && privacy ? 'fire-private' : undefined} error={error}
      value={draft ?? numberText(money ? value / 100 : value)}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
      onChange={(text) => {
        setDraft(text)
        const result = parse(text)
        report(id, typeof result === 'string')
        setError(typeof result === 'string' ? result : null)
      }}
      onBlur={() => {
        if (draft === null) return
        const result = parse(draft)
        if (typeof result === 'string') return
        reset()
        if (result !== value) onChange(result)
      }} />
    {error && <Button size="sm" onClick={reset}>Revert field</Button>}
  </div>
}
