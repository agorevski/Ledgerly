import {
  Briefcase, Building2, CalendarClock, Coins, Factory, Flag, Globe, Landmark, Layers, Percent, Ruler, ShieldCheck, Sprout, Wallet, type LucideIcon,
} from 'lucide-react'
import type { ExposureDimension } from '@/core/types'
import type { ExposureView } from '@/engine'

export interface ViewInfo {
  id: ExposureView
  label: string
  /** Plural noun for the grouped tail and the export, e.g. "countries". */
  many: string
  icon: LucideIcon
  about: string
}

export const VIEW_GROUPS: { label: string; items: ViewInfo[] }[] = [
  { label: 'Geography', items: [
    { id: 'region', label: 'Region', many: 'regions', icon: Globe, about: 'Where the companies and issuers you own are based, and how developed those markets are.' },
    { id: 'country', label: 'Country', many: 'countries', icon: Flag, about: 'The home country of the companies and issuers you own. It does not show where they earn their revenue.' },
  ] },
  { label: 'Business', items: [
    { id: 'sector', label: 'Sector', many: 'sectors', icon: Briefcase, about: 'The parts of the economy your money is in. Open a sector to see the industries inside it.' },
    { id: 'industry', label: 'Industry', many: 'industries', icon: Factory, about: 'A closer look inside each sector.' },
    { id: 'company', label: 'Company', many: 'companies', icon: Building2, about: 'Shares you own directly, plus the companies listed inside your funds.' },
    { id: 'marketCap', label: 'Company size', many: 'sizes', icon: Ruler, about: 'How large the companies you own are, by market value.' },
    { id: 'style', label: 'Style', many: 'styles', icon: Sprout, about: 'Whether your shares lean towards value or growth.' },
  ] },
  { label: 'Currency', items: [
    { id: 'currency', label: 'Currency', many: 'currencies', icon: Coins, about: 'The currencies your investments are priced in, looking through funds.' },
  ] },
  { label: 'Bonds', items: [
    { id: 'creditQuality', label: 'Credit quality', many: 'ratings', icon: ShieldCheck, about: 'How likely the issuers of your bonds are to repay, by rating. Bonds only.' },
    { id: 'maturity', label: 'Maturity', many: 'ranges', icon: CalendarClock, about: 'How long until your bonds are repaid. Bonds only.' },
  ] },
  { label: 'Structure', items: [
    { id: 'assetClass', label: 'Asset class', many: 'classes', icon: Layers, about: 'The kinds of things you own.' },
    { id: 'taxTreatment', label: 'Tax treatment', many: 'treatments', icon: Percent, about: 'How your accounts are taxed.' },
    { id: 'account', label: 'Account', many: 'accounts', icon: Wallet, about: 'Which accounts hold your money.' },
    { id: 'institution', label: 'Institution', many: 'institutions', icon: Landmark, about: 'Which banks and brokers hold your money.' },
  ] },
]
export const VIEWS = VIEW_GROUPS.flatMap((g) => g.items)

export const DIMENSIONS: { id: ExposureDimension; label: string; bond?: boolean }[] = [
  { id: 'region', label: 'Region' }, { id: 'country', label: 'Country' }, { id: 'sector', label: 'Sector' }, { id: 'industry', label: 'Industry' },
  { id: 'currency', label: 'Currency' }, { id: 'marketCap', label: 'Company size' }, { id: 'style', label: 'Style' },
  { id: 'creditQuality', label: 'Credit quality', bond: true }, { id: 'maturity', label: 'Maturity', bond: true },
]
