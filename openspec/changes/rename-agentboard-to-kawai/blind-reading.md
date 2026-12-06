# Blind second reading — tables X and H (task 3.1)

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

Each row is asked for every default-home state (`~/.kawai/kawai.db`
present/absent × legacy db present/absent × record absent/valid/unparseable).

| # | Target and outcome | Serves | Permitted effects | Migration effects | Logged / exit |
|---|---|---|---|---|---|
| X1 | path, existed, `initDatabase` returns | ? | ? | ? | ? |
| X2 | path, absent, `initDatabase` returns | ? | ? | ? | ? |
| X3 | path or `:memory:`, `initDatabase` throws | ? | ? | ? | ? |
| X4 | `:memory:`, `initDatabase` returns | ? | ? | ? | ? |

## Default mode (H)

| # | Inputs | Serves from | Moves | Logged / exit |
|---|---|---|---|---|
| H2 | `kawai.db` present, no record, * | ? | ? | ? |
| H3 | both dbs absent, no record | ? | ? | ? |
| H4 | legacy only, no record, probe held | ? | ? | ? |
| H5 | as H4, probe unavailable | ? | ? | ? |
| H6 | probe free, backup fails or fails integrity | ? | ? | ? |
| H7 | backup ok, a destination exists | ? | ? | ? |
| H8 | plan ok, apply ok | ? | ? | ? |
| H9 | move k fails, undo ok | ? | ? | ? |
| H10 | move k fails, undo fails, legacy db in place | ? | ? | ? |
| H11 | move k fails, undo fails, legacy db not in place | ? | ? | ? |
| H12 | restart with valid record, `kawai.db` present | ? | ? | ? |
| H13 | restart with valid record, `kawai.db` absent | ? | ? | ? |
| H14 | restart with unparseable record; any of `kawai.db` present/absent × legacy db present/absent | ? | ? | ? |
| H15 | restart with valid record, `kawai.db` absent, legacy db absent | ? | ? | ? |

## Witness controls

| # | Setup | Row | Asserts beyond the row |
|---|---|---|---|
| W1 | `KAWAI_DB_PATH=$HOME/.kawai/kawai.db`, absent; record unparseable; legacy db present | ? | ? |
| W2 | `KAWAI_DB_PATH=<tmp>/new/k.db`, absent; no record; legacy db present; `kawai.db` absent | ? | ? |
| W3 | existing override; record unparseable; `kawai.db` present | ? | ? |
| W4 | absent custom path; no record; neither default db | ? | ? |
| W5 | absent custom path; record unparseable, and as a second case valid; legacy db present | ? | ? |
| W6 | `KAWAI_DB_PATH=$HOME/.agentboard/agentboard.db`, present | ? | ? |
| W7 | `:memory:` with a valid record and neither db | ? | ? |
| W8 | absent target whose parent is a regular file | ? | ? |
| W9 | existing target newer than the build | ? | ? |
| W10 | `KAWAI_DB_PATH='  '` (whitespace only) | ? | ? |
| W10b | `KAWAI_DB_PATH='  '` and `AGENTBOARD_DB_PATH=<tmp>/x.db` | ? | ? |
| W11 | `KAWAI_DB_PATH=$HOME/.kawai/.data-home-migration.json`, absent; no record | ? | ? |
| W12 | `:memory:` with an injected failing migration | ? | ? |
| W13 | presence checks for the passive home unreadable; existing override | ? | ? |
| H14a | default mode: `kawai.db` present, legacy absent, record unparseable | ? | ? |
