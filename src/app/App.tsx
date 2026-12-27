import { CloudAlert } from 'lucide-react'
import { Component, lazy, Suspense, useEffect, useRef, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react'
import { hasUnsavedChanges, useLedger } from '@/core/store'
import { Button, EmptyState, toast, UIHost } from '@/ui'
import { useAppearance } from './appearance'
import { CommandPalette } from './CommandPalette'
import { Header } from './Header'
import { useToday } from './hooks'
import { postDueAutopay } from './integrations'
import { PAGES } from './nav'
import { Onboarding } from './Onboarding'
import { requestPersistence } from './pwa'
import { ROUTES, useRoute, type RouteId } from './router'
import { useShortcuts } from './shortcuts'
import { Sidebar } from './Sidebar'
import { closeImport, closeTransaction, useUI } from './ui-store'

const modules = import.meta.glob<{ default: ComponentType }>('../pages/*/index.tsx')
const loader = (r: RouteId) => modules[`../pages/${r}/index.tsx`]
const pages = Object.fromEntries(ROUTES.map((r) => [r, lazy(loader(r))])) as Record<RouteId, LazyExoticComponent<ComponentType>>
const loadTransactionDialog = () => import('@/pages/transactions/TransactionDialog')
const loadImportDialog = () => import('@/pages/transactions/ImportDialog')
const TransactionDialog = lazy(loadTransactionDialog)
const ImportDialog = lazy(loadImportDialog)

class ErrorBoundary extends Component<{ children: ReactNode; onClose?: () => void }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError = (error: Error) => ({ error })
  componentDidCatch(error: Error) {
    // A dialog that fails must not leave the app stuck behind it.
    if (this.props.onClose) {
      toast({ tone: 'error', message: `That window could not be opened: ${error.message}` })
      this.props.onClose()
    }
  }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    if (this.props.onClose) return null
    return (
      <div className="page">
        <EmptyState
          icon={<CloudAlert size={22} />} title="This page ran into a problem"
          action={<><Button variant="primary" onClick={() => this.setState({ error: null })}>Try again</Button><Button onClick={() => location.reload()}>Reload Ledgerly</Button></>}
        >
          Your data is safe on this device. <span className="error-detail">{error.message}</span>
        </EmptyState>
      </div>
    )
  }
}

let autopayCheckedOn = ''

export function App() {
  const ready = useLedger((s) => s.ready)
  const onboarded = useLedger((s) => s.settings.onboarded)
  useAppearance()
  return (
    <>
      {ready && (onboarded ? <Shell /> : <Onboarding />)}
      <UIHost />
    </>
  )
}

function Shell() {
  const { route } = useRoute()
  const title = useUI((s) => s.title) ?? PAGES[route].title
  const saveError = useLedger((s) => s.saveError)
  const today = useToday()
  const main = useRef<HTMLElement>(null)
  const shown = useRef(route)
  const Page = pages[route]
  useShortcuts()

  useEffect(() => { document.title = `${title} · Ledgerly` }, [title])
  useEffect(() => {
    if (shown.current === route) return
    shown.current = route
    window.scrollTo(0, 0)
    main.current?.focus({ preventScroll: true })
  }, [route])
  useEffect(() => {
    if (saveError) toast({ id: 'save-error', tone: 'error', message: `Your latest changes are not saved yet. Ledgerly will keep trying, so leave this tab open. ${saveError}` })
  }, [saveError])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (hasUnsavedChanges()) e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])
  useEffect(() => {
    if (autopayCheckedOn === today) return
    autopayCheckedOn = today
    postDueAutopay(today).then(
      (n) => { if (n) toast(`${n} autopay ${n === 1 ? 'payment' : 'payments'} posted`) },
      () => undefined,
    )
  }, [today])
  useEffect(() => {
    void requestPersistence()
    // Fetch the other pages while idle, so that switching is instant.
    const t = setTimeout(() => {
      for (const load of [...ROUTES.map(loader), loadTransactionDialog, loadImportDialog]) load().catch(() => undefined)
    }, 1500)
    return () => clearTimeout(t)
  }, [])

  return (
    <div className="shell">
      <button type="button" className="skip-link" onClick={() => main.current?.focus()}>Skip to content</button>
      <Sidebar />
      <div className="shell-main">
        <Header />
        <main ref={main} tabIndex={-1}>
          <ErrorBoundary key={route}>
            <Suspense fallback={<div className="page page-loading" role="status"><span className="sr-only">Loading</span><i /><i /><i /></div>}><Page /></Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <Overlays />
      <CommandPalette />
    </div>
  )
}

function Overlays() {
  const request = useUI((s) => s.transaction)
  const importing = useUI((s) => s.importing)
  return (
    <>
      {request && <ErrorBoundary onClose={closeTransaction}><Suspense><TransactionDialog {...request} onClose={closeTransaction} /></Suspense></ErrorBoundary>}
      {importing && <ErrorBoundary onClose={closeImport}><Suspense><ImportDialog onClose={closeImport} /></Suspense></ErrorBoundary>}
    </>
  )
}
