import { Contrast, CornerDownLeft, Download, Eye, History, Plus, Redo2, Search, Undo2 } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { fmtDate } from '@/core/dates'
import { parseMoney } from '@/core/money'
import { useLedger } from '@/core/store'
import { signedAmount } from '@/core/text'
import { AccountIcon, Dialog, MerchantAvatar, Money } from '@/ui'
import { saveSettings, useResolvedTheme } from './appearance'
import { PAGES } from './nav'
import { href, navigate, ROUTES } from './router'
import { runRedo, runUndo } from './shortcuts'
import { openImport, openTransaction, useUI } from './ui-store'

interface Item { id: string; group: string; label: string; icon: ReactNode; sub?: string; right?: ReactNode; keywords?: string; run: () => void }

const close = () => useUI.setState({ palette: false })

export function CommandPalette() {
  const open = useUI((s) => s.palette)
  return <Dialog bare open={open} onClose={close} title="Search" placement="top" size="lg" className="palette"><Palette /></Dialog>
}

function useItems(query: string): Item[] {
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  const transactions = useLedger((s) => s.transactions)
  const privacy = useLedger((s) => s.settings.privacy)
  const theme = useResolvedTheme()

  const fixed = useMemo<Item[]>(() => {
    const glyph = (node: ReactNode) => <span className="palette-glyph">{node}</span>
    return [
      { id: 'add', group: 'Actions', label: 'Add transaction', icon: glyph(<Plus size={17} />), right: <kbd>N</kbd>, keywords: 'new expense income transfer', run: () => openTransaction() },
      { id: 'import', group: 'Actions', label: 'Import files', icon: glyph(<Download size={17} />), keywords: PAGES.import.keywords, run: openImport },
      { id: 'import-history', group: 'Actions', label: 'Import history', icon: glyph(<History size={17} />), keywords: 'undo rollback files review', run: () => navigate(href('import', ['history'])) },
      { id: 'privacy', group: 'Actions', label: privacy ? 'Show amounts' : 'Hide amounts', icon: glyph(<Eye size={17} />), keywords: 'privacy', run: () => saveSettings({ privacy: !privacy }) },
      { id: 'theme', group: 'Actions', label: `Use ${theme === 'dark' ? 'light' : 'dark'} theme`, icon: glyph(<Contrast size={17} />), keywords: 'appearance mode', run: () => saveSettings({ theme: theme === 'dark' ? 'light' : 'dark' }) },
      { id: 'undo', group: 'Actions', label: 'Undo', icon: glyph(<Undo2 size={17} />), run: runUndo },
      { id: 'redo', group: 'Actions', label: 'Redo', icon: glyph(<Redo2 size={17} />), run: runRedo },
      ...ROUTES.filter((r) => r !== 'import').map((r): Item => {
        const { title, icon: Glyph, keywords } = PAGES[r]
        return { id: `page-${r}`, group: 'Pages', label: title, icon: glyph(<Glyph size={17} strokeWidth={1.75} />), keywords, run: () => navigate(href(r)) }
      }),
      ...accounts.filter((a) => !a.archived).map((a): Item => ({
        id: `account-${a.id}`, group: 'Accounts', label: a.name, sub: a.institution, icon: <AccountIcon account={a} />, keywords: a.kind, run: () => navigate(href('accounts', a.id)),
      })),
    ]
  }, [accounts, privacy, theme])

  const index = useMemo(() => {
    const names = new Map(categories.map((c) => [c.id, c.name]))
    return [...transactions].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt)).map((t) => ({
      t,
      category: t.categoryId ? names.get(t.categoryId) : t.type === 'transfer' ? 'Transfer' : t.splits?.length ? 'Split' : undefined,
      text: `${t.payee} ${t.notes ?? ''} ${t.tags.join(' ')} ${[t.categoryId, ...(t.splits ?? []).map((s) => s.categoryId)].map((c) => (c && names.get(c)) || '').join(' ')}`.toLowerCase(),
    }))
  }, [transactions, categories])

  return useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return fixed.filter((i) => i.group !== 'Accounts')
    const words = q.split(/\s+/)
    const has = (s: string) => words.every((w) => s.includes(w))
    const cents = /^[^a-z]*\d[^a-z]*$/.test(q) ? parseMoney(q) : null
    const out = fixed
      .filter((i) => has(`${i.label} ${i.sub ?? ''} ${i.keywords ?? ''}`.toLowerCase()))
      .sort((a, b) => Number(b.label.toLowerCase().startsWith(q)) - Number(a.label.toLowerCase().startsWith(q)))
    const groups = [...new Set(out.map((i) => i.group))]
    const items = groups.flatMap((g) => out.filter((i) => i.group === g))
    let found = 0
    for (const { t, category, text } of index) {
      if (!has(text) && (cents === null || Math.abs(t.amount) !== Math.abs(cents))) continue
      if (++found > 8) break
      items.push({
        id: `tx-${t.id}`, group: 'Transactions', label: t.payee || category || 'Transaction', sub: [fmtDate(t.date), category].filter(Boolean).join(' · '),
        icon: <MerchantAvatar name={t.payee || category || '?'} />,
        right: <Money value={signedAmount(t)} sign={t.type === 'income' ? 'always' : t.type === 'transfer' ? 'never' : 'auto'} tone={t.type === 'transfer' ? undefined : 'income'} />,
        run: () => openTransaction({ id: t.id }),
      })
    }
    if (found) {
      items.push({ id: 'all', group: 'Transactions', label: `See all transactions matching “${query.trim()}”`, icon: <span className="palette-glyph"><Search size={17} /></span>, run: () => navigate(href('transactions', [], { q: query.trim() })) })
    }
    return items
  }, [fixed, index, query])
}

