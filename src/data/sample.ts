import { addDays, addMonths, addMonthsToMonth, daysInMonth, diffDays, monthEnd, monthOf, monthRange, monthStart, monthsBetween, parts, weekday } from '@/core/dates'
import { defaultSettings, emptyData, movement } from '@/core/ledger'
import type { Account, Activity, Budget, Cents, ExposureDimension, ExposureProfile, Goal, Holding, ISODate, ISOMonth, LedgerData, Movement, Recurring, RecurringFields, Transaction, TxBase } from '@/core/types'
import Decimal from 'decimal.js'
import type { EmployerStock } from '@/engine'
import { defaultCategories } from './categories'

const MONTHS_BACK = 24

/** Seeded by a string so each month and category has its own repeatable stream. */
const random = (seed: string) => {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619)
  const next = () => {
    h = (h + 0x6d2b79f5) | 0
    let t = Math.imul(h ^ (h >>> 15), 1 | h)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    between: (lo: number, hi: number) => lo + next() * (hi - lo),
    int: (lo: number, hi: number) => Math.floor(lo + next() * (hi - lo + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
  }
}

type NewTx = Omit<TxBase, 'id' | 'createdAt' | 'status' | 'tags'> & Movement & { tags?: string[] }

/** Payee with a typical price range in dollars. */
type Merchant = readonly [name: string, lo: number, hi: number]
interface Habit {
  key: string
  categoryId: string
  /** Typical monthly total in dollars. */
  total: number
  count: number
  accounts: readonly string[]
  merchants: readonly Merchant[]
  /**
   * Replaces the pattern in the current month. Spending stops after `lastDay`, so with the one-off
   * purchases below, the category reaches its intended budget status by mid-month and stays there.
   */
  current?: { total: number; count: number; lastDay: number }
}

const HABITS: readonly Habit[] = [
  { key: 'groceries', categoryId: 'groceries', total: 610, count: 11, accounts: ['card-everyday', 'card-everyday', 'card-everyday', 'checking'], merchants: [['Greenleaf Market', 28, 85], ['Harvest Wholesale', 70, 130], ['Corner Pantry', 10, 32], ['Sunrise Foods', 30, 75]] },
  { key: 'farm-stand', categoryId: 'groceries', total: 40, count: 3, accounts: ['wallet'], merchants: [['Saturday Farm Stand', 8, 22]] },
  { key: 'restaurants', categoryId: 'dining', total: 365, count: 14, current: { total: 240, count: 10, lastDay: 15 }, accounts: ['card-everyday', 'card-everyday', 'card-travel'], merchants: [['Luca’s Trattoria', 32, 68], ['Noodle Yard', 14, 28], ['Taqueria Sol', 11, 24], ['Bento Corner', 13, 26], ['The Copper Pot', 28, 60], ['Fresh Fork Salads', 12, 18], ['Stone Oven Pizza', 18, 36]] },
  { key: 'coffee', categoryId: 'dining', total: 88, count: 15, accounts: ['card-everyday'], merchants: [['Bluebird Coffee', 4, 8], ['Morning Bakehouse', 5, 11]] },
  { key: 'street-food', categoryId: 'dining', total: 42, count: 4, accounts: ['wallet'], merchants: [['Lunch Truck', 9, 15], ['Ice Cream Stand', 5, 9]] },
  { key: 'fuel', categoryId: 'transport', total: 126, count: 3, accounts: ['card-everyday'], merchants: [['Fuel Stop', 36, 52], ['Roadside Gas', 34, 50]] },
  { key: 'getting-around', categoryId: 'transport', total: 88, count: 9, accounts: ['card-everyday', 'card-travel'], merchants: [['City Transit', 3, 10], ['Metro Parking', 5, 16], ['Hopp Rides', 11, 27]] },
  { key: 'shopping', categoryId: 'shopping', total: 335, count: 8, current: { total: 205, count: 5, lastDay: 14 }, accounts: ['card-everyday', 'card-travel'], merchants: [['Everyday Goods Co.', 14, 60], ['Oak & Loom', 28, 90], ['Parcel & Post Online', 12, 75], ['Threadwell Clothing', 25, 95], ['Page Turner Books', 11, 32]] },
  { key: 'entertainment', categoryId: 'entertainment', total: 92, count: 4, accounts: ['card-travel', 'card-everyday'], merchants: [['Lantern Cinema', 14, 34], ['Pixel Arcade', 12, 30], ['City Museum', 15, 32]], current: { total: 27, count: 2, lastDay: 12 } },
  { key: 'pharmacy', categoryId: 'health', total: 96, count: 3, accounts: ['card-everyday', 'checking'], merchants: [['Wellspring Pharmacy', 9, 34], ['Riverside Clinic', 25, 45]] },
  { key: 'personal', categoryId: 'personal', total: 58, count: 3, accounts: ['card-everyday'], merchants: [['Clip & Comb', 28, 42], ['Fern Apothecary', 9, 26]] },
  { key: 'home', categoryId: 'housing', total: 88, count: 3, accounts: ['card-everyday'], merchants: [['Hearth Hardware', 10, 42], ['Home & Nest', 14, 40]] },
  { key: 'pets', categoryId: 'pets', total: 46, count: 2, accounts: ['card-everyday'], merchants: [['Happy Tails Pet Supply', 18, 34]] },
  { key: 'gifts', categoryId: 'gifts', total: 36, count: 1, accounts: ['card-travel'], merchants: [['Paper Crane Gifts', 20, 45], ['Community Food Bank', 25, 50]] },
]

interface OneOff {
  /** Months relative to the current month. */
  month: number
  day: number
  payee: string
  categoryId: string
  dollars: number
  accountId?: string
  tags?: string[]
  notes?: string
}
const ONE_OFFS: readonly OneOff[] = [
  // These push dining and shopping over budget and entertainment close to it.
  { month: 0, day: 4, payee: 'Riverside Amphitheater', categoryId: 'entertainment', dollars: 112, tags: ['concert'], notes: 'Two tickets, Sam owes me for one' },
  { month: 0, day: 6, payee: 'Ergo Office Furniture', categoryId: 'shopping', dollars: 249, tags: ['home-office'], notes: 'Desk chair, 5-year warranty' },
  { month: 0, day: 8, payee: 'The Copper Pot', categoryId: 'dining', dollars: 238.4, tags: ['birthday'], notes: 'Birthday dinner for Mom, table for six' },
  { month: -1, day: 5, payee: 'Threadwell Clothing', categoryId: 'shopping', dollars: 89, notes: 'Jacket, wrong size' },
  { month: -1, day: 12, payee: 'Threadwell Clothing', categoryId: 'shopping', dollars: -89, tags: ['refund'], notes: 'Jacket returned' },
  { month: -3, day: 11, payee: 'Fairway Auto Care', categoryId: 'transport', dollars: 214.6, tags: ['car'], notes: 'Two tires and alignment' },
  { month: -5, day: 3, payee: 'Skyward Air', categoryId: 'travel', dollars: 412.2, tags: ['vacation'], notes: 'Long weekend at the coast' },
  { month: -5, day: 14, payee: 'Seaglass Inn', categoryId: 'travel', dollars: 486, tags: ['vacation'] },
  { month: -5, day: 16, payee: 'Harborview Grill', categoryId: 'dining', dollars: 84.35, tags: ['vacation'] },
  { month: -6, day: 9, payee: 'Brightpath Courses', categoryId: 'education', dollars: 149, tags: ['work'], notes: 'Data visualization course' },
  { month: -8, day: 17, payee: 'Maple Dental', categoryId: 'health', dollars: 238, accountId: 'checking', notes: 'Filling, after insurance' },
  { month: -9, day: 6, payee: 'Parcel & Post Online', categoryId: 'shopping', dollars: 64.99 },
  { month: -9, day: 15, payee: 'Parcel & Post Online', categoryId: 'shopping', dollars: -64.99, tags: ['refund'], notes: 'Arrived damaged' },
  { month: -10, day: 10, payee: 'Fairway Auto Care', categoryId: 'transport', dollars: 328.75, tags: ['car'], notes: '40k service' },
  { month: -11, day: 19, payee: 'Pinewood Lodge', categoryId: 'travel', dollars: 356, tags: ['vacation'], notes: 'Ski weekend' },
  { month: -2, day: 10, payee: 'Coastline Rail', categoryId: 'travel', dollars: 138.5, tags: ['family'] },
  { month: -2, day: 11, payee: 'Garden Gate B&B', categoryId: 'travel', dollars: 264, tags: ['family'], notes: 'Cousin’s wedding' },
  { month: -13, day: 13, payee: 'Brightpath Courses', categoryId: 'education', dollars: 99, tags: ['work'] },
  { month: -15, day: 8, payee: 'Oak & Loom', categoryId: 'shopping', dollars: 139 },
  { month: -15, day: 21, payee: 'Oak & Loom', categoryId: 'shopping', dollars: -42, tags: ['refund'], notes: 'Price adjustment' },
  { month: -16, day: 4, payee: 'Skyward Air', categoryId: 'travel', dollars: 386.4, tags: ['vacation'] },
  { month: -16, day: 15, payee: 'Lakeside Cabins', categoryId: 'travel', dollars: 540, tags: ['vacation'], notes: 'Four nights with the family' },
  { month: -20, day: 18, payee: 'Fairway Auto Care', categoryId: 'transport', dollars: 186.3, tags: ['car'] },
  { month: -21, day: 9, payee: 'Seaglass Inn', categoryId: 'travel', dollars: 312, tags: ['vacation'] },
]

/** Price path in dollars from the first to the last month; seeded wobble pinned at both ends. */
const FUNDS = [
  { id: 'h-ustm', accountId: 'brokerage', symbol: 'USTM', name: 'US Total Market ETF', assetClass: 'us-stock', color: '#3b74d8', from: 212, to: 262, wobble: 0.028, dividend: 0.013, start: 0.52, buy: 0.6 },
  { id: 'h-intx', accountId: 'brokerage', symbol: 'INTX', name: 'International Stock ETF', assetClass: 'intl-stock', color: '#109c6c', from: 58, to: 66.4, wobble: 0.03, dividend: 0.028, start: 0.22, buy: 0.25 },
  { id: 'h-agbd', accountId: 'brokerage', symbol: 'AGBD', name: 'Aggregate Bond ETF', assetClass: 'bond', color: '#b98d14', from: 72.5, to: 74.8, wobble: 0.008, dividend: 0.036, start: 0.16, buy: 0.15 },
  { id: 'h-nvtc', accountId: 'brokerage', symbol: 'NVTC', name: 'Novatech Systems', assetClass: 'us-stock', color: '#8a5fd3', from: 84, to: 121, wobble: 0.07, dividend: 0, start: 0.1, buy: 0 },
  { id: 'h-tr55', accountId: 'roth', symbol: 'TR55', name: 'Target Retirement 2055 Fund', assetClass: 'us-stock', color: '#d67b2a', from: 46, to: 55.2, wobble: 0.024, dividend: 0.019, start: 0.82, buy: 0.85 },
  { id: 'h-reix', accountId: 'roth', symbol: 'REIX', name: 'Real Estate Index Fund', assetClass: 'real-estate', color: '#1b95a8', from: 88, to: 93.5, wobble: 0.03, dividend: 0.037, start: 0.18, buy: 0.15 },
] as const

/** A workplace plan that buys shares straight from pay, so it is recorded as investment activity. Prices are for shares after the split. */
const PLAN = [
  { id: 'h-ix50', symbol: 'IX50', name: 'Large Company Index Fund', color: '#3b74d8', from: 41, to: 52.3, wobble: 0.026, dividend: 0.014, monthly: 250, source: 'employee-traditional' },
  { id: 'h-bwds', symbol: 'BWDS', name: 'Brightwater Design', color: '#c653b5', from: 27, to: 34.6, wobble: 0.06, dividend: 0, monthly: 125, source: 'employer-match' },
] as const

type Weights = Record<string, number>
const profile = (weights: Partial<Record<ExposureDimension, Weights>>, companies?: Weights, expenseRatio?: number): ExposureProfile => {
  const rows = (w: Weights) => Object.entries(w).map(([key, weight]) => ({ key, weight }))
  return {
    source: 'sample', weights: Object.fromEntries(Object.entries(weights).map(([d, w]) => [d, rows(w)])),
    ...(companies ? { companies: rows(companies) } : {}), ...(expenseRatio === undefined ? {} : { expenseRatio }),
  }
}

/** Invented figures for invented funds. Funds list their largest companies only, and the real estate fund is left mostly unclassified on purpose. */
const PROFILES: Record<(typeof FUNDS)[number]['id'], ExposureProfile> = {
  'h-ustm': profile({
    region: { us: 1 }, country: { US: 1 }, currency: { USD: 1 },
    sector: {
      'information-technology': 0.3, financials: 0.13, 'health-care': 0.12, 'consumer-discretionary': 0.11, industrials: 0.1, 'communication-services': 0.09,
      'consumer-staples': 0.05, energy: 0.04, utilities: 0.02, 'real-estate': 0.02, materials: 0.02,
    },
    industry: {
      semiconductors: 0.11, software: 0.1, 'technology-hardware': 0.06, 'interactive-media': 0.06, banks: 0.04, pharmaceuticals: 0.04, biotechnology: 0.03,
      'capital-markets': 0.03, 'aerospace-defence': 0.02, 'oil-gas': 0.03, 'broadline-retail': 0.04, homebuilding: 0.01, 'construction-engineering': 0.01,
    },
    marketCap: { mega: 0.42, large: 0.3, mid: 0.19, small: 0.09 }, style: { value: 0.27, blend: 0.38, growth: 0.35 },
  }, { 'Orchard Lane Devices': 0.058, 'Cobalt Peak Software': 0.051, 'Novatech Systems': 0.044, 'Riverbend Retail': 0.031, 'Halden Biosciences': 0.012, 'Union Prairie Bank': 0.011 }, 0.0004),
  'h-intx': profile({
    region: { 'europe-developed': 0.29, uk: 0.09, japan: 0.16, canada: 0.08, 'pacific-developed': 0.07, 'emerging-asia': 0.24, 'emerging-americas': 0.03, 'emerging-emea': 0.03 },
    country: { JP: 0.16, GB: 0.09, CA: 0.08, CN: 0.08, TW: 0.07, FR: 0.07, CH: 0.06, DE: 0.06, IN: 0.05, AU: 0.05, KR: 0.04, NL: 0.03, SE: 0.02, BR: 0.02 },
    currency: { EUR: 0.2, JPY: 0.16, GBP: 0.09, CAD: 0.08, CNY: 0.04, HKD: 0.05, TWD: 0.07, CHF: 0.06, INR: 0.05, AUD: 0.05, KRW: 0.04, SEK: 0.02, BRL: 0.02 },
    sector: {
      financials: 0.22, industrials: 0.15, 'information-technology': 0.14, 'consumer-discretionary': 0.11, 'health-care': 0.09, materials: 0.07,
      'consumer-staples': 0.07, 'communication-services': 0.05, energy: 0.05, utilities: 0.03, 'real-estate': 0.02,
    },
    industry: { banks: 0.13, semiconductors: 0.08, pharmaceuticals: 0.06, insurance: 0.05, automobiles: 0.03, 'aerospace-defence': 0.02, 'construction-engineering': 0.01 },
    marketCap: { mega: 0.4, large: 0.36, mid: 0.2, small: 0.04 }, style: { value: 0.34, blend: 0.36, growth: 0.3 },
  }, { 'Formosa Circuit Works': 0.024, 'Alpenrose Pharma': 0.013, 'Hinode Motors': 0.011, 'Lowlands Lithography': 0.011 }, 0.0009),
  'h-agbd': profile({
    region: { us: 0.93, 'europe-developed': 0.03, canada: 0.01, 'emerging-americas': 0.01 }, country: { US: 0.93, CA: 0.01, DE: 0.01, FR: 0.01, MX: 0.01 }, currency: { USD: 1 },
    creditQuality: { 'us-government': 0.7, aaa: 0.03, aa: 0.03, a: 0.12, bbb: 0.12 },
    maturity: { '0-1': 0.01, '1-3': 0.22, '3-5': 0.19, '5-7': 0.14, '7-10': 0.24, '10-20': 0.1, '20-plus': 0.1 },
  }, undefined, 0.0005),
  'h-nvtc': profile({
    region: { us: 1 }, country: { US: 1 }, currency: { USD: 1 }, sector: { 'information-technology': 1 }, industry: { semiconductors: 1 }, marketCap: { mega: 1 }, style: { growth: 1 },
  }, { 'Novatech Systems': 1 }),
  'h-tr55': profile({
    region: { us: 0.61, 'europe-developed': 0.11, uk: 0.03, japan: 0.06, canada: 0.03, 'pacific-developed': 0.03, 'emerging-asia': 0.09, 'emerging-americas': 0.01, 'emerging-emea': 0.01 },
    country: { US: 0.61, JP: 0.06, GB: 0.03, CA: 0.03, CN: 0.03, TW: 0.03, FR: 0.03, CH: 0.02, DE: 0.02, IN: 0.02, AU: 0.02 },
    currency: { USD: 0.62, EUR: 0.08, JPY: 0.06, GBP: 0.03, CAD: 0.03, TWD: 0.03, CHF: 0.02, INR: 0.02, AUD: 0.02 },
    sector: {
      'information-technology': 0.22, financials: 0.15, industrials: 0.11, 'consumer-discretionary': 0.1, 'health-care': 0.1, 'communication-services': 0.07,
      'consumer-staples': 0.05, energy: 0.04, materials: 0.04, utilities: 0.02, 'real-estate': 0.02,
    },
    industry: { semiconductors: 0.09, software: 0.06, banks: 0.07, pharmaceuticals: 0.04, 'interactive-media': 0.04, biotechnology: 0.02, 'aerospace-defence': 0.02 },
    marketCap: { mega: 0.38, large: 0.3, mid: 0.17, small: 0.07 }, style: { value: 0.27, blend: 0.34, growth: 0.31 },
  }, { 'Orchard Lane Devices': 0.034, 'Cobalt Peak Software': 0.03, 'Novatech Systems': 0.026, 'Riverbend Retail': 0.018, 'Formosa Circuit Works': 0.009 }, 0.0012),
  'h-reix': profile({ region: { us: 1 }, sector: { 'real-estate': 0.97 }, industry: { 'specialized-reits': 0.38, 'residential-reits': 0.14 } }, undefined, 0.0012),
}

const cents = (dollars: number): Cents => Math.round(dollars * 100)
const inMonth = (m: ISOMonth, day: number): ISODate => `${m}-${String(Math.min(day, daysInMonth(m))).padStart(2, '0')}`
const nextBusinessDay = (d: ISODate): ISODate => addDays(d, ({ 0: 1, 6: 2 } as Record<number, number>)[weekday(d)] ?? 0)
/** Days 29 to 31 do not exist in every month, so recurring anchors stay clear of them. */
const upToDay28 = (d: ISODate): ISODate => (parts(d).d > 28 ? `${monthOf(d)}-28` : d)

/** Deterministic demo household, about two years ending on `today`. */
export const createSampleData = (today: ISODate): LedgerData => {
  const thisMonth = monthOf(today)
  const firstMonth = addMonthsToMonth(thisMonth, -MONTHS_BACK)
  const months = monthRange(firstMonth, thisMonth)
  const start = monthStart(firstMonth)
  const openingDate = addDays(start, -1)
  const at = (offset: number, day = 1) => inMonth(addMonthsToMonth(thisMonth, offset), day)

  const txs: NewTx[] = []
  const add = (t: NewTx) => { if (t.date <= today) txs.push(t) }
  const spend = (date: ISODate, payee: string, categoryId: string, amount: Cents, accountId: string, extra: Partial<Omit<TxBase, 'type' | 'toAccountId'>> = {}) =>
    add({ date, type: 'expense', amount, accountId, payee, categoryId, ...extra })
  const earn = (date: ISODate, payee: string, categoryId: string, amount: Cents, accountId: string, extra: Partial<Omit<TxBase, 'type' | 'toAccountId'>> = {}) =>
    add({ date, type: 'income', amount, accountId, payee, categoryId, ...extra })
  const move = (date: ISODate, payee: string, amount: Cents, accountId: string, toAccountId: string, extra: Partial<Omit<TxBase, 'type' | 'toAccountId'>> = {}) =>
    add({ date, type: 'transfer', amount, accountId, toAccountId, payee, ...extra })

  const accountBase = { openingDate, archived: false }
  const accounts: Account[] = [
    { ...accountBase, id: 'checking', name: 'Everyday Checking', kind: 'checking', institution: 'Northfield Bank', color: '#3b74d8', openingBalance: cents(5240.18), order: 0 },
    { ...accountBase, id: 'savings', name: 'High-Yield Savings', kind: 'savings', institution: 'Northfield Bank', color: '#109c6c', openingBalance: cents(9600), apr: 3.9, order: 1 },
    { ...accountBase, id: 'wallet', name: 'Wallet', kind: 'cash', institution: '', color: '#6b9440', openingBalance: cents(85), order: 2 },
    { ...accountBase, id: 'card-everyday', name: 'Harbor Cash Back Card', kind: 'credit', institution: 'Harbor Credit Union', color: '#d67b2a', openingBalance: cents(-1284.52), apr: 21.9, minPayment: cents(40), creditLimit: cents(12000), dueDay: 18, order: 3 },
    { ...accountBase, id: 'card-travel', name: 'Summit Travel Card', kind: 'credit', institution: 'Summit Financial', color: '#8a5fd3', openingBalance: cents(-486.9), apr: 23.4, minPayment: cents(35), creditLimit: cents(8000), dueDay: 22, order: 4 },
    { ...accountBase, id: 'brokerage', name: 'Brokerage', kind: 'investment', institution: 'Meridian Invest', color: '#2f8fd0', openingBalance: cents(21000), taxTreatment: 'taxable', order: 5 },
    { ...accountBase, id: 'roth', name: 'Roth IRA', kind: 'investment', institution: 'Meridian Invest', color: '#6673d6', openingBalance: cents(20000), taxTreatment: 'tax-free', order: 6 },
    { ...accountBase, id: 'car-loan', name: 'Car Loan', kind: 'loan', institution: 'Harbor Credit Union', color: '#d4557d', openingBalance: cents(-17600), apr: 5.9, minPayment: cents(362), dueDay: 12, order: 7 },
    { ...accountBase, id: 'student-loan', name: 'Student Loan', kind: 'loan', institution: 'EdFirst Servicing', color: '#b98d14', openingBalance: cents(-17900), apr: 4.8, minPayment: cents(248), dueDay: 15, order: 8 },
    {
      ...accountBase, id: 'vehicle', name: 'Compact SUV', kind: 'asset', institution: '', color: '#7d8590', openingBalance: cents(25800), order: 9,
      valuations: months.filter((_, i) => i % 3 === 0).map((m, i) => ({ date: i ? monthStart(m) : openingDate, value: cents(25800 - i * 650) })).filter((v) => v.date <= today),
      notes: 'Estimated private sale value, updated each quarter',
    },
    { ...accountBase, id: 'plan', name: 'Workplace 401(k)', kind: 'investment', institution: 'Meridian Invest', color: '#1b95a8', openingBalance: 0, taxTreatment: 'tax-deferred', order: 10 },
  ]
  const opening = Object.fromEntries(accounts.map((a) => [a.id, a.openingBalance]))
  const balance = (accountId: string, through: ISODate) =>
    txs.reduce((sum, t) => {
      if (t.date > through) return sum
      if (t.accountId === accountId) sum += t.type === 'income' ? t.amount : -t.amount
      if (t.toAccountId === accountId) sum += t.amount
      return sum
    }, opening[accountId])

  // --- Recurring series and what they have already posted ---
  const recurring: Recurring[] = []
  const series = (
    r: Required<Pick<RecurringFields, 'id' | 'name' | 'type' | 'amount' | 'accountId' | 'startDate' | 'frequency'>> & RecurringFields,
    amountOn: (date: ISODate) => Cents = () => r.amount,
    postedThrough: ISODate = today,
  ) => {
    const { d: day } = parts(r.startDate)
    const occurrence = (i: number): ISODate => {
      switch (r.frequency) {
        case 'weekly': return addDays(r.startDate, i * 7)
        case 'biweekly': return addDays(r.startDate, i * 14)
        case 'semimonthly': return inMonth(addMonthsToMonth(monthOf(r.startDate), Math.floor(i / 2)), i % 2 ? r.secondDay! : day)
        case 'monthly': return addMonths(r.startDate, i, day)
        case 'quarterly': return addMonths(r.startDate, i * 3, day)
        case 'yearly': return addMonths(r.startDate, i * 12, day)
      }
    }
    let i = 0
    for (; occurrence(i) <= postedThrough; i++) {
      add({
        date: occurrence(i), ...movement(r.type, r.toAccountId), amount: amountOn(occurrence(i)), accountId: r.accountId, payee: r.name, recurringId: r.id,
        ...(r.categoryId ? { categoryId: r.categoryId } : {}),
      })
    }
    recurring.push({ autopay: true, isSubscription: false, paused: false, ...r, nextDate: occurrence(i) } as Recurring)
  }
  const monthly = (day: number) => ({ frequency: 'monthly' as const, startDate: inMonth(firstMonth, day) })
  /** Heating or cooling load by calendar month, 0 to 1. */
  const seasonal = (d: ISODate, peak: number) => (1 + Math.cos(((parts(d).m - peak) / 6) * Math.PI)) / 2
  const bill = (id: string, lo: number, hi: number, peak: number) => (d: ISODate) =>
    cents((lo + (hi - lo) * seasonal(d, peak)) * random(`${id}${monthOf(d)}`).between(0.95, 1.05))

  series({ id: 'r-salary', name: 'Brightwater Design Payroll', type: 'income', amount: cents(3960), accountId: 'checking', categoryId: 'salary', frequency: 'semimonthly', startDate: inMonth(firstMonth, 5), secondDay: 20 },
    (d) => (d < at(-12) ? cents(3820) : cents(3960)))
  series({ id: 'r-rent', name: 'Maple Court Apartments', type: 'expense', amount: cents(1900), accountId: 'checking', categoryId: 'housing', ...monthly(1), autopay: false, notes: 'Pay through the resident portal' },
    (d) => (d < at(-12) ? cents(1825) : cents(1900)))
  series({ id: 'r-electric', name: 'Valley Electric', type: 'expense', amount: cents(92), accountId: 'checking', categoryId: 'utilities', ...monthly(9), autopay: false }, bill('electric', 64, 122, 7))
  series({ id: 'r-gas', name: 'Hearthline Gas', type: 'expense', amount: cents(46), accountId: 'checking', categoryId: 'utilities', ...monthly(13) }, bill('gas', 22, 76, 1))
  series({ id: 'r-internet', name: 'Fiberline Internet', type: 'expense', amount: cents(70), accountId: 'card-travel', categoryId: 'utilities', ...monthly(17) })
  series({ id: 'r-mobile', name: 'Skylark Mobile', type: 'expense', amount: cents(62), accountId: 'card-travel', categoryId: 'utilities', ...monthly(19) })
  series({ id: 'r-car-insurance', name: 'Beacon Mutual Auto', type: 'expense', amount: cents(118), accountId: 'checking', categoryId: 'insurance', ...monthly(14) })
  series({ id: 'r-renters', name: 'Beacon Mutual Renters', type: 'expense', amount: cents(16.5), accountId: 'checking', categoryId: 'insurance', ...monthly(23) })

  // The one overdue bill: due a few days ago and deliberately not posted.
  const overdue = upToDay28(addDays(today, -3))
  series({ id: 'r-water', name: 'City Water & Sewer', type: 'expense', amount: cents(38.5), accountId: 'checking', categoryId: 'utilities', frequency: 'monthly', startDate: addMonths(overdue, -23), autopay: false },
    bill('water', 34, 44, 7), addDays(overdue, -1))

  const subscription = (id: string, name: string, dollars: number, day: number, before?: { dollars: number; until: ISODate }) =>
    series({ id, name, type: 'expense', amount: cents(dollars), accountId: 'card-travel', categoryId: 'subscriptions', isSubscription: true, ...monthly(day) },
      (d) => cents(before && d < before.until ? before.dollars : dollars))
  subscription('r-streamly', 'Streamly', 17.99, 3, { dollars: 14.99, until: at(-4) })
  subscription('r-tunewave', 'Tunewave Music', 11.99, 8)
  subscription('r-cloudnook', 'Cloudnook Storage', 2.99, 11)
  subscription('r-gazette', 'The Daily Gazette', 8, 16)
  subscription('r-gym', 'Ironwood Gym', 36, 24)
  subscription('r-photokit', 'PhotoKit Studio', 9.99, 27)
  series({ id: 'r-parcel', name: 'Parcel & Post Plus', type: 'expense', amount: cents(119), accountId: 'card-travel', categoryId: 'subscriptions', isSubscription: true, frequency: 'yearly', startDate: addMonths(upToDay28(addDays(today, 18)), -24) })
  series({ id: 'r-vet', name: 'Willow Vet Wellness Plan', type: 'expense', amount: cents(54), accountId: 'card-everyday', categoryId: 'pets', frequency: 'quarterly', startDate: addMonths(upToDay28(addDays(today, 9)), -24) })
  series({ id: 'r-dog-walker', name: 'Jamie’s Dog Walking', type: 'expense', amount: cents(30), accountId: 'checking', categoryId: 'pets', frequency: 'biweekly', startDate: addDays(start, 4) })

  // --- Goals are funded by the monthly savings transfer, so the two always agree ---
  const goalPlans = [
    { id: 'g-emergency', name: 'Emergency fund', description: 'Four months of essential expenses', target: 18000, starting: 7000, monthly: 300, from: -24, due: 11, scene: 'lighthouse', isEmergencyFund: true },
    { id: 'g-japan', name: 'Japan vacation', description: 'Two weeks in Tokyo, Kyoto and Hokkaido', target: 6500, starting: 500, monthly: 350, from: -11, due: 8, scene: 'japan' },
    { id: 'g-car', name: 'Electric car', description: 'Down payment to replace the SUV', target: 15000, starting: 0, monthly: 250, from: -16, due: 42, scene: 'car' },
    { id: 'g-laptop', name: 'New laptop', description: 'For freelance work', target: 2200, starting: 300, monthly: 100, from: -10, due: 9, scene: 'laptop' },
  ] as const
  const savedOn = (date: ISODate) => goalPlans.filter((g) => date >= at(g.from)).reduce((s, g) => s + cents(g.monthly), 0)
  series({ id: 'r-savings', name: 'Transfer to savings', type: 'transfer', amount: cents(1000), accountId: 'checking', toAccountId: 'savings', ...monthly(6), notes: 'Covers the monthly amount for all four goals' }, savedOn)
  const savingDates = txs.filter((t) => t.recurringId === 'r-savings').map((t) => t.date)
  const goals: Goal[] = goalPlans.map((g, order) => ({
    id: g.id, name: g.name, description: g.description, target: cents(g.target), startingAmount: cents(g.starting), startDate: at(g.from),
    monthly: cents(g.monthly), targetDate: at(g.due), scene: g.scene, accountId: 'savings', archived: false, order,
    ...('isEmergencyFund' in g ? { isEmergencyFund: true } : {}),
    contributions: savingDates.filter((d) => d >= at(g.from)).map((date) => ({ id: `${g.id}-${monthOf(date)}`, date, amount: cents(g.monthly) })),
  }))

  series({ id: 'r-roth', name: 'Roth IRA contribution', type: 'transfer', amount: cents(500), accountId: 'checking', toAccountId: 'roth', ...monthly(7) })
  series({ id: 'r-car-loan', name: 'Car loan payment', type: 'transfer', amount: cents(362), accountId: 'checking', toAccountId: 'car-loan', ...monthly(12) })
  series({ id: 'r-student-loan', name: 'Student loan payment', type: 'transfer', amount: cents(248), accountId: 'checking', toAccountId: 'student-loan', ...monthly(15) })
  series({ id: 'r-brokerage', name: 'Brokerage contribution', type: 'transfer', amount: cents(600), accountId: 'checking', toAccountId: 'brokerage', ...monthly(21) })

  for (const [id, day, payee] of [['car-loan', 12, 'Car loan interest'], ['student-loan', 15, 'Student loan interest']] as const) {
    const apr = accounts.find((a) => a.id === id)!.apr!
    for (const m of months) {
      const date = inMonth(m, day)
      spend(date, payee, 'interest-fees', Math.round((-balance(id, addDays(date, -1)) * apr) / 1200), id)
    }
  }

  // --- Everyday spending and irregular income ---
  for (const m of months) {
    const days = daysInMonth(m)
    const calendarMonth = Number(m.slice(5))
    for (const h of HABITS) {
      const r = random(`${m}:${h.key}`)
      const isCurrent = m === thisMonth
      const plan = (isCurrent && h.current) || h
      const holiday = calendarMonth === 12 && (h.key === 'gifts' ? 4.5 : h.key === 'shopping' ? 1.25 : 0)
      const count = Math.max(1, plan.count + (plan.count > 5 ? r.int(-1, 1) : 0) + (holiday && h.key === 'gifts' ? 3 : 0))
      const target = plan.total * (holiday || 1) * r.between(0.92, 1.08)
      const picks = Array.from({ length: count }, () => {
        const [payee, lo, hi] = r.pick(h.merchants)
        return { payee, weight: r.between(lo, hi) }
      })
      const weight = picks.reduce((s, p) => s + p.weight, 0)
      picks.forEach((p, i) => {
        const span = isCurrent && h.current ? h.current.lastDay : days
        const date = inMonth(m, Math.min(span, Math.floor(((i + r.next()) / count) * span) + 1))
        const amount = cents((target * p.weight) / weight)
        const extra: Partial<NewTx> = {}
        if (p.payee === 'Harvest Wholesale' && amount > 6000) {
          const household = Math.round(amount * r.between(0.12, 0.22))
          const personal = Math.round(amount * r.between(0.06, 0.12))
          extra.categoryId = undefined
          extra.splits = [
            { id: 's1', categoryId: 'groceries', amount: amount - household - personal },
            { id: 's2', categoryId: 'housing', amount: household, note: 'Cleaning supplies' },
            { id: 's3', categoryId: 'personal', amount: personal },
          ]
        }
        if (p.payee === 'Metro Parking' && r.next() < 0.3) extra.tags = ['work']
        if (p.payee === 'Community Food Bank') extra.tags = ['tax-deductible']
        spend(date, p.payee, h.categoryId, amount, r.pick(h.accounts), extra)
      })
    }

    const r = random(`${m}:income`)
    const client = r.pick(['Pinecone Studio', 'Juniper & Finch', 'Lighthouse Media'])
    earn(inMonth(m, r.int(9, 13)), client, 'freelance', r.int(9, 14) * 5000, 'checking', { tags: ['freelance'], notes: `Invoice ${m.replace('-', '')}` })
    if (r.next() < 0.3) earn(inMonth(m, r.int(22, 27)), 'Pinecone Studio', 'freelance', r.int(4, 7) * 5000, 'checking', { tags: ['freelance'] })
    if (calendarMonth === 4) earn(inMonth(m, 10), 'Federal Tax Refund', 'other-income', cents(486), 'checking')
  }
  for (const o of ONE_OFFS) {
    spend(at(o.month, o.day), o.payee, o.categoryId, cents(o.dollars), o.accountId ?? 'card-everyday', {
      ...(o.tags ? { tags: o.tags } : {}), ...(o.notes ? { notes: o.notes } : {}),
    })
  }

  // --- Balances that depend on the activity above ---
  const cashSpending = txs.filter((t) => t.accountId === 'wallet').sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  let cash = opening.wallet
  for (const t of cashSpending) {
    if (cash < t.amount + 1000) {
      move(t.date, 'ATM withdrawal', 8000, 'checking', 'wallet')
      cash += 8000
    }
    cash -= t.amount
  }

  for (const [id, day, payee, card] of [
    ['r-card-everyday', 18, 'Harbor card payment', 'card-everyday'],
    ['r-card-travel', 22, 'Summit card payment', 'card-travel'],
  ] as const) {
    // Each payment clears the balance at the end of the previous month.
    const statement = (date: ISODate) => Math.max(0, -balance(card, addDays(monthStart(monthOf(date)), -1)))
    for (const m of months) {
      const date = inMonth(m, day)
      const amount = statement(date)
      if (amount) move(date, payee, amount, 'checking', card, { recurringId: id })
    }
    const nextDate = parts(today).d >= day ? at(1, day) : at(0, day)
    const due = monthOf(nextDate) === thisMonth ? statement(nextDate) : Math.max(0, -balance(card, today))
    recurring.push({
      id, name: payee, type: 'transfer', amount: due, accountId: 'checking', toAccountId: card, ...monthly(day), nextDate,
      autopay: true, isSubscription: false, paused: false, notes: 'Pays the statement balance; amount changes each month',
    })
  }

  for (const m of months) {
    const date = monthEnd(m)
    earn(date, 'Savings interest', 'interest-income', Math.round((balance('savings', date) * 3.9) / 1200), 'savings')
  }

  for (const m of months) {
    const date = inMonth(m, 26)
    if (date > today) break
    const spare = Math.floor((balance('checking', date) - cents(5600)) / 5000) * 5000
    if (spare >= 10000) move(date, 'Extra to brokerage', spare, 'checking', 'brokerage', { notes: 'Whatever is left over this month' })
  }

  // --- Investments ---
  const holdings: Holding[] = []
  const priceOn = new Map<string, (d: ISODate) => number>()
  for (const f of FUNDS) {
    const r = random(f.id)
    const last = MONTHS_BACK + 1
    const path = Array.from({ length: last + 1 }, (_, i) => {
      const pin = Math.min(1, i / 3, (last - i) / 3)
      return f.from * 100 * (f.to / f.from) ** (i / last) * (1 + pin * f.wobble * r.between(-1, 1))
    })
    const price = (d: ISODate) => {
      if (d < start) return Math.round(path[0])
      const i = monthsBetween(firstMonth, monthOf(d))
      const share = parts(d).d / daysInMonth(monthOf(d))
      return Math.round(path[i] + (path[i + 1] - path[i]) * share)
    }
    priceOn.set(f.id, price)
    const dates = new Set([openingDate, ...months.map(monthEnd).filter((d) => d < today), today])
    holdings.push({ id: f.id, accountId: f.accountId, symbol: f.symbol, name: f.name, assetClass: f.assetClass, color: f.color, exposure: PROFILES[f.id], prices: [...dates].map((date) => ({ date, price: price(date) })) })
  }
  const activities: Activity[] = []
  const splitDate = nextBusinessDay(at(-8, 14))
  for (const f of PLAN) {
    const r = random(f.id)
    const last = MONTHS_BACK + 1
    const path = Array.from({ length: last + 1 }, (_, i) => f.from * (f.to / f.from) ** (i / last) * (1 + Math.min(1, i / 3, (last - i) / 3) * f.wobble * r.between(-1, 1)))
    const splits = f.id === 'h-bwds'
    const price = (d: ISODate) => {
      const i = Math.max(0, monthsBetween(firstMonth, monthOf(d)))
      const share = d < start ? 0 : parts(d).d / daysInMonth(monthOf(d))
      return Math.round((path[i] + (path[i + 1] - path[i]) * share) * 100) * (splits && d < splitDate ? 2 : 1)
    }
    const dates = new Set([openingDate, ...months.map(monthEnd).filter((d) => d < today), today, ...(splits ? [splitDate] : [])])
    holdings.push({
      id: f.id, accountId: 'plan', symbol: f.symbol, name: f.name, assetClass: 'us-stock', color: f.color, prices: [...dates].sort().map((date) => ({ date, price: price(date) })),
      exposure: splits ? { ...PROFILES['h-nvtc'], weights: { ...PROFILES['h-nvtc'].weights, marketCap: [{ key: 'small', weight: 1 }], sector: [{ key: 'communication-services', weight: 1 }], industry: [{ key: 'interactive-media', weight: 1 }] }, companies: [{ key: f.name, weight: 1 }] }
        : { source: 'sample', weights: PROFILES['h-ustm'].weights, expenseRatio: 0.0004 },
    })
    let held = new Decimal(0)
    const record = (date: ISODate, kind: Activity['kind'], value: Cents, extra: Partial<Activity> = {}) => {
      const each = new Decimal(price(date)).div(100)
      const quantity = new Decimal(value).div(100).div(each).toDecimalPlaces(4)
      held = kind === 'fee' ? held.minus(quantity) : held.plus(quantity)
      activities.push({ id: '', accountId: 'plan', holdingId: f.id, date, kind, quantity: quantity.toString(), price: each.toString(), fee: 0, cash: 0, createdAt: 0, ...extra })
    }
    for (const m of months) {
      if (splits && monthOf(splitDate) === m && splitDate <= today) {
        held = held.times(2)
        activities.push({ id: '', accountId: 'plan', holdingId: f.id, date: splitDate, kind: 'split', ratio: '2', fee: 0, cash: 0, createdAt: 0 })
      }
      const payday = nextBusinessDay(inMonth(m, 20))
      if (payday <= today) record(payday, 'contribution', cents(f.monthly), { contribution: f.source })
      const quarter = inMonth(m, 27)
      if (Number(m.slice(5)) % 3 !== 0 || quarter > today || !f.dividend) continue
      const amount = held.times(price(quarter)).times(f.dividend).div(4).round().toNumber()
      if (amount) record(quarter, 'reinvest', amount)
      record(quarter, 'fee', cents(4.5), { description: 'Quarterly recordkeeping fee' })
    }
  }
  activities.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).forEach((a, i) => { a.id = `act-${String(i + 1).padStart(3, '0')}`; a.createdAt = diffDays('1970-01-01', a.date) * 86400000 + i })

  // Purchases and sales in the brokerage accounts, in whole thousandths of a share, so the cash always covers them.
  const trades: Activity[] = []
  const cashIn = (accountId: string, through: ISODate) =>
    trades.reduce((sum, t) => (t.date > through || t.accountId !== accountId ? sum : sum + t.cash), balance(accountId, through))
  const sharesOn = (holdingId: string, d: ISODate) =>
    trades.reduce((s, t) => (t.holdingId === holdingId && t.date <= d ? (t.kind === 'buy' ? s.plus(t.quantity!) : s.minus(t.quantity!)) : s), new Decimal(0))
  const trade = (holdingId: string, date: ISODate, kind: 'buy' | 'sell', value: Cents) => {
    const price = priceOn.get(holdingId)!(date)
    const shares = new Decimal(value).div(price).toDecimalPlaces(3, Decimal.ROUND_DOWN)
    const gross = shares.times(price).round().toNumber()
    trades.push({
      id: `trade-${String(trades.length + 1).padStart(3, '0')}`, accountId: FUNDS.find((f) => f.id === holdingId)!.accountId, holdingId, date, kind,
      quantity: shares.toString(), price: new Decimal(price).div(100).toString(), fee: 0, cash: kind === 'buy' ? -gross : gross, createdAt: diffDays('1970-01-01', date) * 86400000 + trades.length,
    })
  }
  const buyWithCash = (accountId: string, date: ISODate, share: 'start' | 'buy') => {
    const available = cashIn(accountId, date) - 5000
    if (available < 5000) return
    for (const f of FUNDS) if (f.accountId === accountId && f[share]) trade(f.id, date, 'buy', available * f[share])
  }
  const firstTradeDate = nextBusinessDay(start)
  if (firstTradeDate <= today) for (const id of ['brokerage', 'roth']) buyWithCash(id, firstTradeDate, 'start')
  for (const m of months) {
    const rothBuy = nextBusinessDay(inMonth(m, 8))
    if (rothBuy <= today) buyWithCash('roth', rothBuy, 'buy')
    if (m === addMonthsToMonth(thisMonth, -7)) trade('h-nvtc', nextBusinessDay(inMonth(m, 10)), 'sell', cents(900))
    const brokerageBuy = nextBusinessDay(inMonth(m, 23))
    if (brokerageBuy <= today) buyWithCash('brokerage', brokerageBuy, 'buy')
    if (Number(m.slice(5)) % 3 === 0) {
      const date = inMonth(m, 26)
      for (const f of FUNDS) {
        const amount = sharesOn(f.id, date).times(priceOn.get(f.id)!(date)).times(f.dividend).div(4).round().toNumber()
        if (amount) earn(date, `${f.symbol} dividend`, 'dividends', amount, f.accountId)
      }
    }
  }

  // --- Final ordering, ids and statuses ---
  const reconciledThrough = monthEnd(addMonthsToMonth(thisMonth, -2))
  const statementAccounts = new Set(['checking', 'savings', 'card-everyday', 'card-travel'])
  for (const a of accounts) if (statementAccounts.has(a.id)) a.reconciledThrough = reconciledThrough
  const pendingFrom = addDays(today, -2)
  const transactions: Transaction[] = txs
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : a.i - b.i))
    .map(({ t }, i) => {
      const id = `tx-${String(i + 1).padStart(5, '0')}`
      const { categoryId, splits, tags = [], ...rest } = t
      return {
        ...rest, id, tags,
        ...(splits ? { splits: splits.map((s) => ({ ...s, id: `${id}-${s.id}` })) } : categoryId ? { categoryId } : {}),
        status: !statementAccounts.has(t.accountId) ? 'cleared'
          : t.date <= reconciledThrough ? 'reconciled'
            : t.date >= pendingFrom && t.type === 'expense' ? 'pending' : 'cleared',
        createdAt: diffDays('1970-01-01', t.date) * 86400000 + i,
      }
    })

  const budget = (categoryId: string, dollars: number, extra: Partial<Budget> = {}): Budget =>
    ({ id: `b-${categoryId}`, categoryId, amount: cents(dollars), period: 'monthly', rollover: false, startMonth: addMonthsToMonth(thisMonth, -11), ...extra })

  return {
    ...emptyData(),
    accounts,
    categories: defaultCategories(),
    transactions,
    recurring,
    budgets: [
      budget('housing', 2450), budget('groceries', 800), budget('dining', 500), budget('utilities', 370),
      budget('transport', 300), budget('shopping', 400), budget('subscriptions', 120), budget('entertainment', 150),
      budget('health', 150, { rollover: true, startMonth: addMonthsToMonth(thisMonth, -3) }), budget('personal', 125), budget('pets', 175),
      budget('gifts', 1000, { period: 'yearly', startMonth: `${thisMonth.slice(0, 4)}-01` }),
    ],
    goals,
    holdings,
    activities: [...activities, ...trades],
    retirementDetails: [
      { id: 'plan-stock', accountId: 'plan', asOf: openingDate, origin: 'user-estimate', employerStockId: 'h-bwds' } as EmployerStock,
      { id: 'plan-stated', accountId: 'plan', asOf: monthEnd(addMonthsToMonth(thisMonth, -1)), origin: 'imported', vestedRatio: '0.4' },
      { id: 'plan-estimate', accountId: 'plan', asOf: openingDate, origin: 'user-estimate', serviceStart: addMonths(openingDate, -5), vestingSchedule: [1, 2, 3, 4, 5].map((years) => ({ years, ratio: String(years / 5) })), matchFormula: '50% of what you put in' },
      { id: 'plan-limit', accountId: 'plan', asOf: openingDate, origin: 'user-estimate', contributionLimit: { year: Number(thisMonth.slice(0, 4)), amount: cents(6000) } },
    ],
    reminders: [
      { id: 'rem-passport', title: 'Renew passport', date: addDays(today, 12), notes: 'Needed for the Japan trip', done: false },
      { id: 'rem-insurance', title: 'Compare car insurance quotes', date: addDays(today, 25), done: false },
      { id: 'rem-statements', title: 'File quarterly statements', date: addDays(today, -10), done: true },
    ],
    rules: [
      { id: 'rule-greenleaf', match: 'greenleaf', categoryId: 'groceries' },
      { id: 'rule-bluebird', match: 'bluebird', categoryId: 'dining' },
      { id: 'rule-hopp', match: 'hopp rides', categoryId: 'transport' },
      { id: 'rule-parcel', match: 'parcel & post', categoryId: 'shopping' },
      { id: 'rule-payroll', match: 'payroll', categoryId: 'salary' },
    ],
    scenarios: [{
      id: 'scenario-ev', name: 'Electric car next year', createdAt: diffDays('1970-01-01', addDays(today, -9)) * 86400000,
      items: [
        { id: 'scenario-ev-car', enabled: true, name: 'Buy an electric car', kind: 'car', price: cents(34000), down: cents(8000), apr: 5.4, termMonths: 60, upkeep: cents(60), date: at(12) },
        { id: 'scenario-ev-subs', enabled: true, name: 'Cancel two subscriptions', kind: 'cancel-subscriptions', recurringIds: ['r-gazette', 'r-photokit'], date: at(1) },
        { id: 'scenario-ev-save', enabled: false, name: 'Save more for the car', kind: 'save-more', monthly: cents(200), goalId: 'g-car', date: at(1) },
      ],
    }],
    settings: { ...defaultSettings(), name: 'Alex Morgan', onboarded: true, isSample: true },
  }
}
