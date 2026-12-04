// Experiments (process-workflow-observability D6, 8.1–8.3, Table X): a
// human-recorded comparison with scope, guardrails and stopping criteria,
// whose members are this team's assignments and starts linked explicitly;
// recording, stopping or completing touches no chat (I1); outcomes are
// observational and undetermined below the sample; compaction suggestions
// read actual loaded thresholds and post-compaction sizes and claim nothing
// without them. One fixture follows a human-recorded threshold change
// through acceptance and a later rework (8.4).
import { expect, test } from 'bun:test'
import { ExperimentService } from '../metrics/workflow/experiments'
import { compactionSuggestion } from '../metrics/workflow/compactionSuggestion'
import { effectCounts, seedRecommendation } from './helpers/workflowFixtures'
import { END, Seed, TEAM } from './metricsSeed'

const OTHER = '/other/.git'
const definition = (extra: Record<string, unknown> = {}) => ({
  title: 'Lower compaction threshold', kind: 'compaction', hypothesis: 'A lower threshold avoids exhaustion and accepts sooner.',
  baseline: { label: 'current', settings: { autoCompactWindow: 200000 } }, treatment: { label: 'lower', settings: { autoCompactWindow: 150000 } },
  scope: { groups: ['devs'] }, guardrails: { minFirstPassYield: 0.5 }, stopping: { maxDays: 14 }, ...extra,
})

