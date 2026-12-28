import { useId, useRef, useState, type CSSProperties, type ComponentPropsWithRef, type KeyboardEvent, type ReactNode } from 'react'
import { currencySymbol, parseMoney } from '@/core/money'
import { useLedger } from '@/core/store'
import type { Cents } from '@/core/types'
import { Tooltip } from './layers'
import { Masked } from './masked'

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost'
  size?: 'sm' | 'md'
  icon?: ReactNode
  /** Stretch to the container. */
  block?: boolean
}
export function Button({ variant = 'secondary', size = 'md', icon, block, className = '', children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={`btn btn-${variant} btn-${size} ${block ? 'btn-block' : ''} ${className}`} {...rest}>
      {icon}
      {children != null && <span className="truncate"><Masked>{children}</Masked></span>}
    </button>
  )
}

export interface IconButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'aria-label' | 'children'> {
  /** Accessible name, also shown as a tooltip. */
  label: string
  icon: ReactNode
  variant?: 'ghost' | 'outline'
  size?: 'sm' | 'md'
  shortcut?: string
}
export function IconButton({ label, icon, variant = 'ghost', size = 'md', shortcut, className = '', type = 'button', ...rest }: IconButtonProps) {
  return (
    <Tooltip describe={false} disabled={rest['aria-expanded'] === true} label={<>{label}{shortcut && <kbd>{shortcut}</kbd>}</>}>
      <button type={type} aria-label={label} className={`icon-btn icon-btn-${size} ${variant === 'outline' ? 'is-outline' : ''} ${className}`} {...rest}>
        {icon}
      </button>
    </Tooltip>
  )
}

export interface SegmentedProps<T extends string> {
  value: T
  onChange: (value: T) => void
  options: { value: T; label: ReactNode; icon?: ReactNode; ariaLabel?: string; disabled?: boolean }[]
  /** Accessible name of the group. */
  label: string
  size?: 'sm' | 'md'
  block?: boolean
  className?: string
}
export function Segmented<T extends string>({ value, onChange, options, label, size = 'md', block, className = '' }: SegmentedProps<T>) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const usable = options.filter((o) => !o.disabled)
    const next = usable[(usable.findIndex((o) => o.value === value) + step + usable.length) % usable.length]
    onChange(next.value)
    e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')[options.indexOf(next)]?.focus()
  }
  const current = options.some((o) => o.value === value)
  return (
    <div role="radiogroup" aria-label={label} className={`segmented segmented-${size} ${block ? 'is-block' : ''} ${className}`} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={o.value === value} aria-label={o.ariaLabel} disabled={o.disabled}
          tabIndex={o.value === value || (!current && i === 0) ? 0 : -1} onClick={() => onChange(o.value)}
        >
          {o.icon}<Masked>{o.label}</Masked>
        </button>
      ))}
    </div>
  )
}

export function Switch({ checked, onChange, label, hideLabel, description, disabled }: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  hideLabel?: boolean
  description?: ReactNode
  disabled?: boolean
}) {
  const id = useId()
  const control = (
    <button
      type="button" role="switch" id={id} aria-checked={checked} aria-label={hideLabel ? label : undefined}
      aria-describedby={description ? `${id}d` : undefined} className="switch" disabled={disabled} onClick={() => onChange(!checked)}
    ><span /></button>
  )
  if (hideLabel) return control
  return (
    <div className="switch-row">
      <div>
        <label htmlFor={id}>{label}</label>
        {description && <div id={`${id}d`} className="hint"><Masked>{description}</Masked></div>}
      </div>
      {control}
    </div>
  )
}

export function Checkbox({ checked, onChange, label, hideLabel, indeterminate, disabled, className = '' }: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: ReactNode
  hideLabel?: boolean
  indeterminate?: boolean
  disabled?: boolean
  className?: string
}) {
  return (
    <label className={`checkbox ${className}`}>
      <input
        type="checkbox" checked={checked} disabled={disabled}
        ref={(el) => { if (el) el.indeterminate = !!indeterminate && !checked }}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={hideLabel ? 'sr-only' : ''}><Masked>{label}</Masked></span>
    </label>
  )
}

export function Slider({ value, onChange, min, max, step = 1, label, color, valueText, disabled }: {
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step?: number
  /** Accessible name. Put a visible label next to it with FieldRow. */
  label: string
  color?: string
  /** Read out instead of the raw number, e.g. "60 months". */
  valueText?: string
  disabled?: boolean
}) {
  const fill = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0
  return (
    <input
      type="range" className="slider" min={min} max={max} step={step} value={value} disabled={disabled}
      aria-label={label} aria-valuetext={valueText} onChange={(e) => onChange(Number(e.target.value))}
      style={{ '--fill': fill, ...(color ? { '--c': color } : {}) } as CSSProperties}
    />
  )
}

