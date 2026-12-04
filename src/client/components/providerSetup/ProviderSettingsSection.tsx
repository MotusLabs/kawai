// ProviderSettingsSection.tsx - the Settings → Chat providers block
// (relay-setup-flow D7, D13): the global configuration source listing, with
// every rejected catalog file as an alert naming its supported setting, and
// the relay provider editor. It reads the profiles payload for the server
// home (no project path); a save reloads the listing.
import { useState } from 'react'
import { useClaudeProfiles } from '../chat/useClaudeProfiles'
import ConfigSourcesPanel from './ConfigSourcesPanel'
import ProviderEditor from './ProviderEditor'

export default function ProviderSettingsSection() {
  const catalog = useClaudeProfiles(true)
  const [editing, setEditing] = useState(false)
  return (
    <div className="border-t border-border pt-4" data-testid="provider-settings">
      <label className="mb-2 block text-xs text-secondary">Providers</label>
      {catalog.error && <p role="alert" className="text-xs text-red-400">{catalog.error}</p>}
      <ConfigSourcesPanel sources={catalog.sources} />
      <button type="button" className="btn mt-2 text-xs" onClick={() => setEditing(value => !value)}>
        {editing ? 'Close provider editor' : 'Add relay provider'}
      </button>
      {editing && <div className="mt-2"><ProviderEditor onSaved={catalog.retry} /></div>}
    </div>
  )
}
