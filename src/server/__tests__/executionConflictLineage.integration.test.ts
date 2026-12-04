import { expect, test } from 'bun:test'
import { DiagnosisStore } from '../plans/execution/diagnosisStore'
import { commitFile, CONFLICT_FILE, conflictComposition, type ConflictComposition } from './executionConflictCompositionHarness'
import { git } from './planHarness'
import { lineageRows } from './helpers/executionConflictOracles'

async function firstUpdate(fixture: ConflictComposition) {
  const base = fixture.publishBase()
  const head = commitFile(fixture.worktree, CONFLICT_FILE, 'implementation migration\n', 'implement migration')
  fixture.setPull(head)
  await fixture.submit(head)
  await fixture.runtime().idle()
  const origin = fixture.round()
  const update = fixture.attempts().at(-1)!
  expect(origin.outcome).toBe('superseded')
  expect(update).toMatchObject({ kind: 'update', manifest: { update: { base, files: [CONFLICT_FILE] } } })
  return { base, head, origin, update }
}

function integrate(fixture: ConflictComposition, base: string): string {
  git(['fetch', '-q', 'origin', fixture.baseBranch], fixture.worktree)
  expect(() => git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'merge', '--no-commit', base], fixture.worktree)).toThrow()
  expect(git(['ls-files', '-u', '--', CONFLICT_FILE], fixture.worktree)).toContain(CONFLICT_FILE)
  return commitFile(fixture.worktree, CONFLICT_FILE, 'base migration\nimplementation migration\n', 'integrate named migration')
}

async function answer(fixture: ConflictComposition, head: string, options?: Parameters<ConflictComposition['setPull']>[1]) {
  fixture.setPull(head, options)
  const result = await fixture.submit(head, 'update answer')
  await fixture.runtime().idle()
  fixture.gh.assertExpectedCalls()
  return result
}

test('L1: a first pre-review conflict on an ordinary fix still owes one no-cost update', async () => {
  const c = await conflictComposition()
  try {
    const first = commitFile(c.worktree, CONFLICT_FILE, 'implementation migration\n', 'implement migration')
    await answer(c, first, { checks: 'failing', mergeable: 'MERGEABLE' })
    expect(c.round().outcome).toBe('fail')
    expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'fix'])
    const base = c.publishBase()
    const fix = commitFile(c.worktree, 'retry.txt', 'retry\n', 'ordinary CI fix')
    await answer(c, fix)
    expect(c.round()).toMatchObject({ commitSha: fix, outcome: 'superseded', fixRound: true })
    expect(c.row().fixRounds).toBe(0)
    expect(c.attempts().at(-1)).toMatchObject({ kind: 'update', manifest: { update: { base, files: [CONFLICT_FILE] } } })
    expect(c.row().fixRounds === 0 && c.attempts().at(-1)?.kind === 'update' ? 'no-cost update' : null).toBe(lineageRows[0].decision)
  } finally { await c.close() }
}, 20_000)

// @covers: plan-execution › A proved re-conflict on an incomplete update counts as a failed fix round › An update answer omits its named base
test('L2 and M4: omitting the named base fails with separate Git evidence even when the base advances or CI passes', async () => {
  for (const checks of ['green', 'failing'] as const) {
    const c = await conflictComposition()
    try {
      const original = await firstUpdate(c)
      const base = checks === 'green' ? original.base : c.publishBase(CONFLICT_FILE, 'new base migration\n')
      const head = commitFile(c.worktree, 'incomplete.txt', 'did not integrate the migration\n', 'incomplete update')
      const result = await answer(c, head, { checks })
      const round = c.round()
      expect(round).toMatchObject({ resultId: result.id, outcome: 'fail', fixRound: true, reviewAssignmentId: null, verdictFindingsId: null,
        blockingIds: null, extra: null, preReviewConflict: {
          kind: 'omitted-base', namedBase: original.base, base, head, files: [CONFLICT_FILE],
          updateAttemptId: original.update.id, answeringAttemptId: original.update.id,
        } })
      expect(round.ci?.map(check => [check.name, check.conclusion])).toEqual(['ci', 'e2e'].map(name => [name, checks === 'green' ? 'success' : 'failure']))
      expect(c.row().fixRounds).toBe(1)
      expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'update', 'fix'])
      expect(c.attempts().at(-1)?.manifest.answers?.roundId).toBe(round.id)
      const correction = c.handoffs().at(-1)!
      const text = c.mail.get(correction.messageId!)!.body
      for (const fact of [original.base, base, head, CONFLICT_FILE]) expect(text).toContain(fact)
      expect(c.store.slot(c.world.team.teamId)).toBeNull()
      expect(c.store.effectsOf(c.executionId).some(effect => effect.kind === 'update-branch')).toBe(false)
    } finally { await c.close() }
  }
}, 30_000)

