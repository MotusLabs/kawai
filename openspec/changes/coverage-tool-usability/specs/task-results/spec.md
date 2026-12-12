## ADDED Requirements

### Requirement: Coverage map input is described to agents
The `coverage` input of `task_submit_result` and `task_submit_coverage` SHALL be advertised to every agent runtime as a list of clause objects with `clause` (text), `tests` (a list of citations), and an optional `note`. The descriptions SHALL state the `` `path` › `title` `` grammar, including that the separator is `›` (U+203A) with a space on each side, and SHALL give one literal valid clause.

#### Scenario: Claude agent reads the schema
- **WHEN** a Claude chat agent lists the `kawai-team` tools
- **THEN** the input schema of `task_submit_result` describes `coverage` as an array of objects with string `clause`, a string-array `tests`, and an optional string `note`

#### Scenario: Codex agent reads the same schema
- **WHEN** a Codex chat thread starts with the `kawai-team` dynamic tools
- **THEN** `task_submit_result` and `task_submit_coverage` carry the same coverage shape as the Claude server

#### Scenario: Description carries an example
- **WHEN** an agent reads the description of `task_submit_result` or `task_submit_coverage`
- **THEN** it contains one literal clause whose `tests` entry is a valid citation, such as `` `src/a.test.ts` › `rejects a stale base` ``

### Requirement: Coverage refusals are actionable
A refused coverage map SHALL list every violation (up to 20, then rest count) with 1-based clause index and field, then a valid clause example, then any tool suffix (JSON-encoded in Claude MCP; literal in Codex). Refusals SHALL call the list `tests` and name unknown fields on submit; stored rows with extra keys hydrate per row to `clause`/`tests`/`note?` before newest-readable selection and seal. A refused `task_submit_result` payload SHALL end with its no-result-recorded and retry suffix.

#### Scenario: Unknown field named
- **WHEN** an agent submits a clause `{ clause: "x", citations: ["`a.ts` › `t`"] }`
- **THEN** the refusal names clause 1's unknown field `citations`, says the cited tests go in `tests`, and records nothing

#### Scenario: Every violation listed at once
- **WHEN** a map has a malformed citation in clause 2 and a missing `clause` in clause 4
- **THEN** one refusal names both clause 2's citation and clause 4's `clause` field

#### Scenario: Refusal says nothing was recorded
- **WHEN** `task_submit_result` is refused for its coverage map
- **THEN** the refusal states that no result was recorded and that the call may be retried with the map fixed or without `coverage`, and the task has no new result

#### Scenario: Refusal wording never says citations field
- **WHEN** a clause's `tests` is missing or not a list
- **THEN** the refusal names the `tests` field of that clause and shows a valid clause

#### Scenario: Stored map with extra clause keys remains readable
- **WHEN** stored result or reviewer coverage-map rows carry an extra clause key that submission refuses
- **THEN** each stored row hydrates per row to its `clause`, `tests`, and optional `note` fields (extra keys stripped) before the unchanged newest-readable-row selection per reviewer and result and the unchanged per-map blind-first seal: while sealed, each submitter map reads `{ withheld: true, clauses: n }`, other reviewers' rows are omitted, and the sealed reader's own selected legacy row on another result stays present and normalized with `comparison: null`; when unsealed, the submitter map and the newest readable row per reviewer and result (other reviewers included, superseded rows absent, and an older legacy row still selected if a newer row is corrupt) read normalized with extra keys stripped, while a corrupt submitter blob reads `null` and a corrupt reviewer row is skipped
