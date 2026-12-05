# Claude chat profiles

In New Session, choose **AI agent**, then select **Profile**. Default is
selected initially. The offered catalog follows the entered project path (see
below). The chat header shows the selected profile. Catalog load failures
block creation and offer **Retry profiles**; terminal command presets are
independent.

The shipped default catalog, grouped by provider:

| ID | Label | Provider | Routing and models |
| --- | --- | --- | --- |
| default | Default | Claude | Existing server environment and the [credential store](#credential-store) |
| opus | Claude Opus | Claude | prescribed model `claude-opus-5-5` |
| sonnet | Claude Sonnet | Claude | prescribed model `claude-sonnet-5-5` |
| haiku | Claude Haiku | Claude | prescribed model `claude-haiku-5-5` |
| glm | GLM | Z.AI | starts on Opus; Sonnet and Haiku map to `glm-5.3-flash[1m]`, Opus and Fable to `glm-5.3[1m]` — provider env below |
| glm-flash | GLM Flash | Z.AI | starts on Sonnet; Opus and Fable map to `glm-5.3[1m]`, Haiku to `glm-5.3-flash[1m]` — provider env below |
| minimax | MiniMax | MiniMax | `https://api.minimax.io/anthropic`; starts on `MiniMax-M3`; every Claude tier maps to `MiniMax-M3` ([reference](https://platform.minimax.io/docs/token-plan/claude-code)) |
| mimo | MiMo | MiMo | `https://api.xiaomimimo.com/anthropic`; starts on `mimo-v2.6-pro[1m]`; Sonnet maps to `mimo-v2.6-flash[1m]`, Opus/Haiku/Fable to `mimo-v2.6-pro[1m]` (1M capacity); `autoCompactWindow` `300000` ([reference](https://mimo.mi.com/docs/en-US/tokenplan/integration/claudecode)) |
| kimi | Kimi | Kimi | `https://api.moonshot.ai/anthropic`; starts on `kimi-k3[1m]`; every Claude tier maps to `kimi-k3[1m]`; auto-compact window `1000000` ([reference](https://platform.kimi.ai/docs/guide/claude-code-kimi#configuration-reference)) |
| openrouter-opus | OpenRouter Opus | OpenRouter | starts on Opus; Opus and Fable map to `~anthropic/claude-opus-latest[1m]` — provider env below |
| openrouter-sonnet | OpenRouter Sonnet | OpenRouter | starts on Sonnet; Sonnet maps to `~anthropic/claude-sonnet-latest[1m]` — provider env below |
| openrouter-haiku | OpenRouter Haiku | OpenRouter | starts on Haiku; Haiku maps to `~anthropic/claude-haiku-latest` — provider env below |
| openrouter-deepseek-flash | OpenRouter DeepSeek V4.1 Flash | OpenRouter | starts on `deepseek/deepseek-v4.1-flash-1017`; every alias maps to it — provider env below |
| openrouter-minimax-flash | OpenRouter MiniMax M3.1 Flash | OpenRouter | starts on `minimax/minimax-m3.1-flash`; every alias maps to it — provider env below |
| codex-sol | Codex Sol | Codex | Codex runtime on the host Codex login (default Codex home); model `gpt-6.2-sol` |
| codex-astra | Codex Astra | Codex | Codex runtime on the host Codex login (default Codex home); model `gpt-6.2-astra` |
| codex-luna | Codex Luna | Codex | Codex runtime on the host Codex login (default Codex home); model `gpt-6-luna` |

Provider Z.AI carries the pair's shared routing at the provider level:
base URL `https://api.z.ai/api/anthropic`, the four tier maps above,
auto-compact window `1000000`, and reset zone `Asia/Shanghai` — every model
of the provider launches with it, and the provider's cooldown and usage are
shared.

Provider OpenRouter routes through `https://openrouter.ai/api` and maps every
tier: Opus and Fable to `~anthropic/claude-opus-latest[1m]` (OpenRouter
documents no Fable slug), Sonnet to `~anthropic/claude-sonnet-latest[1m]`,
Haiku to `~anthropic/claude-haiku-latest` ([reference](https://openrouter.ai/docs/guides/community/anthropic-agent-sdk)).
`[1m]` only tells Claude Code the context window; OpenRouter strips it before
routing. Its sessions authenticate with the server's `OPENROUTER_API_KEY` —
see [Provider credentials](#provider-credentials).

## Catalog files

Models come from two kinds of catalog files inside `.kawai` directories,
layered like Claude Code settings. For a chat session, the server reads each
level's `providers.json` and then `profiles.json`, from the session's project
path up to the filesystem root, above the user level (`~/.kawai/providers.json`
and `~/.kawai/profiles.json`) that replaces both shipped defaults
(`config/providers.default.json`, `config/profiles.default.json`) when either
of its two files is present — in container deployments, mount the user-level
files (ConfigMap) or bake image defaults. Release builds embed both shipped
files at build time: a compiled binary ships no `config/` directory, so when
a default file is missing the embedded copy supplies it (validated like a
file read, errors naming `config/profiles.default.json (embedded)` or
`config/providers.default.json (embedded)`); when the file exists it is used
as-is.

A `providers.json` holds providers, and a provider owns its models:

```json
{
  "zai": {
    "label": "Z.AI",
    "limitResetTimeZone": "Asia/Shanghai",
    "env": { "ANTHROPIC_BASE_URL": "https://zai.example.internal/api/anthropic" },
    "models": {
      "glm": { "label": "GLM", "model": "opus", "env": { "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "1000000" } },
      "glm-flash": { "label": "GLM Flash", "model": "sonnet" }
    }
  }
}
```

A model launches with its provider's environment merged with its own, its own
values winning per key. A model entry may not set `ANTHROPIC_BASE_URL` — the
base URL belongs to the provider, so every model of a provider reaches the
same endpoint; a file whose model sets it fails validation with an error
naming the file, provider, and model, and the rest of the catalog stays
usable. Credential values are refused at both levels; a trusted provider may
only *name* its credential variables (see [Provider credentials](#provider-credentials)). `executable` stays
provider-level and operator-trusted (see below).

Same-id providers merge across levels with the nearer file winning per key,
and an empty value neutralizes an inherited one; a provider's `models` merge
by key within it. Model keys are unique across the whole resolved catalog —
they are the profile ids sessions, groups, plans, and routing store. A key
defined under two providers of different operator levels (the user level and
the project levels) is an error naming both providers and files; the nearer
definition is ignored. A nearer definition of a key the SHIPPED default holds
re-homes instead: the key leaves its shipped provider and resolves as the
nearer entry — a legacy entry as its own one-model provider — starting from
the shipped model's flattened settings, so an existing project override (for
example a private gateway in a project `profiles.json`) keeps exactly its
launch settings and only that key leaves the provider.

A `profiles.json` entry reads as a provider with one model of the same id:
its label names both, its startup model applies to the model, and its
environment, reset zone, and executable apply to the provider. An entry whose
id is already a model of a different operator provider is ignored with an
error naming both files; an entry whose id is an existing provider id merges
into that provider. A catalog without `providers.json` therefore resolves
exactly as before, one provider per profile. The `default` model is definable
in files — under any provider — and always exists (implicit, provider
`default`, when no file defines it).

The shipped catalog lists public provider endpoints only. Private gateways —
an internal proxy that injects API keys, or a LAN relay — belong in a catalog
kawai does not ship: the user-level `~/.kawai/profiles.json`, or an untracked
project `.kawai/profiles.json` (keep it out of version control). For example:

```json
{ "internal-glm": { "label": "GLM (internal)",
    "env": { "ANTHROPIC_BASE_URL": "https://glm.example.internal/api/anthropic" } } }
```

Entries with the same id merge per environment key: the nearest file wins,
and an empty value neutralizes an inherited value. Scalar fields (`label`,
`model`, `limitResetTimeZone`) follow nearest-set-wins; `label` falls back to the profile id. The
`default` profile is definable in files and always exists (implicit and empty
when no file defines it — global provider configuration alone). Home-relative
project paths (`~/work/app`, as typed in New Session) expand to the server
home before discovery, so the picker and creation read the same files.

```json
{
  "glm-flash": {
    "label": "GLM Flash",
    "model": "glm-5.3-flash[1m]",
    "env": { "ANTHROPIC_BASE_URL": "https://glm.example.internal/api/anthropic" }
  }
}
```

Catalog `env` keys are restricted to the profile-controlled variables
(PROFILE_CONTROLLED_ENV): routing, models, attribution, compaction.
Credential values are never allowed in catalog files; they enter sessions
only through the server environment or the [credential store](#credential-store), so catalog
files stay safe to commit and mount. `CLAUDE_CODE_MAX_OUTPUT_TOKENS` is
profile-controlled too: a provider may cap the output reservation Claude Code
asks for (pay-per-token gateways such as OpenRouter refuse a request whose
reservation exceeds the remaining credit). A file that fails validation is skipped, and
the rest of the catalog still resolves — the failure is never silent: the
picker shows it as a warning next to the profile list, and every launch
resolution logs it (`chat_profile_catalog_errors` in agentboard.log).

## Provider credentials

A provider in a **trusted** `providers.json` — the shipped default or the
user-level `~/.kawai/providers.json` — may name the server environment
variables that hold its keys. Names only, never values; each must match
`^[A-Z_][A-Z0-9_]*$`:

- `authTokenEnv` — the inference key. A session of the provider's models
  launches with `ANTHROPIC_AUTH_TOKEN` set from this variable (Claude Code
  then sends it as `Authorization: Bearer`), and with `ANTHROPIC_API_KEY` and
  `CLAUDE_CODE_OAUTH_TOKEN` blanked both in its environment and in the SDK
  flag settings layer, so neither the host's claude.ai login nor a key in
  project settings can take over. The token itself never enters the flag
  settings (they reach the process's argv).
- `balanceKeyEnv` — an account-level key (for OpenRouter, a management key)
  that only the server reads, for the provider's account credits.

Trust and withholding:

- A project `.kawai/providers.json` naming either field, and any
  `profiles.json` naming one, is rejected whole, naming the file and field:
  project files are agent-writable.
- A project file may not set `ANTHROPIC_BASE_URL` on a credentialed provider,
  nor re-home one of its models to another provider — either would send the
  key elsewhere. The whole file is rejected; model mappings and labels can
  still be overlaid from a file that does not redirect.
- Every variable the resolved catalog names is removed from every agent
  launch — under any profile, Default and executable-backed profiles
  included — so no agent can read another provider's key, or the balance key
  at all, from its environment.
- Creating a session on a credentialed provider needs its `authTokenEnv`
  variable in the server environment (or as a credential in Settings), whatever
  host login exists: otherwise creation is refused with "Provider OpenRouter
  needs OPENROUTER_API_KEY in the server environment." Such sessions show no
  claude.ai login-expiry notice.

Use two OpenRouter keys: an **inference** key in `OPENROUTER_API_KEY` (create
it with a spending limit — the cap bounds what agents can spend), and,
optionally, a **management** key in `OPENROUTER_MANAGEMENT_KEY`, which can
create and delete keys and so must never reach an agent.

A user-level `providers.json` replaces both shipped files, so on a server
that has one, copy the entry there to offer OpenRouter:

```json
{
  "openrouter": {
    "label": "OpenRouter",
    "authTokenEnv": "OPENROUTER_API_KEY",
    "balanceKeyEnv": "OPENROUTER_MANAGEMENT_KEY",
    "env": {
      "ANTHROPIC_BASE_URL": "https://openrouter.ai/api",
      "ANTHROPIC_DEFAULT_OPUS_MODEL": "~anthropic/claude-opus-latest[1m]",
      "ANTHROPIC_DEFAULT_SONNET_MODEL": "~anthropic/claude-sonnet-latest[1m]",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL": "~anthropic/claude-haiku-latest",
      "ANTHROPIC_DEFAULT_FABLE_MODEL": "~anthropic/claude-opus-latest[1m]"
    },
    "models": {
      "openrouter-opus": { "label": "OpenRouter Opus", "family": "claude", "model": "opus" },
      "openrouter-sonnet": { "label": "OpenRouter Sonnet", "family": "claude", "model": "sonnet" },
      "openrouter-haiku": { "label": "OpenRouter Haiku", "family": "claude", "model": "haiku" },
      "openrouter-deepseek-flash": {
        "label": "OpenRouter DeepSeek V4.1 Flash",
        "family": "deepseek",
        "model": "deepseek/deepseek-v4.1-flash-1017",
        "env": {
          "ANTHROPIC_DEFAULT_OPUS_MODEL": "deepseek/deepseek-v4.1-flash-1017",
          "ANTHROPIC_DEFAULT_SONNET_MODEL": "deepseek/deepseek-v4.1-flash-1017",
          "ANTHROPIC_DEFAULT_HAIKU_MODEL": "deepseek/deepseek-v4.1-flash-1017",
          "ANTHROPIC_DEFAULT_FABLE_MODEL": "deepseek/deepseek-v4.1-flash-1017"
        }
      },
      "openrouter-minimax-flash": {
        "label": "OpenRouter MiniMax M3.1 Flash",
        "family": "minimax",
        "model": "minimax/minimax-m3.1-flash",
        "env": {
          "ANTHROPIC_DEFAULT_OPUS_MODEL": "minimax/minimax-m3.1-flash",
          "ANTHROPIC_DEFAULT_SONNET_MODEL": "minimax/minimax-m3.1-flash",
          "ANTHROPIC_DEFAULT_HAIKU_MODEL": "minimax/minimax-m3.1-flash",
          "ANTHROPIC_DEFAULT_FABLE_MODEL": "minimax/minimax-m3.1-flash"
        }
      }
    }
  }
}
```

## Custom headers

Some relays (Bifrost, for example) take their key in a custom header such
as `x-bf-vk`. A provider in a **trusted** `providers.json` — the shipped
default or `~/.kawai/providers.json` — may set `headers`: HTTP header names
mapped to the server variables that hold their values. Names only, never
values; a catalog `env` entry for `ANTHROPIC_CUSTOM_HEADERS` stays refused.

```json
{
  "relay": {
    "label": "Relay",
    "headers": { "x-bf-vk": "RELAY_VIRTUAL_KEY" },
    "env": { "ANTHROPIC_BASE_URL": "https://relay.example.internal/anthropic" },
    "models": { "relay-opus": { "label": "Relay Opus", "model": "opus" } }
  }
}
```

Placement and parsing:

- Like `authTokenEnv`, `headers` is refused in a project `.kawai/providers.json`
  and in any `profiles.json`; that file is rejected whole, naming it and the
  field, and the rest of the catalog still resolves.
- Each header name must be an HTTP field-name token, and each variable must
  match `^[A-Z_][A-Z0-9_]*$`. Two names equal case-insensitively (`X-Bf-Vk`
  and `x-bf-vk`) refuse the file, naming the header. An empty map binds nothing.
- A header variable may not also be the provider's `authTokenEnv`: the value
  would reach the launch as `ANTHROPIC_AUTH_TOKEN` too, so the file is
  rejected whole, naming the header.
- Every header variable is a registered secret name: no agent launch, Claude
  or Codex, receives it under its own name — also after its binding is
  removed (the name stays in the retained set).

Composition at launch:

- The provider's bindings resolve through the same credential composition as
  its token (the credential store over Settings over the process env). Each
  non-empty value becomes a `Name: Value` line; the lines, in binding order,
  are set as `ANTHROPIC_CUSTOM_HEADERS` in the session's process environment
  only — never in the SDK flag settings layer, which reaches argv.
- A variable that resolves empty omits its header, and the launch proceeds.
  When every binding is empty the variable is absent.
- A value containing CR, LF, or NUL could add another header, so the launch
  is refused before anything spawns, naming the header and never the value:
  `Header "x-bf-vk" cannot be sent: its variable's value contains a line break or NUL, …`.
- A credential-bearing launch (a token, headers, or both) never forwards an
  ambient `ANTHROPIC_CUSTOM_HEADERS` from the server environment: the
  composed value replaces it, and a token launch without bindings sets it
  empty. Default, named, and executable-backed launches without headers keep
  today's environment.

Headers-only providers: a provider with `headers` and no `authTokenEnv` is
credential-bearing. It needs a non-empty `ANTHROPIC_BASE_URL` from a trusted
tier (otherwise the file that bound its `headers` is rejected whole, naming
the provider), takes no `executable`,
and its launches pin the base URL and the transport variables (`HTTPS_PROXY`,
`HTTP_PROXY`, `NO_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`,
`NODE_EXTRA_CA_CERTS`) in both layers, with the same refusal of a non-empty
credential-store transport value as a token provider. It composes no
`ANTHROPIC_AUTH_TOKEN` and keeps the host login, so creating such a session
still needs one.

Exposure boundary: the composed header value, like the token, lives in the
Claude Code process environment. Kawai withholds every registered name,
keeps both values out of the flag settings layer, and performs no scrub of
the CLI's own environment. Measured on
Claude Code 2.1.330 by `tests/e2e/relay-headers-sentinel.spec.ts`, a
sentinel-only run against a loopback relay in a disposable environment: the
relay receives the header and the bearer token; the CLI process environment
holds both values only inside `ANTHROPIC_AUTH_TOKEN` and
`ANTHROPIC_CUSTOM_HEADERS`, never under the source variables' names, and its
argv holds neither; and one Bash tool child inherits both composed variables,
so any tool an agent runs can read the token and the header values. The same
run seeds one launch-env store entry and one launch-env entry migrated from
the legacy Settings map: each reaches the CLI process and the Bash child under
its own name only, and neither appears in argv or the flag settings layer. CI
installs no Claude Code CLI, so the spec skips there and records the gap;
for other CLI versions this document claims parity of mechanism with the
token path, not measured exposure.

## Relay setup

The New Session dialog and Settings → Chat carry the relay setup surface
(`relay-setup-flow`). It writes only through Kawai's own paths and never
holds a credential value outside the credential store.

- **Add relay provider** edits one provider of `~/.kawai/providers.json`:
  base URL (absolute `http(s)`, no credentials, query, or fragment), token
  variable, header bindings, and model ids. Typed values go to the
  credential store as `secret-source` entries; the file receives names
  only. The whole resulting file is validated by the production parser and
  refused whole, naming the field (`POST /api/chat/catalog/providers`).
- A save carries the stamp the editor read. If either user-level file
  changed since then, the save is a conflict and writes nothing. The file is
  staged durably beside the target, credentials are imported, and then it
  is renamed. A crash before the rename leaves the previous file serving.
  Saves are serialized within the server and, across processes, by
  `~/.kawai/.providers.json.lock`, which holds its owner's pid. A lock whose
  pid is dead is an orphan and is cleared when found. At startup, temp files
  from a dead writer are swept and an orphan lock is cleared.
- A save that would stop offering an id writes nothing until the operator
  confirms exactly those ids. The first user-level save replaces the
  shipped catalog, so every shipped id it drops is listed. A later edit that
  removes a model key lists that key. The check runs against the global
  picker (the user and shipped levels); project layers are untouched.
- `GET /api/chat/profiles` adds `sources`:
  - every catalog file with its status (loaded, missing, or rejected with
    the full reason and the supported setting to use instead);
  - each credential variable's presence and source;
  - migration skips and launch-env collisions.

  Rejections render as alerts. A catalog `ANTHROPIC_CUSTOM_HEADERS` entry is
  refused with directions to `headers` and Settings → Credentials.
- **Preview configuration** (`GET /api/chat/profiles/preview`) composes
  the profile exactly as creation does (`claudeSpawnLaunch` plus
  `launchFields`). It shows:
  - each profile-controlled field with the catalog file it came from;
  - the wire model per tier;
  - setting sources and the executable;
  - credential and header variables by name, presence, and source;
  - a warning when a nearer layer overrides a field.

  Transport pins show presence only, and no value is ever shown.
- **Test connection** (`POST /api/chat/profiles/test`, Claude runtime
  only) runs one print-mode request through the resolved executable with
  persistence off. It uses the same credential gate as creation and runs
  in its own process group, which is killed and reaped on every exit.
  - Limits: one 30 s budget, and one test per provider (a second reports
    busy).
  - It writes nothing: no session, transcript, wire log, row, limit event,
    or cooldown.
  - Output is redacted with the exact credential snapshot before it leaves
    the server. A text holding a credential value shorter than four
    characters is withheld whole behind a fixed notice. So is a text whose
    JSON escapes, at any nesting level, spell a character of a credential
    value (an echoed value with a backslash, quote, control, or non-ASCII
    character), or one that a capture cut inside an escape.
  - The result is one class: limit, missing credential, success, timeout,
    network failure, model not in the catalog, gateway auth failure,
    virtual-key restriction, unknown refusal, relay error, header
    configuration error, or cancelled.
  - An auth class needs a documented structured error type. The table in
    `src/server/chat/connectionDiagnostics.ts` has Anthropic, LiteLLM, and
    Bifrost types, with sources pinned on 2026-12-02. Prose is never
    evidence.
  - A Codex profile reports "not supported" beside its login check.
- **Model availability.** The picker marks a profile "not in the provider's
  catalog" only when the provider served a complete, valid Anthropic-format
  `{base URL}/v1/models` list that lacks the profile's wire model.
  - Any failure, a redirect, more than 10 pages or 10,000 ids, or more than
    5 s means unknown, and nothing is marked.
  - Results are cached per provider, catalog layer and stamp, credential
    generation, and server boot: for 5 minutes, or 60 s when the result is
    unknown.
  - Availability never blocks creation.
- **Integration e2e** (`fixture-relay`): `tests/e2e/relay-setup.spec.ts`
  runs in CI's fixture step against a loopback relay helper
  (`tests/e2e/fixtures/fixtureRelay.ts` — `127.0.0.1` on a spare port,
  scripted outcomes, header capture, sentinel values only), proving the
  rows end to end: the editor save with its replace-mode preview, the
  per-model connection test through the real spawn path, a session
  reaching the relay with the composed token and bound header, a
  documented virtual-key 403 shown live as a virtual-key restriction with
  no limit event, a prose-only 403 as the evidence-qualified unknown with
  the model-list note, redacted sentinels on every diagnostic surface, and
  the absent-model mark that never blocks creation. The session's request
  is carried by the development chat fixture's relay probe
  (`developmentFixture.ts`) with the launch environment the driver
  composed, forwarded only to the 127.0.0.1 origin the fixture setup opts
  in (`AGENTBOARD_CHAT_RELAY_FIXTURE_ORIGIN`, read from the server's own
  environment rather than the composed launch environment, so a seed or
  store entry cannot aim it elsewhere — exact match, port included; the
  stub CLI's pin is baked into its generated script by the fixture
  harness), so composition is proven to the
  HTTP edge; the CLI's own request path is covered only where a real CLI
  installs (`tests/e2e/relay-headers-sentinel.spec.ts`). Install modes,
  templates, retained defaults, retire, and degrade remain held.

## Credential store

Chat credentials you enter in **Settings → Chat** live in one server-owned
file, `~/.kawai/credentials.json`, under the same HOME as the catalog
directory. The file and its directory are owner-only (`0600`/`0700`); a
file that grants group or other access, is a symbolic link, is not a
regular file, belongs to another user, or does not parse is refused whole —
nothing is chmodded, salvaged, or rewritten, and repair is manual. Values
never enter SQLite, logs, the wire log, the catalog files, or any client
payload. `DatabaseBackups` never copies the store file, so back it up
yourself if you need to.

Each entry has a kind:

- **Launch variable** (`launch-env`) — reaches Claude launches under its own
  name, like a server environment variable. Names follow the environment
  rule (`[A-Za-z_][A-Za-z0-9_]*`, mixed case allowed).
- **Secret source** (`secret-source`) — a key a provider binding reads
  (`authTokenEnv`, `balanceKeyEnv`); it never reaches any launch under its
  own name. Names follow the catalog rule `^[A-Z_][A-Z0-9_]*$`. Saving one
  registers the name first (names only, in SQLite), so it stays withheld
  even after you reclassify it as a launch variable or clear it.

A blank value is a stored state for both kinds: it composes as the empty
string.

**`__proto__` is not a variable name.** Kawai refuses `__proto__` at every
source that admits a name, and never drops it silently: Settings answers
with its invalid-name error, a store file that holds it is malformed (repair
it by hand), `AGENTBOARD_CHAT_ENV` skips the pair and logs its name, the
startup migration skips it and Settings lists the skip by name, and a Claude
or Codex launch leaves out an inherited `__proto__` variable and logs its
name. A log line carries the name only, never a value. `constructor` and
`prototype` are ordinary names: they are stored and reach a launch as
themselves.

**Composition, per variable.** The gate and every launch resolve each
variable from, lowest first: the server process environment,
`AGENTBOARD_CHAT_ENV`, then the store. A higher source replaces one variable, never the
whole set, so a seed-only key survives a store entry for another name.
Claude launches then remove every registered name (catalog bindings, secret
sources, and retained names) before applying the profile. Codex launches
keep their filtered process environment: store and `AGENTBOARD_CHAT_ENV`
entries never reach a Codex launch, and registered names are withheld from
it too. A store that cannot be read composes as absent — the lower sources
apply — and Settings shows why.

**Transport variables on credentialed launches.** A profile whose provider
names `authTokenEnv` pins its route: `ANTHROPIC_BASE_URL` and the transport
variables `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`,
`NODE_TLS_REJECT_UNAUTHORIZED`, and `NODE_EXTRA_CA_CERTS` are written into
both the launch environment and the settings layer Kawai passes to Claude
Code on its command line, so no user or project settings file can redirect
the key. A store value never goes into that layer, so when the store holds
a non-empty value for any transport variable, starting or resuming a
credentialed chat refuses before anything runs, with an error naming the
variables (never their values). To launch, clear the store entry, or store
it blank to launch with that variable empty. Default, named
non-credentialed, and wrapper launches are unaffected: they receive the
store value in their environment only. A transport value from the server
environment or `AGENTBOARD_CHAT_ENV` is still pinned on credentialed
launches as before, which copies it onto the command line too — keep
passwords out of transport variables used by credentialed profiles.

**Write-only Settings.** `GET /api/settings/credentials` lists each
variable's name, kind, state (set or blank), source, and marks (it overrides
a lower source; it collides with a registered name and so is not
delivered) — never a value, a prefix, or a length. `PUT
/api/settings/credentials/<NAME>` with `{ "value", "kind" }` sets or
replaces one variable, `DELETE` clears it, and `POST …/<NAME>/reclassify`
with `{ "kind" }` changes its kind. Replacing a value means typing it again.
Every change reports whether it applied and whether the write reached the
disk; a save that applied but could not be confirmed says so and is not
retried. Changes apply at the next launch; running sessions keep their
environment. The retired `/api/settings/chat-provider-env` answers 404.

**Migration from the Settings map.** Earlier builds kept Settings overrides
in the database (`app_settings.chat_provider_env`). The first start of this
build moves that map into the store as launch variables: the store write
comes first and must reach the disk, then one database transaction deletes
the map and records a names-only stamp. Entries the store already holds with
the same value are absorbed; a different store value wins, and Settings lists
the skip by name. A map entry named `__proto__` is skipped the same way: its
siblings migrate, Settings lists the skip by name, and a map holding nothing
else completes with nothing stored. The map itself is never a source: until
the migration commits, a value that exists only in the map does not reach any
session, and Settings shows the migration as pending with its reason (the
write was not confirmed on disk, failed, or the store cannot be read). A
pending or interrupted migration keeps the map and retries at the next
start; once the stamp exists it never runs again, and a map found beside the
stamp is ignored and listed by name. A retry imports the map again, so a
variable you cleared while the migration was pending comes back from the
map: clear it again once the migration completes. Restoring a database backup
taken before the upgrade brings the map back and re-runs the migration the
same way, keeping the store's later values. To roll back to an older build,
restore that pre-upgrade backup: older builds ignore the store.

**Backups taken before the migration may hold the old values.** Every
backup taken before the migration's database commit can contain the map —
including the upgrade's own startup snapshot and every `pre-migration-<n>`
backup. Nothing scrubs them. If the presence of those values in old backups
matters, rotate the credentials. Rotation ages them out as new backups
replace old ones: 24 hourly `interval` snapshots (about a day), 7 `startup`
snapshots (seven restarts), and the `pre-migration-<n>` backups of the
newest three migrations. No backup taken after the commit holds the map
values.

## Auto-compaction window

Capacity and compaction are separate. A model's `[1m]` suffix tells Claude
Code it has a 1M-token context; `autoCompactWindow` is when to compact. It is
an optional JSON integer from 100000 to 1000000 on a legacy `profiles.json`
entry, a provider, or a provider model; any other value (a string, boolean,
null, fraction, or out-of-range number) rejects the whole file, as other
invalid fields do. A model's value overrides its provider's, a nearer file's
a farther one's, and a re-homed shipped key keeps its own. A project overlay
that omits it inherits the base value; a user-level catalog replaces the
shipped defaults, so it gets none unless it says so. Codex entries and
executable-backed entries cannot carry it (a wrapper owns its own
configuration).

```json
{ "mimo": { "label": "MiMo", "autoCompactWindow": 250000 } }
```

Roles can choose too: a group file's `autoCompactWindow: 250000` and
`profileAutoCompactWindow: { mimo: 300000 }` (keyed like `profileEffort`;
`provider/model` keys allowed). Precedence at each agent start or respawn:
the role's entry for the member's profile, then the role default, then the
catalog value, then the legacy `CLAUDE_CODE_AUTO_COMPACT_WINDOW` env or the
runtime's own default. Bad role values are warnings, never a rejected group.
Edits reach the next process start, not a running agent.

A selected value sets `CLAUDE_CODE_AUTO_COMPACT_WINDOW` and clears
`DISABLE_AUTO_COMPACT` and `DISABLE_COMPACT` in both the process env and the
flag settings layer; when the profile's own model declaration carries `[1m]`
it also clears `CLAUDE_CODE_DISABLE_1M_CONTEXT`. If any of those names is a
registered secret name, the launch is refused before spawn, naming only the
variables. With no selected value the launch is unchanged. Codex and
executable-backed members ignore role windows. Limitations: an operator's own
global `autoCompactEnabled: false` setting is not overridden, and larger
windows can cost more per request.

The configured window is not the displayed threshold: the context meter shows
the window minus Claude Code's reserve once a context report arrives (for
example 300000 configured, 267000 shown with a 33000 reserve), and the window
itself, marked approximate, before that.

## Provider reset time zone

Some gateways put the limit reset in the error text without a zone (GLM:
`Your limit will reset at 2026-10-13 17:17:00`). A provider's
`limitResetTimeZone` — an IANA zone (`Asia/Shanghai`) or a fixed `±HH:MM`
offset; a legacy `profiles.json` entry carries one the same way — says how to
read it, so the provider's cooldown and parked work's resume use the real
reset instead of the one-hour fallback. A reset the provider announces itself
always wins; without the field the text is ignored.

```json
{ "glm": { "label": "GLM", "limitResetTimeZone": "Asia/Shanghai" } }
```

## Model families

A `family` names the model lineage a profile runs — `claude`, `gpt`, `glm`,
`deepseek` — so a group with `crossModelReview: true` can send a review to a
model other than its author's (`docs/routing/README.md`). It is accepted on a
provider (the default for its models), on a provider's model, and on a
`profiles.json` entry of either runtime; a model's own `family` wins over its
provider's. A profile with neither is its own family, equal to its profile
id, so two unlabelled aliases of one model count as different families: set
`family` on every user-level entry that should match another.

`family` is a trusted-tier field, like `codexHome` and `network`: only the
shipped defaults and the user-level `~/.kawai/` files may set it. A project
`.kawai/` file that sets it is rejected whole, because an agent that can
write the project could otherwise relabel its own model to get around the
review rule. The value must match `^[a-z0-9][a-z0-9-]*$`. The shipped
catalogs name every model's family; OpenRouter's Claude aliases are
`claude`, the Codex profiles `gpt`.

Builds before `starter-team-setup` reject `family` as an unknown field:
remove it from user-level files before downgrading.

## Provider usage

The usage bar shows a provider's own figures when the provider has its own
usage source. A base URL whose host is `openrouter.ai` (or a subdomain of
it) selects the OpenRouter usage endpoint (`src/server/chat/openRouterUsage.ts`):

- The server pulls `/api/v1/key` at the base URL's origin with the session's
  effective token. Each budget the key reports renders as one meter,
  labelled by its scope with percent used, remaining dollars and reset time
  (a daily budget carries a 24-hour period, a weekly one 7 days); a bare
  `limit` renders as one "Key cap" meter; an uncapped key renders none.
- When the provider names `balanceKeyEnv` and that variable is non-empty in
  the server environment, the server also pulls `/api/v1/credits` with that
  value (the management key — it never reaches an agent) for one "Credits"
  meter. A 401 or 403 from this pull drops only the credits meter and is
  logged once per key value, naming the provider, never the key.
- A meter with nothing left reads as limited.
- These providers keep none of the agent's own usage reports (a
  `rate_limit_event` push or `/usage` report can describe the host claude.ai
  login), and no failure of their own pulls ever shows the host login's plan
  instead.
- Pulls refresh every 10 minutes while a session of the provider has a
  started agent, and stop when none does. A completed turn that carried a
  provider-reported cost adds one pull 30 seconds later, at most one per
  provider per minute; a turn inside that minute is dropped, not deferred,
  so its spend shows at the next cadence tick.

## Operator-named executables

A **user-level** catalog entry may name an `executable` launched in place of
the standard Claude Code binary — the trust model of `/usr/local/bin/claude-*`
wrappers, without hand-maintained shell scripts:

```json
{ "lan": { "label": "LAN", "executable": "/usr/local/bin/claude-lan" } }
```

The wrapper receives the merged base environment with every catalog-named
credential variable withheld; any entry `env` is pre-applied and the
wrapper's own exports win. No inline controlled settings are injected for
executable-backed profiles — the wrapper owns its provider configuration,
including any permission flags it passes (operator trust). It never receives
a credential value: a wrapper that needs a key sets its own. Catalog files
discovered in the project tree cannot name executables: they are
agent-writable, and an executable there would run arbitrary code with server
credentials. A missing or non-executable path is an actionable error before
any agent starts.

Two more refusals keep a credentialed provider's route fixed (see the
withholding rules above): a trusted catalog file that gives a provider with
`authTokenEnv` or `balanceKeyEnv` an `executable` — on the provider or on one
of its models — is refused whole, naming the provider and the field, and a
credentialed provider whose merged trusted tiers leave `ANTHROPIC_BASE_URL`
absent or empty is dropped, naming the provider. Every launch that carries a
provider's key pins that base URL, and the proxy and TLS variables, in both
the process environment and the flag settings layer, so user or project
Claude settings files cannot redirect it.

Terminal commands are unaffected: kawai writes no executables, and existing
`claude-*` wrapper scripts remain yours to maintain or delete.

Resolution starts with the server environment, applies AGENTBOARD_CHAT_ENV
and then the credential store per variable (see [Credential store](#credential-store)), then
cleans and applies named-profile controlled variables. Controlled variables
are routing, model and model aliases, attribution, and auto-compaction fields
listed in PROFILE_CONTROLLED_ENV. Named profiles neutralize conflicting
user/project/local environment settings through the SDK flag settings layer.
Prescribed startup models use options.model. Unrelated project settings and
instructions still load. Managed organization policies retain their authority.

Two deliberate Kimi deviations from [Moonshot's example](https://platform.kimi.ai/docs/guide/claude-code-kimi#configuration-reference):
Haiku stays on `kimi-k3[1m]`, not `kimi-k2.7-code`, which rejects requests
with thinking off (`400 invalid thinking`) while Haiku-tier background calls
can run with thinking off; and there is no `CLAUDE_CODE_SUBAGENT_MODEL` —
catalog files accept only profile-controlled variable names and any other
name rejects the whole file, while fully mapped tiers already resolve
subagents to `kimi-k3[1m]`. `CLAUDE_CODE_EFFORT_LEVEL` is never set: it is
not profile-controlled and would override kawai's group effort. The GLM
profiles map all four tiers explicitly: [Z.AI documents server-side
defaults only for Opus and Sonnet](https://docs.z.ai/scenario-example/develop-tools/claude),
so Haiku and Fable are pinned here too. MiMo's own page maps Sonnet to
`mimo-v2.6-pro`; kawai keeps Sonnet on `mimo-v2.6-flash`, its existing
mapping.

Default retains global provider configuration unchanged. Named profiles retain
credentials and unrelated runtime variables from it. Provide suitable API keys,
auth tokens, OAuth tokens, or an authenticated CLI configuration on the server
or through the credential store; credentials are not stored in the catalog
or included in metadata. Credential presence does not prove gateway acceptance.
A provider that names its own key variable (see [Provider credentials](#provider-credentials))
uses that key instead of the shared credentials.

`GET /api/chat/profiles?projectPath=…` returns a JSON object:
`{ profiles: [{id, label}, …], errors: [file failures, …] }`, resolved for
that project path (profile entries carry identifiers and labels only). A chat
WebSocket creation request may include `claudeProfileId`:

```json
{"type":"session-create","kind":"chat","projectPath":"/workspace/project","claudeProfileId":"glm"}
```

Older clients omit the field and use Default. Session-created, sessions, and
session-update metadata carry `claudeProfileId`; reconnects retain that
identity. Unknown IDs, terminal requests with a profile, and custom chat launch
maps or commands are refused. Tool approvals keep their existing behavior.

SQLite adds `chat_sessions.profile_id TEXT NOT NULL DEFAULT 'default'`.
Legacy rows migrate to Default; only the profile ID is persisted. Restart and
agent respawn resolve the stored profile against the current filesystem and
resume the same SDK conversation. Unknown stored profiles remain visible and
block sending until their catalog entry is restored (a renamed or deleted
`.kawai` file hits the same path). Catalog files are read per request and at
each spawn; credential store changes apply at the next spawn; active processes
keep their launch settings.

Availability probes check the SDK control handshake under the resolved
profile environment, model, and inline settings, without sending a model turn.
Equal configurations share successful/in-flight probes; changed configurations
or failed probes are checked again. This is not a gateway connectivity check.

Env-based profiles configure routing and model environment, not the
executable: their chat sessions run the server-wide Claude Code executable,
resolved from `KAWAI_CLAUDE_PATH` or the server `PATH` and checked against
the 2.1.289 baseline before the handshake probe (see the README chat setup).
Profiles naming an `executable` run that wrapper instead; it is verified to
exist and be executable, but not baseline-checked. Upgrade the Agent SDK
package and the installed Claude Code together.

On rollback, retain the additive database column but stop named-profile
sessions first: older code would resume them under global provider settings.

Local verification: `bun scripts/verify-claude-profile-settings.ts` uses a
loopback mock provider and synthetic credentials to exercise real SDK
settings precedence. It does not contact the catalog's gateways.

`bun scripts/verify-claude-profile-resume.ts` additionally checks concurrent GLM/MiniMax sessions, tool approvals, and restart/resume with the same conversation IDs against loopback routes.
