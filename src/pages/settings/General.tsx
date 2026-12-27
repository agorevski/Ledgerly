import { useMemo, useState } from 'react'
import { AppearancePanel, saveSettings } from '@/app'
import { useLedger } from '@/core/store'
import { Card, confirm, Segmented, Select, Switch, TextField, toast } from '@/ui'

const COMMON = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'JPY', 'CHF']
const LOCALES = ['en-US', 'en-GB', 'en-CA', 'en-AU', 'en-IN', 'de-DE', 'de-CH', 'fr-FR', 'es-ES', 'es-MX', 'it-IT', 'nl-NL', 'pt-BR', 'pt-PT', 'sv-SE', 'nb-NO', 'da-DK', 'fi-FI', 'pl-PL', 'cs-CZ', 'tr-TR', 'ja-JP', 'ko-KR', 'zh-CN']
const sample = (currency: string, locale: string) => new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1234.56)

function NameField() {
  const saved = useLedger((s) => s.settings.name)
  const [draft, setDraft] = useState<string | null>(null)
  const save = () => {
    if (draft !== null && draft.trim() !== saved) {
      saveSettings({ name: draft.trim() })
      toast('Name saved')
    }
    setDraft(null)
  }
  return <TextField label="Your name" hint="Used in the greeting and the sidebar." placeholder="Optional" maxLength={60} value={draft ?? saved} onChange={setDraft} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
}

export function General() {
  const { currency, locale, weekStart, privacy } = useLedger((s) => s.settings)
  const currencies = useMemo(() => {
    const names = new Intl.DisplayNames(['en'], { type: 'currency' })
    const option = (c: string, group: string) => ({ value: c, label: names.of(c) ?? c, icon: <span className="text-3 text-sm st-code">{c}</span>, keywords: c, group })
    const all = [...new Set([...Intl.supportedValuesOf('currency'), currency])].filter((c) => !COMMON.includes(c))
    return [...COMMON.map((c) => option(c, 'Common')), ...all.map((c) => option(c, 'All currencies'))]
  }, [currency])
  const locales = useMemo(() => {
    const names = new Intl.DisplayNames(['en'], { type: 'language' })
    return [...new Set([locale, navigator.language, ...LOCALES])].map((l) => ({ value: l, label: names.of(l) ?? l, description: sample(currency, l), keywords: l }))
  }, [locale, currency])
  const changeCurrency = async (next: string) => {
    if (next === currency) return
    const ok = await confirm({
      title: `Show amounts in ${next}?`, confirmLabel: `Use ${next}`,
      message: `This only changes the label. Nothing is converted, so ${sample(currency, locale)} becomes ${sample(next, locale)}.`,
    })
    if (!ok) return
    saveSettings({ currency: next })
    toast(`Amounts now show in ${next}`)
  }
  return (
    <>
      <Card title="Profile and region">
        <div className="form-grid">
          <div className="span"><NameField /></div>
          <Select label="Currency" value={currency} onChange={(c) => void changeCurrency(c)} options={currencies} hint="Changing this relabels your amounts. It does not convert them." />
          <Select label="Number format" value={locale} onChange={(l) => saveSettings({ locale: l })} options={locales} hint={`Amounts look like ${sample(currency, locale)}`} />
          <div className="field">
            <span className="field-label" aria-hidden>Week starts on</span>
            <Segmented label="Week starts on" value={String(weekStart) as '0' | '1'} onChange={(v) => saveSettings({ weekStart: v === '1' ? 1 : 0 })} options={[{ value: '0', label: 'Sunday' }, { value: '1', label: 'Monday' }]} />
          </div>
        </div>
      </Card>
      <Card className="st-appearance"><AppearancePanel /></Card>
      <Card title="Privacy">
        <Switch label="Hide amounts" description="Replaces every amount with dots, for when someone can see your screen. The eye button in the header does the same." checked={privacy} onChange={(v) => saveSettings({ privacy: v })} />
      </Card>
    </>
  )
}
