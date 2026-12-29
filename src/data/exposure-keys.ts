import type { ExposureDimension } from '@/core/types'

export type Market = 'us' | 'developed' | 'emerging'
interface Key {
  key: string
  label: string
  group?: string
  /** Regions only: for the US, developed and emerging split. */
  market?: Market
  /** Countries only: the region it counts in. */
  region?: string
}
const keys = (group: string | undefined, rows: Record<string, string>): Key[] =>
  Object.entries(rows).map(([key, label]) => (group ? { key, label, group } : { key, label }))
const inMarket = (market: Market, rows: Key[]): Key[] => rows.map((k) => ({ ...k, market }))

/** The MSCI market classification. Argentina and Vietnam are neither developed nor emerging there, so they have no region. */
const COUNTRIES_OF: Record<string, string> = {
  us: 'US', canada: 'CA', uk: 'GB', japan: 'JP', 'middle-east-developed': 'IL',
  'europe-developed': 'DE FR CH NL SE ES IT DK BE FI NO IE AT PT LU',
  'pacific-developed': 'AU NZ HK SG',
  'emerging-asia': 'CN TW KR IN TH MY ID PH',
  'emerging-americas': 'BR MX CL PE CO',
  'emerging-emea': 'GR PL CZ HU TR ZA SA AE QA KW EG',
}
const REGION_OF = new Map(Object.entries(COUNTRIES_OF).flatMap(([region, countries]) => countries.split(' ').map((c) => [c, region] as const)))
const inRegions = (rows: Key[]): Key[] => rows.map((k) => (REGION_OF.has(k.key) ? { ...k, region: REGION_OF.get(k.key) } : k))

/**
 * Choices for each dimension. Region follows the MSCI market classification, so Korea and Greece count as emerging.
 * Countries use ISO 3166 codes and currencies ISO 4217 codes.
 */
