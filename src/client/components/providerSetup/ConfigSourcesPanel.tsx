// ConfigSourcesPanel.tsx - the configuration source listing (relay-setup-flow
// D7): every catalog file with its status, a rejection's full reason and the
// supported setting to use instead, each credential variable's presence and
// source, migration skips, and launch-env collisions. Rejections render as
// alerts, never folded away: catalog errors block nothing, so they must be
// loud. Names and states only — the payload carries no value.
import type { ConfigurationSources } from '@shared/providerSetup'

export default function ConfigSourcesPanel({ sources }: { sources: ConfigurationSources | null | undefined }) {
  if (!sources) return null
  const rejected = sources.files.filter(file => file.status === 'rejected')
  return (
    <div className="mt-2 text-xs" data-testid="config-sources">
      {rejected.map(file => (
        <div key={file.file} role="alert" className="mt-1 rounded border border-red-500/40 p-2 text-red-400">
          <p>Rejected catalog file: <span className="font-mono">{file.file}</span></p>
          <p className="mt-0.5">{file.reason}</p>
          {file.supported && <p className="mt-0.5 text-secondary">Supported setting: {file.supported}</p>}
        </div>
      ))}
      {sources.collisions.map(row => (
        <p key={row.name} role="alert" className="mt-1 text-amber-400">
          Credential collision: <span className="font-mono">{row.name}</span>. {row.supported}
        </p>
      ))}
      {sources.migrationSkipped.length > 0 && (
        <p role="status" className="mt-1 text-amber-400">
          Settings migration skipped {sources.migrationSkipped.join(', ')}: the credential store already held a value. Resolve it in Settings → Credentials.
        </p>
      )}
      <details className="mt-1 text-secondary">
        <summary>Configuration sources{sources.replaceInEffect ? ' (user catalog replaces the shipped defaults)' : ''}</summary>
        <ul className="mt-1 space-y-0.5">
          {sources.files.map(file => (
            <li key={file.file}>
              <span className="font-mono">{file.file}</span> — {file.tier}, {file.status}
              {file.warnings?.map(warning => <span key={warning} className="block text-amber-400">{warning}</span>)}
            </li>
          ))}
        </ul>
        {sources.credentials.length > 0 && (
          <ul className="mt-1 space-y-0.5" aria-label="Credential variables">
            {sources.credentials.map(row => (
              <li key={row.name}>
                <span className="font-mono">{row.name}</span> — {row.state}, source {row.source}{row.kind ? ` (${row.kind})` : ''}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  )
}
