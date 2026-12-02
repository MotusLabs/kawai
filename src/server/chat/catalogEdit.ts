// The one owned write path for setup-surface catalog edits (relay-setup-flow
// group 1; umbrella D13). A save validates the whole resulting user-level
// providers.json through the production parser, checks the stamp the editor
// read (a mismatch is a conflict that overwrites nothing), refuses the first
// user-level save until the operator confirmed the shipped ids replace mode
// drops (F1, SW5), imports credential values into the store only, and writes
// the file atomically: a temp file beside it, fsync, rename, directory fsync.
// A crash before the rename leaves the previous file serving; the temp files
// it strands are swept at startup (SW3). Saves are serialized per home, so the
// stamp check and the rename are one step within this server.
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ProviderEditEntry, ProviderEditOutcome, ProviderEditRequest, ProviderEditState } from '../../shared/providerSetup'
import { PROFILE_ID_PATTERN, parseProviderCatalogValue } from './catalogParse'
import { profileCatalogLevels, resolveProfileCatalog, type ProfileCatalog, type ProfileCatalogContext } from './profileCatalog'

export interface CatalogEditDeps {
  /** The catalog context: the home plus the shipped default paths (tests inject them). */
  ctx: ProfileCatalogContext & { homeDir: string }
  /** The credential store's write: values never reach a catalog file (SW4). */
  setCredential: (name: string, value: string) => Promise<unknown>
  /** Test seam: runs after the temp file is durable, before the rename (SW3). */
  beforeRename?: (tempPath: string) => void
}

const REQUEST_FIELDS = new Set(['stamp', 'providerId', 'label', 'baseUrl', 'authTokenEnv', 'headers', 'models', 'credentials', 'confirmReplace'])
const MODEL_FIELDS = new Set(['key', 'label', 'model'])
const TEMP_PATTERN = /^\.providers\.json\.\d+\.[0-9a-f]+\.tmp$/

const userFiles = (home: string) => ({
  dir: path.join(home, '.kawai'),
  providers: path.join(home, '.kawai', 'providers.json'),
  profiles: path.join(home, '.kawai', 'profiles.json'),
})