function setup() {
  const s = new Seed()
  const experiments = new ExperimentService(s.db, { now: () => END })
  const count = (table: string) => (s.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c
  return { s, experiments, count }
}

/** `n` tasks per arm, each accepted `hours` after creation, submitted by the arm's session after its start. */
function arms(s: Seed, experiments: ExperimentService, id: string, n: number, hours: { baseline: number; treatment: number }) {
  for (const arm of ['baseline', 'treatment'] as const) {
    const session = `chat-${arm}`
    const start = s.start(session, 300)
    experiments.command(TEAM, { action: 'link', experimentId: id, arm, targetKind: 'start', targetId: start, commandId: `link-${arm}` })
    for (let i = 0; i < n; i++) {
      const task = s.task(`${arm}-${i}`, 200 - i)
      s.result(task, session, 200 - i - hours[arm] + 0.5, { acceptedHoursAgo: 200 - i - hours[arm] })
    }
  }
}

// | id | input | → result |
test('Table X X-1: create with members of another team → refused', () => {
  const { s, experiments, count } = setup()
  const foreignTask = s.task('t-other', 10, 'open', OTHER)
  expect(() => experiments.command(TEAM, { action: 'record', definition: definition({ scope: { taskIds: [foreignTask] } }), commandId: 'r1' }))
    .toThrow(`Unknown task of this team: ${foreignTask}.`)
  const { outcome } = experiments.command(TEAM, { action: 'record', definition: definition(), commandId: 'r2' })
  const foreignStart = s.start('chat-x', 5, { team: OTHER })
  expect(() => experiments.command(TEAM, { action: 'link', experimentId: outcome.experimentId, arm: 'treatment', targetKind: 'start', targetId: foreignStart, commandId: 'l1' }))
    .toThrow(`Unknown start of this team: ${foreignStart}.`)
  expect(() => experiments.command(OTHER, { action: 'stop', experimentId: outcome.experimentId, commandId: 's1' })).toThrow('Unknown experiment')
  expect([count('process_experiments'), count('process_experiment_members')]).toEqual([1, 0])
  expect(s.db.prepare(`SELECT command_id FROM process_commands WHERE kind = 'experiment'`).all()).toEqual([{ command_id: 'r2' }])
  s.db.close()
})

test('Table X X-2: create/stop/complete → no chat started, switched, compacted, or interrupted', () => {
  const { s, experiments } = setup()
  const before = effectCounts(s.db)
  const observations = s.db.prepare('SELECT COUNT(*) AS c FROM process_observations').get()
  const a = experiments.command(TEAM, { action: 'record', definition: definition(), commandId: 'r1' }).outcome.experimentId
  experiments.command(TEAM, { action: 'stop', experimentId: a, commandId: 's1' })
  const b = experiments.command(TEAM, { action: 'record', definition: definition({ kind: 'model' }), commandId: 'r2' }).outcome.experimentId
  experiments.command(TEAM, { action: 'complete', experimentId: b, commandId: 'c1' })
  expect(effectCounts(s.db)).toEqual(before)
  expect(s.db.prepare('SELECT COUNT(*) AS c FROM process_observations').get()).toEqual(observations)
  expect(experiments.get(TEAM, a)!.history.map(h => h.state)).toEqual(['recorded', 'stopped'])
  expect(() => experiments.command(TEAM, { action: 'revise', experimentId: a, definition: definition(), commandId: 'v1' })).toThrow('is stopped; it can no longer change')
  s.db.close()
})

test('Table X X-3: 7 accepted tasks per arm → comparison undetermined', () => {
  const { s, experiments } = setup()
  const id = experiments.command(TEAM, { action: 'record', definition: definition(), commandId: 'r1' }).outcome.experimentId
  arms(s, experiments, id, 7, { baseline: 10, treatment: 2 })
  const { outcome } = experiments.get(TEAM, id)!
  expect(outcome).toMatchObject({ observational: true, verdict: 'undetermined' })
  expect(outcome.arms.map(a => [a.arm, a.accepted, a.acceptanceHoursP50])).toEqual([['baseline', 7, 10], ['treatment', 7, 2]])
  expect(outcome.reason).toContain('each arm needs 10')
  s.db.close()
})

test('Table X X-4: missing compaction post size → cannot establish a measured optimum', () => {
  const { s } = setup()
  const record = (kind: string, data: object, n: number) => s.db.prepare(`INSERT INTO process_observations (source_key, kind, observed_at, recorded_at, version, team_id, data)
    VALUES (?, ?, ?, ?, 1, ?, ?)`).run(`${kind}:${n}`, kind, '2026-10-16T00:00:00.000Z', '2026-10-16T00:00:00.000Z', TEAM, JSON.stringify(data))
  record('compaction', { trigger: 'auto', preTokens: 190000 }, 1)
  record('context', { usedTokens: 1, thresholdTokens: 200000, thresholdSource: 'catalog' }, 2)
  const suggestion = compactionSuggestion(s.db, TEAM)
  expect(suggestion).toMatchObject({ measured: false, compactions: 1, medianPostTokens: null, thresholds: [{ tokens: 200000, source: 'catalog', count: 1 }] })
  expect(suggestion.advice).toContain('no measured optimum can be established')
  s.db.close()
})

// @covers: process-recommendations › Outcomes distinguish observations from causal claims › Small compaction sample
test('three accepted tasks on a new threshold are visible but establish no optimum', () => {
  const { s, experiments } = setup()
  const id = experiments.command(TEAM, { action: 'record', definition: definition(), commandId: 'r1' }).outcome.experimentId
  arms(s, experiments, id, 3, { baseline: 8, treatment: 3 })
  const { outcome } = experiments.get(TEAM, id)!
  expect(outcome.verdict).toBe('undetermined')
  expect(outcome.arms.find(a => a.arm === 'treatment')).toMatchObject({ accepted: 3, acceptanceHoursP50: 3 })
  s.db.close()
})

// @covers: process-recommendations › Experiments require an explicit human scope › Compaction experiment proposed
test('after exhaustion advice, the human records a bounded comparison and Kawai waits for authorized configuration and work', () => {
  const { s, experiments } = setup()
  const rec = seedRecommendation(s.db, TEAM)
  const before = effectCounts(s.db)
  const id = experiments.command(TEAM, { action: 'record', definition: definition(), recommendationId: rec, commandId: 'r1' }).outcome.experimentId
  const exp = experiments.get(TEAM, id)!
  expect(exp).toMatchObject({ state: 'recorded', recommendationId: rec, members: [], definition: { kind: 'compaction', objective: 'acceptance-time',
    stopping: { maxDays: 14, minAcceptedPerArm: 10 }, guardrails: { minFirstPassYield: 0.5, maxTokensPerAcceptedTask: null } } })
  expect(exp.outcome.arms.map(a => a.accepted)).toEqual([0, 0])
  expect(effectCounts(s.db)).toEqual(before)
  expect(() => experiments.command(TEAM, { action: 'record', definition: definition({ scope: {} }), commandId: 'r2' })).toThrow('Name the scope')
  expect(() => experiments.command(TEAM, { action: 'record', definition: definition({ kind: 'routing' }), commandId: 'r3' })).toThrow('kind must be model or compaction')
  s.db.close()
})

test('a human-recorded threshold change is tracked through acceptance and a later rework revises its quality evidence (8.4)', () => {
  const { s, experiments } = setup()
  const id = experiments.command(TEAM, { action: 'record', definition: definition(), commandId: 'r1' }).outcome.experimentId
  const start = s.start('chat-lower', 100)
  experiments.command(TEAM, { action: 'link', experimentId: id, arm: 'treatment', targetKind: 'start', targetId: start, commandId: 'l1' })
  const task = s.task('t-threshold', 90)
  const result = s.result(task, 'chat-lower', 80, { acceptedHoursAgo: 78 })
  s.finding(task, result, 'chat-rev', 'pass', 79)
  s.usage('chat-lower', 85, 4000, { taskId: task })
  const accepted = experiments.get(TEAM, id)!.outcome.arms.find(a => a.arm === 'treatment')!
  expect(accepted).toMatchObject({ accepted: 1, acceptanceHoursP50: 12, firstPassYield: 1, fixIterations: 0, tokensPerAcceptedTask: 4000, reopened: 0 })
  s.status(task, 'done', 'open', 20)
  s.result(task, 'chat-lower', 10)
  const reworked = experiments.get(TEAM, id)!.outcome.arms.find(a => a.arm === 'treatment')!
  expect(reworked).toMatchObject({ accepted: 1, reopened: 1 })
  s.db.close()
})
