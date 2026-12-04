# provider-credentials Specification

## Purpose
One registered-name set governs provider credentials in launches: every
credential variable named at any parsed catalog layer, in any entry state,
and every retained name (persisted as names only) is withheld from every
launch under its own name; removal or dropping out of the resolved catalog
never ends withholding; a launch-env entry whose name is registered stays
inert; a branch that must compose a registered name refuses before
spawning, naming the variable. Unregistered entries and ambient values
pass unchanged.

## Requirements

### Requirement: Registered secret names stay withheld
Every credential variable named at any parsed catalog layer, in any entry
state, every secret-source store key, and every retained name (persisted as
names only) SHALL be withheld from every launch under its own name; removal,
dropping out of the resolved catalog, clearing, or reclassification SHALL
NOT end it. A registered launch-env entry stays inert, and a branch that
must compose a registered name refuses before spawning, naming it.
Unregistered entries pass unchanged.

#### Scenario: Removing a provider keeps its names withheld
- **WHEN** an operator removes a provider entry that named a credential variable
- **THEN** no Claude or Codex launch receives that variable under its own name afterwards

#### Scenario: A dropped entry's variables stay withheld
- **WHEN** an entry that names a credential variable parses at a catalog layer but leaves the resolved catalog — the trusted invariants drop it, or its file is replaced without it
- **THEN** its credential variables remain withheld from every launch

#### Scenario: An ambient route survives a Default launch
- **WHEN** nothing registers the base-URL or proxy variable a Default or wrapper launch would inherit
- **THEN** the launch keeps those ambient values exactly as before — they are not in the registered set

#### Scenario: A launch-env entry colliding with a registered name stays inert
- **WHEN** a launch-env entry's name is a registered credential name (a catalog binding, a secret-source store key, or a retained name)
- **THEN** no launch receives that variable under its own name, and a branch that would have to compose it refuses the launch naming the variable

#### Scenario: Reclassification does not end withholding
- **WHEN** a secret-source key is reclassified as a launch-env entry while its name stays registered
- **THEN** the variable remains withheld from launches while the name is registered

### Requirement: Imported credentials live in the server-owned store
Credential values SHALL be stored in one user-level file
(`~/.kawai/credentials.json`, mode 0600, never widened) as versioned
entries carrying a kind (secret-source, binding-delivered; or launch-env,
delivered unchanged), a kind-compatible name, and a value set, blank, or
absent. Values SHALL NOT be stored in SQLite, repository files, or backups taken
after the migration commit. An unreadable, unsafe, or malformed store is
reported and reads as absent for resolution — lower sources compose.

#### Scenario: Import writes only the store
- **WHEN** an operator imports a value for a credential variable through Settings
- **THEN** the value is stored only in `~/.kawai/credentials.json` with owner-only permissions, and no database row, log line, or repository file contains it

#### Scenario: Corrupt store degrades visibly
- **WHEN** the store file is malformed or unreadable
- **THEN** the credential listing reports it with a fixed safe reason, launches compose credentials from the process environment and chat-env seed as if the store were absent, mutations refuse with the prior bytes standing until manual repair, and nothing fails silently

#### Scenario: Invalid store is never salvaged
- **WHEN** the document carries an unsupported version, an unknown kind, or an invalid variable name or entry shape
- **THEN** the store reads as malformed — reported in the credential listing, resolution composing the lower sources — and mutations refuse; no salvage pass rewrites the prior bytes

#### Scenario: Legacy launch-env names are preserved
- **WHEN** a launch-env entry is set, imported, or migrated under a valid mixed-case legacy name such as `http_proxy`
- **THEN** the store keeps and delivers it under that name unchanged — never case-converted, renamed, or dropped — and no new entry-count or value-length cap rejects it

#### Scenario: Secret sources require catalog-compatible names
- **WHEN** an entry is set or reclassified as a secret source under a name outside the catalog binding pattern
- **THEN** the write refuses with a fixed reason before any file change or registry call, and a stored secret-source name outside that pattern reads as malformed

