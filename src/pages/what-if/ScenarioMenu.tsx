import { BookmarkPlus, FolderOpen, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { save, useToday } from '@/app'
import { fmtDate, fromDate } from '@/core/dates'
import { del, newId, put, useLedger } from '@/core/store'
import type { LedgerData, Scenario, ScenarioItem } from '@/core/types'
import { Button, Dialog, EmptyState, IconButton, Menu, TextField } from '@/ui'
import { plural } from '../goals/logic'
import { exampleItems, pruneItems } from './decisions'
import { replaceDraft, useDraft } from './draft'

type Naming = { scenario?: Scenario }

/** Save, open, rename, delete and reset. */
export function ScenarioMenu({ data, items }: { data: LedgerData; items: ScenarioItem[] }) {
  const today = useToday()
  const { scenarioId, example } = useDraft()
  const [listing, setListing] = useState(false)
  const [naming, setNaming] = useState<Naming | null>(null)
  const loaded = data.scenarios.find((s) => s.id === scenarioId)
  const changed = !!loaded && JSON.stringify(loaded.items) !== JSON.stringify(items)

  const load = (s: Scenario) => { setListing(false); replaceDraft({ items: pruneItems(s.items, data), scenarioId: s.id, example: false }, `${s.name} opened`) }
  const saveName = (name: string) => {
    const target = naming?.scenario
    if (target) save('Rename scenario', [put('scenarios', { ...target, name })], { undo: 'Scenario renamed' })
    else {
      const row: Scenario = { id: newId(), name, createdAt: Date.now(), items }
      save('Save scenario', [put('scenarios', row)], { undo: `${name} saved` })
      useDraft.setState({ scenarioId: row.id, example: false })
    }
    setNaming(null)
  }
  const saveButton = <Button size="sm" variant="ghost" icon={<BookmarkPlus size={16} />} disabled={!items.length}>Save</Button>
  return (
    <>
      <div className="wi-head">
        <h2 className="section-title">What if you…</h2>
        <div className="wi-tools">
          <Button size="sm" variant="ghost" icon={<FolderOpen size={16} />} onClick={() => setListing(true)}>Saved</Button>
          {loaded
            ? <Menu label="Save" trigger={saveButton} items={[
                { label: `Save changes to ${loaded.name}`, disabled: !changed, onSelect: () => save('Save scenario', [put('scenarios', { ...loaded, items })], { undo: `${loaded.name} saved` }) },
                { label: 'Save as new…', onSelect: () => setNaming({}) },
              ]} />
            : <Button size="sm" variant="ghost" icon={<BookmarkPlus size={16} />} disabled={!items.length} onClick={() => setNaming({})}>Save</Button>}
          <Menu label="Reset" trigger={<IconButton size="sm" label="Reset" icon={<RotateCcw size={16} />} />} items={[
            loaded && { label: `Go back to saved ${loaded.name}`, disabled: !changed, onSelect: () => load(loaded) },
            { label: 'Clear all decisions', disabled: !items.length, onSelect: () => replaceDraft({ items: [], scenarioId: null, example: false }, 'Decisions cleared') },
            { label: 'Start from the example', disabled: example, onSelect: () => replaceDraft({ items: exampleItems(data, today), scenarioId: null, example: true }, 'Example loaded') },
          ]} />
        </div>
      </div>
      {loaded && <p className="hint wi-loaded">{loaded.name}{changed ? ', with unsaved changes' : ''}</p>}
      <Dialog open={listing} onClose={() => setListing(false)} title="Saved scenarios">
        {data.scenarios.length ? (
          <ul className="list-lined">
            {[...data.scenarios].sort((a, b) => b.createdAt - a.createdAt).map((s) => (
              <li key={s.id} className="list-row">
                <button type="button" className="grow wi-open" onClick={() => load(s)}>
                  <b className="truncate">{s.name}</b>
                  <span className="hint">{plural(s.items.length, 'decision')}, saved {fmtDate(fromDate(new Date(s.createdAt)))}{s.id === scenarioId ? ', open now' : ''}</span>
                </button>
                <IconButton size="sm" label={`Rename ${s.name}`} icon={<Pencil size={16} />} onClick={() => setNaming({ scenario: s })} />
                <IconButton size="sm" label={`Delete ${s.name}`} icon={<Trash2 size={16} />} onClick={() => save('Delete scenario', [del('scenarios', s.id)], { undo: `${s.name} deleted` })} />
              </li>
            ))}
          </ul>
        ) : <EmptyState compact title="Nothing saved yet">Save the decisions on this page to compare them later.</EmptyState>}
      </Dialog>
      {naming && <NameDialog initial={naming.scenario?.name ?? ''} rename={!!naming.scenario} onClose={() => setNaming(null)} onSave={saveName} />}
    </>
  )
}

function NameDialog({ initial, rename, onClose, onSave }: { initial: string; rename: boolean; onClose: () => void; onSave: (name: string) => void }) {
  const names = useLedger((s) => s.scenarios)
  const [name, setName] = useState(initial)
  const [tried, setTried] = useState(false)
  const clean = name.trim()
  const error = !clean ? 'Give it a name.' : clean !== initial && names.some((s) => s.name.toLowerCase() === clean.toLowerCase()) ? 'You already have a scenario with this name.' : null
  return (
    <Dialog
      open size="sm" title={rename ? 'Rename scenario' : 'Save scenario'} onClose={onClose} onSubmit={() => { setTried(true); if (!error) onSave(clean) }}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button></>}
    >
      <TextField label="Name" autoFocus maxLength={60} value={name} onChange={setName} error={tried ? error : null} placeholder="New car in spring" />
    </Dialog>
  )
}
