const decimals = new Map<string, '.' | ','>()
/** How a locale writes the decimal point. Anything other than a comma counts as a dot. */
export const decimalOf = (locale: string) => {
  let d = decimals.get(locale)
  if (!d) decimals.set(locale, (d = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value === ',' ? ',' : '.'))
  return d
}
/** "1,234", "1,234,567" and the Indian "12,34,567", but never a leading zero. */
const isGrouped = (s: string, separator: string) => new RegExp(`^[1-9]\\d{0,2}(\\${separator}\\d{2,3})*\\${separator}\\d{3}$`).test(s)

/**
 * Parses "1,234.5678", "5.9%" or "1.234,5". Null when not a number. `decimal` settles input that could be read
 * two ways: "1,234" is 1234 when it is a dot and 1.234 when it is a comma.
 */
export const parseNumber = (input: string, decimal: '.' | ','): number | null => {
  const text = input.trim().replace(/[\s%$€£'’]/g, '').replace(/−/g, '-')
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(text)) return null
  const s = text.replace('-', '')
  const separators = s.replace(/\d/g, '')
  const last = separators.at(-1)
  let plain = s
  if (last) {
    const at = s.lastIndexOf(last)
    const whole = s.slice(0, at)
    const asDecimal = (w: string) => `${w || 0}.${s.slice(at + 1) || 0}`
    if (separators.length === 1) plain = isGrouped(s, last) && last !== decimal ? s.replace(last, '') : asDecimal(whole)
    else if (separators === last.repeat(separators.length)) {
      if (!isGrouped(s, last)) return null
      plain = s.replaceAll(last, '')
    } else {
      const group = last === ',' ? '.' : ','
      if (whole.includes(last) || !isGrouped(whole, group)) return null
      plain = asDecimal(whole.replaceAll(group, ''))
    }
  }
  const n = Number(plain)
  return Number.isFinite(n) ? (text.startsWith('-') && n ? -n : n) : null
}
