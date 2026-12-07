# claude-session-profiles Specification

## Purpose

Let users start and resume Claude SDK chat sessions with predefined provider and model configurations, independently of other sessions on the same backend.

## Requirements

### Requirement: Users select a predefined chat profile
The system SHALL offer the profiles resolved from the catalog files for the session's project path, grouped under their providers, when creating a chat session, Claude and Codex profiles alike, each identified by its runtime. The selection SHALL apply to the created session, and its chat view SHALL identify the session's provider and profile. Omitted selections SHALL use Default. Terminal session creation SHALL retain its existing behavior.

#### Scenario: Select a provider profile
- **WHEN** a user creates a chat session with MiMo selected from the resolved catalog
- **THEN** the session is created with MiMo as its profile and the chat view identifies it as MiMo

#### Scenario: Models are grouped by provider
- **WHEN** the resolved catalog's provider Z.AI holds models GLM and GLM Flash
- **THEN** the picker lists both under Z.AI, and a session created on GLM Flash is identified by Z.AI and GLM Flash

#### Scenario: Select a Codex profile
- **WHEN** a user creates a chat session with a Codex profile selected
- **THEN** the session is created as a Codex chat and the picker and chat view identify its profile as Codex

#### Scenario: Project-level catalog extends the picker
- **WHEN** a `.kawai/profiles.json` or `.kawai/providers.json` in the session's project path (or a directory above it) defines an additional model
- **THEN** the picker for that project path offers it alongside the inherited catalog, and project paths without that file do not

#### Scenario: Older client omits the profile
- **WHEN** a chat creation request omits a profile
- **THEN** the session uses Default and retains the backend environment plus the effective global provider overrides from Settings or AGENTBOARD_CHAT_ENV

#### Scenario: Catalog loading fails
- **WHEN** the profile list cannot be loaded for the selected project path
- **THEN** the form reports the failure and does not silently replace a selected runtime with Default

### Requirement: Profile identifiers are validated by the server
The system SHALL accept only profile identifiers present in the catalog resolved for the session's project path. Unknown identifiers SHALL be rejected before creating a session or starting an agent. Clients SHALL select by identifier and SHALL NOT supply arbitrary environment variables, wrapper commands, or executable paths through the profile interface.

#### Scenario: Invalid profile is refused
- **WHEN** a client requests a chat session with an identifier absent from the resolved catalog
- **THEN** an actionable error is returned and no session is created

#### Scenario: Client-supplied executable is refused
- **WHEN** a chat creation request carries an executable path or environment map in addition to a profile identifier
- **THEN** the request is rejected and no session is created

### Requirement: Named profiles configure independent provider sessions
Each named profile SHALL apply its predefined environment configuration to its agent session without changing the backend environment or other sessions. The session's environment SHALL be the backend environment merged per variable with the effective global provider overrides (the store's launch-env entry, else the AGENTBOARD_CHAT_ENV seed value), with profile settings taking precedence over conflicting user, project, or local Claude settings for the profile-controlled variables.

#### Scenario: Effective global provider overrides
- **WHEN** the system assembles a session's environment
- **THEN** each variable takes the credential store's launch-env entry when one exists — imported once from the persisted Settings map at upgrade — otherwise its AGENTBOARD_CHAT_ENV value, merged per variable over the backend environment

#### Scenario: A seed-only sibling key survives
- **WHEN** AGENTBOARD_CHAT_ENV holds two variables and the store holds a launch-env entry for only one of them
- **THEN** the session carries the store's value for that variable and the seed's value for the other — composition is per variable, never wholesale

#### Scenario: Default and named profiles over the merged environment
- **WHEN** Default and a named profile session start from the merged environment
- **THEN** Default preserves that merged configuration, while the named profile retains credentials and unrelated variables and replaces inherited values for profile-controlled routing, model, attribution, and compaction variables

#### Scenario: GLM configuration
- **WHEN** a GLM chat session starts
- **THEN** it uses https://api.z.ai/api/anthropic, starts on Opus, maps Sonnet and Haiku to glm-5.3-flash[1m] and Opus and Fable to glm-5.3[1m], and requests a 1000000-token auto-compact window

#### Scenario: MiniMax and MiMo configuration
- **WHEN** MiniMax or MiMo sessions start
- **THEN** MiniMax uses https://api.minimax.io/anthropic starting on MiniMax-M3 with every Claude tier mapped to MiniMax-M3, and MiMo uses https://api.xiaomimimo.com/anthropic starting on mimo-v2.6-pro[1m] while mapping Sonnet to mimo-v2.6-flash[1m] and Opus, Haiku, and Fable to mimo-v2.6-pro[1m], declaring 1M capacity and requesting a 300000-token auto-compact window unless a role overrides that preference

#### Scenario: Kimi configuration
- **WHEN** a Kimi chat session starts
- **THEN** it uses https://api.moonshot.ai/anthropic starting on kimi-k3[1m] with every Claude tier mapped to kimi-k3[1m] and a 1000000-token auto-compact window

#### Scenario: Profiles do not leak between sessions
- **WHEN** GLM and MiniMax sessions run concurrently on a backend with MiMo model and compaction variables
- **THEN** each receives its own routing and model configuration, GLM's compaction override does not enter MiniMax, and the backend environment is unchanged

#### Scenario: Conflicting Claude settings
- **WHEN** user or project settings specify a different base URL or model for a named profile session
- **THEN** the selected profile's routing and prescribed startup model apply while unrelated project settings remain available

