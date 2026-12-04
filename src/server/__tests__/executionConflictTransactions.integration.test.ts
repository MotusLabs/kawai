import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import type { ActiveHold } from '../../shared/planRevisionControl'
import { mergeTree } from '../plans/landing/gitRemote'
import { createConflictMatrixWorld, openConflictMatrixCase, type ConflictMatrixCase } from './executionConflictMatrixHarness'
import { removeMatrixWorld, submitWork, type MatrixWorld } from './executionMatrixHarness'

let matrix: MatrixWorld
beforeAll(async () => { matrix = await createConflictMatrixWorld() })
afterAll(() => removeMatrixWorld(matrix))

function latch() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function withCase(name: string, run: (fixture: ConflictMatrixCase) => Promise<void>): Promise<void> {
  const fixture = await openConflictMatrixCase(matrix, name)
  try { await run(fixture) } finally { fixture.close() }
}

const held: ActiveHold[] = [{ id: 'hold-fixture', scope: 'plan', changes: [] }]
const noConflict = () => null
const updateAttempts = (c: ConflictMatrixCase) => c.attempts().filter(attempt => attempt.kind === 'update')

// @covers: plan-execution › A pre-review conflict records one durable update attempt › A newer result arrives during the conflict check
test('M1: a result, revision, task close or Stop wins during the proof read', async () => {
  for (const change of ['result', 'revision', 'close', 'stop'] as const) {
    await withCase(`race-${change}`, async c => {
      const reached = latch(), resume = latch()
      c.script.predict = async (...args) => {
        const prediction = await mergeTree(...args)
        reached.release()
        await resume.wait
        return prediction
      }
      const tick = c.tick()
      try {
        await Promise.race([reached.wait, tick.then(() => { throw new Error('proof was not attempted') })])
        // Later passes have an independent observation. The suspended proof
        // still belongs to the older head even if the new result is in SQL.
        c.script.initial = noConflict
        if (change === 'result') await submitWork(c.h, c.executionId, c.change, 'followup.txt', 'new result\n')
        if (change === 'revision') await c.h.tasks.amend(c.h.bench.human, c.taskId, { direction: 'new direction', rationale: 'revision raced the proof' })
        if (change === 'close') await c.h.tasks.setStatus(c.h.bench.human, c.taskId, 'done')
        if (change === 'stop') {
          const stopped = await c.h.service.stop(c.h.bench.human, { executionId: c.executionId, reason: 'owner stopped', commandId: 'race-stop' })
          expect(stopped.ok).toBe(true)
        }
      } finally {
        resume.release()
        await tick
      }
      expect(c.h.executions.round(c.original.id)?.preReviewConflict).toBeUndefined()
      expect(updateAttempts(c)).toEqual([])
      if (change === 'result') {
        expect(c.round().id).not.toBe(c.original.id)
        expect(c.round().resultId).toBe(c.h.tasks.store.results.listByTask(c.taskId)[0]!.id)
      }
      if (change === 'revision') expect(c.attempts().at(-1)?.manifest.task.revision).toBe(2)
      if (change === 'close') expect(c.row().stopReason).toBe('task-closed')
      if (change === 'stop') expect(c.h.executions.execution(c.executionId)?.state).toBe('finished')
    })
  }
}, 35_000)

