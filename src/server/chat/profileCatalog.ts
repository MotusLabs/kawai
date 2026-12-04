// Layered chat profile catalog: `.kawai/providers.json` and
// `.kawai/profiles.json` files discovered from the session's project path up
// to the filesystem root, layered above a user-level catalog (~/.kawai/) that
// replaces the image-provided defaults when either of its two files is
// present. Providers own models; a model key is the profile id every consumer
// stores. Same-id providers merge per environment key (nearest wins, an empty
// value neutralizes an inherited one), and legacy `profiles.json` entries read
// as one-model providers. `executable` is accepted only in operator-owned
// files (user level / shipped default): project files are agent-writable, and
// an executable there would run arbitrary code with the server's credentials.
// Codex entries (design D4, ruling R1) declare `runtime: "codex"` and carry
// label, model, and — trusted tier only, like `executable` — `codexHome` and
// `network`; they sit outside every provider, and ruling R2 derives their
// provider id from the hash of the resolved home.
// A file that fails validation is reported and skipped — the rest of the
// catalog still resolves. The shipped defaults are also embedded at build time
// (the static JSON imports below): compiled release binaries have no config/
// directory beside them, so a missing default file falls back to the embedded
// copy, validated by the same code.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import shippedDefaultCatalog from '../../../config/profiles.default.json'
import shippedDefaultProviders from '../../../config/providers.default.json'
import { CatalogMerger, flattenModel, type MergedProvider } from './catalogMerge'
import {
  parseCatalogValue,
  parseProviderCatalogValue,
  type FileParse,
} from './catalogParse'
import { codexHomeProviderId, resolveCodexHome } from './codexProfiles'
import type { ChatRuntime } from '../../shared/chat'

// The file formats' validators are re-exported: callers and tests import the
// whole catalog surface from this module.
export {
  PROFILE_CONTROLLED_ENV,
  type ProfileControlledEnvName,
  PROFILE_ID_PATTERN,
  parseCatalogValue,
  parseProviderCatalogValue,
  type ParsedModel,
  type ParsedProvider,
  type PartialProfile,
} from './catalogParse'

/** Shipped fallback catalogs; either ~/.kawai file replaces both when present. */
export const DEFAULT_PROFILE_CATALOG_PATH = path.resolve(
  import.meta.dir,
  '../../../config/profiles.default.json'
)
export const DEFAULT_PROVIDER_CATALOG_PATH = path.resolve(
  import.meta.dir,
  '../../../config/providers.default.json'
)

/**
 * The shipped defaults bundled into the build. Used only when the default
 * file itself is missing (compiled binaries carry no config/ directory);
 * an existing file always wins so deployments can patch it without a
 * rebuild. Validated through the same parser as a file, under this source
 * name in errors.
 */
export const EMBEDDED_PROFILE_CATALOG: unknown = shippedDefaultCatalog

/** Source name validation errors report for the embedded shipped catalog. */
export const EMBEDDED_PROFILE_CATALOG_SOURCE = 'config/profiles.default.json (embedded)'

/** The shipped providers default bundled into the build (see above). */
export const EMBEDDED_PROVIDER_CATALOG: unknown = shippedDefaultProviders

/** Source name validation errors report for the embedded shipped providers. */
export const EMBEDDED_PROVIDER_CATALOG_SOURCE = 'config/providers.default.json (embedded)'

export interface ProfileCatalogContext {
  projectPath?: string
  homeDir?: string
  imageDefaultPath?: string
  imageDefaultProvidersPath?: string
  /** The server's `CODEX_HOME`, when set; tests inject it (design D4). */
  serverCodexHome?: string
}

/** A fully merged catalog entry: label resolved, env merged, never partial. */
export interface CatalogProfile {
  label: string
  env: Record<string, string>
  model?: string
  /** Operator-trusted wrapper; only user-level (or shipped) files can set it. */
  executable?: string
  /** Zone of reset times the provider writes without one (IANA or ±HH:MM). */
  limitResetTimeZone?: string
  /** The flattened auto-compaction window preference (mimo-million-token-context D2). */
  autoCompactWindow?: number
  /**
   * The entry's runtime (ruling R1). Absent reads as `claude`, keeping every
   * existing profile's shape unchanged.
   */
  runtime?: ChatRuntime
  /** The Codex home the user-level catalog named, if any (R1, trusted tier). */
  codexHome?: string
  /** Whether the Codex sandbox may reach the network (trusted tier). */
  network?: boolean
  /** The provider owning this model: cooldown and usage key (design D10). */
  providerId: string
  /** Server variable whose value is this model's bearer token (trusted tiers only). */
  authTokenEnv?: string
  /** Server variable holding the provider's balance-reading key; never given to agents. */
  balanceKeyEnv?: string
  /** Header name → server variable, composed at launch (relay-headers H3); trusted tiers only. */
  headers?: Record<string, string>
}

