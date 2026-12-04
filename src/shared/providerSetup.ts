// Wire contract for the relay setup surface (relay-setup-flow): the catalog
// edit API, the configuration source listing, the effective-configuration
// preview, the connection test, failure classes, and model availability.
// Every read surface is value-free: variable names, presence, and sources
// only, never a credential or header value.

/** One model of an edited provider: its catalog key, label, and startup model. */
export interface ProviderEditModel {
  key: string
  label?: string
  model?: string
}

/** POST /api/chat/catalog/providers — create or replace one user-level provider. */
export interface ProviderEditRequest {
  /** The catalog stamp the editor read; a mismatch is a conflict (SW2). */
  stamp: string
  providerId: string
  label?: string
  baseUrl: string
  /** The variable holding the access token; omitted for a headers-only provider. */
  authTokenEnv?: string
  /** Header name -> variable holding its value (relay-headers H1). */
  headers?: Record<string, string>
  models: ProviderEditModel[]
  /** Values to import into the credential store, by variable name (SW4). */
  credentials?: Record<string, string>
  /**
   * The shipped ids the operator confirmed will stop being offered (SW5).
   * Required, and equal to the server's preview, on the first user-level save.
   */
  confirmReplace?: string[]
}

/** A user-level provider as the editor shows it: names only. */
export interface ProviderEditEntry {
  providerId: string
  label?: string
  baseUrl?: string
  authTokenEnv?: string
  headers?: Record<string, string>
  models: ProviderEditModel[]
}

/** GET /api/chat/catalog/providers */
export interface ProviderEditState {
  stamp: string
  /** False until either user-level catalog file exists (replace mode starts then). */
  userLevel: boolean
  providers: ProviderEditEntry[]
}

export type ProviderEditOutcome =
  | { kind: 'saved'; stamp: string; replaceInEffect: boolean }
  | { kind: 'conflict'; stamp: string; error: string }
  | { kind: 'refused'; field: string; error: string }
  /** Nothing was written: the first save drops these shipped ids (SW5). */
  | { kind: 'replace-preview'; stamp: string; dropped: string[] }

/** One catalog file the resolution walks (D7). */
export interface CatalogSourceRow {
  file: string
  tier: 'shipped' | 'embedded' | 'user' | 'project'
  status: 'loaded' | 'missing' | 'rejected'
  /** The full rejection reason. */
  reason?: string
  /** The supported setting to use instead, for a rejection. */
  supported?: string
  /** Entry-level problems in a file that still loaded. */
  warnings?: string[]
}

/** One credential variable of the composed environment. */
export interface CredentialSourceRow {
  name: string
  state: 'set' | 'blank' | 'unset'
  kind: 'secret-source' | 'launch-env' | null
  /** `process`: the server's own environment; `none`: nothing provides it. */
  source: 'store' | 'seed' | 'process' | 'none'
}

export interface CredentialCollisionRow {
  name: string
  /** The supported credential setting. */
  supported: string
}

/** The source listing on the profiles payload (umbrella 7.1). */
export interface ConfigurationSources {
  /** Whether a user-level file replaces the shipped catalog. */
  replaceInEffect: boolean
  files: CatalogSourceRow[]
  credentials: CredentialSourceRow[]
  migrationSkipped: string[]
  collisions: CredentialCollisionRow[]
}

/** One previewed field with the catalog layer it came from (D6). */
export interface PreviewField {
  name: string
  value: string
  /** The catalog file that set it, or `launch` for a composed value. */
  origin: string
}

export interface PreviewWarning {
  field: string
  /** The winning file. */
  winner: string
  /** The overridden file. */
  overridden: string
}

/** GET /api/chat/profiles/preview — names, presence, sources; never a value. */
export interface ProfilePreview {
  profileId: string
  runtime: 'claude' | 'codex'
  providerId: string
  cwd?: string
  executable?: string
  settingSources?: string[]
  /** The startup option (`sonnet`, `claude-opus-5-5`, …). */
  model?: string
  /** The model string the launch sends after CLI alias resolution. */
  wireModel?: string
  /** Each tier's wire model, from ANTHROPIC_DEFAULT_<TIER>_MODEL. */
  tiers: Record<string, string>
  fields: PreviewField[]
  /** Flag-layer settings env names with non-credential values. */
  settingsEnv: PreviewField[]
  credentials: Array<{ name: string; present: boolean; source: 'store' | 'seed' | 'process' | 'none' }>
  headers: Array<{ name: string; variable: string; present: boolean }>
  warnings: PreviewWarning[]
  /** Catalog availability for the wire model (D10). */
  catalog: CatalogAvailability
}

export type CatalogAvailability =
  | { state: 'listed' }
  | { state: 'absent' }
  | { state: 'unknown'; reason: string }

/** Failure classes (design table D9). */
export type DiagnosticClass =
  | 'limit'
  | 'missing-credential'
  | 'success'
  | 'timeout'
  | 'network-failure'
  | 'model-catalog-failure'
  | 'gateway-auth-failure'
  | 'virtual-key-restriction'
  | 'auth-unknown'
  | 'relay-error'
  | 'header-config-error'
  | 'cancelled'

/** One classification: the class, its evidence text, and side notes. */
export interface ConnectionDiagnostic {
  class: DiagnosticClass
  /** "evidence: …" — never "proves". */
  evidence: string
  notes: string[]
  /** For a limit class: the predicate's kind, window, and stated reset. */
  limit?: { kind: string; window: string | null; resetsAt: string | null }
}

/** POST /api/chat/profiles/test */
export type ConnectionTestResult =
  | { kind: 'result'; profileId: string; diagnostic: ConnectionDiagnostic; durationMs: number; /** Redacted, tail-capped output. */ output?: string }
  /** The launch could not be composed or spawned; the message is redacted. */
  | { kind: 'error'; profileId: string; message: string }
  | { kind: 'busy'; profileId: string; providerId: string }
  | { kind: 'not-supported'; profileId: string; loginCheck: { ok: boolean; message: string } }

/** GET /api/chat/profiles/availability — the picker marks (D10). */
export interface ProfileAvailability {
  /** Profile ids whose wire model a complete, valid list lacks. */
  absent: string[]
}
