// @reads: src/server/metrics/workflow/digestContent.ts, src/server/metrics/workflow/digestStore.ts, src/client/components/team/metrics/SystemDigests.tsx
// The digest is unchanged by rework-loop-metrics (task 2.5, I3), proved
// through the real scheduler: a `ProcessWorkflow` over the production
// `MetricsReader` and `RecommendationStore` composes, stores and reads
// consecutive scheduled digests (09:00 UTC, the 1d read at the due instant) with the
// recommendations and experiments held fixed. The hash, the stored content,
// and the Metrics read are asserted separately; the view's expression is the
// base's (pinned by 1.1(e), byte-identical here) and its rendering of the new
// entries is a client test (`metricsBottlenecks.test.tsx`). Controls: a
// recommendation changed with the bottlenecks fixed stores a changed digest;
// the same records through a digest callback that rebuilds the assessment
// from the stage metric (the base's) store no change where the shared read
// stores the new rule.
import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import type { ProcessMetrics } from '../../shared/processMetrics'
import { MetricsReader, readMetrics } from '../metrics/computeMetrics'
import { RecommendationStore } from '../metrics/recommendations/store'
import { assessStageBottlenecks } from '../metrics/stages/bottlenecks'
import { ProcessWorkflow } from '../metrics/workflow/processWorkflow'
import { advice, appendAssessment, seedRecommendation } from './helpers/workflowFixtures'
import { DAY, HOUR, ReworkWorld, TEAM, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

/** The scheduler starts at 08:00 on day 1; the digest of day n is due at 09:00 and composed on the tick 30 s later. */
const START = ms('08:00') + DAY
const due = (n: number) => ms('09:00') + n * DAY
const tick = (n: number) => due(n) + 30_000

/**
 * 12 tasks blocked since 4 days before DAY0, each with a completed turn at 12:00 on DAY0 and the two days after (active
 * in every digest's window, their elapsed time all dependency), `idle` tasks blocked since 35 days before DAY0 with no
 * later record, and one recommendation assessed before the first digest.
 */
function team(w: ReworkWorld, idle: number) {
  const active = Array.from({ length: 12 }, (_, i) => {
    const task = w.task(ms('00:00') - 5 * DAY, `active-${i}`)
    w.status(task.id, 'blocked', ms('00:00') - 4 * DAY)
    return task.id
  })
  for (let i = 0; i < idle; i++) {
    const task = w.task(ms('00:00') - 40 * DAY, `idle-${i}`)
    w.status(task.id, 'blocked', ms('00:00') - 35 * DAY)
  }
  for (let n = 0; n < 3; n++) for (const id of active) w.turn(id, ms('12:00') + n * DAY)
  const rec = seedRecommendation(w.db.db, TEAM, { at: iso(ms('00:00') - DAY) })
  appendAssessment(w.db.db, rec, advice('wait'), { at: iso(ms('00:00') - DAY) })
  return { active, rec }
}

/** A result and a fix delivered at its dispatch, at `at`; the fix runs on (its task stays blocked). */
function fix(w: ReworkWorld, taskId: string, at: number) {
  const result = w.result(taskId, at)
  const handoff = w.dispatch(taskId, at, 'fix', result.id)
  w.claimDeliver(handoff.messageId, at)
}

/** The real workflow over the world; `legacy` rebuilds the assessment from the read's stage metric, as the base did. */
function scheduler(w: ReworkWorld, legacy = false) {
  let now = START
  const reader = new MetricsReader(w.db.db, () => now)
  const store = new RecommendationStore(w.db.db, () => now)
  const metrics = legacy ? {
    readAt: (team: string, window: '1d', slice: null, end: number): ProcessMetrics => {
      const read = reader.readAt(team, window, slice, end)
      return { ...read, bottlenecks: assessStageBottlenecks(read.metrics.find(m => m.id === 'stage_elapsed_hours')) }
    },
  } as Pick<MetricsReader, 'readAt'> : reader
  const workflow = new ProcessWorkflow({ db: w.db.db, advice: () => store, teams: () => [TEAM], now: () => now, metrics })
  workflow.digests.startup()
  return (n: number) => {
    now = tick(n)
    workflow.digests.tick()
    const [digest] = workflow.digests.store.digests(TEAM, 1)
    expect(digest!.scheduledAt).toBe(iso(due(n)))
    return digest!
  }
}

const outcomes = (entries: Array<{ rule: string; insufficient: boolean }>) => entries.map(e => [e.rule, e.insufficient])

/** The rework world: fixes on 4 active tasks from 10:00 on day 1, on 6 more from 10:00 on day 2. */
function reworkWorld() {
  const w = new ReworkWorld()
  const { active } = team(w, 3)
  for (const id of active.slice(0, 4)) fix(w, id, ms('10:00') + DAY)
  for (const id of active.slice(4, 10)) fix(w, id, ms('10:00') + 2 * DAY)
  return w
}

// @covers: process-observations › The digest's bottleneck evidence stays rule and sufficiency › A new rule changes the digest
test('a rework entry the previous digest lacked: a changed digest, its entries stored whole; the stage-derived callback stores no change', () => {
  const w = reworkWorld()
  const at = scheduler(w)
  const first = at(1)
  expect(first.content.noChange).toBe(false)
  expect(outcomes(first.content.bottlenecks)).toEqual([['intentional-wait', false], ['idle-backlog', false]])
  const second = at(2)
  // The hash: rework's rule and sufficiency are new evidence.
  expect(second.content.noChange).toBe(false)
  expect(second.content.evidenceHash).not.toBe(first.content.evidenceHash)
  expect(second.content.unchangedFrom).toBeNull()
  // The stored content: the read's entries whole, rework with hours, share, count and form, idle backlog with its age.
  const read = readMetrics(w.db.db, TEAM, '1d', null, due(2)).bottlenecks!
  expect(second.content.bottlenecks).toEqual(read)
  expect(outcomes(second.content.bottlenecks)).toEqual([['intentional-wait', false], ['rework', true], ['idle-backlog', false]])
  const rework = second.content.bottlenecks.find(e => e.rule === 'rework')!
  expect(rework).toMatchObject({ causes: ['fix'], share: 1, tasks: 4, insufficient: true, fasterModel: 'none', form: 'execution' })
  expect(rework.hours).toBeCloseTo(4 * (due(2) - ms('10:00') - DAY) / HOUR, 9)
  const idle = second.content.bottlenecks.find(e => e.rule === 'idle-backlog')!
  expect(idle).toMatchObject({ tasks: 3, hours: 72, share: 72 / (72 + 12 * 24) })
  expect(idle.ageP50Hours).toBeCloseTo((due(2) - ms('00:00') + 40 * DAY) / HOUR, 9)
  // Recommendations held fixed: the same reference, unchanged since the first digest.
  expect(second.content.recommendations.map(r => [r.version, r.changed])).toEqual([[1, false]])
  w.close()

  // Control: the same records through a callback rebuilding the assessment from the stage metric store no change.
  const legacy = reworkWorld()
  const legacyAt = scheduler(legacy, true)
  const legacyFirst = legacyAt(1)
  expect(outcomes(legacyFirst.content.bottlenecks)).toEqual([['intentional-wait', false]])
  expect(legacyAt(2).content).toMatchObject({ noChange: true, bottlenecks: [], unchangedFrom: legacyFirst.id })
  legacy.close()
})

// @covers: process-observations › The digest's bottleneck evidence stays rule and sufficiency › Sufficiency changes the digest
test('a rework entry insufficient in one digest and sufficient in the next: a changed digest, every other outcome the same', () => {
  const w = reworkWorld()
  const at = scheduler(w)
  at(1)
  const second = at(2)
  const third = at(3)
  expect(third.content.noChange).toBe(false)
  expect(third.content.evidenceHash).not.toBe(second.content.evidenceHash)
  expect(outcomes(third.content.bottlenecks)).toEqual([['intentional-wait', false], ['rework', false], ['idle-backlog', false]])
  // Ten tasks with fix time and none with execution: the all-agent-time form, over 10.
  expect(third.content.bottlenecks.find(e => e.rule === 'rework')).toMatchObject({ tasks: 10, insufficient: false, form: 'all-agent-time' })
  expect(third.content.bottlenecks).toEqual(readMetrics(w.db.db, TEAM, '1d', null, due(3)).bottlenecks!)
  w.close()
})

// @covers: process-observations › The digest's bottleneck evidence stays rule and sufficiency › Only the backlog's size changed
test('the idle backlog grows from 43 to 45 tasks: the next digest is stored as no change; the Metrics read at its instant shows 45', () => {
  const w = new ReworkWorld()
  const { rec } = team(w, 43)
  // Two tasks created after the first digest, with no later record: idle in the second digest's window only.
  w.task(ms('12:00') + DAY, 'late-0')
  w.task(ms('13:00') + DAY, 'late-1')
  const at = scheduler(w)
  const first = at(1)
  expect(first.content.bottlenecks.find(e => e.rule === 'idle-backlog')).toMatchObject({ tasks: 43, insufficient: false })
  const second = at(2)
  // The hash: equal. The stored content: no change, no entries or recommendations, a reference to the first.
  expect(second.content.evidenceHash).toBe(first.content.evidenceHash)
  expect(second.content).toMatchObject({ noChange: true, recommendations: [], bottlenecks: [], experiments: [], unchangedFrom: first.id })
  // The Metrics read at the same instant: 45 idle tasks, their median age the older tasks'.
  const idle = readMetrics(w.db.db, TEAM, '1d', null, due(2)).bottlenecks!.find(e => e.rule === 'idle-backlog')!
  expect(idle).toMatchObject({ tasks: 45, insufficient: false })
  expect(idle.ageP50Hours).toBeCloseTo((due(2) - ms('00:00') + 40 * DAY) / HOUR, 9)

  // Control: a recommendation's new version with the bottlenecks unchanged stores a changed digest.
  appendAssessment(w.db.db, rec, advice('switch', ['codex']), { at: iso(ms('12:00') + 2 * DAY) })
  const third = at(3)
  expect(third.content.noChange).toBe(false)
  expect(third.content.recommendations.map(r => [r.version, r.changed])).toEqual([[2, true]])
  expect(outcomes(third.content.bottlenecks)).toEqual(outcomes(first.content.bottlenecks))
  w.close()
})

test('the digest content, store and view are byte-identical to the base (6f9a7aca)', () => {
  const sha = (file: string) => new Bun.CryptoHasher('sha256').update(fs.readFileSync(file)).digest('hex')
  expect({
    content: sha('src/server/metrics/workflow/digestContent.ts'),
    store: sha('src/server/metrics/workflow/digestStore.ts'),
    view: sha('src/client/components/team/metrics/SystemDigests.tsx'),
  }).toEqual({
    content: 'd2dfdda698489ad156056663a6c9daaed62586612d5568a45ebd41c126b06d26',
    store: '5cb564fa2ccd85be8ce3a54637d7862f0819b1c67887b8f18eb94b2856a8e6ed',
    view: '24a5aba863fdccc873e18ab12d8d68c0d70392be6da6a352cac6cb91eff8742b',
  })
})