function Palette() {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const items = useItems(useDeferredValue(query))
  const at = Math.min(active, items.length - 1)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector(`#cmd-${at}`)?.scrollIntoView({ block: 'nearest' }) }, [at, items])

  // Run after the palette has unmounted, so that focus returns first and a dialog can then take it.
  const run = (item: Item) => { close(); setTimeout(item.run) }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 }[e.key]
    if (to !== undefined && items.length) { e.preventDefault(); setActive((to + items.length) % items.length) }
    else if (e.key === 'Enter' && items[at]) { e.preventDefault(); run(items[at]) }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); close() }
  }
  return (
    <>
      <div className="palette-search">
        <Search size={19} strokeWidth={1.75} aria-hidden />
        <input
          autoFocus role="combobox" aria-label="Search pages, actions, accounts and transactions" aria-expanded aria-controls="cmd-list"
          aria-activedescendant={items[at] ? `cmd-${at}` : undefined} autoComplete="off" spellCheck={false}
          placeholder="Search pages, accounts, transactions" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0) }} onKeyDown={onKeyDown}
        />
        <button type="button" className="palette-esc" onClick={close}><kbd>Esc</kbd><span className="sr-only">Close</span></button>
      </div>
      <div className="options palette-list" role="listbox" id="cmd-list" aria-label="Results" ref={list}>
        {items.map((it, i) => (
          <div key={it.id} role="presentation">
            {it.group !== items[i - 1]?.group && <div className="options-group" role="presentation">{it.group}</div>}
            <div id={`cmd-${i}`} role="option" aria-selected={i === at} className={`option ${i === at ? 'is-active' : ''}`} onPointerMove={() => { if (i !== at) setActive(i) }} onClick={() => run(it)}>
              {it.icon}
              <span className="grow truncate">{it.label}{it.sub && <span className="option-sub">{it.sub}</span>}</span>
              {it.right}
              {i === at && !it.right && <CornerDownLeft size={15} className="text-3" aria-hidden />}
            </div>
          </div>
        ))}
        {!items.length && <div className="options-none" role="presentation">Nothing found for “{query}”</div>}
      </div>
    </>
  )
}
