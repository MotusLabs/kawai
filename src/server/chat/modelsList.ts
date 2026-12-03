// Model availability (relay-setup-flow group 5; umbrella D10). The v1
// adapter is Anthropic-compatible: GET {base URL}/v1/models — a string join
// that keeps the configured path — with the launch's own composed token and
// headers, the Anthropic list schema, pagination by `after_id` bounded at 10
// pages and 10,000 ids, one 5-second budget, and redirects never followed.
// Only a complete, schema-valid list establishes absence; anything else is
// unknown and marks nothing. Results cache per (provider, resolved project
// layer, catalog stamp, credential generation, server boot) for 5 minutes,
// unknowns for 60 seconds, so a credential, header, or catalog change misses
// the cache instead of serving a stale answer. The checked ID is the wire
// model: the startup option after CLI tier-alias resolution.
import { createHash, randomUUID } from 'node:crypto'
import type { CatalogAvailability } from '../../shared/providerSetup'
import type { ListEvidence } from './connectionDiagnostics'
import { profileCatalogLevels, profileCatalogStamp, resolveProfileCatalog, type ProfileCatalogContext } from './profileCatalog'
import { effectiveCliEnv, wireModelOf } from './profilePreview'
import { claudeSpawnLaunch, type ClaudeSpawnInput, type ClaudeSpawnLaunch } from './provider/claudeRuntimeLaunch'

export const MODELS_LIST_TIMEOUT_MS = 5_000
export const MODELS_LIST_MAX_PAGES = 10
export const MODELS_LIST_MAX_IDS = 10_000
export const AVAILABILITY_TTL_MS = 5 * 60_000
export const AVAILABILITY_NEGATIVE_TTL_MS = 60_000

