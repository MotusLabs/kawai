import { expect, spyOn, test } from 'bun:test'
import { commitFile, CONFLICT_FILE, conflictComposition, isPrRead, type ConflictComposition } from './executionConflictCompositionHarness'

const deadline = () => new Date(Date.now() + 60 * 60_000).toISOString()

function place(fixture: ConflictComposition, scope: 'plan' | 'changes' = 'plan') {
  const result = fixture.composed().holds.place(fixture.bench.human, {
    planId: fixture.planId, scope, ...(scope === 'changes' ? { changes: [fixture.change] } : {}),
    deadline: deadline(), rationale: 'defer the handoff', cites: null, commandId: 'hold-conflict',
  })
  if (!result.ok) throw new Error(result.message)
  return result.result!.hold.id
}

function release(fixture: ConflictComposition, holdId: string): void {
  const result = fixture.composed().holds.release(fixture.bench.human, {
    planId: fixture.planId, holdId, reason: 'resume the handoff', commandId: 'release-conflict',
  })
  if (!result.ok) throw new Error(result.message)
}

async function pendingConflict(c: ConflictComposition) {
  const head = commitFile(c.worktree, CONFLICT_FILE, 'implementation migration\n', 'implement migration')
  c.setPull(head, { mergeable: 'MERGEABLE' })
  await c.submit(head)
  await c.runtime().idle()
  const base = c.publishBase()
  c.setPull(head)
  return { head, base, round: c.round() }
}

// @covers: plan-execution › A pre-review conflict records one durable update attempt › Restart around the conflict decision or handoff
test('R1–R3 and H3: a full runtime boot replans the uncommitted boundary and never re-sends a committed handoff', async () => {
  for (const boundary of ['mint', 'send', 'committed'] as const) {
    const c = await conflictComposition()
    try {
      const conflict = await pendingConflict(c)
      const transition = c.store.transition.bind(c.store)
      const stamp = c.store.setAttemptAssignment.bind(c.store)
      const stoppedMint = spyOn(c.store, 'transition').mockImplementation((...args) => {
        if (boundary === 'mint' && c.round().preReviewConflict?.kind === 'update') throw new Error('interrupted mint')
        return transition(...args)
      })
      const stoppedSend = spyOn(c.store, 'setAttemptAssignment').mockImplementation((attemptId, assignmentId) => {
        if (boundary === 'send') throw new Error('interrupted send')
        stamp(attemptId, assignmentId)
      })
      const announced: string[] = []
      const off = c.mail.subscribeEnqueued(message => { if (message.taskId === c.taskId && message.toKind === 'group') announced.push(message.id) })
      try { await c.wake() } finally { stoppedSend.mockRestore(); stoppedMint.mockRestore(); off() }
      expect(c.round().outcome).toBe(boundary === 'mint' ? null : 'superseded')
      expect(c.attempts()).toHaveLength(boundary === 'mint' ? 1 : 2)
      expect(c.handoffs()).toHaveLength(boundary === 'committed' ? 1 : 0)
      expect(announced).toHaveLength(boundary === 'committed' ? 1 : 0)
      const initialAttempt = c.attempts().at(-1)!
      if (boundary === 'send') expect(initialAttempt.assignmentId).toBeNull()
      c.gh.assertExpectedCalls()

      const calls = c.gh.calls().length
      await c.restart()
      await c.wake()
      const stored = c.attempts()[1]!
      expect(c.round()).toMatchObject({ id: conflict.round.id, outcome: 'superseded' })
      expect(c.attempts()).toHaveLength(2)
      expect(stored.manifest.update).toEqual({ base: conflict.base, files: [CONFLICT_FILE] })
      if (boundary !== 'mint') expect(stored.id).toBe(initialAttempt.id)
      if (boundary === 'committed') expect(stored.assignmentId).toBe(initialAttempt.assignmentId)
      expect(c.handoffs().map(entry => entry.id)).toEqual([stored.assignmentId!])
      expect(c.gh.calls().slice(calls).filter(isPrRead)).toHaveLength(boundary === 'mint' ? 2 : 0)
    } finally { await c.close() }
  }
}, 35_000)

test('H6 and R2: release after boot sends only the current-revision owed update with the original proof', async () => {
  const c = await conflictComposition()
  try {
    const holdId = place(c)
    await c.runtime().idle()
    const { base, round } = await pendingConflict(c)
    await c.wake()
    const original = c.attempts().at(-1)!
    expect(original).toMatchObject({ kind: 'update', assignmentId: null, manifest: { task: { revision: 1 } } })
    await c.tasks.amend(c.bench.human, c.taskId, { direction: 'same conflict update under revised direction' })
    await c.restart()
    expect(c.attempts()).toHaveLength(2)
    expect(c.handoffs()).toEqual([])
    release(c, holdId)
    await c.runtime().idle()
    const successor = c.attempts().at(-1)!
    expect(successor).toMatchObject({ kind: 'update', manifest: { task: { revision: 2 }, answers: { roundId: round.id }, update: { base, files: [CONFLICT_FILE] } } })
    expect(successor.id).not.toBe(original.id)
    expect(c.attempts()[1]?.assignmentId).toBeNull()
    expect(c.handoffs().map(entry => entry.id)).toEqual([successor.assignmentId!])
    await c.restart()
    expect(c.handoffs()).toHaveLength(1)
  } finally { await c.close() }
}, 20_000)

test('pause Restart cannot resume conflict polling on a round from the prior attempt', async () => {
  const c = await conflictComposition()
  try {
    const holdId = place(c, 'changes')
    const pauses = c.composed().pauses!
    const paused = pauses.pause(c.bench.human, { planId: c.planId, holdId, deadline: deadline(), commandId: 'pause-conflict' })
    if (!paused.ok) throw new Error(paused.message)
    await c.runtime().idle()
    const { head, round } = await pendingConflict(c)
    // Keep the newly possible conflict from deciding during the resolution's wake.
    c.setPull(head, { mergeable: 'MERGEABLE' })
    const restarted = await pauses.resolve(c.bench.human, { planId: c.planId, pauseId: paused.result!.pause.id,
      change: c.change, choice: 'restart', releaseHold: true, rationale: 'replace paused attempt', commandId: 'restart-conflict' })
    if (!restarted.ok) throw new Error(restarted.message)
    await c.runtime().idle()
    expect(c.row().state).toBe('gating')
    expect(c.round()).toMatchObject({ id: round.id, outcome: null })
    expect(c.attempts().at(-1)?.id).not.toBe(round.attemptId)
    const before = c.gh.calls().length
    c.setPull(head)
    await c.wake()
    expect(c.store.round(round.id)?.preReviewConflict).toBeUndefined()
    expect(c.attempts().filter(attempt => attempt.kind === 'update')).toEqual([])
    expect(c.gh.calls().slice(before).filter(isPrRead)).toEqual([])
  } finally { await c.close() }
}, 20_000)