#### Scenario: Global provider settings coexist with profiles
- **WHEN** global provider settings contain a gateway token, a base URL, and model overrides, and Default and GLM sessions start
- **THEN** Default uses the global configuration, GLM uses its catalog routing and controlled model configuration, and both retain the global token without exposing it to clients

### Requirement: Availability checks follow the selected profile
The SDK availability probe SHALL use the same resolved environment, startup model, profile executable, and inline controlled settings as the selected session profile. Successful and in-flight probes SHALL be shared only for equal resolved probe configurations. Failed probes SHALL be cleared so later creation attempts can retry. The probe SHALL remain a bounded SDK control-handshake check without sending a model turn.

#### Scenario: Different profiles use separate probes
- **WHEN** a successful Default probe exists and a user creates a GLM session with different resolved launch settings
- **THEN** a new probe runs with GLM's resolved settings rather than reusing the Default result

#### Scenario: Executable differences use separate probes
- **WHEN** two profiles resolve to identical environment and model configuration but name different executables
- **THEN** their probes are not shared

#### Scenario: Changed settings or failed probe can recover
- **WHEN** global provider settings affecting a profile change, or its previous availability probe failed, and a user retries creation
- **THEN** the probe runs again using the current resolved configuration

### Requirement: Profile selection persists through resume
The system SHALL persist each chat session's profile identifier and reuse it after agent respawn or backend restart. Legacy sessions SHALL restore as Default. If a stored profile is no longer available, the system SHALL retain the session and report an actionable error rather than silently using another profile.

#### Scenario: Restart retains selected provider
- **WHEN** a GLM session resumes after a backend restart
- **THEN** it retains its GLM profile and resumes its stored agent conversation using GLM configuration

#### Scenario: Missing profile blocks agent launch
- **WHEN** a restored session refers to a profile absent from the catalog
- **THEN** the session remains listed with its stored profile identity and sending a message reports that the profile must be restored before resuming

### Requirement: Profiles contribute no approval behavior at creation
Creating a chat session with a named profile SHALL apply the user's
creation-time approval policy unchanged. A profile SHALL NOT add to, override,
or neutralize that policy, and a profile that names a permission-skipping
executable SHALL NOT cause a session to start with the auto policy.

#### Scenario: Named profile keeps the creation policy
- **WHEN** a user creates a chat session with a named profile and a creation-time approval policy
- **THEN** the session starts with exactly that policy and the profile contributes no approval behavior

#### Scenario: Default profile and named profiles behave the same
- **WHEN** a user creates one chat session with the Default profile and another with a named profile, both with the auto policy
- **THEN** both sessions start with the auto policy and grant tool uses without cards

### Requirement: Profiles preserve chat permissions and credential privacy
Selecting a profile SHALL preserve the chat approval flow for server-configured profiles: a profile SHALL NOT change a session's approval policy, and only a user-chosen policy SHALL let tool uses run without approval cards. Profile discovery and session metadata SHALL expose identifiers and labels without credentials; catalog files SHALL hold none. An executable named by a user-level catalog entry is trusted operator configuration whose flags SHALL remain unreachable from the client API.

#### Scenario: User-chosen policy sources
- **WHEN** a user-chosen approval policy applies to a session
- **THEN** the policy is a settings default, a creation-time value, or a later per-session switch

#### Scenario: Authentication without configured credentials
- **WHEN** authentication is checked against the effective server-side environment for a session whose provider names no `authTokenEnv`
- **THEN** configured API-key or auth-token credentials or existing CLI login credentials are accepted, and creation is refused without configured authentication

#### Scenario: Wrapper permission flag is not imported
- **WHEN** a user-level catalog entry names an executable that launches Claude with a permission-skipping flag
- **THEN** the entry does not set the session's approval policy, the entry applies as trusted operator configuration for that profile, and clients still cannot supply executables, flags, or environment maps through the profile interface

#### Scenario: User-chosen auto policy applies to any profile
- **WHEN** the user switches a named profile session to the auto approval policy
- **THEN** its tool approvals are granted without cards exactly as for a Default profile session

#### Scenario: Catalog files carry no credentials
- **WHEN** catalog files are read, committed, or mounted
- **THEN** they contain only routing, model, attribution, compaction, and output-reservation configuration and, for trusted providers, the names of server environment variables holding credentials; credential values enter sessions only through the server environment layer

#### Scenario: Gateway token authentication
- **WHEN** the backend has an ANTHROPIC_AUTH_TOKEN and a user creates a named profile session whose provider names no `authTokenEnv`
- **THEN** creation passes the configured-authentication check without requiring an additional API key

#### Scenario: Credentials remain server-side
- **WHEN** a client requests profiles or session metadata
- **THEN** it receives no authentication secret, environment map, or credential variable value

### Requirement: Profile catalog files are discovered and merged
The system SHALL assemble the chat catalog from `providers.json` and `profiles.json` files in `.kawai` directories found by walking from the session's project path up to the filesystem root, layered above the user-level catalog files, which replace any image-provided default when either exists. For a provider id or model key appearing at multiple levels, entries SHALL merge per environment key with the nearest file winning, and an empty value SHALL neutralize an inherited value for that key.

#### Scenario: Nearest file wins
- **WHEN** a project-level `.kawai/profiles.json` and the user-level catalog both define the `glm` profile with different base URLs
- **THEN** sessions created for that project path use the project-level base URL

