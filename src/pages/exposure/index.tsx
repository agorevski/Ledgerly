import { ChartPie, Combine, LayoutGrid, Plus, ReceiptText, Scale } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { HeaderControls, href, navigate, saveSettings, setQuery, useRoute, useToday } from '@/app'
import { refreshReferences, restoreReferences } from '@/data/exposure-live'
import { exposure, isDebt, type ExposureOptions } from '@/engine'
import { AccountIcon, Button, EmptyState, Segmented, Select } from '@/ui'
import { inOrder, useData } from '../accounts/shared'
import { SubNav } from '../reports/SubNav'
import { Breakdown } from './Breakdown'
import { ClassifyDialog } from './Classify'
import { Concentration, CostsPage, OverlapPage } from './Concentration'
import { readLimits, type Limits } from './logic'
import { Overview } from './Overview'
import { HatchDefs, type PageContext } from './parts'
import { VIEW_GROUPS, VIEWS } from './views'
import './exposure.css'

const EXTRA = [
  { id: 'concentration', label: 'Concentration', icon: Scale },
  { id: 'overlap', label: 'Fund overlap', icon: Combine },
  { id: 'costs', label: 'Fund costs', icon: ReceiptText },
] as const

export default function ExposurePage() {
  const { path, query } = useRoute()
  const data = useData()
  const today = useToday()
  // Before the first render, so that a dialog opened by the address already knows what is published.
  useState(() => restoreReferences(today))
  useEffect(() => { void refreshReferences(today) }, [today])
  const limits = readLimits(data.settings.exposureLimits)
  const scope: ExposureOptions['scope'] = query.get('scope') === 'net-worth' ? 'net-worth' : 'investments'
  const view = VIEWS.find((v) => v.id === path[0])
  const current = view?.id ?? EXTRA.find((e) => e.id === path[0])?.id ?? 'overview'
  const inScope = (kind: Parameters<typeof isDebt>[0], s = scope) => (s === 'investments' ? kind === 'investment' : !isDebt(kind))
  const options = inOrder(data.accounts.filter((a) => inScope(a.kind))).sort((a, b) => Number(a.archived) - Number(b.archived))
  const account = options.find((a) => a.id === query.get('account'))
  const accountId = account?.id
  const report = useMemo(() => exposure(data, today, { scope, ...(accountId ? { accountIds: [accountId] } : {}) }), [data, today, scope, accountId])
  const holding = data.holdings.find((h) => h.id === query.get('classify'))

  useEffect(() => { window.scrollTo(0, 0) }, [current])

  const keep = { scope: scope === 'net-worth' ? scope : null, account: accountId }
  const ctx: PageContext = {
    data, today, report, scope, account, limits,
    setLimits: (next: Limits) => saveSettings({ exposureLimits: next }),
    classify: (id) => setQuery({ classify: id }),
    to: (id) => href('exposure', id ? [id] : [], keep),
    filter: options.length > 1 && (
      <Select
        label="Account" hideLabel value={accountId ?? 'all'} onChange={(id) => setQuery({ account: id === 'all' ? null : id })}
        options={[{ value: 'all', label: scope === 'investments' ? 'All investment accounts' : 'All accounts' }, ...options.map((a) => ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" />, group: a.archived ? 'Archived' : undefined }))]}
      />
    ),
  }
  const setScope = (next: ExposureOptions['scope']) =>
    setQuery({ scope: next === 'net-worth' ? next : null, account: account && inScope(account.kind, next) ? account.id : null })
  const invests = data.accounts.some((a) => a.kind === 'investment')

  return (
    <div className="page wl-page exp-page">
      <HatchDefs />
      <HeaderControls>
        <Segmented label="Scope" value={scope} onChange={setScope} options={[{ value: 'investments', label: 'Investments' }, { value: 'net-worth', label: 'All net worth' }]} />
      </HeaderControls>
      <div className="with-subnav">
        <SubNav
          label="Exposure" current={current}
          groups={[
            { items: [{ id: 'overview', label: 'Overview', icon: LayoutGrid, href: ctx.to() }] },
            { label: 'Risks and costs', items: EXTRA.map((e) => ({ ...e, href: ctx.to(e.id) })) },
            ...VIEW_GROUPS.map((g) => ({ label: g.label, items: g.items.map((i) => ({ id: i.id, label: i.label, icon: i.icon, href: ctx.to(i.id) })) })),
          ]}
        />
        {report.total <= 0 ? (
          <div>
            {ctx.filter && <div className="exp-tools">{ctx.filter}</div>}
            {scope === 'investments' ? (
              <EmptyState
                icon={<ChartPie size={20} />} title={account ? 'This account is empty' : 'Nothing invested yet'}
                action={<>
                  <Button variant="primary" icon={<Plus size={17} />} onClick={() => navigate(invests ? href('investments', [], { add: 'new' }) : href('accounts', [], { add: 'investment' }))}>{invests ? 'Add holding' : 'Add investment account'}</Button>
                  <Button onClick={() => setScope('net-worth')}>Show all net worth</Button>
                </>}
              >Add what you own, and this page shows the countries, sectors, currencies and companies behind it.</EmptyState>
            ) : (
              <EmptyState icon={<ChartPie size={20} />} title="Nothing to show yet" action={<Button variant="primary" icon={<Plus size={17} />} onClick={() => navigate(href('accounts', [], { add: 'checking' }))}>Add an account</Button>}>
                Add accounts with money in them, and this page shows what that money is exposed to.
              </EmptyState>
            )}
          </div>
        ) : view ? <Breakdown key={view.id} ctx={ctx} view={view} /> : current === 'concentration' ? <Concentration ctx={ctx} />
          : current === 'overlap' ? <OverlapPage ctx={ctx} /> : current === 'costs' ? <CostsPage ctx={ctx} /> : <Overview ctx={ctx} />}
      </div>
      {holding && <ClassifyDialog key={holding.id} holding={holding} focus={view?.id} onClose={() => setQuery({ classify: null })} />}
    </div>
  )
}
