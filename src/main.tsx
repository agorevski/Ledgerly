import '@fontsource-variable/geist/index.css'
import './styles/tokens.css'
import './styles/base.css'
import './ui/ui.css'
import './app/app.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { registerPWA } from './app/pwa'
import { useLedger } from './core/store'
import { registerProvider } from './integrations/core'

registerProvider('manual', async () => (await import('./integrations/providers/manual')).createManualProvider())

const root = createRoot(document.getElementById('root')!)

useLedger.getState().load().then(
  () => root.render(<StrictMode><App /></StrictMode>),
  (e: unknown) =>
    root.render(
      <div className="fatal" role="alert">
        <h1>Ledgerly can’t open its storage</h1>
        <p>Your browser refused access to the local database. Private windows and strict settings can cause this. Your data has not been changed.</p>
        <p className="error-detail">{e instanceof Error ? e.message : String(e)}</p>
        <button type="button" className="btn btn-primary btn-md" onClick={() => location.reload()}>Try again</button>
      </div>,
    ),
)
registerPWA()
