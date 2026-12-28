import { cloneElement, createElement, Fragment, isValidElement, type ReactNode } from 'react'
import { HIDDEN_AMOUNT } from '@/core/money'

/** Stand-ins under the blur. Never the real figures, so neither their digits nor their size can be recovered. */
const STAND_IN = { cents: '888,888.88', whole: '888,888', compact: '88.8k' }

/** The blurred bar shown instead of an amount in privacy mode. The digits come from CSS, so they cannot be copied or searched. */
export const BlurredAmount = ({ size = 'whole', className = '' }: { size?: keyof typeof STAND_IN; className?: string }) => (
  <span className={`money is-hidden ${className}`}>
    <span aria-hidden className="blurred" data-digits={STAND_IN[size]} />
    <span className="sr-only">Amount hidden</span>
  </span>
)

const mask = (node: ReactNode): ReactNode => {
  if (typeof node === 'string') {
    if (!node.includes(HIDDEN_AMOUNT)) return node
    return createElement(Fragment, null, ...node.split(HIDDEN_AMOUNT).flatMap((text, i) => (i ? [<BlurredAmount key={i} />, text] : [text])))
  }
  if (Array.isArray(node)) {
    const next = node.map(mask)
    return next.some((n, i) => n !== node[i]) ? createElement(Fragment, null, ...next) : node
  }
  if (isValidElement<{ children?: ReactNode }>(node) && (typeof node.type === 'string' || node.type === Fragment)) {
    const { children } = node.props
    const next = mask(children)
    return next === children ? node : cloneElement(node, undefined, next)
  }
  return node
}

/**
 * Turns every HIDDEN_AMOUNT in text into a blurred bar, also inside plain elements such as <b>. Put it around sentences made
 * with useMoneyText(). Components see to their own text; the shared ones in this folder already do.
 */
export const Masked = ({ children }: { children: ReactNode }) => <>{mask(children)}</>
