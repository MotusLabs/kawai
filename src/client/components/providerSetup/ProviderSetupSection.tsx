// ProviderSetupSection.tsx - the relay setup surface beside a profile picker
// (relay-setup-flow): the configuration source listing with every rejection
// as an alert (D7), the chosen profile's preview and optional connection test
// (D6, D8), and the "Add relay provider" editor (D13). Saving reloads the
// catalog so the new provider is offered at once. Creation never waits on
// anything here.
import { useState } from 'react'
import type { ConfigurationSources } from '@shared/providerSetup'
import ConfigSourcesPanel from './ConfigSourcesPanel'
import ProfilePreviewPanel from './ProfilePreviewPanel'
import ProviderEditor from './ProviderEditor'

/** Catalog warnings a rejected file's alert already shows in full. */
export function warningsBesideSources(warnings: string[], sources: ConfigurationSources | null | undefined): string[] {
  const shown = new Set((sources?.files ?? []).flatMap(file => (file.reason ? [file.reason] : [])))
  return warnings.filter(warning => !shown.has(warning))
}

/** The picker's option label: a complete list lacking the model marks it (D10). */
export function profileOptionLabel(label: string, absent: boolean): string {
  return absent ? `${label} (not in the provider's catalog)` : label
}

export default function ProviderSetupSection({ sources, profileId, projectPath, onCatalogChanged }: {
  sources: ConfigurationSources | null | undefined
  profileId: string
  projectPath: string
  onCatalogChanged: () => void
}) {
  const [editing, setEditing] = useState(false)
  return (
    <div data-testid="provider-setup">
      <ConfigSourcesPanel sources={sources} />
      <ProfilePreviewPanel profileId={profileId} projectPath={projectPath} />
      <button type="button" className="btn mt-2 text-xs" onClick={() => setEditing(value => !value)}>
        {editing ? 'Close provider editor' : 'Add relay provider'}
      </button>
      {editing && <div className="mt-2"><ProviderEditor onSaved={onCatalogChanged} /></div>}
    </div>
  )
}
