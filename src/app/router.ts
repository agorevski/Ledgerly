import { useMemo, useSyncExternalStore } from 'react'

export const ROUTES = [
  'dashboard', 'transactions', 'accounts', 'budgets', 'calendar', 'recurring', 'goals',
  'investments', 'net-worth', 'retirement', 'debt', 'reports', 'exposure', 'cash-flow', 'what-if', 'import', 'settings',
] as const
export type RouteId = (typeof ROUTES)[number]

export interface RouteState {
  route: RouteId
  /** Segments after the route: "#/accounts/abc/edit" gives ["abc", "edit"]. */
  path: string[]
  query: URLSearchParams
}

type Query = Record<string, string | number | boolean | null | undefined>

const decode = (s: string) => {
  try { return decodeURIComponent(s) } catch { return s }
}
const parse = (hash: string): RouteState => {
  const [p, q = ''] = hash.replace(/^#\/?/, '').split(/\?(.*)/s)
  const [first, ...path] = p.split('/').filter(Boolean).map(decode)
  const route = ROUTES.find((r) => r === first)
  return { route: route ?? 'dashboard', path: route ? path : [], query: new URLSearchParams(q) }
}

/** href('accounts', [id], { tab: 'activity' }) gives "#/accounts/<id>?tab=activity". Empty query values are dropped. */
export const href = (route: RouteId, path: string[] | string = [], query: Query = {}): string => {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined && v !== '' && v !== false) q.set(k, String(v))
  const segments = [route, ...(Array.isArray(path) ? path : [path])].filter(Boolean).map(encodeURIComponent)
  return `#/${segments.join('/')}${q.size ? `?${q}` : ''}`
}

/** Accepts a hash from href(). `replace` keeps the current entry out of history. */
export const navigate = (to: string, opts: { replace?: boolean } = {}) => {
  if (to === location.hash) return
  if (!opts.replace) { location.hash = to; return }
  history.replaceState(history.state, '', to)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

/** Changes some query values and keeps the rest. Replaces history by default, which suits filters. */
export const setQuery = (patch: Query, opts: { replace?: boolean } = { replace: true }) => {
  const r = parse(location.hash)
  navigate(href(r.route, r.path, { ...Object.fromEntries(r.query), ...patch }), opts)
}

const subscribe = (fn: () => void) => {
  window.addEventListener('hashchange', fn)
  return () => window.removeEventListener('hashchange', fn)
}

export function useRoute(): RouteState {
  const hash = useSyncExternalStore(subscribe, () => location.hash)
  return useMemo(() => parse(hash), [hash])
}