test('M2 and R1: interrupted or refused mints leave the open round and effects intact for a fresh proof', async () => {
  for (const mode of ['interrupted', 'refused'] as const) {
    await withCase(`mint-${mode}`, async c => {
      c.h.clock.now += 31 * 60_000
      const store = c.h.executions
      const extra = store.insertEffect({ executionId: c.executionId, change: c.change, roundId: c.original.id,
        kind: 'push', effectKey: `${c.executionId}:test-push`, command: { cwd: c.worktree, branch: c.branch, commit: c.head } })
      store.scheduleEffectRetry(extra.id, new Date(c.h.clock.now + 60_000).toISOString(), 'retry due later')
      const transition = store.transition.bind(store)
      const move = spyOn(store, 'transition').mockImplementation((executionId, change, guard, patch) => {
        if (mode === 'interrupted' && store.round(c.original.id)?.preReviewConflict?.kind === 'update') {
          throw new Error('interrupted after writing the supersession and owed attempt')
        }
        return transition(executionId, change, guard, patch)
      })
      const revision = c.h.bench.plans.revision.bind(c.h.bench.plans)
      const route = spyOn(c.h.bench.plans, 'revision').mockImplementation((id, number) => {
        const current = revision(id, number)
        return mode === 'refused' && current !== null && store.db.inTransaction
          ? { ...current, content: { ...current.content, changes: [] } }
          : current
      })
      try {
        if (mode === 'interrupted') await expect(c.tick()).rejects.toThrow('interrupted after writing')
        else await c.tick()
        expect(store.round(c.original.id)).toMatchObject({ outcome: null, decidedAt: null })
        expect(store.round(c.original.id)?.preReviewConflict).toBeUndefined()
        expect(store.effect(extra.id)?.state).toBe('pending')
        expect(updateAttempts(c)).toEqual([])
        expect(c.row().stopReason).toBeNull()
        expect(c.handoffs()).toEqual([])
      } finally { move.mockRestore(); route.mockRestore() }
      await c.restart()
      await c.tick()
      expect(c.calls.filter(([kind]) => kind === 'mergeability')).toHaveLength(2)
      expect(c.round().outcome).toBe('superseded')
      expect(store.effect(extra.id)?.state).toBe('cancelled')
      expect(updateAttempts(c)).toHaveLength(1)
      expect(c.handoffs()).toHaveLength(1)
      expect(c.row().fixRounds).toBe(0)
      expect(store.slot(c.matrix.world.team.teamId)).toBeNull()
    })
  }
}, 20_000)

test('H4: proof on the last planner pass sends the update on that tick', async () => {
  await withCase('last-ci-pass', async c => {
    let actionReads = 0
    Object.defineProperty(c.script, 'actionsUnavailable', { get: () => ++actionReads < 10 })
    await c.tick()
    expect(actionReads).toBe(10)
    expect(c.calls.filter(([kind]) => kind === 'mergeability')).toHaveLength(1)
    expect(c.round().outcome).toBe('superseded')
    expect(c.handoffs()).toHaveLength(1)
    expect(updateAttempts(c)[0]?.assignmentId).toBe(c.handoffs()[0]!.id)
  })
})

// @covers: plan-execution › A pre-review conflict records one durable update attempt › An update is owed under a hold
test('H2 and H4: the live gate covers an owed update after the planner read and release sends it once', async () => {
  await withCase('late-gate', async c => {
    let covered = false
    await c.restart({ holds: { active: () => covered ? held : [], openTargets: () => [] } })
    c.script.predict = async (...args) => {
      const prediction = await mergeTree(...args)
      covered = true
      return prediction
    }
    await c.tick()
    const update = updateAttempts(c)[0]!
    expect(c.round().outcome).toBe('superseded')
    expect(update.assignmentId).toBeNull()
    expect(c.handoffs()).toEqual([])
    covered = false
    await c.tick()
    await c.tick()
    expect(updateAttempts(c)).toHaveLength(1)
    expect(c.handoffs().map(entry => entry.id)).toEqual([updateAttempts(c)[0]!.assignmentId!])
    expect(c.handoffs()[0]?.instruction).toContain(c.base)
    expect(c.handoffs()[0]?.instruction).toContain(c.file)
  })
})

test('H1 and H5: a later result invalidates an owed send, and a refused live send stops without mail', async () => {
  await withCase('owed-answered', async c => {
    let covered = true
    await c.restart({ holds: { active: () => covered ? held : [], openTargets: () => [] } })
    await c.tick()
    expect(updateAttempts(c)[0]?.assignmentId).toBeNull()
    c.script.initial = noConflict
    const newer = await submitWork(c.h, c.executionId, c.change, 'later.txt', 'later result\n')
    covered = false
    await c.tick()
    expect(c.round()).toMatchObject({ commitSha: newer, outcome: null })
    expect(c.handoffs()).toEqual([])
    expect(updateAttempts(c)[0]?.assignmentId).toBeNull()
  })
  await withCase('owed-refused', async c => {
    const refused = spyOn(c.h.assignments, 'dispatchWithin').mockImplementation(() => { throw new Error('fixture refuses update handoff') })
    try { await c.tick() } finally { refused.mockRestore() }
    expect(c.row()).toMatchObject({ state: 'stopped', stopReason: 'instruction-failed', stopDetail: { message: expect.stringContaining('fixture refuses update handoff') } })
    expect(updateAttempts(c)[0]?.assignmentId).toBeNull()
    expect(c.handoffs()).toEqual([])
  })
}, 20_000)
