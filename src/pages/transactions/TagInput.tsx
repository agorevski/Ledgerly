import { X } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { Field } from '@/ui'
import { mergeTags } from './form'

/** `text` is what has been typed but not added; the owner merges it on save so it is never lost. */
export function TagInput({ tags, text, known, onChange }: {
  tags: string[]
  text: string
  known: string[]
  onChange: (patch: { tags?: string[]; tagText?: string }) => void
}) {
  const add = (t: string) => onChange({ tags: mergeTags(tags, t), tagText: '' })
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && text.trim()) { e.preventDefault(); add(text) }
    else if (e.key === 'Backspace' && !text && tags.length) onChange({ tags: tags.slice(0, -1) })
  }
  const q = text.trim().toLowerCase()
  const shown = known.filter((k) => !tags.includes(k) && k.toLowerCase().includes(q)).slice(0, 6)
  return (
    <div>
      <Field label="Tags">
        {(a) => (
          <span className="input tx-tags-input">
            {tags.map((t) => (
              <span key={t} className="tx-tag">
                {t}
                <button type="button" aria-label={`Remove tag ${t}`} onClick={() => onChange({ tags: tags.filter((x) => x !== t) })}><X size={13} aria-hidden /></button>
              </span>
            ))}
            <input
              {...a} type="text" autoComplete="off" maxLength={200} placeholder={tags.length ? '' : 'Type a tag and press Enter'} value={text} onKeyDown={onKeyDown}
              onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : onChange({ tagText: e.target.value }))}
            />
          </span>
        )}
      </Field>
      {shown.length > 0 && (
        <div className="tx-tag-ideas" role="group" aria-label="Tags you have used">
          {shown.map((t) => <button key={t} type="button" className="tx-tag is-idea" aria-label={`Add tag ${t}`} onClick={() => add(t)}>{t}</button>)}
        </div>
      )}
    </div>
  )
}
