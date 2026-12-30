import {
  Archive, CalendarDays, FileUp, ChartLine, ChartNoAxesColumn, ChartPie, FlaskConical, LayoutDashboard, PiggyBank, ReceiptText,
  Repeat, Scale, Settings2, Sunrise, Target, TrendingDown, TrendingUp, type LucideIcon,
} from 'lucide-react'
import type { RouteId } from './router'

export const PAGES: Record<RouteId, { title: string; icon: LucideIcon; keywords?: string }> = {
  dashboard: { title: 'Dashboard', icon: LayoutDashboard, keywords: 'home overview' },
  transactions: { title: 'Transactions', icon: ReceiptText, keywords: 'register ledger' },
  accounts: { title: 'Accounts', icon: Archive, keywords: 'banks cards balances' },
  budgets: { title: 'Budgets', icon: PiggyBank, keywords: 'spending plan' },
  calendar: { title: 'Calendar', icon: CalendarDays, keywords: 'bills schedule' },
  recurring: { title: 'Recurring payments', icon: Repeat, keywords: 'subscriptions bills' },
  goals: { title: 'Savings goals', icon: Target },
  investments: { title: 'Investments', icon: TrendingUp, keywords: 'stocks portfolio holdings' },
  retirement: { title: 'Retirement', icon: Sunrise, keywords: 'FIRE lifetime withdrawals tax risk income healthcare scenarios' },
  'net-worth': { title: 'Net worth', icon: Scale, keywords: 'assets liabilities' },
  debt: { title: 'Debt planner', icon: TrendingDown, keywords: 'loans payoff' },
  reports: { title: 'Reports', icon: ChartNoAxesColumn, keywords: 'analysis export' },
  exposure: { title: 'Exposure', icon: ChartPie, keywords: 'portfolio allocation sector industry country currency concentration diversification' },
  'cash-flow': { title: 'Cash flow', icon: ChartLine, keywords: 'forecast' },
  'what-if': { title: 'What-if simulator', icon: FlaskConical, keywords: 'scenario plan' },
  import: { title: 'Import', icon: FileUp, keywords: 'csv ofx qfx qif excel xlsx pdf json statement bank file history undo' },
  settings: { title: 'Settings', icon: Settings2, keywords: 'preferences backup categories' },
}

export const NAV: { label: string; items: RouteId[] }[] = [
  { label: 'Overview', items: ['dashboard', 'transactions', 'accounts'] },
  { label: 'Planning', items: ['budgets', 'calendar', 'recurring', 'goals'] },
  { label: 'Wealth', items: ['investments', 'net-worth', 'retirement', 'debt'] },
  { label: 'Insights', items: ['reports', 'exposure', 'cash-flow', 'what-if'] },
  { label: 'System', items: ['settings'] },
]