test('L2: a pause Adapt that carries the update facts still owes the named base', async () => {
  const c = await conflictComposition()
  try {
    const old = await firstUpdate(c)
    const deadline = new Date(Date.now() + 60 * 60_000).toISOString()
    const hold = c.composed().holds.place(c.bench.human, { planId: c.planId, scope: 'changes', changes: [c.change],
      deadline, rationale: 'adapt the outstanding update', commandId: 'hold-update' })
    if (!hold.ok) throw new Error(hold.message)
    if (!hold.result) throw new Error('The hold did not record a result')
    const pauses = c.composed().pauses!
    const paused = pauses.pause(c.bench.human, { planId: c.planId, holdId: hold.result.hold.id, deadline, commandId: 'pause-update' })
    if (!paused.ok) throw new Error(paused.message)
    if (!paused.result) throw new Error('The pause did not record a result')
    await c.runtime().idle()
    const adjusted = await pauses.resolve(c.bench.human, { planId: c.planId, pauseId: paused.result.pause.id, change: c.change,
      choice: 'adapt', adapt: 'Retain the requested update in the current direction', releaseHold: true,
      rationale: 'clarify the implementation', commandId: 'adapt-update' })
    if (!adjusted.ok) throw new Error(adjusted.message)
    await c.runtime().idle()
    const adapted = c.attempts().at(-1)!
    expect(adapted).toMatchObject({ kind: 'fix', manifest: { task: { revision: 2 }, answers: old.update.manifest.answers, update: old.update.manifest.update } })
    const head = commitFile(c.worktree, 'adapted.txt', 'omits the named base\n', 'adapt the requested update')
    await answer(c, head)
    expect(c.round()).toMatchObject({ outcome: 'fail', preReviewConflict: { kind: 'omitted-base', namedBase: old.base,
      updateAttemptId: old.update.id, answeringAttemptId: adapted.id } })
    expect(c.row().fixRounds).toBe(1)
    expect(c.attempts().filter(attempt => attempt.kind === 'update')).toHaveLength(1)
  } finally { await c.close() }
}, 20_000)

// @covers: plan-execution › A proved re-conflict on an incomplete update counts as a failed fix round › An integrated base is followed by a newer base conflict
test('L3: a strict descendant of an integrated base permits a new no-cost update', async () => {
  const c = await conflictComposition()
  try {
    const old = await firstUpdate(c)
    const head = integrate(c, old.base)
    const newer = c.publishBase(CONFLICT_FILE, 'base migration revised\n')
    expect(git(['merge-base', head, old.base], c.worktree).trim()).toBe(old.base)
    expect(newer).not.toBe(old.base)
    const result = await answer(c, head, { checks: 'green' })
    expect(c.round()).toMatchObject({ resultId: result.id, outcome: 'superseded', fixRound: true, reviewAssignmentId: null })
    expect(c.row().fixRounds).toBe(0)
    expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'update', 'update'])
    expect(c.attempts().at(-1)?.manifest.update).toEqual({ base: newer, files: [CONFLICT_FILE] })
  } finally { await c.close() }
}, 20_000)