export interface CatalogProvider {
  label: string
  authTokenEnv?: string
  balanceKeyEnv?: string
  /** This provider's model keys, in catalog order. */
  models: string[]
}

export interface ProfileCatalog {
  profiles: Map<string, CatalogProfile>
  /** Providers with their labels and model keys, default-holder first (D13). */
  providers: Map<string, CatalogProvider>
  /** The raw merged provider definitions (env and credential names included), for routing facts like host-login applicability. */
  merged: Map<string, MergedProvider>
  /**
   * Every credential variable named at any parsed catalog layer, collected
   * before the merge (provider-relay-setup D2): an entry the trusted
   * invariants drop, or one a later section disables, keeps its names here —
   * the secret-name registry withholds them whatever happens to the entry.
   */
  credentialNames: ReadonlySet<string>
  /**
   * Profile id → model family (starter-team-setup D4): the trusted tiers'
   * model `family`, else its provider's, else the profile id itself. Read it
   * through `familyOf`, which applies the same fallback to unknown ids.
   */
  families: ReadonlyMap<string, string>
  /** Per-file validation failures; the rest of the catalog still resolves. */
  errors: string[]
  /**
   * The file each whole-file rejection belongs to (relay-setup-flow D7):
   * unreadable or invalid JSON, a parser refusal, or an HP7 header rejection.
   * An embedded shipped default's rejection keys as `embedded:<kind>`.
   */
  fileErrors: ReadonlyMap<string, string>
}

/** A profile's model family: the catalog's, else the id itself (D4). */
export function familyOf(catalog: Pick<ProfileCatalog, 'families'>, profileId: string): string {
  return catalog.families.get(profileId) ?? profileId
}

/**
 * Read and JSON-parse one catalog file. `onMissing` supplies the parsed value
 * to use when the file does not exist (the embedded shipped default); without
 * it a missing file reads as an empty catalog. Any other read error fails —
 * a path that is a directory (EISDIR) is reported, never silently replaced by
 * the embedded copy.
 */
function readCatalogJson(
  file: string,
  onMissing?: { value: unknown }
): { ok: true; value: unknown; fromMissing: boolean } | { ok: false; error: string } {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { ok: true, value: onMissing?.value ?? {}, fromMissing: onMissing !== undefined }
    }
    return { ok: false, error: `${file}: cannot be read (${code ?? 'unknown error'}).` }
  }
  try {
    return { ok: true, value: JSON.parse(raw), fromMissing: false }
  } catch (error) {
    return { ok: false, error: `${file}: invalid JSON (${error instanceof Error ? error.message : String(error)}).` }
  }
}

function parseCatalogFile(
  file: string,
  trusted: boolean,
  onMissing?: { value: unknown; source: string }
): FileParse {
  const read = readCatalogJson(file, onMissing)
  if (!read.ok) return read
  return parseCatalogValue(read.value, read.fromMissing ? onMissing!.source : file, trusted)
}

/**
 * Expand a leading `~` against the effective home. Catalog requests carry the
 * project path as the client typed it (`~/work/app`), while session creation
 * expands home paths separately (paths.ts); expanding here keeps the picker,
 * create-request validation, and the manager reading the same files.
 */
function expandHomePath(projectPath: string, home: string): string {
  if (projectPath === '~') return home
  if (projectPath.startsWith('~/')) return path.join(home, projectPath.slice(2))
  return projectPath
}

/** `.kawai/providers.json` then `.kawai/profiles.json` per directory from `/` down to the project path, farthest first. */
function projectCatalogFiles(projectPath: string): string[] {
  let real = projectPath
  try {
    real = fs.realpathSync(projectPath)
  } catch {
    // A missing cwd is refused earlier by project-directory resolution.
  }
  const segments = path.resolve(real).split(path.sep).filter(Boolean)
  const files: string[] = []
  for (let depth = 0; depth <= segments.length; depth++) {
    const dir = path.join(path.sep, ...segments.slice(0, depth))
    files.push(path.join(dir, '.kawai', 'providers.json'), path.join(dir, '.kawai', 'profiles.json'))
  }
  return files
}

