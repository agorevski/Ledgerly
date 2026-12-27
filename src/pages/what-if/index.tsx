import { FlaskConical, Landmark, Plus } from 'lucide-react'
import { useCallback, useDeferredValue, useMemo, useState } from 'react'
import { href, navigate, useToday } from '@/app'
import { addMonths } from '@/core/dates'
import { whatIf } from '@/engine'
import { Button, EmptyState, Icon, Money, PopoverTrigger } from '@/ui'
import { useLedgerData } from '../goals/use-ledger-data'
import { DecisionCard } from './DecisionCard'
import { createDecision, KIND_ORDER, KINDS, pruneItems, unavailable } from './decisions'
import { addItem, replaceDraft, startDraft, useDraft, type Horizon } from './draft'
import { Results } from './Results'
import { ScenarioMenu } from './ScenarioMenu'
import './what-if.css'

export default function WhatIfPage() {
  const data = useLedgerData()
  return data.accounts.length ? <Simulator /> : (
    <div className="page">
      <EmptyState icon={<Landmark size={22} />} title="Add an account first" action={<Button variant="primary" onClick={() => navigate(href('accounts'))}>Go to accounts</Button>}>
        The simulator starts from your balances and recurring payments, then shows what a decision would change.
      </EmptyState>
    </div>
  )
}

function Simulator() {
  const data = useLedgerData()
  const today = useToday()
  useState(() => startDraft(data, today))
  const draft = useDraft()
  const { example, horizon } = draft
  const items = useMemo(() => pruneItems(draft.items, data), [draft.items, data])
  // Cards follow the pointer at once; the projection catches up as soon as the browser has time.
  const settled = useDeferredValue(items)
  const result = useMemo(() => whatIf(data, settled, today, { months: Number(horizon) }), [data, settled, today, horizon])
  const onHorizon = useCallback((h: Horizon) => useDraft.setState({ horizon: h }), [])
  const end = addMonths(today, Number(horizon))
  const add = (
    <PopoverTrigger label="Add a decision" width="anchor" className="menu wi-add-pop" trigger={<Button block icon={<Plus size={17} />}>Add a decision</Button>}>
      {(close) => KIND_ORDER.map((k) => {
        const why = unavailable(k, data, today)
        return (
          <button key={k} type="button" className="menu-item" disabled={!!why} onClick={() => { close(); addItem(createDecision(k, data, today)) }}>
            <span className="menu-icon"><Icon name={KINDS[k].icon} size={18} /></span>
            <span className="grow">{KINDS[k].name}<span className="hint">{why ?? KINDS[k].description}</span></span>
          </button>
        )
      })}
    </PopoverTrigger>
  )
  return (
    <div className="page wi-page">
      <div className="wi-side">
        <ScenarioMenu data={data} items={items} />
        {example && (
          <div className="wi-example">
            <span className="grow">This is an example. Change anything, or start with your own.</span>
            <Button size="sm" onClick={() => replaceDraft({ items: [], scenarioId: null, example: false }, 'Example cleared')}>Clear it</Button>
          </div>
        )}
        {add}
        {items.map((i) => <DecisionCard key={i.id} item={i} data={data} today={today} end={end} />)}
        {!items.length && <div className="card"><EmptyState compact icon={<FlaskConical size={22} />} title="No decisions yet">Add one to see how it changes your cash, savings and goals. Stack as many as you like.</EmptyState></div>}
      </div>
      <Results result={result} today={today} horizon={horizon} onHorizon={onHorizon} />
      <div className="wi-mini" aria-hidden>
        <span>With this plan</span><b><Money value={result.scenario.points.at(-1)!.balance} precision="whole" /></b>
        {result.change.endBalance !== 0 && <Money value={result.change.endBalance} precision="whole" tone="auto" sign="always" />}
      </div>
    </div>
  )
}
