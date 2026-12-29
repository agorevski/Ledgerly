import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { expect, test, vi } from 'vitest'
import { put, useLedger } from '@/core/store'
import { toast, toastUndo } from '@/ui'
import { save } from './save'

vi.mock('@/ui', () => ({ toast: vi.fn(), toastUndo: vi.fn() }))

const rule = { id: 'r', match: 'shell', categoryId: 'c' }

test('offers Undo only once the change is stored', async () => {
  await useLedger.getState().load()
  const done = save('Add rule', [put('rules', rule)], { undo: 'Rule added' })
  expect(toastUndo).not.toHaveBeenCalled()
  await done
  expect(toastUndo).toHaveBeenCalledWith('Rule added')
})

test('reports a failed save instead of offering Undo', async () => {
  vi.mocked(toastUndo).mockClear()
  vi.spyOn(Dexie.prototype, 'transaction').mockImplementationOnce((() => Promise.reject(new Error('quota'))) as never)
  await save('Edit rule', [put('rules', { ...rule, match: 'x' })], { undo: 'Rule saved' })
  expect(toastUndo).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error' }))
})