export type CatalogLevel = {
  file: string
  /** Which file of the level this is: read order is providers first (D1). */
  kind: 'providers' | 'profiles'
  trusted: boolean
  /** The shipped base: a nearer file may re-home its model keys away (D2). */
  shipped?: boolean
  /** When the file is missing, the embedded shipped catalog takes its place. */
  embeddedFallback?: boolean
  /**
   * The directory tier the file belongs to: 0 shipped, 1 the user level,
   * then one step per project `.kawai` directory, nearer directories higher.
   * A key's runtime origin (D4) is the tier of its first Claude placement,
   * compared by tier, not file order — a directory's two files share one.
   */
  tier: number
}

/**
 * The catalog files a context reads, farthest (trusted base) first: the
 * user level's two files — or the shipped defaults when neither exists —
 * then every project `.kawai` pair from the filesystem root down to the
 * path. `providers.json` comes before `profiles.json` within a level. The
 * shipped base carries `embeddedFallback`: when that file is missing, the
 * embedded shipped catalog takes its place.
 */
export function profileCatalogLevels(ctx: ProfileCatalogContext = {}): CatalogLevel[] {
  // HOME first, the POSIX way: os.homedir() may be cached by the runtime and
  // ignore later HOME changes, which tests rely on for isolation.
  const home = ctx.homeDir ?? process.env.HOME ?? os.homedir()
  const userProviders = path.join(home, '.kawai', 'providers.json')
  const userProfiles = path.join(home, '.kawai', 'profiles.json')
  const levels: CatalogLevel[] = []
  const baseFiles = new Set<string>()
  if (fs.existsSync(userProviders) || fs.existsSync(userProfiles)) {
    // Either user-level file replaces both shipped defaults whole (D1).
    baseFiles.add(userProviders)
    baseFiles.add(userProfiles)
    levels.push(
      { file: userProviders, kind: 'providers', trusted: true, tier: 1 },
      { file: userProfiles, kind: 'profiles', trusted: true, tier: 1 }
    )
  } else {
    const providersFile = ctx.imageDefaultProvidersPath ?? DEFAULT_PROVIDER_CATALOG_PATH
    const profilesFile = ctx.imageDefaultPath ?? DEFAULT_PROFILE_CATALOG_PATH
    baseFiles.add(providersFile)
    baseFiles.add(profilesFile)
    levels.push(
      { file: providersFile, kind: 'providers', trusted: true, shipped: true, embeddedFallback: true, tier: 0 },
      { file: profilesFile, kind: 'profiles', trusted: true, shipped: true, embeddedFallback: true, tier: 0 }
    )
  }
  const projectPath = ctx.projectPath?.trim()
  if (projectPath) {
    const projectFiles = projectCatalogFiles(expandHomePath(projectPath, home))
    for (let i = 0; i < projectFiles.length; i++) {
      const file = projectFiles[i]
      // A home-relative project path walks through the user-level files'
      // directory: they are already read as the trusted base, and re-reading
      // them as an untrusted project layer would refuse their executables.
      if (baseFiles.has(file)) continue
      levels.push({
        file,
        kind: i % 2 === 0 ? 'providers' : 'profiles',
        trusted: false,
        // One directory, one tier (R2-2): the files arrive in pairs —
        // providers.json then profiles.json per .kawai directory — so a
        // directory's two files share the tier its distance gives it.
        tier: 2 + Math.floor(i / 2),
      })
    }
  }
  return levels
}

/**
 * Assemble the catalog for a session: base layer (the user level, or the
 * shipped defaults when absent — embedded when even the files are missing)
 * beneath every `.kawai` directory from the filesystem root down to the
 * project path. Farther files merge first so nearer entries win per key;
 * the tier rules (operator duplicates, shipped re-homing) live in the
 * merger. The result keeps the flat per-model `profiles` map every consumer
 * reads today, each entry naming its `providerId`, plus the `providers`
 * view in catalog order.
 */
