import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useLedger } from '@/core/store'
import { Button } from './controls'
import { Dialog } from './layers'
import { Masked } from './masked'

export interface ToastOptions {
  message: string
  tone?: 'success' | 'error' | 'info'
  action?: { label: string; onClick: () => void }
  /** Milliseconds; Infinity keeps it until dismissed. Default 6000. */
  duration?: number
  /** A new toast with the same id replaces the old one. */
  id?: string
}
interface ToastItem extends ToastOptions { id: string; key: number }

const useToasts = create<{ list: ToastItem[] }>(() => ({ list: [] }))
let count = 0

export const dismissToast = (id: string) => useToasts.setState((s) => ({ list: s.list.filter((t) => t.id !== id) }))
export const toast = (options: ToastOptions | string): string => {
  const o = typeof options === 'string' ? { message: options } : options
  const key = ++count
  const id = o.id ?? `toast-${key}`
  useToasts.setState((s) => ({ list: [...s.list.filter((t) => t.id !== id), { ...o, id, key }].slice(-3) }))
  return id
}

/** Call right after commit(). Undo reverts that commit, unless something newer has been changed since. */
export const toastUndo = (message: string) => {
  const batch = useLedger.getState().past.at(-1)
  return toast({
    id: 'history', message,
    action: {
      label: 'Undo',
      onClick: () => {
        const s = useLedger.getState()
        if (batch && s.past.at(-1) === batch) {
          s.undo()
          toast({ id: 'history', message: 'Undone' })
        } else toast({ message: 'You have made other changes since. Undo those first.', tone: 'info' })
      },
    },
  })
}

function ToastCard({ item }: { item: ToastItem }) {
  const [paused, setPaused] = useState(false)
  const { id, key, message, tone = 'success', action, duration = tone === 'error' ? 10000 : 6000 } = item
  useEffect(() => {
    if (paused || !Number.isFinite(duration)) return
    const t = setTimeout(() => dismissToast(id), duration)
    return () => clearTimeout(t)
  }, [id, key, paused, duration])
  const Glyph = tone === 'error' ? CircleAlert : tone === 'info' ? Info : CircleCheck
  return (
    <div
      className={`toast toast-${tone}`} onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
    >
      <Glyph size={18} aria-hidden />
      <span className="grow"><Masked>{message}</Masked></span>
      {action && <button type="button" className="toast-action" onClick={() => { dismissToast(id); action.onClick() }}>{action.label}</button>}
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismissToast(id)}><X size={16} /></button>
    </div>
  )
}

export interface ConfirmOptions {
  title: string
  message?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'default'
}
const useConfirm = create<{ current: (ConfirmOptions & { resolve: (ok: boolean) => void }) | null }>(() => ({ current: null }))

/** Resolves true when confirmed; false on cancel, Escape or a backdrop click. */
export const confirm = (options: ConfirmOptions): Promise<boolean> =>
  new Promise((resolve) => {
    useConfirm.getState().current?.resolve(false)
    useConfirm.setState({ current: { ...options, resolve } })
  })

/** Mounted once by the shell. */
export function UIHost() {
  const list = useToasts((s) => s.list)
  const c = useConfirm((s) => s.current)
  const settle = (ok: boolean) => { useConfirm.setState({ current: null }); c?.resolve(ok) }
  return (
    <>
      <Dialog
        open={!!c} onClose={() => settle(false)} title={c?.title ?? ''} size="sm"
        footer={
          <>
            <span className="grow" />
            <Button onClick={() => settle(false)}>{c?.cancelLabel ?? 'Cancel'}</Button>
            <Button variant={c?.tone === 'danger' ? 'danger' : 'primary'} onClick={() => settle(true)}>{c?.confirmLabel ?? 'Confirm'}</Button>
          </>
        }
      >
        {c?.message && <p className="text-2"><Masked>{c.message}</Masked></p>}
      </Dialog>
      {createPortal(
        <div className="toasts" role="status" aria-live="polite">{list.map((t) => <ToastCard key={t.key} item={t} />)}</div>,
        document.body,
      )}
    </>
  )
}
