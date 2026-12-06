# Blind second reading — tables X and H (task 3.1)

**Commit A2: the author's outputs**, copied verbatim from design.md
"Acceptance oracles" › H (explicit table X, default table H, witnesses).
A1 (f2a424e5) held the same inputs with every output `?`.

Commit A1 holds the inputs only; every output is `?`. An advisor from
another model family fills the outputs from
`specs/runtime-naming/spec.md` alone (not design.md), without seeing the
author's outputs. Commit A2 holds the author's outputs (copied from
design.md "Acceptance oracles" › H); the two readings are diffed and every
disagreement is resolved in design.md's table. The Lead then journals the
resolved table as binding.

Definitions the reader may use: *explicit mode* — `KAWAI_DB_PATH` (or, when
that is unset or empty, `AGENTBOARD_DB_PATH`) is non-blank after trimming;
*default mode* — anything else. "record" is the migration intent record
`~/.kawai/.data-home-migration.json`. "legacy db" is
`~/.agentboard/agentboard.db`. "probe" is the check whether another process
holds the legacy db.

## Explicit mode (X)

| # | Target and outcome | Serves | Permitted effects | Migration effects | Logged / exit |
|---|---|---|---|---|---|
| X1 | path, existed, `initDatabase` returns | `t` | Φ(t) ∪ N(P); a failed startup snapshot stays non-fatal as today | none | a record, if any, by path and parse status; an alias of a default-home or record path names both paths |
| X2 | path, absent, `initDatabase` returns | `t`, created with its parents as today | Φ(t) ∪ N(P) | none | as X1 |
| X3 | path or `:memory:`, `initDatabase` throws (target is a directory, EACCES, non-database bytes, newer schema, lineage mismatch, failed migration or pre-migration backup, uncreatable parent, or a failing in-memory migration) | — | only the Φ prefix reached before the throw, plus N(P) | none | today's failure: a `DatabaseStartupError` gets `openDatabaseOrExit`'s message and exit (`bootstrap.ts:566-575`); any other error propagates as today |
| X4 | `:memory:`, `initDatabase` returns | in-memory database | sibling stores under `P`, plus N(P); no database file or backup | none | as X1 |

## Default mode (H)

| # | Inputs | Serves from | Moves | Logged / exit |
|---|---|---|---|---|
| H2 | `kawai.db` present, no record, * | `~/.kawai` | none (legacy untouched even if present) | — |
| H3 | both dbs absent, no record | `~/.kawai` (fresh) | none | — |
| H4 | legacy only, no record, probe held | `~/.agentboard` | none | reason "held", retried next start |
| H5 | as H4, probe unavailable | `~/.agentboard` | none | reason "unavailable" |
| H6 | probe free, backup fails or fails integrity | `~/.agentboard` | none | backup error |
| H7 | backup ok, a destination exists | `~/.agentboard` | none; the pre-existing destination is kept as it was and is not counted as migrated (backup stays under legacy `backups/`) | destination named |
| H8 | plan ok, apply ok | `~/.kawai` | all allowlisted entries; db last; record removed | outcome "migrated"; `pre-rename` backup in `~/.kawai/backups/` |
| H9 | move k fails, undo ok | `~/.agentboard` | none net; record removed | entry and cause named |
| H10 | move k fails, undo fails, legacy db in place | `~/.agentboard` | strays stay at their destination | both paths of each stray |
| H11 | move k fails, undo fails, legacy db not in place | — (late refusal: no further database initialization) | as found: the `pre-rename` backup, completed moves, strays, and the record are kept as the earlier steps left them | exit non-zero naming the `pre-rename` backup |
| H12 | restart with valid record, `kawai.db` present | `~/.kawai` | none; record removed (roll forward) | "completed interrupted migration" |
| H13 | restart with valid record, `kawai.db` absent | per the re-run (H4–H11) | recorded moves undone first; entries at both paths left and reported | "rolled back interrupted migration" |
| H14 | restart with unparseable record; any of `kawai.db` present/absent × legacy db present/absent | — (early refusal: no database opened or created) | none | exit non-zero naming the record path, both database paths with presence, and the newest `pre-rename` backup |
| H15 | restart with valid record, `kawai.db` absent, legacy db absent | — (early refusal: no database opened or created) | none; record kept | exit non-zero naming the record, both database paths, and the record's `pre-rename` backup |

## Witness controls

| # | Setup | Row | Asserts beyond the row |
|---|---|---|---|
| W1 | de81 alias: `KAWAI_DB_PATH=$HOME/.kawai/kawai.db`, absent; record unparseable; legacy db present | X2 | `~/.kawai/kawai.db` created and its startup snapshot taken unless that fails non-fatally (Φ); `P` = `~/.agentboard`, log `agentboard.log` (N); record bytes identical; no legacy entry moved; overlap reported. A later default start refuses at H14 while the record exists; once it is removed, H2 serves the new `kawai.db` and leaves the legacy data untouched |
| W2 | de81 missing custom: `KAWAI_DB_PATH=<tmp>/new/k.db`, absent; no record; legacy db present; `kawai.db` absent | X2 | `P` = `~/.agentboard`; the resolver adds no entry under `~/.kawai`; legacy entries unchanged |
| W3 | existing override; record unparseable; `kawai.db` present (old H1c) | X1 | `P` = `~/.kawai`; record bytes identical |
| W4 | absent custom path; no record; neither default db (old H1a) | X2 | `P` = `~/.kawai` |
| W5 | absent custom path; record unparseable, and as a second case valid; legacy db present (old H1b) | X2 | record bytes identical; no undo or roll-forward |
| W6 | alias legacy: `$HOME/.agentboard/agentboard.db`, present | X1 | `agentboard`-stem backups in the legacy `backups/` (Φ); no migration |
| W7 | `:memory:` with a valid record and neither db (H15's state) | X4 | no refusal; sibling stores under `P` = `~/.kawai` |
| W8 | absent target whose parent is a regular file | X3 | today's error; U unchanged |
| W9 | existing target newer than the build | X3 | `DatabaseStartupError` exit; only the reached prefix |
| W10 | `KAWAI_DB_PATH='  '` (whitespace only) | default mode | the proposed database-only change; the default row applies |
| W10b | `KAWAI_DB_PATH='  '` and `AGENTBOARD_DB_PATH=<tmp>/x.db` | default mode | the legacy value is not consulted |
| W11 | `KAWAI_DB_PATH=$HOME/.kawai/.data-home-migration.json`, absent; no record | X2 | SQLite created at that path (Φ); collision reported; no migration-owned record handling |
| W12 | `:memory:` with an injected failing migration | X3 | today's error; no file created |
| W13 | presence checks for `P` unreadable | X1 | `P` = `~/.kawai`, "unknown" reported; no migration; target served |
| H14a | default mode: `kawai.db` present, legacy absent, record unparseable | H14 | exit; no `agentboard.db` created; no migration effect |