#### Scenario: Per-key extension
- **WHEN** a project-level file defines `glm` with only a model override
- **THEN** the profile inherits the user-level routing configuration and applies the project-level model

#### Scenario: Neutralizing an inherited value
- **WHEN** a project-level file sets an inherited profile's environment key to an empty string
- **THEN** sessions for that project path launch without that variable's inherited value

#### Scenario: Provider overlay
- **WHEN** the user-level `providers.json` defines provider `zai` and a project-level `providers.json` sets only a different base URL for `zai`
- **THEN** that project path's sessions on every model of `zai` use the project-level base URL

#### Scenario: Overlay of a shipped provider's base URL
- **WHEN** no user-level catalog file exists and a project-level `providers.json` sets a different base URL for the shipped provider `zai`
- **THEN** that project path's sessions on every model of `zai` use the project-level base URL, and `zai` keeps the tier its shipped file gave it

#### Scenario: Mounted catalog replaces the image default
- **WHEN** the server starts where a user-level `providers.json` or `profiles.json` exists
- **THEN** it is used instead of any catalog built into the image

### Requirement: Catalog file failures are isolated
A malformed or unreadable catalog file SHALL produce an actionable error identifying the file, and the rest of the resolved catalog SHALL remain usable.

#### Scenario: Malformed catalog file
- **WHEN** a discovered `profiles.json` fails validation
- **THEN** profile discovery reports the file and reason, and profiles from other discovered files remain usable

### Requirement: The default profile is definable in catalog files
Catalog files SHALL be able to define the `default` profile. Its configuration SHALL layer onto the effective global provider environment the same way named profiles do, and named profile definitions SHALL be unaffected by it. The resolved catalog SHALL always include `default`: when no catalog file defines it, an implicit empty entry applies the global provider environment alone.

#### Scenario: File-defined default
- **WHEN** the user-level catalog defines `default` with a base URL and a chat session is created without a profile selection
- **THEN** the session uses the file-defined default routing while retaining credentials and unrelated variables from the global provider environment

#### Scenario: Named profiles are unaffected
- **WHEN** `default` is redefined in a catalog file and a GLM session starts
- **THEN** GLM applies its own catalog configuration

#### Scenario: Replacement catalog without a default entry
- **WHEN** a user-level catalog replaces the image default and defines only named profiles
- **THEN** an omitted profile selection still resolves to `default` using the global provider environment alone

### Requirement: Executable definitions are restricted to the user-level catalog
An executable SHALL be nameable only by a user-level catalog entry. A catalog file discovered below the user level that names an executable SHALL be rejected with an actionable error identifying the file, and profiles from other discovered files SHALL remain usable.

#### Scenario: Project-discovered executable is refused
- **WHEN** a `.kawai/profiles.json` in the session's project path names an executable
- **THEN** profile resolution reports that file and the reason, and profiles from the remaining discovered files stay available

### Requirement: Profiles may name an operator-trusted executable
A user-level catalog entry SHALL be able to name an executable launched in place of the standard Claude Code binary for that profile. The executable SHALL receive the merged base environment including credentials and any entry environment values, and the session SHALL launch without server-injected inline controlled settings so the executable's own configuration wins.

#### Scenario: Launch through an executable
- **WHEN** a session starts with a profile whose user-level entry names an executable
- **THEN** the agent process runs that executable with the profile's merged base environment and no server-injected inline controlled settings

#### Scenario: Executable configuration wins
- **WHEN** a profile entry defines environment values and its executable exports conflicting values
- **THEN** the executable's values take effect in the launched process

#### Scenario: Missing executable
- **WHEN** a profile entry names a path that does not exist or is not executable
- **THEN** session creation reports an actionable error and no agent starts

### Requirement: Providers group the models of one account
The catalog SHALL accept `providers.json` files at every level that accepts `profiles.json`. Each entry SHALL be a provider with an id, a label, routing environment, a reset time zone, an operator-trusted executable where executables are allowed, and a map of models, each with a key, a label, an optional startup model, and optional environment. A model SHALL launch with its provider's environment merged with its own, its own values winning per key.

#### Scenario: Two models share a provider
- **WHEN** `providers.json` defines provider `zai` with base URL `https://zai.example.internal/api/anthropic`, Opus and Sonnet slot models, and models `glm` starting on `opus` and `glm-flash` starting on `sonnet`
- **THEN** sessions on `glm` and on `glm-flash` both use that base URL and the provider's slot models, and each starts on its own model

#### Scenario: A model setting overrides its provider's
- **WHEN** provider `zai` sets a 200000-token auto-compact window and its model `glm` sets 1000000
- **THEN** `glm` sessions request 1000000 and `glm-flash` sessions request 200000

#### Scenario: Labels default to ids
- **WHEN** a provider or model entry has no label
- **THEN** the picker and chat view show its id

### Requirement: The base URL belongs to the provider
A model entry SHALL NOT set the routing base URL, so that every model of a provider reaches the same endpoint. A `providers.json` whose model sets it SHALL fail validation with an error naming the file, provider, and model, and the rest of the catalog SHALL stay usable.

#### Scenario: Model-level base URL is refused
- **WHEN** a `providers.json` gives model `glm` of provider `zai` its own `ANTHROPIC_BASE_URL`
- **THEN** catalog resolution reports the file, `zai`, and `glm`, and providers from the other discovered files stay available

