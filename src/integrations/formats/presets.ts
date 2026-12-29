import type { AccountKind, Institution } from '@/core/types'
import type { Field } from './fields'
import type { ColumnMapping, DataCategory } from './types'

export interface PresetLayout {
  id: string
  category: DataCategory
  /** Every title must be present, compared after `normalTitle`. */
  columns: Partial<Record<Field, string>>
  /** Titles that identify the layout but have no field of their own. */
  also?: string[]
  sign: ColumnMapping['sign']
  accountKind: AccountKind
}

export interface InstitutionPreset {
  id: string
  name: string
  kind: Institution['kind']
  /** Words that identify the institution in a file name, a preamble or an OFX header. */
  match?: RegExp
  /**
   * community: the column names are described publicly by users of these exports. none: nothing is known, so detection and
   * the mapping screen do the work. No layout has been confirmed against a real export, hence `verified` is false throughout.
   */
  evidence: 'community' | 'none'
  verified: false
  layouts: PresetLayout[]
}

const plain = (id: string, name: string, kind: Institution['kind'], match?: RegExp): InstitutionPreset =>
  ({ id, name, kind, ...(match ? { match } : {}), evidence: 'none', verified: false, layouts: [] })

export const PRESETS: InstitutionPreset[] = [
  {
    id: 'fidelity', name: 'Fidelity', kind: 'brokerage', match: /\bfidelity\b(?![\s_-]*net\s*benefits)/i, evidence: 'community', verified: false,
    layouts: [{
      id: 'fidelity-activity', category: 'activity', sign: 'signed', accountKind: 'investment', also: ['type'],
      columns: {
        date: 'run date', action: 'action', symbol: 'symbol', security: 'description', quantity: 'quantity', price: 'price', commission: 'commission',
        fees: 'fees', accruedInterest: 'accrued interest', amount: 'amount', cashBalance: 'cash balance', settlementDate: 'settlement date',
      },
    }],
  },
  plain('fidelity-netbenefits', 'Fidelity NetBenefits', 'retirement', /\bnet\s*benefits\b/i),
  {
    id: 'schwab', name: 'Charles Schwab', kind: 'brokerage', match: /\bschwab\b/i, evidence: 'community', verified: false,
    layouts: [{
      id: 'schwab-activity', category: 'activity', sign: 'signed', accountKind: 'investment',
      columns: { date: 'date', action: 'action', symbol: 'symbol', security: 'description', quantity: 'quantity', price: 'price', commission: 'fees comm', amount: 'amount' },
    }],
  },
  plain('vanguard', 'Vanguard', 'brokerage', /\bvanguard\b/i),
  plain('merrill', 'Merrill Lynch', 'brokerage', /\bmerrill\b/i),
  plain('etrade', 'E*TRADE', 'brokerage', /\be[*\s-]?trade\b/i),
  plain('morgan-stanley', 'Morgan Stanley', 'brokerage', /\bmorgan\s*stanley\b/i),
  {
    id: 'chase', name: 'JPMorgan Chase', kind: 'bank', match: /\b(jp\s*morgan|chase)(?=\d|\b)/i, evidence: 'community', verified: false,
    layouts: [{
      id: 'chase-card', category: 'transactions', sign: 'signed', accountKind: 'credit', also: ['type'],
      columns: { date: 'transaction date', postedDate: 'post date', description: 'description', category: 'category', amount: 'amount' },
    }],
  },
  plain('bank-of-america', 'Bank of America', 'bank', /\bbank\s*of\s*america\b|\bbofa\b/i),
  plain('wells-fargo', 'Wells Fargo', 'bank', /\bwells\s*fargo\b/i),
  plain('citibank', 'Citibank', 'bank', /\bciti(bank)?\b/i),
  plain('american-express', 'American Express', 'card', /\bamerican\s*express\b|\bamex\b/i),
  plain('discover', 'Discover', 'card', /\bdiscover\b/i),
  {
    id: 'capital-one', name: 'Capital One', kind: 'card', match: /\bcapital\s*one\b/i, evidence: 'community', verified: false,
    layouts: [{
      id: 'capital-one-card', category: 'transactions', sign: 'signed', accountKind: 'credit',
      columns: { date: 'transaction date', postedDate: 'posted date', account: 'card no', description: 'description', category: 'category', debit: 'debit', credit: 'credit' },
    }],
  },
  plain('empower', 'Empower', 'retirement', /\bempower\b/i),
  plain('us-bank', 'U.S. Bank', 'bank', /\bu\s?s\s?bank\b/i),
  plain('pnc', 'PNC', 'bank', /\bpnc\b/i),
  plain('ally', 'Ally Bank', 'bank', /\bally\s*bank\b/i),
  plain('generic-csv', 'Generic CSV', 'other'),
  plain('generic-ofx', 'Generic OFX/QFX', 'other'),
  plain('other', 'Other', 'other'),
]

export const presetById = (id: string | undefined) => PRESETS.find((p) => p.id === id)

/** Underscores and digits glue words together in file names. */
export const institutionIn = (text: string) => {
  const s = text.replace(/[_.]+/g, ' ')
  const hits = PRESETS.filter((p) => p.match?.test(s))
  return hits.length === 1 ? hits[0] : undefined
}