export type ModelsListResult =
  | { state: 'listed'; ids: ReadonlySet<string> }
  /** The relay refused the list request (401/403): evidence for a note, never a class. */
  | { state: 'refused'; status: number }
  | { state: 'unknown'; reason: string }

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** The request headers the launch's composed env implies: the token as the CLI sends it, plus the bound headers. */
export function listRequestHeaders(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' }
  if (env.ANTHROPIC_AUTH_TOKEN) headers.authorization = `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`
  else if (env.ANTHROPIC_API_KEY) headers['x-api-key'] = env.ANTHROPIC_API_KEY
  for (const line of (env.ANTHROPIC_CUSTOM_HEADERS ?? '').split('\n')) {
    const colon = line.indexOf(':')
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  return headers
}

/** `{base URL}/v1/models`, the configured path preserved. */
export function modelsListUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/v1/models`
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Fetch the whole list within the bounds, or say why it is unknown. */
export async function fetchModelsList(input: {
  baseUrl: string
  headers: Record<string, string>
  fetchImpl?: FetchLike
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<ModelsListResult> {
  const fetchImpl = input.fetchImpl ?? ((url, init) => fetch(url, init))
  const signals = [AbortSignal.timeout(input.timeoutMs ?? MODELS_LIST_TIMEOUT_MS), ...(input.signal ? [input.signal] : [])]
  const signal = AbortSignal.any(signals)
  const ids = new Set<string>()
  let after: string | null = null
  try {
    for (let page = 0; page < MODELS_LIST_MAX_PAGES; page++) {
      const url = `${modelsListUrl(input.baseUrl)}?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`
      const response = await fetchImpl(url, { method: 'GET', headers: input.headers, redirect: 'manual', signal })
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) return { state: 'unknown', reason: 'the list endpoint redirected; redirects are not followed' }
      if (response.status === 401 || response.status === 403) return { state: 'refused', status: response.status }
      if (!response.ok) return { state: 'unknown', reason: `the list endpoint answered HTTP ${response.status}` }
      let body: unknown
      try {
        body = await response.json()
      } catch {
        return { state: 'unknown', reason: 'the list is not JSON' }
      }
      if (!isObject(body) || !Array.isArray(body.data)) return { state: 'unknown', reason: 'the list does not match the Anthropic models schema' }
      for (const item of body.data) {
        if (!isObject(item) || typeof item.id !== 'string' || item.id === '') return { state: 'unknown', reason: 'a list entry has no model id' }
        ids.add(item.id)
        if (ids.size > MODELS_LIST_MAX_IDS) return { state: 'unknown', reason: `the list exceeds ${MODELS_LIST_MAX_IDS} ids` }
      }
      // An absent flag ends the list; any other non-boolean is malformed, never complete.
      if (body.has_more !== undefined && typeof body.has_more !== 'boolean') return { state: 'unknown', reason: 'the list pagination flag is not a boolean' }
      if (body.has_more !== true) return { state: 'listed', ids }
      const last = typeof body.last_id === 'string' && body.last_id !== '' ? body.last_id : null
      if (!last || last === after) return { state: 'unknown', reason: 'the list says it has more but names no next page' }
      after = last
    }
    return { state: 'unknown', reason: `the list exceeds ${MODELS_LIST_MAX_PAGES} pages` }
  } catch (error) {
    if (signal.aborted && !input.signal?.aborted) return { state: 'unknown', reason: `the list did not complete within ${input.timeoutMs ?? MODELS_LIST_TIMEOUT_MS} ms` }
    return { state: 'unknown', reason: `the list request failed (${error instanceof Error ? error.name : 'error'})` }
  }
}

/** One credential generation: any store, seed, or origin change gives a new one. */
export function credentialGeneration(snapshot: { env: Readonly<Record<string, string>>; storeSourced: ReadonlySet<string> }): string {
  const hash = createHash('sha256')
  for (const name of Object.keys(snapshot.env).sort()) hash.update(`${name}\0${snapshot.env[name]}\0${snapshot.storeSourced.has(name) ? 's' : ''}\n`)
  return hash.digest('hex').slice(0, 24)
}

interface CacheEntry { result: ModelsListResult; expires: number }

export interface AvailabilityDeps {
  spawnInput: (profileId: string, projectPath: string) => Promise<ClaudeSpawnInput>
  fetchImpl?: FetchLike
  now?: () => number
  /** This server's boot identity (a restart starts a fresh cache generation). */
  bootId?: string
}

/** A composed launch's list facts: its cache key, base URL, headers, and wire model. */
export interface ListTarget { key: string; generation: string; baseUrl: string | null; headers: Record<string, string>; wireModel: string | undefined }

export class ModelAvailability {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Promise<ModelsListResult>>()
  private readonly bootId: string

  constructor(private readonly deps: AvailabilityDeps) {
    this.bootId = deps.bootId ?? randomUUID()
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** The cache key and request facts of one composed launch (MA6, MA7). */
  target(providerId: string, ctx: ProfileCatalogContext, snapshot: { env: Readonly<Record<string, string>>; storeSourced: ReadonlySet<string> }, spawn: ClaudeSpawnLaunch): ListTarget {
    const generation = credentialGeneration(snapshot)
    const layer = profileCatalogLevels(ctx).map(level => level.file).join('|')
    const key = createHash('sha256').update(JSON.stringify([providerId, layer, profileCatalogStamp(ctx), generation, this.bootId])).digest('hex')
    const cli = effectiveCliEnv(spawn.launch.childEnv, spawn.settingsEnv)
    return { key, generation, baseUrl: cli.ANTHROPIC_BASE_URL || null, headers: listRequestHeaders(cli), wireModel: wireModelOf(spawn.model, cli) }
  }

  /** The cached result for a key while fresh, else undefined (never a stale one). */
  cached(key: string): ModelsListResult | undefined {
    const entry = this.cache.get(key)
    if (!entry) return undefined
    if (entry.expires <= this.now()) {
      this.cache.delete(key)
      return undefined
    }
    return entry.result
  }

  /** The list for a target: fresh cache, a joined in-flight read, or one bounded fetch. */
  async list(target: ListTarget, signal?: AbortSignal): Promise<ModelsListResult> {
    if (!target.baseUrl) return { state: 'unknown', reason: 'the provider has no base URL' }
    const hit = this.cached(target.key)
    if (hit) return hit
    const running = this.inflight.get(target.key)
    if (running) return running
    const read = fetchModelsList({ baseUrl: target.baseUrl, headers: target.headers, ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}), ...(signal ? { signal } : {}) })
      .then((result) => {
        this.cache.set(target.key, { result, expires: this.now() + (result.state === 'unknown' ? AVAILABILITY_NEGATIVE_TTL_MS : AVAILABILITY_TTL_MS) })
        return result
      })
      .finally(() => this.inflight.delete(target.key))
    this.inflight.set(target.key, read)
    return read
  }

  /** One profile's target at a path, composed as creation would. */
  async targetFor(profileId: string, projectPath: string): Promise<ListTarget | null> {
    const input = await this.deps.spawnInput(profileId, projectPath)
    const ctx: ProfileCatalogContext = { projectPath, ...(input.profileCatalogHome ? { homeDir: input.profileCatalogHome } : {}) }
    const profile = resolveProfileCatalog(ctx).profiles.get(profileId)
    if (!profile || profile.runtime === 'codex') return null
    const snapshot = input.getProviderEnvSnapshot?.() ?? { env: input.getProviderEnv?.() ?? {}, storeSourced: new Set<string>() }
    try {
      const spawn = claudeSpawnLaunch({ ...input, claudeProfileId: profileId, projectPath, getProviderEnvSnapshot: () => snapshot })
      return this.target(profile.providerId, ctx, snapshot, spawn)
    } catch {
      return null
    }
  }

  /** The preview's availability for one profile (MA1-MA3): absent only on a complete list. */
  async availability(profileId: string, projectPath: string): Promise<CatalogAvailability> {
    const target = await this.targetFor(profileId, projectPath)
    if (!target) return { state: 'unknown', reason: 'catalog unavailable' }
    return availabilityOf(await this.list(target), target.wireModel)
  }

  /** The picker marks at a path: profiles whose wire model a complete, valid list lacks. */
  async absentProfiles(projectPath: string, homeDir?: string): Promise<string[]> {
    const catalog = resolveProfileCatalog({ projectPath, ...(homeDir ? { homeDir } : {}) })
    const absent: string[] = []
    await Promise.all([...catalog.profiles.keys()].map(async (id) => {
      const target = await this.targetFor(id, projectPath)
      if (!target) return
      if (availabilityOf(await this.list(target), target.wireModel).state === 'absent') absent.push(id)
    }))
    return absent.sort()
  }

  /** List evidence for a classification, pinned to the target's generation (D9, never a stale list). */
  evidence(target: ListTarget): { evidence: ListEvidence | null; generation: string } {
    const result = this.cached(target.key)
    return { evidence: result ? listEvidenceOf(result, target.wireModel, target.generation) : null, generation: target.generation }
  }
}

/** A list result against a wire model. */
export function availabilityOf(result: ModelsListResult, wireModel: string | undefined): CatalogAvailability {
  if (result.state === 'refused') return { state: 'unknown', reason: `catalog unavailable (HTTP ${result.status})` }
  if (result.state === 'unknown') return { state: 'unknown', reason: `catalog unavailable: ${result.reason}` }
  if (!wireModel) return { state: 'unknown', reason: 'the wire model is chosen inside the CLI' }
  return result.ids.has(wireModel) ? { state: 'listed' } : { state: 'absent' }
}

/** A list result as classifier evidence. */
export function listEvidenceOf(result: ModelsListResult, wireModel: string | undefined, generation: string): ListEvidence {
  if (result.state === 'refused') return { state: 'auth-failure', generation }
  if (result.state === 'unknown') return { state: 'unavailable', generation }
  return { state: wireModel && result.ids.has(wireModel) ? 'ok-with-id' : 'ok-without-id', generation }
}

/**
 * The availability cache live failures read (relay-setup-flow 4.4): the
 * server's one instance, registered where the setup routes build it. A live
 * error only reads a cached list of its own spawn's credential generation —
 * never a fetch, never another generation's result.
 */
let liveAvailability: ModelAvailability | null = null

export function registerLiveAvailability(models: ModelAvailability | null): void {
  liveAvailability = models
}

/** The cached list evidence for one spawn, or null when none is cached for its generation. */
export function liveListEvidence(input: {
  profileId: string
  ctx: ProfileCatalogContext
  snapshot: { env: Readonly<Record<string, string>>; storeSourced: ReadonlySet<string> }
  spawn: ClaudeSpawnLaunch
}): { evidence: ListEvidence | null; generation: string } | null {
  if (!liveAvailability) return null
  const profile = resolveProfileCatalog(input.ctx).profiles.get(input.profileId)
  if (!profile || profile.runtime === 'codex') return null
  return liveAvailability.evidence(liveAvailability.target(profile.providerId, input.ctx, input.snapshot, input.spawn))
}
