import { Check, Monitor, Moon, Sun } from 'lucide-react'
import type { CSSProperties } from 'react'
import { useLedger } from '@/core/store'
import type { Accent } from '@/core/types'
import { Segmented } from '@/ui'
import { saveSettings } from './appearance'

const ACCENTS: { id: Accent; color: string }[] = [
  { id: 'green', color: '#0f9a69' }, { id: 'blue', color: '#3b74d8' }, { id: 'purple', color: '#7f5bd6' },
  { id: 'orange', color: '#d67b2a' }, { id: 'pink', color: '#d0487f' }, { id: 'graphite', color: '#7d878d' },
]

/** Theme, accent and density. Used by the header menu, the mobile drawer and Settings. */
export function AppearancePanel() {
  const { theme, accent, density } = useLedger((s) => s.settings)
  return (
    <div className="appearance">
      <div className="appearance-label">Appearance</div>
      <Segmented
        block size="sm" label="Theme" value={theme} onChange={(v) => saveSettings({ theme: v })}
        options={[
          { value: 'light', label: 'Light', icon: <Sun size={15} aria-hidden /> },
          { value: 'dark', label: 'Dark', icon: <Moon size={15} aria-hidden /> },
          { value: 'system', label: 'System', icon: <Monitor size={15} aria-hidden /> },
        ]}
      />
      <div className="appearance-label">Accent</div>
      <div className="swatches" role="group" aria-label="Accent">
        {ACCENTS.map((a) => (
          <button
            key={a.id} type="button" aria-pressed={a.id === accent} aria-label={a.id[0].toUpperCase() + a.id.slice(1)}
            style={{ '--c': a.color } as CSSProperties} onClick={() => saveSettings({ accent: a.id })}
          >{a.id === accent && <Check size={14} strokeWidth={3} aria-hidden />}</button>
        ))}
      </div>
      <div className="appearance-label">Density</div>
      <Segmented
        block size="sm" label="Density" value={density} onChange={(v) => saveSettings({ density: v })}
        options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]}
      />
    </div>
  )
}