export interface FieldProps {
  label: ReactNode
  hideLabel?: boolean
  hint?: ReactNode
  error?: string | null
  className?: string
}

/** Label, hint and error around one control. The render prop receives the ids to wire up. */
export function Field({ label, hideLabel, hint, error, className = '', children }: FieldProps & {
  children: (a: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode
}) {
  const id = useId()
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'field-label'}>{label}</label>
      {children({ id, 'aria-describedby': error || hint ? `${id}h` : undefined, 'aria-invalid': error ? true : undefined })}
      {(error || hint) && <div id={`${id}h`} className={error ? 'field-error' : 'hint'} role={error ? 'alert' : undefined}><Masked>{error || hint}</Masked></div>}
    </div>
  )
}

/** Label on the left, control or value on the right, as in the simulator cards. */
export function FieldRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="field-row"><span><Masked>{label}</Masked></span><Masked>{children}</Masked></div>
}

type Native = Omit<ComponentPropsWithRef<'input'>, 'value' | 'onChange' | 'prefix' | 'className' | 'size'>

export interface TextFieldProps extends Native, FieldProps {
  value: string
  onChange: (value: string) => void
  /** Leading content: an icon, avatar or symbol. */
  prefix?: ReactNode
  suffix?: ReactNode
}
export function TextField({ label, hideLabel, hint, error, className, value, onChange, prefix, suffix, ...rest }: TextFieldProps) {
  return (
    <Field {...{ label, hideLabel, hint, error, className }}>
      {(a) => (
        <span className="input">
          {prefix && <span className="input-affix">{prefix}</span>}
          <input type="text" autoComplete="off" {...rest} {...a} value={value} onChange={(e) => onChange(e.target.value)} />
          {suffix && <span className="input-affix">{suffix}</span>}
        </span>
      )}
    </Field>
  )
}

export function TextArea({ label, hideLabel, hint, error, className, value, onChange, rows = 3, placeholder }: FieldProps & {
  value: string
  onChange: (value: string) => void
  rows?: number
  placeholder?: string
}) {
  return (
    <Field {...{ label, hideLabel, hint, error, className }}>
      {(a) => <span className="input is-area"><textarea {...a} rows={rows} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} /></span>}
    </Field>
  )
}

const centsText = (c: Cents | null) => (c === null ? '' : (c / 100).toFixed(2))

export interface MoneyInputProps extends Omit<Native, 'min' | 'max' | 'ref'>, FieldProps {
  value: Cents | null
  /** Fires on every keystroke; null while empty or not a number. */
  onChange: (value: Cents | null) => void
  allowNegative?: boolean
  /** 'hero' is the large centred amount of the transaction dialog. */
  size?: 'md' | 'hero'
  /** Shown before the currency symbol, e.g. "+" or "−". */
  sign?: string
  tone?: 'positive' | 'negative'
}
export function MoneyInput({
  label, hideLabel, hint, error, className, value, onChange, allowNegative, size = 'md', sign, tone, onFocus, onBlur, ...rest
}: MoneyInputProps) {
  // The raw text is kept only while editing, so typing is never reformatted under the caret.
  const [draft, setDraft] = useState<string | null>(null)
  const privacy = useLedger((s) => s.settings.privacy)
  useLedger((s) => s.settings.currency)
  const text = draft ?? centsText(value)
  const input = useRef<HTMLInputElement>(null)
  return (
    <Field {...{ label, hideLabel, hint, error, className }}>
      {(a) => (
        <span
          className={`${size === 'hero' ? 'money-hero' : 'input'} ${tone ? `is-${tone}` : ''} ${privacy && draft === null && value ? 'is-private' : ''}`}
          onClick={(e) => { if (e.target !== input.current) input.current?.focus() }}
        >
          <span className="input-affix" aria-hidden>{sign}{currencySymbol()}</span>
          <input
            inputMode={allowNegative ? 'text' : 'decimal'} autoComplete="off" placeholder="0.00" {...rest} {...a} ref={input} type="text" value={text}
            style={size === 'hero' ? { width: `${Math.max(text.length || 4, 1) + 0.3}ch` } : undefined}
            onFocus={(e) => { setDraft(centsText(value)); if (value) e.currentTarget.select(); onFocus?.(e) }}
            onBlur={(e) => { setDraft(null); onBlur?.(e) }}
            onChange={(e) => {
              const t = allowNegative ? e.target.value : e.target.value.replace(/[-−()]/g, '')
              setDraft(t)
              onChange(parseMoney(t))
            }}
          />
        </span>
      )}
    </Field>
  )
}