#### Scenario: NUL never enters or persists in the store
- **WHEN** a set or reclassification supplies a value containing a NUL character
- **THEN** the mutation refuses with a fixed reason before any side effect, for both kinds, and a stored value carrying NUL reads as malformed

#### Scenario: Unsafe permissions refuse every access
- **WHEN** the file carries group or other permission bits
- **THEN** reads and mutations refuse with a fixed reason and the file is never chmodded; a 0400 file still reads, and an explicit save may replace it atomically with a fresh 0600 file

#### Scenario: Gates precede any cached value
- **WHEN** an entry is cached and the next access observes a symlink, a foreign owner, or an unsafe mode on the store path
- **THEN** the access refuses and the cached entry is never served

#### Scenario: Applied and durable report separately
- **WHEN** the atomic rename commits but a required confirmation step — the store directory's own or any real ancestor's realpath, open, or directory fsync — fails
- **THEN** the save reports applied but not durable with no ancestor substituted, the new content stands with no rollback or retry, and no caller — a Settings warning or the Settings-map migration — treats the outcome as durable

#### Scenario: Secret-source changes retain the name first
- **WHEN** a set, clear, or reclassification changes an entry whose current or resulting kind is secret source
- **THEN** its name, never its value, is persisted to the retained-names registry before the file changes, and a missing or failing registry collaborator refuses the mutation with the prior bytes standing

#### Scenario: A change that changes nothing writes nothing
- **WHEN** a valid clear names an absent entry, or a valid reclassification names an absent entry or one already of that kind
- **THEN** the store reports neither applied nor durable, creates no file or directory, calls no registry collaborator, and leaves the prior bytes untouched; a malformed or unreadable store still refuses

#### Scenario: Blank is a stored state for both kinds
- **WHEN** a blank value is stored for either kind
- **THEN** it persists as blank, never as unset, and later resolution exports the variable empty over the lower sources

### Requirement: The credential UI is write-only
Read surfaces SHALL show each named variable's kind, presence, and source,
and SHALL NOT return a stored value, a prefix of it, or its length, whatever
the variable is named. Setting or replacing a value SHALL require typing it
anew; clearing SHALL be an explicit act; reclassifying an entry between
secret source and launch-env entry SHALL be an explicit act.

#### Scenario: Presence without value
- **WHEN** a client requests the credential listing
- **THEN** each variable shows set or absent with its kind and source, and the response carries no value or prefix for any set variable

#### Scenario: Replace requires retyping
- **WHEN** an operator replaces a stored value
- **THEN** the input starts empty and the previous value is never rendered back

#### Scenario: Errors carry fixed safe text only
- **WHEN** any store read, mutation, or listing fails or reports a state
- **THEN** its text is a fixed safe reason naming the path class and reason code, carrying no value, prefix, length, parser message, or cause chain, and an invalid raw input is never echoed back as a name

### Requirement: Credential resolution composes per variable
Credentials SHALL compose per variable, last writer winning: process env,
then the chat-env seed, then the store; a blank exports empty, an unset key
passes through. The auth gate, injection, and provider pulls SHALL read it.
A Claude launch SHALL receive it minus every registered name; a Codex launch
keeps its filtered process env minus those names. A secret source never
reaches a launch under its own name.

#### Scenario: Store overrides the ambient environment
- **WHEN** the process environment holds a variable and the store holds the same variable
- **THEN** the gate, injection, and provider pulls see the store's value, and the credential listing marks the store as overriding

#### Scenario: A launch-env entry is delivered unchanged
- **WHEN** the store holds a launch-env entry for a variable nothing registers
- **THEN** the launch receives that value exactly as the legacy Settings map delivered it, and the credential listing shows it as a launch-env entry

#### Scenario: A seed-only sibling key survives
- **WHEN** the chat-env seed holds two variables and the store holds a launch-env entry for only one of them
- **THEN** delivery composes per variable — the store's value for that variable, the seed's value for the other

#### Scenario: A secret source never rides the launch environment
- **WHEN** the store holds a secret source for a variable no binding uses
- **THEN** no launch receives that variable under its own name

