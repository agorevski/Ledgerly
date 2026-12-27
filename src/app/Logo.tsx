/** An abstract T-account: a ledger with entries on both sides. Matches public/icon.svg. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="logo">
      <rect width="64" height="64" rx="17" fill="#0d855b" />
      <g fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round">
        <path d="M16 20h32M32 20v28" />
        <path d="M17 31h6M17 41h6M41 31h6" opacity=".62" />
      </g>
    </svg>
  )
}