function readBytes(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** The content stamp of both user-level files: equal bytes, equal stamp. */
export function catalogEditStamp(home: string): string {
  const files = userFiles(home)
  const hash = createHash('sha256')
  for (const file of [files.providers, files.profiles]) {
    const bytes = readBytes(file)
    hash.update(bytes === null ? 'missing\0' : `${bytes.length}\0`)
    if (bytes) hash.update(bytes)
  }
  return hash.digest('hex').slice(0, 32)
}

/** Whether a user-level file replaces the shipped catalog (profileCatalogLevels' rule). */
export function userLevelInEffect(ctx: ProfileCatalogContext): boolean {
  return profileCatalogLevels(ctx).some(level => level.tier === 1)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The editor's state: the stamp and the user-level providers, names only. */
export function readEditState(ctx: CatalogEditDeps['ctx']): ProviderEditState {
  const stamp = catalogEditStamp(ctx.homeDir)
  const doc = readUserDocument(ctx.homeDir)
  const providers: ProviderEditEntry[] = []
  if (doc.ok) {
    for (const [providerId, raw] of Object.entries(doc.value)) {
      if (!isObject(raw)) continue
      const env = isObject(raw.env) ? raw.env : {}
      const models = isObject(raw.models) ? raw.models : {}
      providers.push({
        providerId,
        ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
        ...(typeof env.ANTHROPIC_BASE_URL === 'string' ? { baseUrl: env.ANTHROPIC_BASE_URL } : {}),
        ...(typeof raw.authTokenEnv === 'string' ? { authTokenEnv: raw.authTokenEnv } : {}),
        ...(isObject(raw.headers) ? { headers: raw.headers as Record<string, string> } : {}),
        models: Object.entries(models).map(([key, model]) => ({
          key,
          ...(isObject(model) && typeof model.label === 'string' ? { label: model.label } : {}),
          ...(isObject(model) && typeof model.model === 'string' ? { model: model.model } : {}),
        })),
      })
    }
  }
  return { stamp, userLevel: userLevelInEffect(ctx), providers }
}

type UserDocument = { ok: true; value: Record<string, unknown> } | { ok: false; error: string }

function readUserDocument(home: string): UserDocument {
  const file = userFiles(home).providers
  const bytes = readBytes(file)
  if (bytes === null) return { ok: true, value: {} }
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    return isObject(value) ? { ok: true, value } : { ok: false, error: `${file}: providers catalog must be a JSON object of provider entries.` }
  } catch (error) {
    return { ok: false, error: `${file}: invalid JSON (${error instanceof Error ? error.message : String(error)}).` }
  }
}

const refused = (field: string, error: string): ProviderEditOutcome => ({ kind: 'refused', field, error })

/** The request's own shape (SW1): unknown fields and malformed values refuse whole, naming the field. */
function checkRequest(body: unknown): ProviderEditOutcome | ProviderEditRequest {
  if (!isObject(body)) return refused('body', 'The request body must be a provider entry object.')
  for (const field of Object.keys(body)) {
    if (!REQUEST_FIELDS.has(field)) return refused(field, `Unknown field "${field}"; the setup editor sets the base URL, token variable, header bindings, and model IDs only.`)
  }
  if (typeof body.stamp !== 'string') return refused('stamp', 'The catalog stamp the editor read is required.')
  if (typeof body.providerId !== 'string' || !PROFILE_ID_PATTERN.test(body.providerId)) {
    return refused('providerId', `The provider id must match ${PROFILE_ID_PATTERN}.`)
  }
  if (body.label !== undefined && (typeof body.label !== 'string' || !body.label.trim())) return refused('label', 'The label must be a non-empty string.')
  const urlError = baseUrlError(body.baseUrl)
  if (urlError) return refused('baseUrl', urlError)
  if (body.authTokenEnv !== undefined && typeof body.authTokenEnv !== 'string') return refused('authTokenEnv', 'The token variable must be a variable name.')
  if (body.headers !== undefined && (!isObject(body.headers) || Object.values(body.headers).some(v => typeof v !== 'string'))) {
    return refused('headers', 'Header bindings must map header names to variable names.')
  }
  if (!Array.isArray(body.models) || body.models.length === 0) return refused('models', 'At least one model is required.')
  const keys = new Set<string>()
  for (const [index, model] of body.models.entries()) {
    if (!isObject(model)) return refused(`models[${index}]`, 'A model must be an object with a key.')
    for (const field of Object.keys(model)) {
      if (!MODEL_FIELDS.has(field)) return refused(`models[${index}].${field}`, `Unknown field "${field}" on a model.`)
    }
    if (typeof model.key !== 'string' || !PROFILE_ID_PATTERN.test(model.key)) return refused(`models[${index}].key`, `The model key must match ${PROFILE_ID_PATTERN}.`)
    if (keys.has(model.key)) return refused(`models[${index}].key`, `The model key "${model.key}" appears twice.`)
    keys.add(model.key)
    for (const field of ['label', 'model'] as const) {
      if (model[field] !== undefined && (typeof model[field] !== 'string' || !(model[field] as string).trim())) {
        return refused(`models[${index}].${field}`, `The model ${field} must be a non-empty string.`)
      }
    }
  }
  if (body.credentials !== undefined) {
    if (!isObject(body.credentials)) return refused('credentials', 'Credential values must map variable names to strings.')
    const declared = new Set([...(typeof body.authTokenEnv === 'string' ? [body.authTokenEnv] : []), ...Object.values((body.headers ?? {}) as Record<string, string>)])
    for (const [name, value] of Object.entries(body.credentials)) {
      if (!declared.has(name)) return refused(`credentials.${name}`, `"${name}" is not this provider's token or header variable.`)
      if (typeof value !== 'string') return refused(`credentials.${name}`, 'A credential value must be a string.')
    }
  }
  if (body.confirmReplace !== undefined && (!Array.isArray(body.confirmReplace) || body.confirmReplace.some(id => typeof id !== 'string'))) {
    return refused('confirmReplace', 'The confirmation must list the dropped ids.')
  }
  return body as unknown as ProviderEditRequest
}

/** Why a base URL is unusable, or null: an absolute http(s) URL without credentials, query, or fragment. */
export function baseUrlError(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return 'The base URL is required.'
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return `The base URL ${JSON.stringify(value)} is not an absolute URL.`
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'The base URL must use https or http.'
  if (url.username || url.password) return 'The base URL must not carry credentials; bind them as a token variable or header instead.'
  if (url.search || url.hash) return 'The base URL must not carry a query or fragment.'
  return null
}

/** The edited entry over any existing one: edited fields replace, others stay (overlay). */
function overlayEntry(existing: unknown, req: ProviderEditRequest): Record<string, unknown> {
  const prior = isObject(existing) ? existing : {}
  const entry: Record<string, unknown> = { ...prior }
  if (req.label !== undefined) entry.label = req.label
  entry.env = { ...(isObject(prior.env) ? prior.env : {}), ANTHROPIC_BASE_URL: req.baseUrl }
  if (req.authTokenEnv !== undefined) entry.authTokenEnv = req.authTokenEnv
  else delete entry.authTokenEnv
  if (req.headers !== undefined && Object.keys(req.headers).length > 0) entry.headers = { ...req.headers }
  else delete entry.headers
  const priorModels = isObject(prior.models) ? prior.models : {}
  const models: Record<string, unknown> = {}
  for (const model of req.models) {
    const was = isObject(priorModels[model.key]) ? priorModels[model.key] as Record<string, unknown> : {}
    models[model.key] = {
      ...was,
      ...(model.label !== undefined ? { label: model.label } : {}),
      ...(model.model !== undefined ? { model: model.model } : {}),
    }
  }
  entry.models = models
  return entry
}

/** The field a parser message names, for the refusal (SW1). */
export function fieldOfParserError(message: string): string {
  const named = /(?:unknown )?field "([^"]+)"/.exec(message) ?? /env variable "([^"]+)"/.exec(message)
  if (named) return named[1]!
  if (/executable/.test(message)) return 'executable'
  if (/model key|model "/.test(message)) return 'models'
  if (/provider id/.test(message)) return 'providerId'
  return 'entry'
}

/** Ids a catalog's files define: provider models and Codex entries, never the synthetic `default`. */
function definedIds(catalog: ProfileCatalog): Set<string> {
  const ids = new Set<string>()
  for (const provider of catalog.providers.values()) for (const key of provider.models) ids.add(key)
  for (const [id, profile] of catalog.profiles) if (profile.runtime === 'codex') ids.add(id)
  return ids
}

/**
 * The shipped ids a first user-level save would stop offering (F1, SW5),
 * through the production resolution: the current catalog of the home beside
 * the candidate file resolved as the only user-level file of a scratch home.
 */
export function replaceModeDrops(ctx: CatalogEditDeps['ctx'], candidate: string): string[] {
  const base: ProfileCatalogContext = { ...ctx }
  delete base.projectPath
  const current = definedIds(resolveProfileCatalog(base))
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-catalog-preview-'))
  try {
    fs.mkdirSync(path.join(scratch, '.kawai'), { mode: 0o700 })
    fs.writeFileSync(path.join(scratch, '.kawai', 'providers.json'), candidate)
    const next = definedIds(resolveProfileCatalog({ ...base, homeDir: scratch }))
    return [...current].filter(id => !next.has(id)).sort()
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

const saveQueues = new Map<string, Promise<unknown>>()

/** Run one save at a time per home, so the stamp check and the rename are one step. */
function serialized<T>(home: string, run: () => Promise<T>): Promise<T> {
  const prior = saveQueues.get(home) ?? Promise.resolve()
  const next = prior.catch(() => undefined).then(run)
  saveQueues.set(home, next)
  void next.finally(() => { if (saveQueues.get(home) === next) saveQueues.delete(home) }).catch(() => undefined)
  return next
}

/** Validate, check the stamp and the replace preview, import values, write atomically. */
export function saveProviderEntry(deps: CatalogEditDeps, body: unknown): Promise<ProviderEditOutcome> {
  const checked = checkRequest(body)
  if ('kind' in checked) return Promise.resolve(checked)
  const req = checked
  return serialized(deps.ctx.homeDir, async () => {
    const files = userFiles(deps.ctx.homeDir)
    const doc = readUserDocument(deps.ctx.homeDir)
    if (!doc.ok) return refused('file', `${doc.error} Repair the file by hand before editing it here.`)
    const next = { ...doc.value, [req.providerId]: overlayEntry(doc.value[req.providerId], req) }
    const parsed = parseProviderCatalogValue(next, files.providers, true)
    if (!parsed.ok) return refused(fieldOfParserError(parsed.error), parsed.error)
    const stamp = catalogEditStamp(deps.ctx.homeDir)
    if (stamp !== req.stamp) {
      return { kind: 'conflict', stamp, error: 'The catalog changed since the editor read it; reload and apply the edit again. Nothing was written.' }
    }
    const text = `${JSON.stringify(next, null, 2)}\n`
    if (!userLevelInEffect(deps.ctx)) {
      const dropped = replaceModeDrops(deps.ctx, text)
      const confirmed = [...(req.confirmReplace ?? [])].sort()
      if (req.confirmReplace === undefined || confirmed.length !== dropped.length || confirmed.some((id, i) => id !== dropped[i])) {
        return { kind: 'replace-preview', stamp, dropped }
      }
    }
    for (const [name, value] of Object.entries(req.credentials ?? {})) {
      try {
        await deps.setCredential(name, value)
      } catch {
        return refused(`credentials.${name}`, `The credential store refused ${name}; the catalog was not written.`)
      }
    }
    writeAtomically(files.dir, files.providers, text, deps.beforeRename)
    return { kind: 'saved', stamp: catalogEditStamp(deps.ctx.homeDir), replaceInEffect: true }
  })
}

function writeAtomically(dir: string, target: string, text: string, beforeRename?: (temp: string) => void): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, `.providers.json.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  let mode = 0o644
  try {
    mode = fs.statSync(target).mode & 0o777
  } catch {
    // A new file takes the default mode.
  }
  const fd = fs.openSync(temp, 'wx', mode)
  try {
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    beforeRename?.(temp)
    fs.renameSync(temp, target)
  } catch (error) {
    // A failed rename in this process removes its own temp file; a crash
    // leaves it for the startup sweep.
    fs.rmSync(temp, { force: true })
    throw error
  }
  try {
    const dfd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(dfd) } finally { fs.closeSync(dfd) }
  } catch {
    // Directory fsync is best effort where the platform refuses it.
  }
}

/** Remove temp files a crash stranded beside the user catalog (SW3); returns the removed names. */
export function sweepCatalogTemps(home: string): string[] {
  const dir = userFiles(home).dir
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const name of names) {
    if (!TEMP_PATTERN.test(name)) continue
    try {
      fs.rmSync(path.join(dir, name), { force: true })
      removed.push(name)
    } catch {
      // Left for the next start.
    }
  }
  return removed
}
