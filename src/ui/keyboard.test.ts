import type { KeyboardEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useRovingRadio } from './keyboard'

const options = [{ value: 'a' }, { value: 'b', disabled: true }, { value: 'c' }]

function press(key: string, value: string) {
  const onChange = vi.fn()
  const radios = options.map(() => ({ focus: vi.fn() }))
  const e = { key, preventDefault: vi.fn(), currentTarget: { querySelectorAll: () => radios } }
  // eslint-disable-next-line react-hooks/rules-of-hooks -- useRovingRadio uses no React state, so it can be called directly.
  useRovingRadio(value, onChange, options).group.onKeyDown(e as unknown as KeyboardEvent<HTMLElement>)
  return { chose: onChange.mock.calls[0]?.[0], focused: radios.findIndex((r) => r.focus.mock.calls.length), prevented: e.preventDefault.mock.calls.length > 0 }
}

describe('useRovingRadio', () => {
  it('moves with the arrow keys, skips disabled options and wraps', () => {
    expect(press('ArrowRight', 'a')).toEqual({ chose: 'c', focused: 2, prevented: true })
    expect(press('ArrowDown', 'c')).toEqual({ chose: 'a', focused: 0, prevented: true })
    expect(press('ArrowLeft', 'a')).toEqual({ chose: 'c', focused: 2, prevented: true })
    expect(press('ArrowUp', 'c')).toEqual({ chose: 'a', focused: 0, prevented: true })
  })

  it('ignores other keys', () => {
    expect(press('Enter', 'a')).toEqual({ chose: undefined, focused: -1, prevented: false })
  })

  it('keeps one tab stop, on the first option when none is chosen', () => {
    const stops = (value: string) => options.map((o, i) => useRovingRadio(value, () => {}, options).radio(o, i).tabIndex)
    expect(stops('c')).toEqual([-1, -1, 0])
    expect(stops('x')).toEqual([0, -1, -1])
  })
})
