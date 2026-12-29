import { describe, expect, it } from 'vitest'
import type { Account } from '@/core/types'
import { toAccount, type AccountForm } from './logic'

describe('toAccount', () => {
  const card: Account = {
    id: 'c', name: 'Card', kind: 'credit', institution: 'Bank', color: '#d67b2a', openingBalance: -5000, openingDate: '2026-01-01',
    apr: 19.9, minPayment: 2500, creditLimit: 500000, dueDay: 15, reconciledThrough: '2026-05-31', notes: 'Travel', archived: true, order: 3,
    institutionId: 'inst', currency: 'EUR', primarySource: 'conn', valuations: [{ date: '2026-01-01', value: 1 }],
  }
  const form: AccountForm = {
    kind: 'credit', name: 'Card', institution: 'Bank', color: '#d67b2a', opening: 5000, date: '2026-01-01',
    apr: 19.9, minimum: 2500, limit: 500000, dueDay: 15, tax: '', notes: 'Travel',
  }
  const fresh = { id: 'new', order: 9 }

  it('keeps every field, including ones the dialog does not know about', () => {
    const future = { ...card, futureField: 'kept' } as Account
    expect(toAccount(form, future, fresh)).toEqual(future)
  })

  it('drops fields that do not apply to the new kind', () => {
    const row = toAccount({ ...form, kind: 'loan', notes: ' ' }, card, fresh)
    expect(row).not.toHaveProperty('creditLimit')
    expect(row).not.toHaveProperty('notes')
    expect(row).toMatchObject({ kind: 'loan', apr: 19.9, minPayment: 2500, dueDay: 15, institutionId: 'inst' })
  })
})
