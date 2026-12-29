import { toast } from '@/ui'

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** Reports an error that the user cannot fix from where it happened. */
export const failed = (e: unknown) => void toast({ tone: 'error', message: messageOf(e) })
