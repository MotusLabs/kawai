import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { decideDiagnosis, openDiagnosis } from './diagnosisTestKit'
import { createConflictMatrixWorld, openConflictMatrixCase, type ConflictMatrixCase } from './executionConflictMatrixHarness'
import { greenChecks, removeMatrixWorld, shapedReview, type MatrixWorld } from './executionMatrixHarness'

let matrix: MatrixWorld
beforeAll(async () => { matrix = await createConflictMatrixWorld() })
afterAll(() => removeMatrixWorld(matrix))

const submit = (c: ConflictMatrixCase, summary: string) => c.h.results.submit(c.h.bench.agent('dev'), c.taskId, { commit: c.head, summary })

test('M2 M4 B1 and B3: replay across failure and accounting commits charges once ahead of a later result', async () => {
  const c = await openConflictMatrixCase(matrix, 'conflict-accounting-race')
  try {
    await c.tick()
    c.script.checks = greenChecks()
    await submit(c, 'omits named base')
    const store = c.h.executions
    const setCi = store.setRoundCi.bind(store)
    const interruptFailure = spyOn(store, 'setRoundCi').mockImplementation((id, evidence, rerun) => {
      if (store.round(id)?.preReviewConflict?.kind === 'omitted-base') throw new Error('interrupted failure transaction')
      setCi(id, evidence, rerun)
    })
    try { await expect(c.tick()).rejects.toThrow('interrupted failure transaction') } finally { interruptFailure.mockRestore() }
    const failedId = c.round().id
    expect(c.round()).toMatchObject({ outcome: null, ci: null, decidedAt: null })
    expect(c.round().preReviewConflict).toBeUndefined()
    expect(c.row().fixRounds).toBe(0)
    expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'update'])
    await c.restart()

    const atomic = store.atomically.bind(store)
    let laterResult: string | null = null
    const afterFailure = spyOn(store, 'atomically').mockImplementation(<T>(write: () => T): T => {
      const result = atomic(write)
      if (laterResult === null && store.round(failedId)?.preReviewConflict?.kind === 'omitted-base') {
        // This is a newer submitted result without its round yet, exactly
        // between the failure commit and the executor's next planner pass.
        laterResult = c.h.tasks.store.results.insert({ teamId: c.matrix.world.team.teamId, taskId: c.taskId, commit: c.head,
          summary: 'submitted immediately after failure committed', diff: null, worktree: c.worktree, tests: [],
          limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'dev' },
        }).id
        c.script.initial = () => null
      }
      return result
    })
    const transition = store.transition.bind(store)
    const interruptCount = spyOn(store, 'transition').mockImplementation((...args) => {
      if (args[3].state === 'implementing' && c.round().id === failedId) throw new Error('interrupted accounting transaction')
      return transition(...args)
    })
    try { await expect(c.tick()).rejects.toThrow('interrupted accounting transaction') } finally { afterFailure.mockRestore(); interruptCount.mockRestore() }
    expect(laterResult).not.toBeNull()
    expect(c.round()).toMatchObject({ id: failedId, outcome: 'fail', preReviewConflict: { kind: 'omitted-base', namedBase: c.base } })
    expect(c.round().ci?.map(check => check.conclusion)).toEqual(['success', 'success'])
    expect(c.row().fixRounds).toBe(0)
    const correction = c.attempts().at(-1)!
    expect(correction).toMatchObject({ kind: 'fix', assignmentId: null, manifest: { answers: { roundId: failedId } } })

    await c.restart()
    await c.tick()
    expect(c.round()).toMatchObject({ resultId: laterResult, attemptId: correction.id })
    expect(store.round(failedId)?.outcome).toBe('fail')
    expect(c.row().fixRounds).toBe(1)
    expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'update', 'fix'])
    const handoffs = c.handoffs().map(entry => entry.id)
    await c.tick()
    expect(c.row().fixRounds).toBe(1)
    expect(c.handoffs().map(entry => entry.id)).toEqual(handoffs)
  } finally { c.close() }
}, 25_000)

test('rejecting the old review findings cannot re-gate a green-CI conflict failure', async () => {
  const c = await openConflictMatrixCase(matrix, 'conflict-reject-review', 2)
  try {
    c.script.initial = () => null
    c.script.checks = greenChecks()
    await c.tick()
    await shapedReview(c.h, c.executionId, c.change, 'fail', { raise: ['an existing blocker'], resolve: 0 })
    await c.tick()
    expect(c.round().blockingIds).toEqual(['F1'])

    c.script.initial = undefined
    await submit(c, 'first fix now has a proved conflict')
    await c.tick()
    expect(c.attempts().at(-1)?.kind).toBe('update')
    for (let count = 1; count <= 2; count++) {
      await submit(c, `correction ${count} omits the named base`)
      await c.tick()
    }
    const failure = c.round()
    const args = [c.h.bench.db.db, c.matrix.world.team.teamId, c.executionId, c.change] as const
    expect(openDiagnosis(args[0], c.executionId, c.change)?.roundId).toBe(failure.id)
    decideDiagnosis(...args, 'Reject F1')
    await c.tick()
    expect(c.h.tasks.store.ledger(c.taskId).find(entry => entry.id === 'F1')?.state).toBe('rejected')
    expect(c.round()).toMatchObject({ id: failure.id, outcome: 'fail', verdictFindingsId: null, blockingIds: null,
      preReviewConflict: { kind: 'omitted-base', namedBase: c.base } })
    expect(c.row()).toMatchObject({ state: 'implementing', passedAt: null, fixRounds: 0 })
    expect(c.handoffs().at(-1)?.instruction).toContain(c.base)
    expect(c.h.executions.landings(c.h.executions.execution(c.executionId)!.planId)).toEqual([])
  } finally { c.close() }
}, 20_000)
