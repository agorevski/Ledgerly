import { DatabaseBackup, Info, Keyboard, Plug, SlidersHorizontal, Tags, TriangleAlert, WandSparkles } from 'lucide-react'
import { lazy, Suspense, useEffect } from 'react'
import { href, SubNav, useRoute } from '@/app'
import { keys } from '@/app/shortcuts'
import { isActive } from '@/app/sync'
import { useLedger } from '@/core/store'
import { Card } from '@/ui'
import { version } from '../../../package.json'
import { Categories } from './Categories'
import { DataSettings, useBackupAge } from './Data'
import { General } from './General'
import { bankState, privacyText } from './logic'
import { Rules } from './Rules'
import './settings.css'
import { useProvidersOf } from '@/app/providers'

/** Loaded only when opened. */
// eslint-disable-next-line no-restricted-imports -- Integrations is a settings section, kept apart so it loads only when opened.
const Integrations = lazy(() => import('../integrations/Integrations'))

const SHORTCUTS: { title: string; items: [string[], string][] }[] = [
  { title: 'Anywhere', items: [
    [[keys('K')], 'Search pages, accounts and transactions'],
    [['N'], 'Add a transaction'],
    [[keys('Z')], 'Undo the last change'],
    [[keys('Y'), keys('Shift Z')], 'Redo'],
    [['Esc'], 'Close the open window or menu'],
  ] },
  { title: 'Charts, menus and calendars', items: [
    [['Tab'], 'Move to the next control or chart'],
    [['←', '→', '↑', '↓'], 'Move between bars, days and options'],
    [['Home', 'End'], 'Jump to the first or last item'],
    [['Enter'], 'Open the selected item'],
  ] },
]

function Shortcuts() {
  return (
    <>
      {SHORTCUTS.map((g) => (
        <Card key={g.title} title={g.title}>
          <dl className="st-keys">
            {g.items.map(([list, text]) => <div key={text}><dt>{text}</dt><dd>{list.map((k) => <kbd key={k}>{k}</kbd>)}</dd></div>)}
          </dl>
        </Card>
      ))}
    </>
  )
}

function About() {
  const connections = useLedger((s) => s.connections)
  const state = bankState(connections)
  const bank = privacyText(state, useProvidersOf(state === 'connected' ? connections.filter(isActive) : connections))
  return (
    <>
      <Card title="Your data and privacy">
        <ul className="st-points">
          <li><b>Your ledger is stored on this device.</b> Everything in it is kept in this browser. Ledgerly has no online account, runs no server on the internet and does not track you.</li>
          <li><b>{bank.title}</b> {bank.text} <a className="link" href={href('settings', ['integrations'])}>{bank.link}</a></li>
          <li><b>It is not encrypted by Ledgerly.</b> Anyone who can use this browser profile can read it. Lock your device, and turn on disk encryption if you can.</li>
          <li><b>Clearing browser data deletes it.</b> Without a backup it cannot be recovered. <a className="link" href={href('settings', ['data'])}>Download a backup</a> regularly.</li>
          <li><b>Other browsers and devices do not see it.</b> To move, download a backup here and restore it there.</li>
        </ul>
      </Card>
      <Card title="About Ledgerly">
        <p className="text-2">Private personal finance that works offline. Only automatic bank updates, if you turn them on, need the internet. Forecasts and projections are estimates based on what you enter, not financial advice.</p>
        <dl className="st-facts"><div><dt>Version</dt><dd>{version}</dd></div></dl>
      </Card>
    </>
  )
}

const SECTIONS = [
  { id: 'general', label: 'General', icon: SlidersHorizontal, Page: General, text: 'Your profile, region and how Ledgerly looks.' },
  { id: 'categories', label: 'Categories', icon: Tags, Page: Categories, text: 'How income and spending are grouped.' },
  { id: 'rules', label: 'Payee rules', icon: WandSparkles, Page: Rules, text: 'Sort new and imported transactions automatically.' },
  { id: 'integrations', label: 'Integrations', icon: Plug, Page: Integrations, text: 'Where your data comes from: files, and optional automatic updates.' },
  { id: 'data', label: 'Data and backup', icon: DatabaseBackup, Page: DataSettings, text: 'Keep a copy, move your data or start over.' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard, Page: Shortcuts, text: 'Work without the mouse.' },
  { id: 'about', label: 'About and privacy', icon: Info, Page: About, text: 'Where your data lives and what that means.' },
]

export default function SettingsPage() {
  const { path } = useRoute()
  const current = SECTIONS.find((s) => s.id === path[0]) ?? SECTIONS[0]
  const backup = useBackupAge()
  const isSample = useLedger((s) => s.settings.isSample)
  const some = useLedger((s) => s.transactions.length > 0)
  const remind = !isSample && some && current.id !== 'data' && (backup.days === null || backup.days >= 30)
  useEffect(() => { window.scrollTo(0, 0) }, [current.id])
  return (
    <div className="page st-page">
      <div className="with-subnav">
        <SubNav label="Settings" current={current.id} groups={[{ items: SECTIONS.map((s) => ({ id: s.id, label: s.label, icon: s.icon, href: href('settings', [s.id]) })) }]} />
        <div className="st-content">
          <header className="page-head"><div><h2>{current.label}</h2><p>{current.text}</p></div></header>
          <div className="stack">
            {remind && (
              <a className="st-status is-warning" href={href('settings', ['data'])}>
                <TriangleAlert size={18} aria-hidden /><span>{backup.days === null ? 'You have no backup yet.' : `Your last backup was ${backup.days} days ago.`} <b>Back up now</b></span>
              </a>
            )}
            <Suspense fallback={<p className="text-3" role="status">Loading…</p>}><current.Page key={current.id} /></Suspense>
          </div>
        </div>
      </div>
    </div>
  )
}
