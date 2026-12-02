// ProfilePreviewPanel.tsx - the effective-configuration preview and the
// connection test beside the profile picker (relay-setup-flow D6, D8). The
// preview comes from the server's production resolution; it shows each
// field's catalog layer, the wire model per tier, credential and header
// names with presence, conflict warnings, and catalog availability — never a
// value. The test is optional: creation never waits for it.
import { useEffect, useState } from 'react'
import type { ConnectionTestResult, ProfilePreview } from '@shared/providerSetup'

export const CLASS_LABELS: Record<string, string> = {
  limit: 'Limit reached',
  'missing-credential': 'Missing credential',
  success: 'Connected',
  timeout: 'Timed out',
  'network-failure': 'Network failure',
  'model-catalog-failure': 'Model not in the catalog',
  'gateway-auth-failure': 'Gateway refused the key',
  'virtual-key-restriction': 'Virtual-key restriction',
  'auth-unknown': 'Refused (cause unknown)',
  'relay-error': 'Relay error',
  'header-config-error': 'Header configuration error',
  cancelled: 'Cancelled',
}

export default function ProfilePreviewPanel({ profileId, projectPath }: { profileId: string; projectPath: string }) {
  const [preview, setPreview] = useState<ProfilePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [test, setTest] = useState<ConnectionTestResult | null>(null)
  const [testing, setTesting] = useState(false)
  useEffect(() => {
    setPreview(null)
    setTest(null)
    setError(null)
    if (!open) return
    const controller = new AbortController()
    const query = new URLSearchParams({ profileId, ...(projectPath.trim() ? { projectPath: projectPath.trim() } : {}) })
    fetch(`/api/chat/profiles/preview?${query}`, { signal: controller.signal })
      .then(async response => {
        const body = await response.json()
        if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Preview failed (HTTP ${response.status}).`)
        if (!controller.signal.aborted) setPreview(body as ProfilePreview)
      })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => controller.abort()
  }, [open, profileId, projectPath])

  const runTest = () => {
    setTesting(true)
    setTest(null)
    fetch('/api/chat/profiles/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId, projectPath: projectPath.trim() }) })
      .then(async response => {
        const body = await response.json()
        if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Test failed (HTTP ${response.status}).`)
        setTest(body as ConnectionTestResult)
      })
      .catch((cause: unknown) => setTest({ kind: 'error', profileId, message: cause instanceof Error ? cause.message : String(cause) }))
      .finally(() => setTesting(false))
  }

  return (
    <div className="mt-2 text-xs text-secondary">
      <div className="flex gap-2">
        <button type="button" className="btn" onClick={() => setOpen(value => !value)}>{open ? 'Hide configuration' : 'Preview configuration'}</button>
        <button type="button" className="btn" disabled={testing} onClick={runTest}>{testing ? 'Testing…' : 'Test connection'}</button>
      </div>
      {error && <p role="alert" className="mt-1 text-red-400">{error}</p>}
      {open && preview && (
        <div className="mt-1 space-y-0.5" data-testid="profile-preview">
          {preview.runtime === 'codex' && <p>Codex runtime{preview.model ? `, model ${preview.model}` : ''}.</p>}
          {preview.model && <p>Model: <span className="font-mono">{preview.model}</span>{preview.wireModel && preview.wireModel !== preview.model ? <> → wire <span className="font-mono">{preview.wireModel}</span></> : null}</p>}
          {Object.entries(preview.tiers).map(([tier, model]) => <p key={tier}>{tier}: <span className="font-mono">{model}</span></p>)}
          {preview.catalog.state === 'absent' && <p className="text-amber-400">Not in the provider&apos;s catalog.</p>}
          {preview.catalog.state === 'unknown' && <p>{preview.catalog.reason}</p>}
          {preview.fields.map(field => <p key={field.name}><span className="font-mono">{field.name}</span> = {field.value} <span className="text-muted">({field.origin})</span></p>)}
          {preview.credentials.map(row => <p key={row.name}>Credential <span className="font-mono">{row.name}</span>: {row.present ? 'set' : 'missing'}, source {row.source}</p>)}
          {preview.headers.map(row => <p key={row.name} className={row.present ? '' : 'text-amber-400'}>Header <span className="font-mono">{row.name}</span> ← {row.variable}: {row.present ? 'set' : 'missing (the header is not sent)'}</p>)}
          {preview.warnings.map(w => <p key={w.field} role="status" className="text-amber-400"><span className="font-mono">{w.field}</span>: {w.winner} overrides {w.overridden}</p>)}
          {preview.executable && <p>Executable: <span className="font-mono">{preview.executable}</span></p>}
        </div>
      )}
      {test && <ConnectionTestCard result={test} />}
    </div>
  )
}

export function ConnectionTestCard({ result }: { result: ConnectionTestResult }) {
  if (result.kind === 'busy') return <p role="status" className="mt-1">A test for this provider is already running.</p>
  if (result.kind === 'not-supported') return <p role="status" className="mt-1">The connection test does not support Codex profiles. Login check: {result.loginCheck.message}</p>
  if (result.kind === 'error') return <p role="alert" className="mt-1 text-red-400">{result.message}</p>
  const { diagnostic } = result
  return (
    <div className={`mt-1 rounded border p-2 ${diagnostic.class === 'success' ? 'border-green-500/40' : 'border-amber-500/40'}`} data-testid="connection-test-card">
      <p className="text-primary">{CLASS_LABELS[diagnostic.class] ?? diagnostic.class}</p>
      <p>{diagnostic.evidence}</p>
      {diagnostic.limit?.resetsAt && <p>Resets at {diagnostic.limit.resetsAt}</p>}
      {diagnostic.notes.map(note => <p key={note} className="text-muted">{note}</p>)}
    </div>
  )
}