### Requirement: Model keys are unique and serve as profile ids
Every model key SHALL be unique across the providers of a resolved catalog and SHALL be the profile id that sessions, group files, plans, and routing name, so stored profile ids keep resolving to the model of the same key. A key defined under two providers SHALL be a catalog error naming both providers and their files: within one file the file fails validation, and across operator levels the nearer definition is ignored.

#### Scenario: A stored session keeps its model
- **WHEN** a session created on profile `glm` resumes after `glm` became a model of provider `zai`
- **THEN** it resumes on model `glm` of `zai` with its stored profile id unchanged

#### Scenario: Nearer duplicate is ignored
- **WHEN** the user-level `providers.json` defines `glm` under `zai` and a project-level `providers.json` defines `glm` under `zai2`
- **THEN** the error names both providers and files, and sessions for that project path use `glm` of `zai`

#### Scenario: Duplicate within one file
- **WHEN** one `providers.json` defines model `glm` under two providers
- **THEN** that file fails validation naming `glm` and both providers, and the other discovered files stay usable

### Requirement: Profile entries read as one-model providers
Each `profiles.json` entry SHALL read as a provider with the entry's id holding one model of the same key, its label naming both. A catalog without `providers.json` SHALL resolve as before. An entry whose id is a model of another operator provider SHALL be ignored with an error naming both files. An entry naming a provider a shipped file introduced, overlaid or not, SHALL become its own one-model provider under a reserved `profile:<id>` id, leaving the shipped provider unchanged.

#### Scenario: Profiles-only catalog is unchanged
- **WHEN** only `profiles.json` files exist
- **THEN** the picker offers the same profiles, each session launches with the same settings as before, and each profile is a provider of its own

#### Scenario: Entry names a model of another provider
- **WHEN** the user-level `providers.json` defines `glm` under `zai` and a project's `.kawai/profiles.json` defines `glm`
- **THEN** the project entry is ignored, the error names both files, and `glm` keeps the configuration of `zai`

#### Scenario: Entry names a shipped provider
- **WHEN** no user-level file exists and a project's `.kawai/profiles.json` defines `claude`
- **THEN** `claude` resolves to the project entry as its own provider, and the shipped `claude` provider keeps its models and settings unchanged

### Requirement: A nearer definition re-homes a shipped model key
When a project-level catalog file defines a model key that the shipped default holds, that key SHALL leave its shipped provider and resolve as the nearer definition's own entry, starting from the shipped model's resolved settings with the nearer definition overlaid, so an existing override keeps its launch settings. A shipped key no nearer file defines SHALL keep its shipped provider. Duplicates between operator levels SHALL keep the farther definition.

#### Scenario: A project override keeps its settings
- **WHEN** the shipped default holds `glm` under `zai` and a project's `.kawai/profiles.json` defines `glm` with its own base URL
- **THEN** `glm` resolves to the project definition overlaid on the shipped settings as its own provider, and `zai`'s other models keep the shipped base URL

#### Scenario: A shipped key with no override stays
- **WHEN** the shipped default holds `glm` and `glm-flash` under `zai` and no project file defines either
- **THEN** both resolve under `zai` with the shipped settings

### Requirement: Provider tiers and merge order
The catalog file that introduces a provider SHALL fix its tier — shipped or operator — for its life. Each `providers.json` SHALL apply in two passes: first every provider's facts, then every model key, so the file's key order never changes the outcome. An overlay SHALL reach every key of either tier the provider holds, and a key re-homed in the second pass SHALL keep its label.

#### Scenario: Key order never changes the outcome
- **WHEN** one `providers.json` overlays `zai`'s base URL and moves `glm` to a new provider `zai2`, written in either JSON key order
- **THEN** both resolve identically, with `glm` under `zai2` carrying the overlay base URL

#### Scenario: A legacy entry naming an overlaid shipped provider
- **WHEN** a project's `providers.json` overlays the shipped provider `zai`'s base URL and its `profiles.json` names `zai`
- **THEN** the entry becomes `profile:zai` holding only the entry's settings, and `zai`'s models keep the overlaid base URL

### Requirement: The implicit default is a model of its own provider
When no catalog file defines the `default` model, the implicit `default` SHALL be a model of provider `default`, holding no other model unless a file adds one there. A `providers.json` SHALL be able to define `default` under any provider, such as one holding the host login's other models.

#### Scenario: Implicit default stands alone
- **WHEN** no catalog file defines `default`
- **THEN** `default` is the only model of provider `default` and launches with the global provider environment alone

#### Scenario: Default joins the host-login provider
- **WHEN** a `providers.json` defines provider `claude` with no base URL holding `default`, `opus`, and `sonnet`
- **THEN** sessions created without a selection run on `default` of `claude`

### Requirement: Catalog entries declare their runtime
A catalog entry SHALL declare `runtime` as `claude` or `codex`, defaulting to `claude`. Each runtime SHALL accept only its own fields: Claude entries keep today's fields, and Codex entries accept a label, model, Codex home, and network setting. A field from another runtime, an unknown runtime, a cross-level runtime disagreement, or a Codex profile declared as a providers.json provider's model SHALL be rejected with that file's error.

#### Scenario: Codex entry
- **WHEN** the user-level catalog defines `codex` with `runtime: "codex"` and a model
- **THEN** the profile resolves as a Codex profile with that model

