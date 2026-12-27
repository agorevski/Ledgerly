import type { Category } from '@/core/types'

const expense = (id: string, name: string, icon: string, color: string): Category => ({ id, name, kind: 'expense', icon, color })
const income = (id: string, name: string, icon: string, color: string): Category => ({ id, name, kind: 'income', icon, color })

/** Ids are stable: backups, sample data and rules refer to them. */
const DEFAULTS: readonly Category[] = [
  expense('housing', 'Housing', 'house', '#3b74d8'),
  expense('groceries', 'Groceries', 'shopping-basket', '#109c6c'),
  expense('dining', 'Dining', 'utensils', '#d67b2a'),
  expense('utilities', 'Utilities', 'zap', '#b98d14'),
  expense('transport', 'Transport', 'car', '#1b95a8'),
  expense('shopping', 'Shopping', 'shopping-bag', '#d4557d'),
  expense('subscriptions', 'Subscriptions', 'repeat', '#8a5fd3'),
  expense('entertainment', 'Entertainment', 'clapperboard', '#c653b5'),
  expense('health', 'Health', 'heart-pulse', '#d9534f'),
  expense('insurance', 'Insurance', 'shield', '#5b7fa6'),
  expense('travel', 'Travel', 'plane', '#2f8fd0'),
  expense('personal', 'Personal care', 'sparkles', '#a8709a'),
  expense('pets', 'Pets', 'paw-print', '#a9743f'),
  expense('gifts', 'Gifts & donations', 'gift', '#e0685a'),
  expense('education', 'Education', 'graduation-cap', '#6673d6'),
  expense('interest-fees', 'Interest & fees', 'landmark', '#7d8590'),
  expense('taxes', 'Taxes', 'receipt', '#8f7f5c'),
  expense('other', 'Other', 'ellipsis', '#88868f'),
  income('salary', 'Salary', 'briefcase', '#109c6c'),
  income('freelance', 'Freelance', 'laptop', '#3b8fc4'),
  income('interest-income', 'Interest', 'percent', '#b98d14'),
  income('dividends', 'Dividends', 'trending-up', '#8a5fd3'),
  income('other-income', 'Other income', 'circle-dollar-sign', '#6b9440'),
]

export const defaultCategories = (): Category[] => DEFAULTS.map((c) => ({ ...c }))