#### Scenario: Gate and spawn agree through the store
- **WHEN** a provider's token variable resolves only through the store
- **THEN** session creation passes the authentication check and the spawned agent receives that same value inside its composed token variable

#### Scenario: A stored transport value refuses a credentialed launch
- **WHEN** the store supplies a non-empty value for a transport pin variable and a credential-bearing profile starts or resumes
- **THEN** the launch refuses before the availability check or spawn with fixed text naming only the variables, while a blank store entry pins the variable empty and the other branches still deliver the value

### Requirement: Legacy Settings credentials migrate to the store at upgrade
At the first startup after adoption, the server SHALL move every Settings
provider-env map entry once into the credential store and clear the map
from `app_settings`. The store file SHALL be written durably (atomic
rename, fsync) before any SQLite write; the map deletion and the migration
stamp SHALL commit in one transaction. A re-run SHALL absorb same-valued
entries and let the store win collisions, listing skips in the credential
listing. No credential value SHALL be written to SQLite again.

#### Scenario: Migration moves the map once
- **WHEN** the server starts with a non-empty Settings provider-env map in `app_settings`
- **THEN** the store holds every map entry as launch-env entries, the map row is gone, and a restart performs no second move

#### Scenario: A crash before the database commit recovers
- **WHEN** the store file was written but the SQLite transaction never committed
- **THEN** the next startup re-runs the migration, absorbs the identically valued entries, resolves collisions with the store winning and the skips listed, and commits the map deletion with the stamp

#### Scenario: A restored pre-upgrade backup re-runs the migration
- **WHEN** a database backup taken before the upgrade is restored
- **THEN** the next startup moves its map entries into the store the same way

#### Scenario: Backups taken before the commit are named honestly
- **WHEN** the operator reads the migration documentation
- **THEN** it states that every backup taken before the migration's commit — including the upgrade's own startup snapshot — may hold the old map values, advises rotation, and states when rotation ages them out

### Requirement: Store changes apply at the next launch
Importing, replacing, clearing, or reclassifying a store entry SHALL take
effect at the next agent launch or catalog-driven read without a server
restart. Running processes keep their environment.

#### Scenario: Import then create
- **WHEN** an operator imports a previously missing token variable and immediately creates a session
- **THEN** creation succeeds without a restart

#### Scenario: Running session keeps its environment
- **WHEN** a store entry changes while an agent is running
- **THEN** the running process keeps its previous environment until its next launch

### Requirement: `__proto__` is not a credential or launch-env name
The credential store, its Settings import, the one-time Settings-map migration, `AGENTBOARD_CHAT_ENV`, and the Settings chat-env name checks SHALL treat `__proto__` as an invalid variable name. Store writes SHALL refuse it with the fixed invalid-name reason before any file change or registry call, a store document holding it SHALL read as malformed, the migration SHALL record it as skipped by name only, and Kawai SHALL NOT hand it to a launch.

#### Scenario: Store writes refuse `__proto__`
- **WHEN** an operator sets, reclassifies, or imports an entry named `__proto__` as launch-env or secret-source
- **THEN** the write refuses with the fixed invalid-name reason before any file change or registry call, and the prior store bytes stand

#### Scenario: Migration skips a legacy `__proto__` entry
- **WHEN** the one-time Settings-map migration finds a `__proto__` entry beside valid entries
- **THEN** it stores every other valid entry, records `__proto__` as skipped by name only, and completes instead of staying pending

#### Scenario: Environment sources leave `__proto__` out
- **WHEN** `AGENTBOARD_CHAT_ENV` or the inherited process environment carries a `__proto__` variable
- **THEN** launches start without it, its name alone is logged, no launch fails because of it, and `constructor` and `prototype` still reach the child

#### Scenario: The runtime refuses a programmatic `__proto__`
- **WHEN** a caller of the agent runtime passes an own `__proto__` entry in `launch.childEnv`
- **THEN** `resolveLaunch` refuses with a typed configuration error naming the entry, and own `constructor` and `prototype` entries reach a real child process
