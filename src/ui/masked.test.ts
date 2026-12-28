import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { HIDDEN_AMOUNT, hideNumbers } from '@/core/money'
import { Masked } from './masked'

const html = (...children: Parameters<typeof h>[2][]) => renderToStaticMarkup(h(Masked, null, ...children))

test('every hidden amount in a sentence is blurred, also inside plain elements', () => {
  const out = html(`You spent ${HIDDEN_AMOUNT} of ${HIDDEN_AMOUNT}, `, h('b', null, `${HIDDEN_AMOUNT} over`), '.')
  expect(out.match(/class="blurred"/g)).toHaveLength(3)
  expect(out).not.toContain('•')
  expect(out).toContain(' over</b>.')
})

test('text without hidden amounts is left alone', () => {
  expect(html('Paid ', h('b', null, '$5.00'), ' ••1234')).toBe('Paid <b>$5.00</b> ••1234')
})

test('numbers in foreign text are hidden whole, so that their length does not show', () => {
  expect(hideNumbers('Balance $1,234,567.89. Was €5')).toBe(`Balance ${HIDDEN_AMOUNT}. Was ${HIDDEN_AMOUNT}`)
  expect(hideNumbers('No figures')).toBe('No figures')
})
