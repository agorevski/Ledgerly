import { useState } from 'react'
import { numberText, parseNumber } from '@/app'
import { MoneyInput, TextField } from '@/ui'

interface Props {
  label: string
  value: number
  onChange: (value: number) => void
  money?: boolean
  min?: number
  max?: number
  step?: number
}

export function Field({ label, value, onChange, money, min = 0, max = 1e13, step = 1 }: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  const clamp = (n: number) => Math.max(min, Math.min(max, n))
  if (money) return <MoneyInput label={label} value={value} allowNegative={min < 0}
    onChange={(n) => onChange(clamp(n ?? 0))} />
  return <TextField label={label} inputMode={step === 1 ? 'numeric' : 'decimal'} value={draft ?? numberText(value)}
    onFocus={(e) => e.target.select()} onBlur={() => setDraft(null)}
    onChange={(text) => {
      setDraft(text)
      const n = parseNumber(text)
      if (n !== null) onChange(clamp(step === 1 ? Math.round(n) : n))
    }} />
}