export function resolveProfileCatalog(
  ctx: ProfileCatalogContext = {}
): ProfileCatalog {
  // Parsed-layer credential names (provider-relay-setup D2): collected as
  // each providers.json layer parses, before the merge drops or re-homes
  // anything, so removal or an entry state never un-hides a variable.
  // profiles.json entries and Codex entries cannot name credentials — the
  // parsers refuse the fields — so the providers layers are the whole set.
  const credentialNames = new Set<string>()
  const levels = profileCatalogLevels(ctx)
  /** One merge of every level outside `skip`. */
  const mergeLevels = (skip: { has(file: string): boolean }) => {
    const merger = new CatalogMerger()
    const errors: string[] = []
    const fileErrors = new Map<string, string>()
    const fail = (level: CatalogLevel, error: string) => {
      errors.push(error)
      const embedded = error.startsWith(level.kind === 'providers' ? EMBEDDED_PROVIDER_CATALOG_SOURCE : EMBEDDED_PROFILE_CATALOG_SOURCE)
      fileErrors.set(embedded ? `embedded:${level.kind}` : level.file, error)
    }
    // Families (starter-team-setup D4) come from trusted levels only — the
    // parsers refuse `family` elsewhere — keyed by model key and by provider,
    // nearer trusted levels winning, so a re-home keeps the key's lineage.
    const keyFamily = new Map<string, string>()
    const providerFamily = new Map<string, string>()
    for (const level of levels) {
      if (skip.has(level.file)) continue
      // Only the shipped base falls back to the embedded shipped defaults;
      // a missing project file just contributes nothing.
      if (level.kind === 'providers') {
        const read = readCatalogJson(level.file, level.embeddedFallback ? { value: EMBEDDED_PROVIDER_CATALOG } : undefined)
        if (!read.ok) {
          fail(level, read.error)
          continue
        }
        const parsed = parseProviderCatalogValue(read.value, read.fromMissing ? EMBEDDED_PROVIDER_CATALOG_SOURCE : level.file, level.trusted)
        if (!parsed.ok) {
          fail(level, parsed.error)
          continue
        }
        for (const [providerId, provider] of parsed.providers) {
          if (provider.authTokenEnv !== undefined) credentialNames.add(provider.authTokenEnv)
          if (provider.balanceKeyEnv !== undefined) credentialNames.add(provider.balanceKeyEnv)
          // Every header variable registers too (relay-headers H2).
          for (const variable of Object.values(provider.headers ?? {})) credentialNames.add(variable)
          if (provider.family !== undefined) providerFamily.set(providerId, provider.family)
          for (const [modelKey, model] of provider.models) {
            const family = model.family ?? provider.family
            if (family !== undefined) keyFamily.set(modelKey, family)
          }
        }
        merger.addProviders(level.file, level.shipped ?? false, parsed.providers, level.tier, level.trusted)
        continue
      }
      const parsed = parseCatalogFile(level.file, level.trusted, level.embeddedFallback
        ? { value: EMBEDDED_PROFILE_CATALOG, source: EMBEDDED_PROFILE_CATALOG_SOURCE }
        : undefined)
      if (!parsed.ok) {
        fail(level, parsed.error)
        continue
      }
      for (const [id, entry] of parsed.entries) {
        if (entry.family !== undefined) keyFamily.set(id, entry.family)
      }
      merger.addProfiles(level.file, level.shipped ?? false, parsed.entries, level.tier, level.trusted)
    }
    merger.finish()
    return { merger, errors, fileErrors, keyFamily, providerFamily }
  }
  // A trusted file whose `headers` break D2 is rejected whole (relay-headers
  // HP7): merge again without it until no file is newly rejected — at most
  // once per file. Its header variables stay registered (H2): the names come
  // from every parse, rejected files included.
  const rejected = new Map<string, string>()
  let merged = mergeLevels(rejected)
  while ([...merged.merger.rejectedFiles.keys()].some(file => !rejected.has(file))) {
    for (const [file, message] of merged.merger.rejectedFiles) if (!rejected.has(file)) rejected.set(file, message)
    merged = mergeLevels(rejected)
  }
  const { merger, keyFamily, providerFamily } = merged
  const errors = [...merged.errors, ...rejected.values(), ...merger.errors]
  const fileErrors = new Map([...merged.fileErrors, ...rejected])

  const profiles = new Map<string, CatalogProfile>()
  const providers = new Map<string, CatalogProvider>()
  // The flat profiles map keeps merge order; the providers view (D13) puts
  // the provider holding `default` first, then the providers in file order,
  // each with its models in order.
  const view = [...merger.providers.entries()]
  const defaultHolder = view.findIndex(([, p]) => p.models.has('default'))
  if (defaultHolder > 0) view.unshift(...view.splice(defaultHolder, 1))
  for (const [providerId, provider] of view) {
    providers.set(providerId, {
      label: provider.label?.trim() || providerId,
      ...(provider.authTokenEnv !== undefined ? { authTokenEnv: provider.authTokenEnv } : {}),
      ...(provider.balanceKeyEnv !== undefined ? { balanceKeyEnv: provider.balanceKeyEnv } : {}),
      models: [...provider.models.keys()],
    })
  }
  for (const [providerId, provider] of merger.providers) {
    for (const [modelKey, model] of provider.models) {
      const flat = flattenModel(provider, model)
      // A wrapper owns its configuration (mimo-million-token-context D2): a
      // window assembled across files onto an executable-backed model is
      // reported and dropped; within one file the parser refuses it.
      if (flat.executable !== undefined && flat.autoCompactWindow !== undefined) {
        errors.push(`${provider.originFile}: model "${modelKey}" is executable-backed, so its autoCompactWindow is ignored; a wrapper owns its own configuration.`)
        flat.autoCompactWindow = undefined
      }
      profiles.set(modelKey, {
        label: flat.label?.trim() || modelKey,
        env: flat.env,
        ...(flat.model !== undefined ? { model: flat.model } : {}),
        ...(flat.executable !== undefined ? { executable: flat.executable } : {}),
        ...(flat.limitResetTimeZone !== undefined ? { limitResetTimeZone: flat.limitResetTimeZone } : {}),
        ...(flat.autoCompactWindow !== undefined ? { autoCompactWindow: flat.autoCompactWindow } : {}),
        providerId,
        ...(flat.authTokenEnv !== undefined ? { authTokenEnv: flat.authTokenEnv } : {}),
        ...(flat.balanceKeyEnv !== undefined ? { balanceKeyEnv: flat.balanceKeyEnv } : {}),
        ...(flat.headers !== undefined ? { headers: flat.headers } : {}),
      })
    }
  }
  // Codex profiles (R1) sit outside every provider: their provider id is the
  // hash of the resolved home (R2), so cooldown and usage key on one home are
  // shared and the path never lands in an id or a label.
  for (const [id, codex] of merger.codexProfiles) {
    const home = resolveCodexHome(
      { codexHome: codex.codexHome },
      {
        CODEX_HOME: ctx.serverCodexHome ?? process.env.CODEX_HOME,
        HOME: ctx.homeDir ?? process.env.HOME ?? os.homedir(),
      },
    )
    profiles.set(id, {
      label: codex.label?.trim() || id,
      env: {},
      ...(codex.model !== undefined ? { model: codex.model } : {}),
      ...(codex.codexHome !== undefined ? { codexHome: codex.codexHome } : {}),
      ...(codex.network !== undefined ? { network: codex.network } : {}),
      runtime: 'codex',
      providerId: codexHomeProviderId(home),
    })
  }
  // Omitted selections resolve to `default`; it always exists, empty when no
  // file defines it (global provider environment alone).
  if (!profiles.has('default')) {
    profiles.set('default', { label: 'Default', env: {}, providerId: 'default' })
  }
  const families = new Map<string, string>()
  for (const [id, profile] of profiles) {
    families.set(id, keyFamily.get(id) ?? (profile.runtime === 'codex' ? undefined : providerFamily.get(profile.providerId)) ?? id)
  }
  return { profiles, providers, merged: merger.providers, credentialNames, families, errors, fileErrors }
}

/**
 * Stamp of every catalog file the context reads: providers.json included.
 * Consumers that cache catalog reads (the group catalog, the outbound
 * destinations) key their caches on it; the resolution memo keys on
 * `catalogInputKey` instead.
 */
export function profileCatalogStamp(ctx: ProfileCatalogContext = {}): string {
  return profileCatalogLevels(ctx).map(({ file }) => {
    try {
      const stat = fs.statSync(file)
      return `${stat.mtimeMs}:${stat.size}`
    } catch {
      return 'missing'
    }
  }).join('|')
}

// The provider lookups resolve through the shared memo (catalog-resolution-cache
// D2); they stay importable from here like the rest of the catalog surface.
export { providerLabelOf, providerOf } from './catalogMemo'
