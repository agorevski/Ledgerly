import type { ConnectAdvice, ProviderSetup, ProviderWording, SetupForm, SetupView } from '@/integrations/core'
import type { PlaidProvider } from './provider'

/** Everything the integrations screen says about Plaid and the local service. */

export const wording: ProviderWording = {
  signIn: 'A window from the local service opens. You sign in with Plaid or your bank there. Ledgerly never sees your bank password.',
  disconnect: 'The connection is ended at Plaid, which also ends any monthly charge for it. If it was made on the free trial, this does not give a connection back.',
  leave: 'If you cannot start the service, Ledgerly can stop using this connection. It then still exists at Plaid, which may keep charging for it.',
  refresh: 'Plaid normally checks the bank one to four times a day. This asks it to check now. On paid plans, Plaid charges for each request.',
}

const PAIR_AGAIN = 'Pair Ledgerly with the local service again. Pairing is safer now, so earlier pairings have ended. Update the service, start it, and enter its new code under Settings, Integrations.'

const details: ProviderSetup['details'] = [
  { title: 'What turning this on shares, and with whom', points: [
    'Plaid, a company in the United States, receives the sign-in or permission you give, and your account details, balances, transactions and investments from each bank you connect. Its own privacy policy applies.',
    'Plaid sends that data to the local service on this computer, which passes it to Ledgerly. Nothing is sent to the makers of Ledgerly.',
    'What you enter yourself, or import from files, is never sent to Plaid.',
  ] },
  { title: 'What it can cost', points: [
    'You use your own Plaid account. Its free trial allows 10 connections in total. Removing one does not give it back.',
    'After the trial, Plaid may charge you each month for every connection until you disconnect it. Check your plan in the Plaid Dashboard.',
    'Plaid’s Sandbox, with made-up data, is free.',
  ] },
]

const SANDBOX: ConnectAdvice = { note: 'Sandbox is on: only Plaid’s test institutions and made-up data. This does not use up a connection.' }
const PRODUCTION: ConnectAdvice = {
  warning: {
    title: 'This creates a real connection at Plaid', agree: 'I understand and want to connect',
    points: [
      'The free trial allows 10 connections in total. Disconnecting later does not give one back.',
      'On a paid plan, Plaid may charge you for it every month until you disconnect it here.',
      'Plaid receives your account details, balances and transactions from the bank.',
    ],
  },
}

/** The command that starts the service for the address Ledgerly is open at. Addresses the service allows by default need no option. */
export const startCommand = (origin: string) => {
  const known = [5173, 4173].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`])
  return known.includes(origin) ? 'npm start' : `npm start -- --origin ${origin}`
}
const command = (install = '') => `cd server\n${install}${startCommand(globalThis.location?.origin ?? '')}`

export const createPlaidSetup = (plaid: PlaidProvider): ProviderSetup => {
  const form: SetupForm = {
    submit: 'Pair',
    fields: [
      { id: 'code', label: 'Pairing code', placeholder: 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ12', maxLength: 60, hint: 'Copy all 24 characters from the service’s window. The code works once, for 10 minutes. Ledgerly checks with it that the service is the real one.' },
      { id: 'address', label: 'Service address', placeholder: 'http://127.0.0.1:47321', reveal: 'The service uses another port' },
    ],
    async run({ code = '', address = '' }) {
      if (!code.trim()) throw new Error('Enter the code from the service’s window.')
      if (address.trim()) plaid.setServiceUrl(address.trim())
      try { await plaid.pair(code) } catch (e) {
        if ((e as { code?: string }).code !== 'service-unavailable') throw e
        throw new Error('Ledgerly could not reach the service. Check that it is running and was started with the command above, and allow access to this computer if the browser asks.')
      }
      return 'Paired with the local service'
    },
  }
  const steps: SetupView['steps'] = [
    { title: 'Check what you need', text: 'Node 22.18 or later, a Plaid account of your own, and a credential store: macOS Keychain, Windows Credential Manager, or GNOME Keyring or KWallet on Linux.' },
    { title: 'Start the service', text: 'In a terminal, in the folder where you have Ledgerly. Leave the window open.', code: command('npm install\n') },
    { title: 'Pair it with this browser', form },
    { title: 'Enter your Plaid keys', text: 'A button for this appears after pairing. It opens the service’s own page. Never enter keys anywhere in Ledgerly.' },
  ]
  const KEYS_HINT = 'Keys are entered on the service’s own page, which opens in a new window. They stay in the credential store of this computer and never reach Ledgerly.'

  return {
    summary: 'Optional. A small program on this computer can fetch new transactions and balances from your bank through Plaid. Ledgerly is complete without it.',
    details,
    enabled: () => plaid.paired,
    interrupted: () => (!plaid.paired && plaid.pairingOutdated ? PAIR_AGAIN : undefined),
    async inspect({ hasConnections }): Promise<SetupView> {
      if (!plaid.paired) {
        return plaid.pairingOutdated
          ? { ready: false, badge: { tone: 'warning', label: 'Pair again' }, form, message: 'Pairing is safer now: the service has to prove its identity before Ledgerly tells it anything. Earlier pairings have ended. Update the service, start it again, and enter its new code below. Your connections and entries are kept.' }
          : { ready: false, badge: { tone: 'neutral', label: 'Off' }, steps }
      }
      const unpair = {
        label: 'Unpair',
        confirm: {
          title: 'Unpair the local service?', confirmLabel: 'Unpair',
          message: hasConnections ? 'Your connections stay at Plaid and may keep costing money, but they cannot be updated until you pair again. To end them, disconnect each one first.' : 'Ledgerly will no longer contact the service. Your Plaid keys stay in the credential store of this computer until you delete them on the service’s page.',
        },
        // The pairing is forgotten here even when the service is stopped.
        run: () => plaid.unpair().catch(() => undefined),
      }
      const keys = (label: string, primary = false) => ({ label, primary, run: () => plaid.openSetup() })
      const o = await plaid.overview()
      switch (o.state) {
        case 'ready': {
          const sandbox = o.environment === 'sandbox'
          return {
            ready: true, badge: sandbox ? { tone: 'info', label: 'Sandbox, test data' } : { tone: 'positive', label: 'Ready' },
            message: 'The local service is running and has Plaid keys.', hint: KEYS_HINT, actions: [keys('Change Plaid keys'), unpair], advice: sandbox ? SANDBOX : PRODUCTION,
            connections: o.connections.map((c) => ({ id: c.id, name: c.name, note: c.environment === 'sandbox' ? 'Sandbox, test data' : 'Real account' })),
          }
        }
        case 'needs-keys': return { ready: false, badge: { tone: 'warning', label: 'Needs keys' }, message: o.message, hint: KEYS_HINT, actions: [keys('Enter Plaid keys', true), unpair] }
        case 'not-paired': return { ready: false, badge: { tone: 'warning', label: 'Pair again' }, message: 'The service no longer recognises this browser. Enter a new pairing code below.', form, actions: [unpair] }
        case 'unverified': return { ready: false, badge: { tone: 'negative', label: 'Not trusted' }, message: o.message, actions: [unpair] }
        case 'unavailable': return { ready: false, badge: { tone: 'warning', label: 'Not running' }, message: 'Ledgerly keeps working with what it has. Start the service to update your accounts.', code: command(), actions: [unpair] }
      }
    },
  }
}