// @covers: plan-landing › A pre-review PR conflict is confirmed for the pinned round › An update answer's lineage cannot be proved
test('L4 and L5: unrelated base, unreadable ancestry and missing lineage keep the original CI deadline', async () => {
  for (const variant of ['unrelated-base', 'unreadable-ancestry', 'missing-lineage'] as const) {
    const c = await conflictComposition()
    try {
      const old = await firstUpdate(c)
      const head = integrate(c, old.base)
      if (variant === 'unrelated-base') {
        git(['checkout', '-qb', 'fixture-rewrite', c.startBase], c.world.repo)
        const base = commitFile(c.world.repo, CONFLICT_FILE, 'unrelated base migration\n', 'rewritten base')
        git(['push', '-q', 'origin', 'HEAD:refs/heads/fixture-rewrite'], c.world.repo)
        git(['update-ref', 'refs/heads/master', base, old.base], c.origin)
        expect(git(['merge-base', base, old.base], c.world.repo).trim()).toBe(c.startBase)
      } else {
        c.publishBase(CONFLICT_FILE, 'base migration revised\n')
      }
      await answer(c, head, { mergeable: 'UNKNOWN' })
      const current = c.round()
      const db = c.bench.db.db
      if (variant === 'unreadable-ancestry') {
        const missing = 'b'.repeat(40)
        db.prepare("UPDATE plan_execution_rounds SET extra_json = json_set(extra_json, '$.preReviewConflict.base', ?) WHERE id = ?").run(missing, old.origin.id)
        db.prepare("UPDATE plan_execution_attempts SET manifest_json = json_set(manifest_json, '$.update.base', ?) WHERE id = ?").run(missing, old.update.id)
      }
      if (variant === 'missing-lineage') {
        db.prepare("UPDATE plan_execution_attempts SET manifest_json = json_set(manifest_json, '$.answers.roundId', ?) WHERE id = ?").run('round-missing', current.attemptId)
      }
      const opened = new Date(Date.now() - 31 * 60_000).toISOString()
      c.store.reopenRoundWindow(current.id, opened)
      c.setPull(head)
      await c.wake()
      expect(c.row()).toMatchObject({ stopReason: 'ci-missing', fixRounds: 0 })
      expect(c.round()).toMatchObject({ id: current.id, ciWindowFrom: opened, outcome: null })
      expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'update'])
      c.gh.assertExpectedCalls()
    } finally { await c.close() }
  }
}, 40_000)

// @covers: plan-execution › A proved re-conflict on an incomplete update counts as a failed fix round › Repeated omissions reach the backstop
test('B1–B3: corrections retain the named base and replay at the limit leaves one diagnosis', async () => {
  const c = await conflictComposition({ limit: 2 })
  try {
    const old = await firstUpdate(c)
    const first = commitFile(c.worktree, 'partial.txt', 'first\n', 'first incomplete update')
    await answer(c, first, { checks: 'green' })
    expect(c.row().fixRounds).toBe(1)
    expect(c.attempts().map(entry => entry.kind)).toEqual(['implement', 'update', 'fix'])
    const second = commitFile(c.worktree, 'partial.txt', 'second\n', 'second incomplete update')
    await answer(c, second, { mergeable: 'UNKNOWN' })
    const pending = c.round()
    await c.tasks.amend(c.bench.human, c.taskId, { direction: 'clarify the correction before its next result' })
    await c.wake()
    expect(c.round()).toMatchObject({ id: pending.id, outcome: 'superseded' })
    expect(c.attempts().at(-1)).toMatchObject({ kind: 'fix', manifest: { task: { revision: 2 }, answers: { roundId: pending.id } } })
    await answer(c, second, { checks: 'green' })
    const diagnoses = new DiagnosisStore(c.bench.db.db)
    const round = c.round()
    const findings = diagnoses.ofChange(c.executionId, c.change)
    expect(findings.map(entry => [entry.roundId, entry.signals])).toEqual([[round.id, [{ kind: 'backstop', count: 2, limit: 2 }]]])
    expect(round.preReviewConflict).toMatchObject({ namedBase: old.base, updateAttemptId: old.update.id, answeringAttemptId: c.attempts().at(-1)!.id })
    expect(c.row()).toMatchObject({ step: 'diagnosing', fixRounds: 2 })
    const handoffs = c.handoffs().map(assignment => assignment.id)
    await c.restart()
    await c.wake()
    expect(c.handoffs().map(assignment => assignment.id)).toEqual(handoffs)
    expect(diagnoses.ofChange(c.executionId, c.change).map(entry => entry.id)).toEqual(findings.map(entry => entry.id))
    expect(c.row().fixRounds).toBe(2)
  } finally { await c.close() }
}, 30_000)
