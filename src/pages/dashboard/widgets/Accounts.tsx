import { useMemo } from 'react'
import { href } from '@/app'
import { fmtDate } from '@/core/dates'
import type { AccountKind } from '@/core/types'
import { balances } from '@/engine'
import { AccountIcon, Button, Card, EmptyState, Icon, inOrder, Money } from '@/ui'
import { asOfNote, go, type Props } from './shared'


const KIND: Record<AccountKind, string> = {
  checking: 'Checking', savings: 'Savings', cash: 'Cash', credit: 'Credit card', investment: 'Investments', loan: 'Loan', asset: 'Asset',
}

export function AccountsWidget({ view }: Props) {
  const { data, asOf, current } = view
  const rows = useMemo(() => {
    const value = balances(data, asOf)
    return inOrder(data.accounts.filter((a) => !a.archived && a.openingDate <= asOf)).map((a) => ({ a, value: value[a.id] }))
  }, [data, asOf])
  return (
    <Card className="dash-card" title="Accounts" href={href('accounts')} aside={rows.length > 0 && asOfNote(view)}>
      {rows.length ? (
        <>
          <ul className="dash-list">
            {rows.slice(0, 6).map(({ a, value }) => (
              <li key={a.id}>
                <a className="dash-row" href={href('accounts', a.id)}>
                  <AccountIcon account={a} />
                  <span className="grow"><span className="dash-name truncate">{a.name}</span><span className="hint truncate">{KIND[a.kind]}</span></span>
                  <span className="strong"><Money value={value} /></span>
                </a>
              </li>
            ))}
          </ul>
          {rows.length > 6 && <a className="dash-more" href={href('accounts')}>{rows.length - 6} more</a>}
        </>
      ) : (
        <EmptyState compact icon={<Icon name="landmark" size={20} />} title={current ? 'No accounts yet' : `No accounts by ${fmtDate(asOf)}`} action={current && <Button size="sm" onClick={go(href('accounts'))}>Add an account</Button>} />
      )}
    </Card>
  )
}
