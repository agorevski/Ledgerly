import type { Account, Budget, Category, Goal, LedgerData, Recurring, Transaction } from '@/core/types'

/** Test data builders. Not exported from the engine index. */
let n = 0
const id = () => `id${++n}`
export const account = (a: Partial<Account> & Pick<Account, 'id' | 'kind'>): Account => ({
  name: a.id, institution: '', color: '#000', openingBalance: 0, openingDate: '2025-01-01', archived: false, order: 0, ...a,
})
export const tx = (t: Partial<Transaction> & Pick<Transaction, 'date' | 'amount'>): Transaction => ({
  id: id(), type: 'expense', accountId: 'chk', payee: 'Shop', tags: [], status: 'cleared', createdAt: n, ...t,
})
export const rec = (r: Partial<Recurring> & Pick<Recurring, 'id' | 'startDate'>): Recurring => ({
  name: r.id, type: 'expense', amount: 1000, accountId: 'chk', frequency: 'monthly', nextDate: r.startDate,
  autopay: false, isSubscription: false, paused: false, ...r,
})
export const budget = (b: Partial<Budget>): Budget => ({ id: id(), categoryId: 'food', amount: 10000, period: 'monthly', rollover: false, startMonth: '2026-01', ...b })
export const goal = (g: Partial<Goal>): Goal => ({
  id: id(), name: 'Trip', target: 100000, startingAmount: 0, startDate: '2026-01-01', monthly: 10000, scene: 'japan', contributions: [], archived: false, order: 0, ...g,
})
const cat = (cid: string, kind: Category['kind'] = 'expense'): Category => ({ id: cid, name: cid, kind, icon: '', color: '' })
export const ledger = (d: Partial<LedgerData> = {}): LedgerData => ({
  accounts: [account({ id: 'chk', kind: 'checking' }), account({ id: 'sav', kind: 'savings' }), account({ id: 'card', kind: 'credit' }), account({ id: 'loan', kind: 'loan' })],
  categories: [cat('food'), cat('home'), cat('pay', 'income')],
  transactions: [], recurring: [], budgets: [], goals: [], holdings: [], trades: [], reminders: [], rules: [], scenarios: [],
  settings: {
    id: 'settings', name: '', currency: 'USD', locale: 'en-US', theme: 'system', accent: 'green', density: 'comfortable', privacy: false,
    sidebarCollapsed: false, weekStart: 0, widgets: [], dismissed: [], onboarded: true, isSample: false,
  },
  ...d,
})
