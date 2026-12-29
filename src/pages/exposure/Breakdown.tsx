import { FileDown, Pencil, ShieldQuestion } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Donut } from '@/charts'
import { money0, pct } from '@/core/money'
import { put } from '@/core/store'
import type { Account } from '@/core/types'
import { Button, Card, EmptyState, Select, toast, toastUndo, usePrivacy } from '@/ui'
import { save } from '../accounts/actions'
import { inOrder } from '../accounts/shared'
import { download } from '../reports/parts'
import { answer, breakdownCsv, classifyLabel, knownSlices, knownText, nameOf, ownershipText, rowsOf, sectorOf, withIndustries } from './logic'
import { colorsFor, SliceTable, StackedBar, type PageContext } from './parts'
import { internationalText, marketParts } from './regions'
import { TAX_OPTIONS, withTax, type TaxChoice } from './tax'
import type { ViewInfo } from './views'

export function Breakdown({ ctx, view }: { ctx: PageContext; view: ViewInfo }) {
  const { report, data } = ctx
  const b = report.breakdowns[view.id]
  const privacy = usePrivacy()
  const [active, setActive] = useState<string | null>(null)
  const rows = useMemo(() => {
    const list = rowsOf(b, view.many)
    return view.id === 'sector' ? withIndustries(list, report.breakdowns.industry, sectorOf) : list
  }, [b, view, report])
  const none = b.classified < 1 && !knownSlices(b).length
  const colors = useMemo(() => colorsFor(view.id, rows, data), [view.id, rows, data])
  const bonds = view.id === 'creditQuality' || view.id === 'maturity'
  const unknown = rows.find((r) => r.kind === 'unknown')
  const na = rows.find((r) => r.kind === 'na')?.share ?? 0
  const fixable = unknown?.sources.flatMap((s) => data.holdings.find((h) => h.id === s.id) ?? []) ?? []
  const tax = view.id === 'taxTreatment'

  const exportCsv = () => {
    download(`ledgerly-exposure-${view.id}-${ctx.today}.csv`, breakdownCsv(b, view.label, report.total), 'text/csv')
    toast(privacy ? 'CSV downloaded. It contains the real amounts.' : 'CSV downloaded')
  }
  return (
    <article>
      <header className="page-head exp-head">
        <div className="exp-heading"><h2>{view.label}</h2><p>{view.about}</p></div>
        <div className="exp-tools">{ctx.filter}<Button icon={<FileDown size={17} strokeWidth={1.75} aria-hidden />} disabled={!b.base} onClick={exportCsv}>Export CSV</Button></div>
      </header>
      <div className="stack">
        {b.base > 0 && <p className="exp-answer">{answer(view.id, report, data)}</p>}
        {!b.base ? (
          <Card><EmptyState icon={<view.icon size={20} />} title={bonds ? 'No bonds here' : 'Nothing to break down'}>
            {bonds ? 'This view covers bonds and bond funds only. If a fund holds some bonds, add their ratings and maturities when you classify it.' : 'Choose another account or scope.'}
          </EmptyState></Card>
        ) : (
          <div className="exp-split">
            <div className="stack">
              <Card>
                <Donut
                  items={rows.map((r) => ({ key: r.key, label: r.label, value: r.value, color: colors.get(r.key) }))} label={`${view.label} breakdown`} size={230} className="exp-donut"
                  hideValues={privacy} formatValue={money0} centerLabel={bonds ? 'Bonds' : 'Total'} total={b.base} activeKey={active} onActiveChange={setActive}
                />
                <div className="exp-known">
                  <div className="between"><span className="strong">{none ? 'Nothing classified yet' : !knownSlices(b).length ? 'Nothing to classify' : `${knownText(b.classified)} classified`}</span>{unknown && <span className="text-3">{pct(unknown.share, 1)} unknown</span>}</div>
                  <StackedBar label="Classified" parts={[{ key: 'known', label: 'Classified', share: b.classified - na, color: 'var(--accent)' }, { key: 'na', label: 'Not applicable', share: na, color: '#7d8590' }, { key: 'unknown', label: 'Unknown', share: 1 - b.classified, unknown: true }]} />
                  {unknown && (
                    <p className="hint">
                      {!none ? 'The unknown part is kept separate, so the real share of any row could be higher.' : 'It fills in as you classify your holdings.'}
                      {!fixable.length && !tax && ' It comes from accounts that cannot be classified yet.'}
                    </p>
                  )}
                  {fixable.length > 0 && !tax && <Button size="sm" block icon={<Pencil size={14} aria-hidden />} onClick={() => ctx.classify(fixable[0].id)}>{classifyLabel(fixable[0])} {nameOf(fixable[0])}</Button>}
                </div>
              </Card>
              {tax && <TaxCard ctx={ctx} />}
            </div>
            <div className="stack">
              {view.id === 'region' && <RegionCard ctx={ctx} />}
              <Card padded={false}>
                {none && (
                  <div className="exp-callout"><ShieldQuestion size={18} aria-hidden /><span>Open the row below to see which holdings need a {view.label.toLowerCase()}.</span></div>
                )}
                <SliceTable
                  ctx={ctx} rows={rows} base={b.base} colors={colors} nameLabel={view.label} shareLabel={bonds ? 'Share of bonds' : 'Share'} caption={`${view.label} breakdown`}
                  active={active} onActive={setActive} initial={none ? unknown?.key : undefined} unknownAction={tax ? () => null : undefined}
                  detail={view.id === 'company' ? (r) => sentence(ownershipText(r, data)) : undefined} childTitle={view.id === 'sector' ? 'Industries in this sector' : undefined}
                />
              </Card>
            </div>
          </div>
        )}
      </div>
    </article>
  )
}

export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function RegionCard({ ctx }: { ctx: PageContext }) {
  const parts = marketParts(ctx.report)
  return (
    <Card className="exp-region">
      <StackedBar label="US, developed and emerging markets" parts={parts} />
      <ul>{parts.map((p) => <li key={p.key}><i aria-hidden className={`exp-dot ${p.unknown ? 'is-unknown' : ''}`} style={{ '--c': p.color } as React.CSSProperties} />{p.label} <b className="num">{pct(p.share, 1)}</b></li>)}</ul>
      <p className="hint exp-gap">{internationalText(ctx.report)}</p>
    </Card>
  )
}

function TaxCard({ ctx }: { ctx: PageContext }) {
  const accounts = inOrder(ctx.data.accounts.filter((a) => a.kind === 'investment' && (!ctx.account || a.id === ctx.account.id)))
  if (!accounts.length) return null
  const set = (a: Account, value: TaxChoice) => {
    save('Set tax treatment', [put('accounts', withTax(a, value))])
    toastUndo(`Tax treatment of ${a.name} saved`)
  }
  return (
    <Card title="Set by account">
      <div className="stack-sm">
        {accounts.map((a) => (
          <Select key={a.id} label={a.name} value={a.taxTreatment ?? 'unset'} onChange={(v) => set(a, v)} options={TAX_OPTIONS} />
        ))}
      </div>
    </Card>
  )
}
