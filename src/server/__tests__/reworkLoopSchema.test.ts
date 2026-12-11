// rework-loop-metrics task 3.1 (I4, D7): the loop metrics read existing
// rows only. The ledger and result tables they read keep exactly the columns
// the base (6f9a7aca) produced, the export registry keeps exactly the base's
// families (no Prometheus series is added), and the whole-schema pin
// (`schemaBaselinePin.test.ts`) is unchanged by this change. The metrics
// load carries each result's successor link and task revision, each
// submission's ledger columns, and every structured submission's items.
import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REGISTRY } from '../metrics/export/registry'
import { schemaShape } from './fixtures/schemaShape'
import { DAY, END, HOUR, LedgerWorld, removeLedgerWorlds } from './helpers/reworkLoopLedger'
import { freshTestDatabase } from './helpers/testDatabase'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-loop-schema-'))
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
  removeLedgerWorlds()
})

/** The columns the base's own code produced for the tables the loop metrics read, in table order. */
const BASE_COLUMNS = {
  team_task_results: 'id,team_id,task_id,summary,commit_ref,diff_ref,worktree,tests,limitations,task_revision,submitted_by_kind,submitted_by_session,supersedes_result_id,accepted_by_kind,accepted_by_session,accepted_at,created_at,coverage,submitted_by_profile',
  team_task_findings: 'id,team_id,task_id,result_id,handoff_id,kind,verdict,findings,author_kind,author_session,created_at,structured,counted,contract_identity,ledger_seq,replaced_by',
  team_task_finding_items: 'id,submission_id,task_id,finding_id,item_kind,level,clause,clause_id,evidence,impact,reproduction,locus,class,reason,disposition,regressed,position,created_at',
}

/** The base's export families, sorted. */
const BASE_SERIES = ['agent_compaction_duration_seconds', 'agent_compactions_total', 'agent_context_threshold_tokens', 'agent_context_tokens',
  'agent_tokens_total', 'agent_tool_calls_total', 'agent_tool_failure_streak_length', 'agent_tool_failure_streaks_total', 'agent_turn_duration_seconds',
  'agent_turn_tokens', 'export_label_overflow_total', 'export_series', 'export_series_budget', 'limit_incidents_total', 'mail_queued',
  'measurement_definition_info', 'measurement_source_available', 'measurement_source_last_observed_timestamp_seconds',
  'observation_detail_retained_since_timestamp_seconds', 'observation_errors_total', 'observation_gap', 'observation_recording_start_timestamp_seconds',
  'observations_last_success_timestamp_seconds', 'provider_quota_fresh', 'provider_quota_observed_timestamp_seconds',
  'provider_quota_reset_timestamp_seconds', 'provider_quota_used_ratio', 'review_findings_total', 'task_acceptance_duration_seconds',
  'task_reopens_total', 'task_results_total', 'task_stage_duration_seconds', 'tasks_blocked', 'tasks_oldest_age_seconds', 'tasks_open']

test('3.1 (I4): the tables the loop metrics read keep the base\'s columns, and the export adds no series', () => {
  const db = freshTestDatabase(path.join(root, 'kawai.db'))
  const shape = schemaShape(db.db)
  for (const [table, columns] of Object.entries(BASE_COLUMNS)) {
    expect(shape.tables[table]!.columns.map(column => column.name).join(',')).toBe(columns)
  }
  expect(Object.keys(REGISTRY).sort()).toEqual(BASE_SERIES)
  db.close()
})

test('3.1: the metrics load carries successor links, task revisions, ledger columns, and structured items', async () => {
  const w = await LedgerWorld.create()
  const task = w.task(END - 2 * DAY)
  const x = await w.result(task.id, END - 10 * HOUR)
  const q = await w.review(task.id, x.id, END - 9 * HOUR, [{ level: 'P1', clause: 'A3' }, { level: 'P2', clause: 'A1' }])
  w.revise(task.id, END - 8 * HOUR)
  const s = await w.result(task.id, END - 7 * HOUR, 'dev-b')
  await w.textReview(task.id, s.id, END - 6 * HOUR, 'pass')
  const { inputs } = w.read('1d', END)
  expect(inputs.results.map(r => [r.id, r.supersedesResultId, r.taskRevision])).toEqual([[x.id, null, 1], [s.id, x.id, 2]])
  expect(inputs.findings.map(f => [f.resultId, f.structured, f.counted, f.ledgerSeq])).toEqual([[x.id, true, true, 1], [s.id, false, false, null]])
  expect(inputs.findingItems!.get(q.id)).toEqual([
    { submissionId: q.id, findingId: 'F1', itemKind: 'finding', class: 'accepted', disposition: null, clauseId: 'A3' },
    { submissionId: q.id, findingId: 'F2', itemKind: 'finding', class: 'advisory', disposition: null, clauseId: 'A1' },
  ])
  expect([...inputs.findingItems!.keys()]).toEqual([q.id])
  w.close()
})
