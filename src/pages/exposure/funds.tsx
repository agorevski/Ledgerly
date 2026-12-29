import { pct } from '@/core/money'
import type { Holding, ISODate, LedgerData } from '@/core/types'
import { positions, type ExposureReport } from '@/engine'
import { MerchantAvatar } from '@/ui'
import { isSimilar, looksLikeFund, nameOf } from './logic'

export interface FundOverlap { a: Holding; b: Holding; share: number; companies: string[]; same: boolean }
/** Pairs of funds. A company owned directly and through a fund is shown with the companies instead. */
export const fundOverlaps = (report: ExposureReport, data: LedgerData): FundOverlap[] =>
  report.overlaps.flatMap((o) => {
    const a = data.holdings.find((h) => h.id === o.a)
    const b = data.holdings.find((h) => h.id === o.b)
    if (!a || !b || !looksLikeFund(a, false) || !looksLikeFund(b, false)) return []
    const same = !!a.symbol && a.symbol === b.symbol
    return [{ a, b, same, share: same ? 1 : o.share, companies: o.companies }]
  }).sort((x, y) => y.share - x.share)

export const overlapAnswer = (list: FundOverlap[]): string => {
  const top = list.find((o) => !o.same) ?? list[0]
  if (!top) return 'No overlap is known. It can only be measured when companies are listed for at least two of your funds.'
  if (top.same) return `You hold ${nameOf(top.a)} in two accounts.`
  return `${nameOf(top.a)} and ${nameOf(top.b)} have at least ${pct(top.share, 1)} in common, because both hold ${listText(top.companies)}.`
}
const listText = (c: string[]) => (c.length > 3 ? `${c.slice(0, 3).join(', ')} and ${c.length - 3} more` : c.length > 1 ? `${c.slice(0, -1).join(', ')} and ${c.at(-1)}` : c[0] ?? 'some of the same companies')

export function OverlapList({ list, data }: { list: FundOverlap[]; data: LedgerData }) {
  const account = (h: Holding) => data.accounts.find((a) => a.id === h.accountId)?.name
  return (
    <ul className="exp-overlaps list-lined">
      {list.map(({ a, b, share, companies, same }) => (
        <li key={`${a.id}-${b.id}`}>
          <span className="exp-pair"><MerchantAvatar name={nameOf(a)} color={a.color} size="sm" /><MerchantAvatar name={nameOf(b)} color={b.color} size="sm" /></span>
          <span className="grow">
            <span className="strong">{same ? `${nameOf(a)} in ${account(a)} and ${account(b)}` : `${nameOf(a)} and ${nameOf(b)}`}</span>
            <span className="hint">{same ? 'The same fund in two accounts' : `Both hold ${listText(companies)}`}{!same && (isSimilar(a) || isSimilar(b)) && <span className="text-warning">. {[a, b].filter(isSimilar).map(nameOf).join(' and ')} {isSimilar(a) && isSimilar(b) ? 'use' : 'uses'} figures of a similar fund</span>}</span>
          </span>
          <span className="exp-overlap-end">{!same && <span className="text-3 text-sm">at least </span>}<b className="num">{same ? '100%' : pct(share, 1)}</b></span>
        </li>
      ))}
    </ul>
  )
}

/** Funds with a value, most expensive first, then those whose cost is unknown. */
export const fundCosts = (data: LedgerData, today: ISODate, accountId?: string) => {
  const kinds = new Map(data.accounts.map((a) => [a.id, a.kind]))
  return positions(data, today, accountId)
    .filter((p) => p.value > 0 && kinds.get(p.holding.accountId) === 'investment' && (p.holding.exposure?.expenseRatio !== undefined || looksLikeFund(p.holding, false)))
    .map((p) => ({ holding: p.holding, value: p.value, ratio: p.holding.exposure?.expenseRatio, cost: Math.round(p.value * (p.holding.exposure?.expenseRatio ?? 0)) }))
    .sort((a, b) => Number(a.ratio === undefined) - Number(b.ratio === undefined) || b.cost - a.cost || b.value - a.value)
}
