import { ArrowLeft, ArchiveRestore, ChevronRight, LoaderCircle, Lock, NotebookPen, Sparkles } from 'lucide-react'
import { lazy, Suspense, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { todayISO } from '@/core/dates'
import { useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'
import type { Restore } from '@/pages/settings/Restore'
import { Button, Select, TextField, toast } from '@/ui'
import { Logo } from './Logo'
import { requestPersistence } from './pwa'
import { href, navigate } from './router'

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'INR', 'JPY', 'CNY', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'BRL', 'MXN', 'ZAR', 'SGD', 'HKD', 'KRW', 'TRY', 'ILS', 'AED']
/** Region to currency, for a sensible first guess. */
const BY_REGION: Record<string, string> = {
  US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', IN: 'INR', JP: 'JPY', CN: 'CNY', CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN',
  CZ: 'CZK', BR: 'BRL', MX: 'MXN', ZA: 'ZAR', SG: 'SGD', HK: 'HKD', KR: 'KRW', TR: 'TRY', IL: 'ILS', AE: 'AED',
  DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR', IE: 'EUR', PT: 'EUR', FI: 'EUR', GR: 'EUR', SK: 'EUR', SI: 'EUR', EE: 'EUR', LV: 'EUR', LT: 'EUR', LU: 'EUR', HR: 'EUR',
}
const locale = navigator.language || 'en-US'

const loadRestore = () => import('@/pages/settings/Restore')
const RestoreDialog = lazy(async () => ({ default: (await loadRestore()).RestoreDialog }))

export function Onboarding() {
  const [step, setStep] = useState<'choose' | 'fresh'>('choose')
  const [busy, setBusy] = useState<'sample' | 'fresh' | 'restore' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [restore, setRestore] = useState<Restore | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const start = async (kind: 'sample' | 'fresh', make: () => Promise<LedgerData>, welcome: string) => {
    setBusy(kind)
    setError(null)
    try {
      const data = await make()
      const { theme, accent, density } = useLedger.getState().settings
      data.settings = { ...data.settings, theme, accent, density }
      navigate(href('dashboard'))
      await useLedger.getState().replaceAll({ ...data, settings: { ...data.settings, onboarded: true } })
      void requestPersistence()
      toast(welcome)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(null)
    }
  }
  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0]
    e.target.value = ''
    if (!chosen) return
    setBusy('restore')
    setError(null)
    try {
      setRestore(await (await loadRestore()).readBackup(chosen))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setBusy(null)
  }

  return (
    <main className="onboarding">
      <div className="onboarding-inner">
        <Logo size={46} />
        {step === 'choose' ? (
          <>
            <h1>Welcome to Ledgerly</h1>
            <p className="onboarding-lead">A calm place for your accounts, budgets and plans. How would you like to begin?</p>
            <div className="card onboarding-options">
              <Option
                icon={<Sparkles size={19} />} tone="accent" title="Explore with sample data" text="A made-up household with two years of history."
                busy={busy === 'sample'} disabled={!!busy}
                onClick={() => void start('sample', async () => (await import('@/data/sample')).createSampleData(todayISO()), 'Sample data is ready. Look around freely.')}
              />
              <Option icon={<NotebookPen size={19} />} tone="info" title="Start fresh" text="Set up your own accounts." disabled={!!busy} onClick={() => { setError(null); setStep('fresh') }} />
              <Option icon={<ArchiveRestore size={19} />} tone="warning" title="Restore a backup" text="Continue from a Ledgerly backup file." busy={busy === 'restore'} disabled={!!busy} onClick={() => file.current?.click()} />
              <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void choose(e)} />
            </div>
          </>
        ) : (
          <FreshForm
            busy={!!busy} onBack={() => setStep('choose')}
            onStart={(name, currency) => void start('fresh', async () => (await import('@/data/starter')).createStarterData(name, currency, locale), 'Your ledger is ready')}
          />
        )}
        {error && <div role="alert" className="onboarding-error">{error}</div>}
        {restore && <Suspense><RestoreDialog restore={restore} onClose={() => setRestore(null)} /></Suspense>}
        <p className="onboarding-foot"><Lock size={15} aria-hidden />What you enter or import stays in this browser. Connecting a bank is optional.</p>
      </div>
    </main>
  )
}

function Option({ icon, tone, title, text, busy, disabled, onClick }: {
  icon: ReactNode; tone: string; title: string; text: string; busy?: boolean; disabled: boolean; onClick: () => void
}) {
  return (
    <button type="button" className="onboarding-option" disabled={disabled} aria-busy={busy} onClick={onClick}>
      <span className={`tile tile-lg tone-${tone}`}>{icon}</span>
      <span className="grow"><b>{title}</b><span className="hint">{text}</span></span>
      {busy ? <LoaderCircle size={18} className="spin" aria-hidden /> : <ChevronRight size={18} aria-hidden />}
    </button>
  )
}

function FreshForm({ busy, onBack, onStart }: { busy: boolean; onBack: () => void; onStart: (name: string, currency: string) => void }) {
  const [name, setName] = useState('')
  const [currency, setCurrency] = useState(() => BY_REGION[new Intl.Locale(locale).maximize().region ?? ''] ?? 'USD')
  const options = useMemo(() => {
    const names = new Intl.DisplayNames(['en'], { type: 'currency' })
    return CURRENCIES.map((c) => ({ value: c, label: names.of(c) ?? c, icon: <span className="text-3 text-sm">{c}</span>, keywords: c }))
  }, [])
  return (
    <>
      <h1>Set up your ledger</h1>
      <p className="onboarding-lead">You can change both of these later in Settings.</p>
      <form onSubmit={(e) => { e.preventDefault(); onStart(name, currency) }}>
        <TextField label="Your name" value={name} onChange={setName} placeholder="Optional" autoComplete="given-name" autoFocus maxLength={60} />
        <Select label="Currency" value={currency} onChange={setCurrency} options={options} />
        <div className="between">
          <Button variant="ghost" icon={<ArrowLeft size={17} />} onClick={onBack}>Back</Button>
          <Button type="submit" variant="primary" disabled={busy}>Create my ledger</Button>
        </div>
      </form>
    </>
  )
}
