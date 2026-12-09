# Tasks

One change, three ordered groups, one writer. Every Verify bullet cites the oracle it proves; a row is committed as a test before the code that satisfies it.

## 1. Base facts and the assessment's input

- [ ] 1.1 Pin, as tests against the unchanged code, the base facts of the design's Context. If one fails, stop and journal the finding to the Lead before any other edit: (a) `assessBottlenecks` reads only `stage_elapsed_hours` and its thresholds are 25/25/50/50 with the floor of 10; (b) a task blocked before the window contributes the whole window as `dependency`; (c) the digest and `computeMetrics` are the only callers, asserted by a source scan; (d) a finding item on a task without a contract has a null `clause_id`; (e) a turn usage row carries its task id and end time; (f) the fields a failed settled check is read from in `team_task_result_checks`; (g) a stored snapshot with an unknown bottleneck rule or metric id is read without error by the report reader and the Metrics tab's store.
- [ ] 1.2 Add the activity predicate of D1 and the prepared assessment input of D2, built by one function both readers call. Verify (PM2, I2, B3, B6, B7): seed `0x524c4d32`, 200 cases through `propertyCases`; "A task with only mail is idle"; "A long turn keeps its task active"; "An active blocked task still counts as waiting"; kills the mutants "mail counts as activity", "an open running interval counts as activity", and "an idle task's hours left in the active total".
- [ ] 1.3 Checkpoint: `bun run check` on the clean committed tree.

## 2. Bottleneck entries

- [ ] 2.1 Switch the four existing rules to the active view. Commit Table B rows B1–B5 as table-driven tests first, with B2 as the control that the base rule names only intentional waiting on the same fixture. Verify (A1, B1–B5): "Old blocked tasks no longer decide the assessment"; "The stage metric is unchanged"; kills the mutant "the task count taken from all tasks".
- [ ] 2.2 Add the `idle-backlog` entry with `ageP50Hours`. Verify (A2, B1, B4, B5): "Idle backlog beside an execution bottleneck"; "Only idle tasks"; "No idle tasks"; kills the mutants "the entry present with no idle task" and "the entry marked insufficient below the floor".
- [ ] 2.3 Add the `rework` entry with `form`, both forms from the one constant. Commit rows B8–B14 before the constant is read. Verify (A3, B8–B14): "Fix time exceeds execution"; "Execution exceeds fix time"; "Equal time fires the rule"; "A thin sample is marked"; "Fix-only window"; "Fallback below one half"; kills the mutants "reviewer time in the execution form's denominator", "strictly greater instead of at least", and "the fallback used when execution has enough tasks".
- [ ] 2.4 Add properties PM1 and PM3. Verify (I1, I3): seeds `0x524c4d31` (200 cases) and `0x524c4d33` (100 cases); kills the mutants "idle tasks removed from the stage metric" and "the digest reading its own input".
- [ ] 2.5 Show the two new entry kinds in the Metrics tab's bottleneck section and the digest text; raise `METRIC_DEFINITION_VERSION` to 3. Verify (D7): a component test per entry kind; a stored version-2 snapshot renders with its own values and no new entry; a Playwright check of the section after `bun run build`.
- [ ] 2.6 Checkpoint: `bun run check` on the clean committed tree.

## 3. Loop metrics

- [ ] 3.1 Extend the metrics query with the counted flag, finding items, `supersedes_result_id`, `task_revision`, and settled check outcomes, for the loaded tasks in the read's transaction. Verify (I4): a schema snapshot test shows no new table or column; the reader's statement count on the largest existing fixture is recorded beside the base's.
- [ ] 3.2 Add `repeat_finding_share` with its uncited coverage count and drill list. Verify (A4, PM4): "The same clause fails twice"; "A new finding id on an old clause is a repeat"; "The first reviewed result cannot repeat"; "An item without a contract clause"; "An uncounted review"; seed `0x524c4d34`, 200 cases; kills the mutants "matching on the clause text", "the first reviewed result counted", and "a resolved disposition counted".
- [ ] 3.3 Add `writer_sessions_per_reviewed_task` and `reviewer_sessions_per_reviewed_task`. Verify (A4): "Three writers and two reviewers"; "One task, several reviews in the window"; "Earlier sessions count"; kills the mutant "a task entered once per review".
- [ ] 3.4 Add `unreviewed_result_share` with the `replacedAfter` breakdown. Verify (A4): "Replaced after a failed check"; "Replaced after a task revision"; "Replaced with no recorded cause"; "A reviewed result"; "A pending result"; kills the mutants "a pending result in the denominator" and "task revision preferred over a failed check"; the metrics read's duration on the largest fixture against the base, reported in the result.
- [ ] 3.5 Register the four metrics in the quality family and carry them through `team_metrics` (compact and full) and the Metrics tab. Verify (A4, D7): "A thin window"; "A report frozen before the change"; "Agents read the same values".
- [ ] 3.6 Update `docs/architecture/metrics.md` and `docs/operations/process-observability.md`: the activity definition, the two entries, the four metrics, what the repeat share cannot see, and that the export is unchanged.
- [ ] 3.7 Map every scenario of both deltas to its `// @covers` test and run `bun run check --full-properties` on the clean committed tree (V1, V2).
