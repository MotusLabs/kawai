// The effective-configuration preview (relay-setup-flow group 2; umbrella
// D6, F2): the selected profile resolved and composed through the exact
// creation path — claudeSpawnLaunch plus launchFields over the manager's own
// spawn inputs — then projected and redacted. Non-credential fields carry the
// launch's values with the catalog file that set them; credential variables,
// header bindings, and transport pins carry names and presence only. A field
// two catalog files set differently warns, naming the winner. The wire model
// is the startup option after CLI tier-alias resolution (D10).
import fs from 'node:fs'
import type { CatalogAvailability, PreviewField, PreviewWarning, ProfilePreview } from '../../shared/providerSetup'
import { parseCatalogValue, parseProviderCatalogValue, profileCatalogLevels, PROFILE_CONTROLLED_ENV, resolveProfileCatalog, type ProfileCatalogContext } from './profileCatalog'
import { claudeSpawnLaunch, launchFields, type ClaudeSpawnInput } from './provider/claudeRuntimeLaunch'
import { TRANSPORT_PIN_ENV } from './ClaudeProfiles'

/** Variables that carry a credential or a composed header: never shown with a value. */
const CREDENTIAL_FIELDS: ReadonlySet<string> = new Set(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'])
/** Route pins may embed proxy credentials in a URL: presence only. */
const PRESENCE_ONLY: ReadonlySet<string> = new Set(TRANSPORT_PIN_ENV)
const CONTROLLED: ReadonlySet<string> = new Set(PROFILE_CONTROLLED_ENV)
const TIER = /^(opus|sonnet|haiku|fable)(\[1m\])?$/

/** A context-window marker the CLI strips before the request (`glm-5.3[1m]` sends `glm-5.3`). */
const CONTEXT_SUFFIX = /\[1m\]$/

/**
 * The model string the CLI sends for a startup option: a tier alias
 * resolves through ANTHROPIC_DEFAULT_<TIER>_MODEL, and the context marker is
 * dropped. Undefined when the CLI chooses the model itself (no startup
 * option, or an alias the environment does not map).
 */
export function wireModelOf(model: string | undefined, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const startup = model ?? (env.ANTHROPIC_MODEL || undefined)
  if (!startup) return undefined
  const alias = TIER.exec(startup)
  const resolved = alias ? env[`ANTHROPIC_DEFAULT_${alias[1]!.toUpperCase()}_MODEL`] : startup
  return resolved ? resolved.replace(CONTEXT_SUFFIX, '') : undefined
}

/** The env the CLI reads: the child env with the flag-layer settings env over it. */
export function effectiveCliEnv(childEnv: Readonly<Record<string, string>>, settingsEnv: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const env: Record<string, string> = { ...childEnv }
  for (const [name, value] of Object.entries(settingsEnv ?? {})) env[name] = value
  return env
}

interface Placement { file: string; value: string }

/** Every catalog placement of a profile's fields, farthest file first (origin and conflicts). */
function placements(ctx: ProfileCatalogContext, profileId: string, providerId: string): Map<string, Placement[]> {
  const out = new Map<string, Placement[]>()
  const add = (field: string, file: string, value: string | undefined) => {
    if (value === undefined) return
    const list = out.get(field) ?? []
    list.push({ file, value })
    out.set(field, list)
  }
  for (const level of profileCatalogLevels(ctx)) {
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(level.file, 'utf8'))
    } catch {
      continue
    }
    if (level.kind === 'providers') {
      const parsed = parseProviderCatalogValue(raw, level.file, level.trusted)
      if (!parsed.ok) continue
      const provider = parsed.providers.get(providerId)
      if (provider) for (const [name, value] of Object.entries(provider.env)) add(name, level.file, value)
      for (const p of parsed.providers.values()) {
        const model = p.models.get(profileId)
        if (!model) continue
        for (const [name, value] of Object.entries(model.env)) add(name, level.file, value)
        add('model', level.file, model.model)
      }
    } else {
      const parsed = parseCatalogValue(raw, level.file, level.trusted)
      if (!parsed.ok) continue
      const entry = parsed.entries.get(profileId)
      if (!entry) continue
      for (const [name, value] of Object.entries(entry.env ?? {})) add(name, level.file, value)
      add('model', level.file, entry.model)
    }
  }
  return out
}

/**
 * The layer whose value took effect: the nearest placement holding the
 * effective value. A nearer placement the merge refused (an untrusted layer
 * re-homing a trusted field) is not the origin; with no placement holding
 * the value, it came from the launch itself (the server environment).
 */
function originOf(found: Map<string, Placement[]>, field: string, effective: string | undefined): string {
  return [...(found.get(field) ?? [])].reverse().find(p => p.value === effective)?.file ?? 'launch'
}

