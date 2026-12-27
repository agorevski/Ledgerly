import { registerSW } from 'virtual:pwa-register'
import { toast } from '@/ui'

export const registerPWA = () => {
  const update = registerSW({
    onOfflineReady: () => toast('Ledgerly is ready to work offline'),
    onNeedRefresh: () =>
      toast({
        id: 'update', tone: 'info', message: 'A new version of Ledgerly is ready.', duration: Infinity,
        action: { label: 'Update', onClick: () => void update(true) },
      }),
  })
}

/** Asks the browser not to evict the ledger when disk space is low. */
export const requestPersistence = async () => {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist()
  } catch { /* not supported or refused; backups still protect the data */ }
}
