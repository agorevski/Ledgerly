import { useMemo } from 'react'
import { href, navigate } from '@/app'
import type { Cents } from '@/core/types'
import { gainsReport, type DisposalPart, type InvestmentIncome } from '@/engine'
import { Button, Card, EmptyState, Money } from '@/ui'
import { KINDS, METHODS, NOT_TAX_ADVICE, TERMS } from '../investments/parts'
import { defineTable, Figure, Figures, Report, type ReportContext } from './parts'

interface SaleRow { key: string; date: string; holdingId: string; holding: string; account: string; how: string; part: DisposalPart }
interface HoldingRow { id: string; name: string; dividends: Cents; interest: Cents; gains: Cents; unknown: boolean }

/** Realised gains by holding period, with investment income and fees. */
export function Gains({ ctx }: { ctx: ReportContext }) {
  const { data, span, accountId } = ctx
  const r = useMemo(() => {
    const report = gainsReport(data, span.from, span.to, accountId)
    const holdings = new Map(data.holdings.map((h) => [h.id, h.symbol || h.name]))
    const accounts = new Map(data.accounts.map((a) => [a.id, a.name]))
    const payees = new Map(data.transactions.map((t) => [t.id, t.payee]))
    const sales = report.disposals.flatMap((d) => d.parts.map((part, i): SaleRow => ({
      key: `${d.id} ${i}`, date: d.date, holdingId: d.holdingId, holding: holdings.get(d.holdingId) ?? 'Deleted holding', account: accounts.get(d.accountId) ?? '',
      how: d.kind === 'sell' ? METHODS[d.method] : KINDS[d.kind].label, part,
    }))).reverse()
    const rows = new Map<string, HoldingRow>()
    const of = (id: string | undefined, accountOf: string) => {
      const key = id ?? `cash ${accountOf}`
      let x = rows.get(key)
      if (!x) rows.set(key, (x = { id: key, name: id ? holdings.get(id) ?? 'Deleted holding' : `${accounts.get(accountOf) ?? 'An account'}, not linked to a holding`, dividends: 0, interest: 0, gains: 0, unknown: false }))
      return x
    }
    for (const d of report.disposals) { const x = of(d.holdingId, d.accountId); x.gains += d.gain; x.unknown ||= !d.complete }
    for (const i of report.income) of(i.holdingId, i.accountId)[i.kind === 'dividend' ? 'dividends' : 'interest'] += i.amount
    const income = report.income.map((i): InvestmentIncome & { what: string; account: string } => ({ ...i, what: i.holdingId ? holdings.get(i.holdingId) ?? 'Deleted holding' : payees.get(i.id) || 'Cash', account: accounts.get(i.accountId) ?? '' })).reverse()
    return { ...report, sales, rows: [...rows.values()].sort((a, b) => b.gains + b.dividends + b.interest - a.gains - a.dividends - a.interest), incomeRows: income }
  }, [data, span, accountId])
  const any = data.accounts.some((a) => a.kind === 'investment')
  const incomeTotal = r.dividends + r.interest
  return (
    <Report
      ctx={ctx} id="gains" title="Gains and income" note={<>Long term is more than a year. {NOT_TAX_ADVICE}</>}
      empty={r.sales.length || r.income.length || r.fees ? undefined : (
        <EmptyState title={any ? 'No sales, dividends or fees in this period' : 'No investment accounts yet'} action={<Button onClick={() => navigate(href('investments'))}>Open investments</Button>}>
          {any ? 'Choose a longer date range or another account.' : 'Add an investment account to follow gains and dividends.'}
        </EmptyState>
      )}
      tables={[
        defineTable<HoldingRow>({
          id: 'holdings', title: 'By holding', rows: r.rows, rowKey: (x) => x.id, link: (x) => (x.id.startsWith('cash ') ? null : href('investments', x.id)),
          columns: [
            { key: 'holding', label: 'Holding', value: (x) => x.name },
            { key: 'dividends', label: 'Dividends', kind: 'money', value: (x) => x.dividends || null },
            { key: 'interest', label: 'Interest', kind: 'money', value: (x) => x.interest || null },
            { key: 'gains', label: 'Realised gain', kind: 'money', tone: 'auto', sign: 'always', value: (x) => x.gains || (x.unknown ? null : 0) },
          ],
          total: ['Total', r.dividends, r.interest, r.gains.total],
        }),
        defineTable<SaleRow>({
          id: 'sales', title: 'Sales and lots', rows: r.sales, rowKey: (x) => x.key, link: (x) => href('investments', x.holdingId), empty: 'Nothing sold in this period',
          columns: [
            { key: 'date', label: 'Sold', kind: 'date', value: (x) => x.date },
            { key: 'holding', label: 'Holding', value: (x) => x.holding, cell: (x) => <>{x.holding}<span className="hint truncate">{x.account}</span></> },
            { key: 'bought', label: 'Bought', kind: 'date', value: (x) => x.part.acquired ?? null, muted: true },
            { key: 'term', label: 'Held', value: (x) => `${TERMS[x.part.term]}, ${x.how.toLowerCase()}`, cell: (x) => <>{TERMS[x.part.term]}<span className="hint">{x.how}</span></>, muted: true },
            { key: 'shares', label: 'Shares', kind: 'number', value: (x) => x.part.quantity.toNumber() },
            { key: 'proceeds', label: 'Received', kind: 'money', value: (x) => x.part.proceeds },
            { key: 'cost', label: 'Cost', kind: 'money', value: (x) => x.part.cost },
            { key: 'gain', label: 'Gain', kind: 'money', tone: 'auto', sign: 'always', value: (x) => x.part.gain },
          ],
          total: ['Total', null, null, null, null, r.sales.reduce((s, x) => s + (x.part.proceeds ?? 0), 0), r.sales.reduce((s, x) => s + (x.part.cost ?? 0), 0), r.gains.total],
          note: r.complete ? undefined : <>A dash means the cost is not known. <Money value={r.unknownProceeds} /> was received for those shares, and the total gain leaves it out.</>,
        }),
        defineTable<(typeof r.incomeRows)[number]>({
          id: 'income', title: 'Dividends and interest', rows: r.incomeRows, rowKey: (x) => `${x.id} ${x.kind}`, link: (x) => (x.holdingId ? href('investments', x.holdingId) : null), empty: 'None in this period',
          columns: [
            { key: 'date', label: 'Date', kind: 'date', value: (x) => x.date },
            { key: 'what', label: 'From', value: (x) => x.what, cell: (x) => <>{x.what}<span className="hint truncate">{x.account}</span></> },
            { key: 'kind', label: 'Type', value: (x) => (x.kind === 'interest' ? 'Interest' : x.reinvested ? 'Dividend, reinvested' : 'Dividend'), muted: true },
            { key: 'amount', label: 'Amount', kind: 'money', value: (x) => x.amount },
          ],
          total: ['Total', null, null, incomeTotal],
          note: r.otherIncome ? <>Income of <Money value={r.otherIncome} /> in these accounts is not included, because its category is neither dividends nor interest.</> : undefined,
        }),
      ]}
    >
      <Card>
        <Figures>
          <Figure label="Realised gain" value={r.sales.length && !r.complete && !r.gains.total ? 'Not known' : r.gains.total} tone="auto" sub={r.complete ? undefined : 'Where the cost is known'} />
          <Figure label="Short term" value={r.gains.short} tone="auto" />
          <Figure label="Long term" value={r.gains.long} tone="auto" sub={r.gains.unknown ? <><Money value={r.gains.unknown} precision="whole" /> more has no purchase date</> : undefined} />
          <Figure label="Dividends and interest" value={incomeTotal} sub={r.reinvested ? <><Money value={r.reinvested} precision="whole" /> reinvested</> : undefined} />
          <Figure label="Fees" value={r.fees} sub={r.tradingFees ? 'Trading fees already lower the gains' : undefined} />
        </Figures>
      </Card>
    </Report>
  )
}