/** Fields whose placements disagree: the effective layer and the nearest layer whose value lost. */
function warningsOf(found: Map<string, Placement[]>, effective: (field: string) => string | undefined): PreviewWarning[] {
  const warnings: PreviewWarning[] = []
  for (const [field, list] of found) {
    const value = effective(field)
    const winner = originOf(found, field, value)
    const overridden = [...list].reverse().find(p => p.value !== value)
    if (overridden) warnings.push({ field, winner, overridden: overridden.file })
  }
  return warnings.sort((a, b) => a.field.localeCompare(b.field))
}

export interface PreviewInput {
  profileId: string
  projectPath: string
  /** The manager's creation inputs for this profile and path (F2). */
  spawn: ClaudeSpawnInput
  catalog?: CatalogAvailability
}

/** The preview of one profile at one path, computed from the creation composition. */
export function previewProfile(input: PreviewInput): ProfilePreview {
  const ctx: ProfileCatalogContext = { projectPath: input.projectPath, ...(input.spawn.profileCatalogHome ? { homeDir: input.spawn.profileCatalogHome } : {}) }
  const profile = resolveProfileCatalog(ctx).profiles.get(input.profileId)
  if (!profile) throw new Error(`Unknown Claude profile "${input.profileId}".`)
  const catalog = input.catalog ?? { state: 'unknown', reason: 'catalog unavailable' }
  if (profile.runtime === 'codex') {
    return {
      profileId: input.profileId, runtime: 'codex', providerId: profile.providerId,
      ...(profile.model ? { model: profile.model, wireModel: profile.model } : {}),
      tiers: {}, fields: [], settingsEnv: [], credentials: [], headers: [], warnings: [], catalog,
    }
  }
  const snapshot = input.spawn.getProviderEnvSnapshot?.() ?? { env: input.spawn.getProviderEnv?.() ?? {}, storeSourced: new Set<string>() }
  const spawn = claudeSpawnLaunch({ ...input.spawn, claudeProfileId: input.profileId, projectPath: input.projectPath, getProviderEnvSnapshot: () => snapshot })
  const fixed = launchFields({ sessionId: 'preview' }, spawn)
  const found = placements(ctx, input.profileId, profile.providerId)
  const cli = effectiveCliEnv(spawn.launch.childEnv, spawn.settingsEnv)
  const shown = (name: string, value: string): string => (PRESENCE_ONLY.has(name) ? (value === '' ? '(empty)' : '(set)') : value)
  const fields: PreviewField[] = Object.keys(spawn.launch.childEnv)
    .filter(name => CONTROLLED.has(name) && !CREDENTIAL_FIELDS.has(name))
    .sort()
    .map(name => ({ name, value: shown(name, spawn.launch.childEnv[name]!), origin: originOf(found, name, spawn.launch.childEnv[name]) }))
  const settingsEnv: PreviewField[] = Object.entries(spawn.settingsEnv ?? {})
    .filter(([name]) => !CREDENTIAL_FIELDS.has(name) || spawn.settingsEnv![name] === '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => ({ name, value: shown(name, value), origin: originOf(found, name, value) }))
  const tiers: Record<string, string> = {}
  for (const tier of ['OPUS', 'SONNET', 'HAIKU', 'FABLE']) {
    const value = cli[`ANTHROPIC_DEFAULT_${tier}_MODEL`]
    if (value) tiers[tier.toLowerCase()] = value
  }
  const presence = (name: string) => {
    const store = snapshot.storeSourced.has(name)
    const value = snapshot.env[name] ?? process.env[name]
    const source = store ? 'store' as const : snapshot.env[name] !== undefined ? 'seed' as const : process.env[name] !== undefined ? 'process' as const : 'none' as const
    return { name, present: typeof value === 'string' && value.trim() !== '', source }
  }
  const wireModel = wireModelOf(spawn.model, cli)
  return {
    profileId: input.profileId,
    runtime: 'claude',
    providerId: profile.providerId,
    cwd: spawn.launch.cwd,
    ...(spawn.launch.executablePath ? { executable: spawn.launch.executablePath } : {}),
    settingSources: [...fixed.settingSources],
    ...(spawn.model ? { model: spawn.model } : {}),
    ...(wireModel ? { wireModel } : {}),
    tiers,
    fields,
    settingsEnv,
    credentials: profile.authTokenEnv ? [presence(profile.authTokenEnv)] : [],
    headers: Object.entries(profile.headers ?? {}).map(([name, variable]) => ({ name, variable, present: presence(variable).present })),
    warnings: warningsOf(found, field => (field === 'model' ? spawn.model : spawn.settingsEnv?.[field] ?? spawn.launch.childEnv[field])),
    catalog,
  }
}