export const EXPOSURE_KEYS: Record<ExposureDimension, Key[]> = {
  region: [
    ...inMarket('us', keys('US', { us: 'United States' })),
    ...inMarket('developed', keys('International', {
      canada: 'Canada', uk: 'United Kingdom', 'europe-developed': 'Developed Europe', japan: 'Japan', 'pacific-developed': 'Developed Asia Pacific',
      'middle-east-developed': 'Developed Middle East', 'developed-other': 'Developed markets, unspecified',
    })),
    ...inMarket('emerging', keys('International', {
      'emerging-asia': 'Emerging Asia', 'emerging-americas': 'Emerging Latin America', 'emerging-emea': 'Emerging Europe, Middle East and Africa',
      'emerging-other': 'Emerging markets, unspecified',
    })),
  ],
  country: inRegions(keys(undefined, {
    US: 'United States', CA: 'Canada', GB: 'United Kingdom', JP: 'Japan', CN: 'China', TW: 'Taiwan', KR: 'South Korea', IN: 'India',
    DE: 'Germany', FR: 'France', CH: 'Switzerland', NL: 'Netherlands', SE: 'Sweden', ES: 'Spain', IT: 'Italy', DK: 'Denmark', BE: 'Belgium',
    FI: 'Finland', NO: 'Norway', IE: 'Ireland', AT: 'Austria', PT: 'Portugal', LU: 'Luxembourg', GR: 'Greece', PL: 'Poland', CZ: 'Czech Republic',
    HU: 'Hungary', TR: 'Turkey', AU: 'Australia', NZ: 'New Zealand', HK: 'Hong Kong', SG: 'Singapore', IL: 'Israel',
    BR: 'Brazil', MX: 'Mexico', CL: 'Chile', PE: 'Peru', CO: 'Colombia', AR: 'Argentina', ZA: 'South Africa', SA: 'Saudi Arabia',
    AE: 'United Arab Emirates', QA: 'Qatar', KW: 'Kuwait', EG: 'Egypt', TH: 'Thailand', MY: 'Malaysia', ID: 'Indonesia', PH: 'Philippines', VN: 'Vietnam',
  })),
  sector: keys(undefined, {
    'information-technology': 'Information technology', financials: 'Financials', 'health-care': 'Health care', 'consumer-discretionary': 'Consumer discretionary',
    'communication-services': 'Communication services', industrials: 'Industrials', 'consumer-staples': 'Consumer staples', energy: 'Energy',
    utilities: 'Utilities', 'real-estate': 'Real estate', materials: 'Materials',
  }),
  industry: [
    ...keys('Information technology', {
      semiconductors: 'Semiconductors', 'semiconductor-equipment': 'Semiconductor equipment', software: 'Software', 'it-services': 'IT services',
      'technology-hardware': 'Computers, phones and storage', 'communications-equipment': 'Communications equipment', 'electronic-components': 'Electronic equipment and components',
    }),
    ...keys('Financials', {
      banks: 'Banks', 'capital-markets': 'Capital markets', insurance: 'Insurance', payments: 'Payments and financial services', 'consumer-finance': 'Consumer finance',
    }),
    ...keys('Health care', {
      biotechnology: 'Biotechnology', pharmaceuticals: 'Pharmaceuticals', 'medical-devices': 'Medical devices and supplies',
      'health-care-services': 'Health care providers and services', 'life-sciences-tools': 'Life sciences tools',
    }),
    ...keys('Consumer discretionary', {
      homebuilding: 'Homebuilding', automobiles: 'Automobiles', 'auto-components': 'Auto components', 'broadline-retail': 'Online and broadline retail',
      'specialty-retail': 'Specialty retail', 'hotels-restaurants-leisure': 'Hotels, restaurants and leisure', 'apparel-luxury': 'Apparel and luxury goods',
      'household-durables': 'Household durables, excluding homebuilding',
    }),
    ...keys('Communication services', { 'interactive-media': 'Interactive media', 'media-entertainment': 'Media and entertainment', telecommunications: 'Telecommunications' }),
    ...keys('Industrials', {
      'aerospace-defence': 'Aerospace and defence', 'construction-engineering': 'Construction and engineering', 'building-products': 'Building products',
      machinery: 'Machinery', 'electrical-equipment': 'Electrical equipment', transportation: 'Airlines, rail and freight',
      'commercial-services': 'Commercial and professional services', conglomerates: 'Industrial conglomerates', 'trading-distribution': 'Trading and distribution',
    }),
    ...keys('Consumer staples', {
      'food-beverage': 'Food and beverages', 'staples-retail': 'Food and staples retail', 'household-personal': 'Household and personal products', tobacco: 'Tobacco',
    }),
    ...keys('Energy', { 'oil-gas': 'Oil, gas and fuels', 'energy-equipment': 'Energy equipment and services' }),
    ...keys('Utilities', { 'electric-utilities': 'Electric and multi-utilities', 'gas-water-utilities': 'Gas and water utilities', 'renewable-power': 'Independent and renewable power' }),
    ...keys('Real estate', {
      'residential-reits': 'Residential REITs', 'retail-reits': 'Retail REITs', 'industrial-reits': 'Industrial REITs', 'office-reits': 'Office REITs',
      'health-care-reits': 'Health care REITs', 'specialized-reits': 'Data centre, tower and other specialised REITs', 'real-estate-services': 'Real estate management and development',
    }),
    ...keys('Materials', { chemicals: 'Chemicals', 'metals-mining': 'Metals and mining', 'construction-materials': 'Construction materials', packaging: 'Containers, packaging and paper' }),
  ],
  currency: keys(undefined, {
    USD: 'US dollar', EUR: 'Euro', JPY: 'Japanese yen', GBP: 'British pound', CAD: 'Canadian dollar', CHF: 'Swiss franc', AUD: 'Australian dollar',
    NZD: 'New Zealand dollar', CNY: 'Chinese yuan', HKD: 'Hong Kong dollar', TWD: 'New Taiwan dollar', KRW: 'South Korean won', INR: 'Indian rupee',
    SGD: 'Singapore dollar', SEK: 'Swedish krona', NOK: 'Norwegian krone', DKK: 'Danish krone', ILS: 'Israeli shekel', BRL: 'Brazilian real', MXN: 'Mexican peso',
    CLP: 'Chilean peso', COP: 'Colombian peso', PEN: 'Peruvian sol', ZAR: 'South African rand', SAR: 'Saudi riyal', AED: 'UAE dirham', QAR: 'Qatari riyal',
    KWD: 'Kuwaiti dinar', EGP: 'Egyptian pound', PLN: 'Polish zloty', CZK: 'Czech koruna', HUF: 'Hungarian forint', TRY: 'Turkish lira',
    THB: 'Thai baht', MYR: 'Malaysian ringgit', IDR: 'Indonesian rupiah', PHP: 'Philippine peso', VND: 'Vietnamese dong',
  }),
  marketCap: keys(undefined, { mega: 'Mega cap', large: 'Large cap', mid: 'Mid cap', small: 'Small cap', micro: 'Micro cap' }),
  style: keys(undefined, { value: 'Value', blend: 'Blend', growth: 'Growth' }),
  creditQuality: keys(undefined, {
    'us-government': 'US government and agency', aaa: 'AAA', aa: 'AA', a: 'A', bbb: 'BBB', bb: 'BB', b: 'B', 'ccc-below': 'CCC and below', 'not-rated': 'Not rated',
  }),
  maturity: keys(undefined, {
    '0-1': 'Under 1 year', '1-3': '1 to 3 years', '3-5': '3 to 5 years', '5-7': '5 to 7 years', '7-10': '7 to 10 years', '10-20': '10 to 20 years', '20-plus': 'Over 20 years',
  }),
}