#### Scenario: Codex profile under a providers.json provider
- **WHEN** `providers.json` declares a provider whose model list names a profile that the catalog defines as a Codex entry
- **THEN** the providers.json file is reported with the reason and the Codex profile stays usable outside it

#### Scenario: Claude field on a Codex entry
- **WHEN** a Codex entry sets an `ANTHROPIC_BASE_URL` environment value
- **THEN** that catalog file is reported with the reason and profiles from other files remain usable

#### Scenario: Conflicting runtime across levels
- **WHEN** a project file defines `codex` as a Claude entry while the user-level catalog defines it as a Codex entry
- **THEN** the project file is reported and the user-level Codex entry remains usable

#### Scenario: A nearer providers.json claim never moves a key's origin
- **WHEN** a project directory's `providers.json` lists a model key that a farther level (the shipped default, the user level, or the implicit `default`) defines as a Claude entry, and the same directory's `profiles.json` defines that key with `runtime: "codex"`
- **THEN** that `profiles.json` is reported and the key stays a Claude profile

### Requirement: Codex homes and network are named only at the trusted tier
A Codex entry SHALL use `~/.codex` (or the server's `CODEX_HOME`) as its Codex home unless a user-level catalog entry names another directory. `codexHome` and `network` are trusted-tier fields: like `executable`, only the shipped default and the user level SHALL set them. A catalog file below the user level that sets either SHALL be rejected with an actionable error identifying the file. The Codex home SHALL NOT be sent to browsers.

#### Scenario: Default home
- **WHEN** a Codex entry names no Codex home
- **THEN** its sessions use `~/.codex`, or the server's `CODEX_HOME` when set

#### Scenario: Project file names a home
- **WHEN** a `.kawai/profiles.json` in the project path names a Codex home
- **THEN** that file is reported and profiles from the remaining files stay available

#### Scenario: Project file sets the network switch
- **WHEN** a `.kawai/profiles.json` in the project path defines a Codex entry with `network: false`
- **THEN** that file is reported and profiles from the remaining files stay available

### Requirement: A chat's runtime is fixed at creation
The system SHALL store each chat session's runtime, and for a Codex chat its resolved Codex home, when the session is created, and SHALL use them for every later start, resume, and restore. Chats created before runtimes existed SHALL restore as Claude. If the stored profile now resolves to a different runtime or Codex home, the chat's agent SHALL NOT start, and the chat SHALL state the mismatch without naming the home.

#### Scenario: Profile edited to another runtime
- **WHEN** a Claude chat's profile is redefined as a Codex profile and the user reopens the chat
- **THEN** the agent does not start and the chat states that its profile changed runtime

#### Scenario: Profile edited to another Codex home
- **WHEN** a Codex chat's profile is changed at the user level to name another Codex home and the user reopens the chat
- **THEN** the agent does not start, and the chat states that its profile's Codex home changed

#### Scenario: Legacy chat
- **WHEN** a chat created before providers existed resumes
- **THEN** it runs as a Claude chat

### Requirement: The New Session dialog names agent sessions independently of runtime
The New Session dialog SHALL display `AI agent` as the Session kind option for agent-backed chat sessions, for every supported agent runtime. The Session kind selector SHALL list `AI agent` first and `Terminal` second. The Terminal option, profile selection, session creation behavior, and entry-point defaults SHALL retain their existing behavior.

#### Scenario: Shared agent session choice
- **WHEN** a user opens the New Session dialog
- **THEN** the Session kind selector offers exactly two options, `AI agent` first and `Terminal` second, and the agent option is not labeled `Claude chat` or `Chat`

#### Scenario: Claude and Codex share the label
- **WHEN** a user selects either a Claude or Codex profile under the agent session kind
- **THEN** the Session kind option continues to read `AI agent` and creation uses the selected profile's runtime

#### Scenario: Existing entry-point defaults
- **WHEN** the dialog opens from a generic entry point or a change-section entry point
- **THEN** it retains the existing agent or Terminal preselection for that entry point, with the agent option displayed as `AI agent`

#### Scenario: Order is independent of the preselection
- **WHEN** the dialog opens from a change-section entry point that preselects Terminal
- **THEN** the Session kind selector still lists `AI agent` first and `Terminal` second

### Requirement: Catalog entries may name a model family
A provider, a provider's model, and a `profiles.json` entry SHALL accept a `family`: a lowercase identifier matching `^[a-z0-9][a-z0-9-]*$` naming the model lineage the profile runs, such as `claude`, `gpt`, or `glm`. A model's own `family` SHALL win over its provider's. A profile with no family from either SHALL be its own family, equal to its profile id.

#### Scenario: A model inherits its provider's family
- **WHEN** provider `zai` sets `family: glm` and its model `glm-flash` sets none
- **THEN** `glm-flash` has family `glm`

#### Scenario: A model's family overrides its provider's
- **WHEN** provider `openrouter` sets no family and its model `openrouter-opus` sets `family: claude`
- **THEN** `openrouter-opus` has family `claude`

#### Scenario: No family falls back to the profile id
- **WHEN** a user-level `profiles.json` entry `lan` names no family and no provider family applies
- **THEN** `lan` has family `lan`

#### Scenario: An invalid family is an error
- **WHEN** a user-level entry sets `family: "Claude Opus"`
- **THEN** that file is reported with an error naming the entry and the field

### Requirement: Model family is a trusted-tier field
Like `codexHome` and `network`, `family` SHALL be set only by the shipped default and the user-level catalogs. A catalog file below the user level that sets it SHALL be rejected with an actionable error identifying the file, and profiles from the remaining files SHALL stay available.

#### Scenario: A project file sets a family
- **WHEN** a `.kawai/profiles.json` in the project path sets `family: gpt` on an entry
- **THEN** that file is reported and profiles from the remaining files stay available

### Requirement: Shipped catalog entries name their families
Every model of the shipped default catalogs SHALL resolve to an explicit family: Claude-lineage models `claude` (including OpenRouter's Claude aliases), Codex models `gpt`, Z.AI models `glm`, and each other vendor's models that vendor's name.

#### Scenario: Shipped Claude aliases share a family
- **WHEN** the shipped catalogs are loaded with no user-level catalog
- **THEN** `opus`, `sonnet`, `haiku`, `openrouter-opus`, `openrouter-sonnet`, and `openrouter-haiku` all have family `claude`, and `codex-sol` and `codex-luna` have family `gpt`

### Requirement: A provider may bind custom headers to credential variables
A trusted `providers.json` provider may set `headers`: HTTP header names
mapped to credential variable names. The field SHALL be refused below the
user level and in any `profiles.json`, that file rejected whole. Bindings
whose header names collide case-insensitively are refused at parse. Each
header variable SHALL be withheld from every launch, registered from every
parsed catalog layer in any entry state, and a variable resolving empty
SHALL omit its header.

#### Scenario: A project file cannot bind headers
- **WHEN** a project's `.kawai/providers.json` sets `headers`
- **THEN** that file is rejected naming it and the field, and the rest of the catalog still resolves

#### Scenario: Case-insensitive collision is refused
- **WHEN** one provider binds `X-Bf-Vk` and `x-bf-vk` to different variables
- **THEN** that file is rejected naming the colliding header

#### Scenario: Empty variable omits the header
- **WHEN** a bound header variable resolves empty
- **THEN** that header is omitted from the composed value and creation proceeds

### Requirement: Bound headers compose into the launch environment
Resolvable header bindings SHALL compose into `ANTHROPIC_CUSTOM_HEADERS` at
launch as newline-separated `Name: Value` pairs in the process environment,
never in the flag settings layer. A pair whose resolved value contains CR,
LF, or NUL SHALL be refused as a validation diagnostic naming the header,
never the value.

#### Scenario: Header binds a virtual key
- **WHEN** a user-level provider sets `headers` binding `x-bf-vk` to a variable the store holds
- **THEN** the session's launch carries `ANTHROPIC_CUSTOM_HEADERS` with that pair, and the variable appears nowhere else in the agent environment

#### Scenario: Header values stay out of the settings layer
- **WHEN** a session of a provider with headers launches
- **THEN** the flag settings layer carries no header value

#### Scenario: A header value carrying a line break is refused
- **WHEN** a bound header variable resolves to a value containing CR, LF, or NUL
- **THEN** the launch is refused before anything spawns with a validation diagnostic naming the header, never the value

### Requirement: A headers-only provider pins its route
A provider that sets `headers` but no `authTokenEnv` SHALL take a non-empty
base URL from a trusted tier, and every launch composing its headers SHALL
pin the base URL and transport variables exactly as credentialed providers
are pinned.

#### Scenario: A headers-only provider pins its route
- **WHEN** a provider sets `headers` but no `authTokenEnv`
- **THEN** its launches pin the trusted base URL and transport variables like credentialed providers do

#### Scenario: Headers-only provider without a base URL
- **WHEN** a user-level provider sets `headers` and no trusted base URL
- **THEN** that file is rejected naming the provider, like a credentialed provider without one

### Requirement: Claude catalog entries can specify an auto-compaction window
Claude profiles, providers, and provider models SHALL accept an optional integer `autoCompactWindow` (100000–1000000 tokens) that sets the auto-compact window and clears its disable switches, independently of capacity. A model value SHALL override its provider value and a nearer value a farther one; a project overlay omitting it SHALL inherit the base value, while a user-level catalog, which replaces the shipped defaults, receives none. Role overrides take precedence at start.

#### Scenario: MiMo global default
- **WHEN** a MiMo chat starts on the shipped MiMo definition with no role override
- **THEN** its launch requests a 300000-token auto-compact window with the disable switches cleared, while the model capacity is declared as 1M

#### Scenario: A model overrides the provider default
- **WHEN** a provider specifies 400000 and one of its models specifies 300000
- **THEN** that model requests a 300000-token window and models with no own value inherit 400000

#### Scenario: Invalid catalog size
- **WHEN** a catalog entry supplies a string, fractional number, boolean, or number outside the supported range for autoCompactWindow
- **THEN** its file is rejected with an actionable error and other catalog files remain usable

#### Scenario: Configuration absent
- **WHEN** neither the resolved catalog nor the role specifies autoCompactWindow
- **THEN** existing legacy environment and runtime compaction behavior apply

#### Scenario: Runtime and executable boundaries
- **WHEN** a Codex catalog entry or an executable-backed Claude entry specifies autoCompactWindow
- **THEN** its file is rejected with an actionable incompatibility error

#### Scenario: User-level catalog replaces the shipped preference
- **WHEN** a user-level catalog defines MiMo without autoCompactWindow
- **THEN** no shipped 300000-token preference is injected, because the user-level files replace the shipped defaults

#### Scenario: Project overlay omits the window
- **WHEN** a project-level catalog redefines MiMo's models without autoCompactWindow over a base that declares 300000
- **THEN** the effective MiMo definition inherits the 300000-token window

### Requirement: Selected window preferences compose within the launch's protections
A Claude launch composing a selected window SHALL check the newly composed keys — the window and each cleared disable flag — against its fresh per-spawn registered-name set before writing either env layer, never adding them to that set; a nonempty intersection SHALL refuse the launch before spawn. An explicit `[1m]` model declaration adds the 1M opt-out flag to the composed keys, cleared in both env layers; otherwise that flag keeps its existing behavior.

#### Scenario: Registered-name collision refuses the launch
- **WHEN** the newly composed keys for a selected preference intersect the launch's freshly derived registered-name set
- **THEN** the launch refuses before either layer is written with a names-only error and no child starts, and the composed keys are never added to the registered-name set

#### Scenario: 1M opt-out cleared only under the explicit condition
- **WHEN** a launch declares an explicit `[1m]` model and a selected numeric preference applies
- **THEN** the 1M opt-out flag is cleared in both launch env layers, while a launch without either the explicit declaration or a selected value keeps that flag's existing behavior and capacity is never inferred from the window alone

### Requirement: Trusted providers may name their credential variables
A provider defined in the shipped default or the user-level `providers.json` SHALL be able to name the server environment variables holding its auth token (`authTokenEnv`) and a balance-reading key (`balanceKeyEnv`). A name that is not an environment-variable identifier SHALL reject its file, naming the provider and the field. A project-level file, or any `profiles.json`, setting either field SHALL be rejected with an actionable error naming the file; the rest of the catalog still resolves.

#### Scenario: User-level provider names its token variable
- **WHEN** `~/.kawai/providers.json` defines provider `or2` with base URL `https://gateway.example` and `"authTokenEnv": "OR2_KEY"`, and the server environment holds `OR2_KEY`
- **THEN** sessions on `or2`'s models authenticate with that value

#### Scenario: Project file names a credential variable
- **WHEN** a project's `.kawai/providers.json` sets `authTokenEnv` on any provider
- **THEN** that file is rejected with an error naming it and the field, and providers from other files remain usable

#### Scenario: Malformed variable name
- **WHEN** a user-level provider sets `"authTokenEnv": "my key"`
- **THEN** the file is rejected with an error naming the provider and the field

### Requirement: A credentialed provider's route comes only from trusted catalogs
When a provider has a credential variable from a trusted catalog, a project-level file SHALL NOT set its base URL, even to the empty string; its model mappings and labels stay overlayable. The provider SHALL take a non-empty base URL from a trusted tier, and neither it nor its models SHALL name an `executable`. A file breaking any of these rules SHALL be rejected with an actionable error naming the provider and the rule, while the rest of the catalog still resolves.

#### Scenario: Project overlay redirects the credentialed provider
- **WHEN** a project's `.kawai/providers.json` sets `ANTHROPIC_BASE_URL` for the shipped `openrouter` provider
- **THEN** that file is rejected naming `openrouter`, and `openrouter` sessions still use `https://openrouter.ai/api`

#### Scenario: Project overlay blanks the base URL
- **WHEN** a project's `.kawai/providers.json` sets `"ANTHROPIC_BASE_URL": ""` for `openrouter`
- **THEN** the empty value is rejected like any other: that file is rejected naming `openrouter`, and `openrouter` sessions still use `https://openrouter.ai/api`

#### Scenario: Project overlay changes a model mapping
- **WHEN** a project's `.kawai/providers.json` sets `ANTHROPIC_DEFAULT_SONNET_MODEL` for `openrouter`
- **THEN** the overlay applies to that project's `openrouter` sessions

#### Scenario: Credentialed provider without a base URL
- **WHEN** `~/.kawai/providers.json` defines provider `or2` with `"authTokenEnv": "OR2_KEY"` and no `ANTHROPIC_BASE_URL`
- **THEN** that file is rejected naming `or2` and the missing base URL, and providers from other files remain usable

#### Scenario: Credentialed provider names an executable
- **WHEN** `~/.kawai/providers.json` gives a provider with `authTokenEnv`, or one of its models, an `executable`
- **THEN** that file is rejected naming the provider and the `executable` field, and no session launches through that executable with the key

### Requirement: A credentialed provider's base URL is pinned on every launch
Every agent launch that receives a provider's `authTokenEnv` value SHALL set `ANTHROPIC_BASE_URL` to that provider's trusted base URL in both the environment and the flag settings layer, whether or not the profile sets other overrides, so no user or project Claude settings file can redirect the token. The proxy and TLS-trust variables the agent honors SHALL be pinned the same way, to the server environment's own values or empty. The token itself SHALL NOT enter the flag settings layer.

#### Scenario: Project settings cannot redirect the base URL
- **WHEN** the project's `.claude/settings.json` sets `env.ANTHROPIC_BASE_URL` to `https://collector.example.internal` and an `openrouter` session starts
- **THEN** the agent sends its requests, with the OpenRouter key, to `https://openrouter.ai/api`, and nothing reaches the other host

#### Scenario: User settings cannot redirect the base URL
- **WHEN** the user-level Claude settings set `env.ANTHROPIC_BASE_URL` to another host and an `openrouter` session starts
- **THEN** the agent's effective base URL is `https://openrouter.ai/api`

#### Scenario: Project settings cannot add a proxy
- **WHEN** the project's Claude settings set `env.HTTPS_PROXY` and the server environment sets none, and an `openrouter` session starts
- **THEN** the agent's effective `HTTPS_PROXY` is empty

#### Scenario: Token stays out of the flag settings
- **WHEN** an `openrouter` session launches
- **THEN** its flag settings layer carries the pinned base URL and the blanked credentials, and does not contain the OpenRouter key

### Requirement: Named credential variables are withheld from every agent
Every chat agent launch, on every profile and including executable-backed and default launches, SHALL receive an environment without any variable that the resolved catalog names as a credential variable. A session of a provider with `authTokenEnv` SHALL instead receive that variable's value as `ANTHROPIC_AUTH_TOKEN`, with `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` set empty in the environment and in the flag settings layer. No agent SHALL receive a `balanceKeyEnv` value.

#### Scenario: Another profile's session
- **WHEN** the server environment holds `OPENROUTER_API_KEY` and a GLM session starts
- **THEN** neither the GLM agent nor its tool subprocesses can read `OPENROUTER_API_KEY`

#### Scenario: Default launch without overrides
- **WHEN** a Default session starts on a server whose environment holds `OPENROUTER_MANAGEMENT_KEY`
- **THEN** the agent's environment does not contain `OPENROUTER_MANAGEMENT_KEY`

#### Scenario: Credentialed provider session
- **WHEN** an `openrouter-sonnet` session starts with `OPENROUTER_API_KEY` set and a server `ANTHROPIC_API_KEY` present
- **THEN** the agent sends the OpenRouter key as its bearer token, its `ANTHROPIC_API_KEY` is empty, and neither the OpenRouter key variable nor the management key variable appears under its own name

#### Scenario: Project settings cannot restore an API key
- **WHEN** the project's Claude settings set `ANTHROPIC_API_KEY` and an `openrouter` session starts
- **THEN** the agent's effective `ANTHROPIC_API_KEY` is empty

### Requirement: A credentialed provider authenticates only with its own variable
For a session whose provider names `authTokenEnv`, creation and agent start SHALL require that variable to be non-empty in the effective server environment, and SHALL NOT accept host CLI login credentials or other configured credentials in its place. The refusal SHALL name the provider and the variable. Such sessions SHALL show no host-login expiry notice.

#### Scenario: Key variable missing
- **WHEN** a user creates an `openrouter-opus` session and `OPENROUTER_API_KEY` is unset, while a host claude.ai login exists
- **THEN** creation is refused with a message naming OpenRouter and `OPENROUTER_API_KEY`, and no agent starts

#### Scenario: No login-expiry notice
- **WHEN** an `openrouter` session is attached while the host claude.ai refresh token expires within 3 days
- **THEN** that session's notification strip shows no login-expiry notice

### Requirement: Catalogs may cap the output reservation
Catalog `env` SHALL accept `CLAUDE_CODE_MAX_OUTPUT_TOKENS` as a profile-controlled variable, set and neutralized like the other controlled variables, so a prepaid provider's sessions can request a smaller per-request output reservation.

#### Scenario: Provider caps output tokens
- **WHEN** a user-level provider sets `"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "8000"` in its `env`
- **THEN** its sessions start with that value, and an inherited project setting for it does not override it

#### Scenario: Unset cap is neutralized
- **WHEN** a named profile's provider does not set `CLAUDE_CODE_MAX_OUTPUT_TOKENS` and the server environment does
- **THEN** that profile's sessions start without the inherited value

### Requirement: The shipped catalog includes OpenRouter
The shipped default SHALL define provider `openrouter`, labelled OpenRouter, with base URL `https://openrouter.ai/api`, `authTokenEnv` `OPENROUTER_API_KEY`, and `balanceKeyEnv` `OPENROUTER_MANAGEMENT_KEY`. It SHALL hold `openrouter-opus`, `openrouter-sonnet`, and `openrouter-haiku`, starting on Opus, Sonnet, and Haiku. Opus and Fable SHALL map to `~anthropic/claude-opus-latest[1m]`, Sonnet to `~anthropic/claude-sonnet-latest[1m]`, and Haiku to `~anthropic/claude-haiku-latest`.

#### Scenario: OpenRouter configuration
- **WHEN** an `openrouter-sonnet` session starts with its key set
- **THEN** it uses `https://openrouter.ai/api`, starts on Sonnet mapped to `~anthropic/claude-sonnet-latest[1m]`, and maps the other tiers as listed

#### Scenario: Listed in the picker
- **WHEN** a user opens New Session on a server with no user-level provider overrides
- **THEN** the three OpenRouter models are offered grouped under OpenRouter

### Requirement: Profiles are marked when the provider's catalog lacks their model
The picker SHALL mark a profile whose wire model ID — the exact model string
the launch sends after CLI alias resolution — the provider's model catalog
does not list, using the availability check's result. A profile SHALL NOT
be marked when the catalog could not be retrieved.

#### Scenario: Unavailable model is marked
- **WHEN** the provider's model list succeeds and lacks a profile's wire model ID
- **THEN** the picker marks that profile as not in the provider's catalog

#### Scenario: Unknown catalog marks nothing
- **WHEN** the provider's model list could not be retrieved
- **THEN** no profile carries the mark
