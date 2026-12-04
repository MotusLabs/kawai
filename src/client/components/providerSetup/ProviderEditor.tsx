// ProviderEditor.tsx - the relay provider editor (relay-setup-flow group 1):
// base URL, token variable, header bindings, and model IDs in one flow,
// saved through the catalog-edit route. Credential values typed here go to
// the credential store only (the server writes names into the catalog). A
// save that would stop offering any id — the first user-level save's replace
// mode, or an edit removing a model — shows the server's preview naming those
// ids and writes nothing until the operator confirms them; a stale stamp
// reports a conflict and reloads.
import { useCallback, useEffect, useState } from 'react'
import type { ProviderEditOutcome, ProviderEditRequest, ProviderEditState } from '@shared/providerSetup'

interface HeaderRow { name: string; variable: string; value: string }
interface ModelRow { key: string; label: string; model: string }

const emptyHeader = (): HeaderRow => ({ name: '', variable: '', value: '' })
const emptyModel = (): ModelRow => ({ key: '', label: '', model: '' })

export function editRequest(form: {
  stamp: string; providerId: string; label: string; baseUrl: string; authTokenEnv: string; tokenValue: string
  headers: HeaderRow[]; models: ModelRow[]; confirmReplace?: string[]
}): ProviderEditRequest {
  const headers = form.headers.filter(row => row.name.trim() && row.variable.trim())
  const credentials: Record<string, string> = {}
  if (form.authTokenEnv.trim() && form.tokenValue) credentials[form.authTokenEnv.trim()] = form.tokenValue
  for (const row of headers) if (row.value) credentials[row.variable.trim()] = row.value
  return {
    stamp: form.stamp,
    providerId: form.providerId.trim(),
    ...(form.label.trim() ? { label: form.label.trim() } : {}),
    baseUrl: form.baseUrl.trim(),
    ...(form.authTokenEnv.trim() ? { authTokenEnv: form.authTokenEnv.trim() } : {}),
    ...(headers.length > 0 ? { headers: Object.fromEntries(headers.map(row => [row.name.trim(), row.variable.trim()])) } : {}),
    models: form.models.filter(row => row.key.trim()).map(row => ({
      key: row.key.trim(), ...(row.label.trim() ? { label: row.label.trim() } : {}), ...(row.model.trim() ? { model: row.model.trim() } : {}),
    })),
    ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
    ...(form.confirmReplace ? { confirmReplace: form.confirmReplace } : {}),
  }
}

