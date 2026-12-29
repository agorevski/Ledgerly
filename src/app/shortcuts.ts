import { useEffect } from 'react'
import { useLedger } from '@/core/store'
import { hasOpenLayer, hasOpenModal, toast } from '@/ui'
import { openPalette, openTransaction } from './ui-store'

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent)
/** keys('K') gives "⌘ K" on Apple devices and "Ctrl K" elsewhere. */
export const keys = (key: string) => `${isMac ? '⌘' : 'Ctrl'} ${key}`

const isTyping = (e: KeyboardEvent) => {
  const el = e.composedPath()[0]
  if (!(el instanceof HTMLElement)) return false
  if (el instanceof HTMLInputElement) return !['checkbox', 'radio', 'range', 'button', 'submit', 'file', 'color'].includes(el.type)
  return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable
}

export const runUndo = () => {
  const label = useLedger.getState().undo()
  toast(label ? { id: 'history', message: `Undid: ${label}`, action: { label: 'Redo', onClick: runRedo } } : { message: 'Nothing to undo', tone: 'info' })
}
export const runRedo = () => {
  const label = useLedger.getState().redo()
  toast(label ? { id: 'history', message: `Redid: ${label}` } : { message: 'Nothing to redo', tone: 'info' })
}

export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && key === 'k') {
        e.preventDefault()
        if (!hasOpenModal()) openPalette()
      } else if (isTyping(e) || hasOpenLayer()) return
      else if (mod && (key === 'z' || (key === 'y' && !e.shiftKey))) {
        e.preventDefault()
        if (key === 'y' || e.shiftKey) runRedo()
        else runUndo()
      } else if (!mod && !e.shiftKey && !e.repeat && key === 'n') {
        e.preventDefault()
        openTransaction()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
