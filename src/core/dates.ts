import type { ISODate, ISOMonth } from './types'

const pad = (n: number) => String(n).padStart(2, '0')
export const iso = (y: number, m: number, d: number): ISODate => `${y}-${pad(m)}-${pad(d)}`
export const parts = (d: ISODate) => {
  const [y, m, day] = d.split('-').map(Number)
  return { y, m, d: day }
}
export const toDate = (d: ISODate) => {
  const p = parts(d)
  return new Date(p.y, p.m - 1, p.d)
}
export const fromDate = (d: Date): ISODate => iso(d.getFullYear(), d.getMonth() + 1, d.getDate())
export const todayISO = (): ISODate => fromDate(new Date())

const utc = (d: ISODate) => {
  const p = parts(d)
  return Date.UTC(p.y, p.m - 1, p.d)
}
export const addDays = (d: ISODate, n: number): ISODate => {
  const x = new Date(utc(d) + n * 86400000)
  return iso(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate())
}
/** Whole days from a to b; positive when b is later. */
export const diffDays = (a: ISODate, b: ISODate) => Math.round((utc(b) - utc(a)) / 86400000)
/** 0 = Sunday */
export const weekday = (d: ISODate) => new Date(utc(d)).getUTCDay()

export const monthOf = (d: ISODate): ISOMonth => d.slice(0, 7)
export const daysInMonth = (m: ISOMonth) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo, 0)).getUTCDate()
}
export const monthStart = (m: ISOMonth): ISODate => `${m}-01`
export const monthEnd = (m: ISOMonth): ISODate => `${m}-${pad(daysInMonth(m))}`
export const addMonthsToMonth = (m: ISOMonth, n: number): ISOMonth => {
  const [y, mo] = m.split('-').map(Number)
  const t = y * 12 + mo - 1 + n
  return `${Math.floor(t / 12)}-${pad((((t % 12) + 12) % 12) + 1)}`
}
/** Clamps to month end. Pass anchorDay to avoid drift (Jan 31, Feb 28, Mar 31). */
export const addMonths = (d: ISODate, n: number, anchorDay = parts(d).d): ISODate => {
  const m = addMonthsToMonth(monthOf(d), n)
  return `${m}-${pad(Math.min(anchorDay, daysInMonth(m)))}`
}
export const monthsBetween = (a: ISOMonth, b: ISOMonth) => {
  const [ay, am] = a.split('-').map(Number)
  const [by, bm] = b.split('-').map(Number)
  return (by - ay) * 12 + bm - am
}
/** Inclusive list of months. */
export const monthRange = (a: ISOMonth, b: ISOMonth): ISOMonth[] =>
  Array.from({ length: Math.max(0, monthsBetween(a, b) + 1) }, (_, i) => addMonthsToMonth(a, i))

const fmt = (d: ISODate, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', o).format(toDate(d))
export const fmtDate = (d: ISODate) => fmt(d, { month: 'short', day: 'numeric', year: 'numeric' })
export const fmtDay = (d: ISODate) => fmt(d, { month: 'short', day: 'numeric' })
export const fmtMonth = (m: ISOMonth) => fmt(monthStart(m), { month: 'long', year: 'numeric' })
export const fmtMonthShort = (m: ISOMonth) => fmt(monthStart(m), { month: 'short' })
export const fmtMonthYear = (m: ISOMonth) => `${fmtMonthShort(m)} ’${m.slice(2, 4)}`
export const fmtRelative = (d: ISODate, today: ISODate) => {
  const n = diffDays(today, d)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n === -1) return 'Yesterday'
  return n > 0 ? `In ${n} days` : `${-n} days ago`
}

/** Sorts anything with a date, oldest first. ISO dates compare as text. */
export const byDate = (a: { date: ISODate }, b: { date: ISODate }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