export default function ProviderEditor({ onSaved }: { onSaved?: () => void }) {
  const [state, setState] = useState<ProviderEditState | null>(null)
  const [providerId, setProviderId] = useState('')
  const [label, setLabel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [authTokenEnv, setAuthTokenEnv] = useState('')
  const [tokenValue, setTokenValue] = useState('')
  const [headers, setHeaders] = useState<HeaderRow[]>([emptyHeader()])
  const [models, setModels] = useState<ModelRow[]>([emptyModel()])
  const [outcome, setOutcome] = useState<ProviderEditOutcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(() => {
    fetch('/api/chat/catalog/providers')
      .then(async response => {
        if (!response.ok) throw new Error(`Unable to read the provider catalog (HTTP ${response.status}).`)
        setState(await response.json() as ProviderEditState)
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
  }, [])
  useEffect(load, [load])

  const save = (confirmReplace?: string[]) => {
    if (!state) return
    setSaving(true)
    setError(null)
    const body = editRequest({ stamp: state.stamp, providerId, label, baseUrl, authTokenEnv, tokenValue, headers, models, ...(confirmReplace ? { confirmReplace } : {}) })
    fetch('/api/chat/catalog/providers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(async response => {
        const result = await response.json() as ProviderEditOutcome
        setOutcome(result)
        if (result.kind === 'saved') {
          setTokenValue('')
          setHeaders(rows => rows.map(row => ({ ...row, value: '' })))
          load()
          onSaved?.()
        } else if (result.kind === 'conflict') load()
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setSaving(false))
  }

  const setRow = <T,>(rows: T[], index: number, patch: Partial<T>) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row))

  return (
    <div className="space-y-2 text-xs text-secondary" data-testid="provider-editor">
      {state && !state.userLevel && <p role="status" className="text-amber-400">Saving creates the user-level catalog, which replaces the shipped provider defaults; you will see which entries stop being offered before anything is written.</p>}
      <label className="block">Provider id<input aria-label="Provider id" className="input mt-1" value={providerId} onChange={e => setProviderId(e.target.value)} /></label>
      <label className="block">Label<input aria-label="Provider label" className="input mt-1" value={label} onChange={e => setLabel(e.target.value)} /></label>
      <label className="block">Base URL<input aria-label="Base URL" className="input mt-1" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://relay.example/anthropic" /></label>
      <div className="flex gap-2">
        <label className="block flex-1">Token variable<input aria-label="Token variable" className="input mt-1" value={authTokenEnv} onChange={e => setAuthTokenEnv(e.target.value)} placeholder="RELAY_TOKEN" /></label>
        <label className="block flex-1">Token value<input aria-label="Token value" type="password" autoComplete="off" className="input mt-1" value={tokenValue} onChange={e => setTokenValue(e.target.value)} /></label>
      </div>
      {headers.map((row, index) => (
        <div key={index} className="flex gap-2">
          <input aria-label={`Header ${index + 1} name`} className="input" placeholder="x-bf-vk" value={row.name} onChange={e => setHeaders(setRow(headers, index, { name: e.target.value }))} />
          <input aria-label={`Header ${index + 1} variable`} className="input" placeholder="RELAY_VK" value={row.variable} onChange={e => setHeaders(setRow(headers, index, { variable: e.target.value }))} />
          <input aria-label={`Header ${index + 1} value`} type="password" autoComplete="off" className="input" value={row.value} onChange={e => setHeaders(setRow(headers, index, { value: e.target.value }))} />
        </div>
      ))}
      <button type="button" className="btn" onClick={() => setHeaders([...headers, emptyHeader()])}>Add header</button>
      {models.map((row, index) => (
        <div key={index} className="flex gap-2">
          <input aria-label={`Model ${index + 1} key`} className="input" placeholder="relay-sonnet" value={row.key} onChange={e => setModels(setRow(models, index, { key: e.target.value }))} />
          <input aria-label={`Model ${index + 1} label`} className="input" placeholder="Relay Sonnet" value={row.label} onChange={e => setModels(setRow(models, index, { label: e.target.value }))} />
          <input aria-label={`Model ${index + 1} id`} className="input" placeholder="claude-sonnet-5-5" value={row.model} onChange={e => setModels(setRow(models, index, { model: e.target.value }))} />
        </div>
      ))}
      <button type="button" className="btn" onClick={() => setModels([...models, emptyModel()])}>Add model</button>
      <div><button type="button" className="btn btn-primary" disabled={!state || saving} onClick={() => save()}>Save provider</button></div>
      {error && <p role="alert" className="text-red-400">{error}</p>}
      {outcome?.kind === 'refused' && <p role="alert" className="text-red-400">{outcome.field}: {outcome.error}</p>}
      {outcome?.kind === 'conflict' && <p role="alert" className="text-red-400">{outcome.error}</p>}
      {outcome?.kind === 'saved' && <p role="status" className="text-green-400">Saved. The provider is offered in the profile picker.</p>}
      {outcome?.kind === 'replace-preview' && (
        <div role="alert" className="rounded border border-amber-500/40 p-2 text-amber-400" data-testid="replace-preview">
          <p>{state?.userLevel ? 'This save removes entries from the catalog.' : 'This first save replaces the shipped catalog.'} These entries stop being offered:</p>
          <p className="mt-1 font-mono">{outcome.dropped.length > 0 ? outcome.dropped.join(', ') : '(none)'}</p>
          <button type="button" className="btn mt-1" disabled={saving} onClick={() => save(outcome.dropped)}>Confirm and save</button>
        </div>
      )}
    </div>
  )
}
