// Harness page for scripts/switch-shapes.mjs: every kit switch shape, on and off,
// inside .ov-kit and outside it (where the legacy element rules of styles.css reach
// a <button>: Match setup's team cards, 19.12.2026), with the app's real CSS.
import { createRoot } from 'react-dom/client'
import '../src/tailwind.css'
import { Switch, SwitchTrack, SwitchCard } from '../src/ui/Switch.jsx'

const noop = () => {}

function Cases ({ scope }) {
  return (
    <div className={scope === 'kit' ? 'ov-kit' : undefined} style={{ display: 'grid', gap: 16, padding: 16 }}>
      {[false, true].map((on) => (
        <div key={String(on)} style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <Switch checked={on} onCheckedChange={noop} aria-label="md" />
          <Switch size="lg" checked={on} onCheckedChange={noop} aria-label="lg" />
          <Switch disabled checked={on} onCheckedChange={noop} aria-label="disabled" />
          {/* a label beside it, as Match setup's sponsors row */}
          <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Switch checked={on} onCheckedChange={noop} aria-label="labelled" />
            <span className="text-sm text-stone-700">Sponsors on clothing</span>
          </span>
          {/* SwitchTrack inside an own button, as the header menu's toggle rows */}
          <button type="button" className="flex items-center gap-3 rounded-lg bg-transparent px-3 py-2 text-stone-700">
            <span>Keep screen on</span>
            <SwitchTrack checked={on} />
          </button>
          <div style={{ width: 260 }}>
            <SwitchCard checked={on} onCheckedChange={noop} title="Card" hint="A sentence of why." />
          </div>
        </div>
      ))}
    </div>
  )
}

createRoot(document.getElementById('root')).render(
  <>
    <Cases scope="legacy" />
    <Cases scope="kit" />
  </>
)
