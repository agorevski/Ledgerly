import { registerProvider } from '@/integrations/core'
import { createSecondProvider } from './second-provider'

// All that a new provider needs: its registration, before the app starts.
const second = createSecondProvider()
registerProvider('hub', async () => second.provider)
Object.assign(window, { second })
void import('../../../main')
