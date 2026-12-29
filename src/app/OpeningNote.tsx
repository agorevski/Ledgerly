import { Info } from 'lucide-react'
import { useId } from 'react'
import { fmtDate } from '@/core/dates'
import type { Account, Cents } from '@/core/types'
import type { OpeningChoice, OpeningPlan as Plan } from '@/data'
import { isDebt } from '@/engine'
import { Money } from '@/ui'
import { openingChoice, type OpeningChoices } from '@/data/opening'
import './opening-note.css'

/** `recommended` is the reading that agrees with a balance printed in an imported file. */
type OpeningPlan = Plan & { recommended?: OpeningChoice }

const Balance = ({ account, value }: { account: Account; value: Cents }) =>
  isDebt(account.kind) && value < 0 ? <><Money value={-value} /> owed</> : <Money value={value} />

/** Explains, before saving, what earlier entries do to each account's known balance, and lets the user decide. */
export function OpeningNote({ plans, choices, onChange, tried }: {
  plans: OpeningPlan[]; choices: OpeningChoices; onChange: (choices: OpeningChoices) => void; tried: boolean
}) {
  return <>{plans.map((p) => <Note key={p.account.id} plan={p} choice={openingChoice(p, choices)} tried={tried} onChange={(c) => onChange({ ...choices, [p.account.id]: c })} />)}</>
}

function Note({ plan: p, choice, tried, onChange }: { plan: OpeningPlan; choice: OpeningChoice | null; tried: boolean; onChange: (c: OpeningChoice) => void }) {
  const id = useId()
  const day = fmtDate(p.asOf)
  const { included, added } = p.outcomes
  const missing = tried && !choice
  const option = (value: OpeningChoice, title: string) => (
    <label className="tx-choice">
      <input type="radio" name={id} checked={choice === value} aria-invalid={missing || undefined} onChange={() => onChange(value)} />
      <span>
        <span className="strong">{title}{p.recommended === value && <span className="text-accent"> · agrees with the statement</span>}</span>
        <span className="hint">
          Balance today: <Balance account={p.account} value={p.outcomes[value].today ?? 0} />.
          {value === 'included' && <> The opening balance becomes <Balance account={p.account} value={included.openingBalance} /> on {fmtDate(included.openingDate)}.</>}
          {value === 'added' && added.openingDate !== p.account.openingDate && <> The opening balance stays the same but moves to {fmtDate(added.openingDate)}.</>}
        </span>
      </span>
    </label>
  )
  return (
    <fieldset className="tx-opening" data-account={p.account.id}>
      <legend className="sr-only">Earlier entries in {p.account.name}</legend>
      <p>
        <Info size={16} aria-hidden />
        <span>
          <b>{p.account.name}</b> held <Balance account={p.account} value={p.known} /> at the start of {day}.{' '}
          {p.entries === 0 ? (p.doubt === 'holdings' ? '' : 'This changes something dated before then.') : p.entries === 1 ? 'One entry here is dated before then.' : `${p.entries.toLocaleString('en-US')} entries here are dated before then.`}
          {p.doubt === 'zero' && ' The opening balance is zero, which may only mean it was left blank.'}
          {p.doubt === 'holdings' && ' Some of the imported shares were already there then, so their value may be part of that balance.'}
          {p.doubt === 'in-use' && ' The account already has other entries, so please check which is right.'}
        </span>
      </p>
      {option('included', p.doubt === 'holdings' ? 'That balance already includes the shares' : p.entries ? 'That balance already includes earlier entries' : 'Keep that balance')}
      {option('added', p.doubt === 'holdings' ? 'That balance was cash only, so add the shares' : p.entries ? 'That balance does not include them, so add them' : 'Let that balance change')}
      {p.sameDay > 0 && <p className="hint">{p.sameDay === 1 ? 'One entry is' : `${p.sameDay} entries are`} dated {day} itself and will be added on top. Leave out any that the balance already includes.</p>}
      {missing && <p className="field-error" role="alert">Choose one, so that the balance is right.</p>}
    </fieldset>
  )
}
