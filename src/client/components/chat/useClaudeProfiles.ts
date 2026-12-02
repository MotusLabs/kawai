// Fetch public profile metadata for a project path (a `.kawai` directory in
// the project or above it extends the catalog); cancellation prevents stale
// modal responses. Catalog file failures arrive as non-blocking warnings —
// the rest of the catalog remains usable. The setup surface's source listing
// (relay-setup-flow D7) rides along when the server sends it, and the picker
// marks (D10) arrive from a second, optional read: a profile is marked only
// when its provider served a complete, valid list lacking its model.
import { useCallback, useEffect, useState } from 'react'
import type { ClaudeProfileMetadata } from '@shared/chat'
import type { ConfigurationSources } from '@shared/providerSetup'

interface ClaudeProfileCatalogResponse {
  profiles: ClaudeProfileMetadata[]
  errors: string[]
  sources: ConfigurationSources | null
}

function parseCatalog(data: unknown): ClaudeProfileCatalogResponse {
  if (typeof data !== 'object' || data === null) throw new Error('Invalid Claude profile catalog.')
  const { profiles, errors, sources } = data as { profiles?: unknown; errors?: unknown; sources?: unknown }
  if (!Array.isArray(profiles) || !profiles.some(profile => profile?.id === 'default') ||
      !profiles.every(profile => typeof profile?.id === 'string' && typeof profile?.label === 'string')) {
    throw new Error('Invalid Claude profile catalog.')
  }
  const warnings = Array.isArray(errors) ? errors.filter((error): error is string => typeof error === 'string') : []
  const listing = typeof sources === 'object' && sources !== null && Array.isArray((sources as ConfigurationSources).files) ? sources as ConfigurationSources : null
  return { profiles, errors: warnings, sources: listing }
}

/** The picker marks for a path; any failure marks nothing (never a guess). */
async function readAbsent(projectPath: string | undefined, signal: AbortSignal): Promise<Set<string>> {
  const url = projectPath ? `/api/chat/profiles/availability?projectPath=${encodeURIComponent(projectPath)}` : '/api/chat/profiles/availability'
  try {
    const response = await fetch(url, { signal })
    if (!response.ok) return new Set()
    const body = await response.json() as { absent?: unknown }
    return new Set(Array.isArray(body.absent) ? body.absent.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function useClaudeProfiles(enabled: boolean, projectPath?: string) {
  const [profiles, setProfiles] = useState<ClaudeProfileMetadata[]>([])
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [sources, setSources] = useState<ConfigurationSources | null>(null)
  const [absent, setAbsent] = useState<ReadonlySet<string>>(new Set())
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setWarnings([])
    setSources(null)
    setAbsent(new Set())
    const trimmed = projectPath?.trim()
    const url = trimmed
      ? `/api/chat/profiles?projectPath=${encodeURIComponent(trimmed)}`
      : '/api/chat/profiles'
    fetch(url, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`Unable to load Claude profiles (HTTP ${response.status}).`)
        return parseCatalog(await response.json())
      })
      .then(data => {
        if (controller.signal.aborted) return
        setProfiles(data.profiles)
        setWarnings(data.errors)
        setSources(data.sources)
        // Marks never block the picker: they load after it.
        void readAbsent(trimmed, controller.signal).then(ids => { if (!controller.signal.aborted) setAbsent(ids) })
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [enabled, attempt, projectPath])
  return { profiles, error, warnings, loading, retry, sources, absent }
}
