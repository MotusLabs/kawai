import { expect, test } from 'bun:test'
import { StallAlertStore } from '../plans/supervision/stallAlertStore'
import { commitFile, CONFLICT_FILE, conflictComposition } from './executionConflictCompositionHarness'
import { git } from './planHarness'
import { structuredReview } from './structuredReview'

// @covers: plan-execution › Each result is gated as one round › Kawai pushes, not the implementer
// @covers: plan-execution › Each result is gated as one round › A confirmed pre-review conflict supersedes the round
// @covers: plan-landing › A conflicting base merge returns the change as an update attempt › A conflicting PR has no checks before review
// @covers: plan-landing › A conflicting base merge returns the change as an update attempt › An update is reviewed again
test('P1 M3 H4: PR #474 with empty CI returns one update and reviews the resolved result on fresh CI', async () => {
  const fixture = await conflictComposition()
  const { bench, store, mail, world, worktree, taskId, planId, executionId, branch } = fixture
  try {
    const head = commitFile(worktree, CONFLICT_FILE, 'workspace migration\n', 'implement workspace redesign')
    fixture.setPull(head, fixture.startBase, { mergeable: 'MERGEABLE' })
    const first = await fixture.submit(head)
    await fixture.runtime().idle()
    fixture.gh.assertExpectedCalls()
    expect(fixture.row()).toMatchObject({ prNumber: 474, stopReason: null })
    expect(fixture.round()).toMatchObject({ outcome: null, ci: [], reviewAssignmentId: null })

    const base = fixture.publishBase()
    const earlierCalls = fixture.gh.calls().length
    fixture.setPull(head, base)
    await fixture.wake()

    const oldRound = fixture.round()
    expect(fixture.originHead(branch)).toBe(head)
    expect(fixture.row()).toMatchObject({ prNumber: 474, prOpenedByKawai: false, state: 'gating', step: null, passedAt: null, fixRounds: 0, stopReason: null })
    expect(oldRound).toMatchObject({ number: 1, resultId: first.id, commitSha: head, outcome: 'superseded', ci: [], reviewAssignmentId: null, verdictFindingsId: null })
    expect(Date.now() - Date.parse(oldRound.ciWindowFrom!)).toBeLessThan(30 * 60_000)
    expect(fixture.attempts().map(attempt => attempt.kind)).toEqual(['implement', 'update'])
    const update = fixture.attempts()[1]!
    expect(update.manifest).toMatchObject({ answers: { roundId: oldRound.id, resultId: first.id }, update: { base, files: [CONFLICT_FILE] } })
    const [handoff] = fixture.handoffs()
    expect(fixture.handoffs()).toHaveLength(1)
    expect(handoff).toMatchObject({ id: update.assignmentId, targetId: 'middle-devs', handoffKind: 'fix', resultId: first.id })
    expect(mail.get(handoff!.messageId!)).toMatchObject({ toKind: 'group', toId: 'middle-devs', body: expect.stringContaining(base) })
    expect(mail.get(handoff!.messageId!)?.body).toContain(CONFLICT_FILE)
    expect(fixture.gh.calls().slice(earlierCalls).filter(args => args[0] === 'pr' && args[1] === 'view')).toHaveLength(2)
    expect(store.slot(world.team.teamId)).toBeNull()
    expect(store.effectsOf(executionId).map(effect => effect.kind)).toEqual(['provision', 'push', 'open-pr'])
    expect(store.landings(planId)).toEqual([])
    expect(new StallAlertStore(bench.db.db).ofPlan(world.team.teamId, planId)).toEqual([])
    expect(bench.plans.events(planId).map(event => event.kind)).not.toContain('change-retried')
    await fixture.wake()
    await fixture.wake()
    expect(fixture.handoffs().map(assignment => assignment.id)).toEqual([handoff!.id])

    // Merge the exact base in the change's worktree. The resolved result
    // must first wait on its own CI on the same PR, then ask for review.
    git(['fetch', '-q', 'origin', 'master'], worktree)
    expect(() => git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'merge', '--no-commit', base], worktree)).toThrow()
    expect(git(['ls-files', '-u', '--', CONFLICT_FILE], worktree)).toContain(CONFLICT_FILE)
    const resolved = commitFile(worktree, CONFLICT_FILE, 'base migration\nworkspace migration\n', 'resolve the workspace migration')
    expect(git(['rev-parse', `${resolved}^2`], worktree).trim()).toBe(base)
    fixture.setPull(resolved, base, { mergeable: 'MERGEABLE' })
    const answer = await fixture.submit(resolved, 'resolved the conflict')
    await fixture.runtime().idle()
    expect(fixture.originHead(branch)).toBe(resolved)
    expect(fixture.row()).toMatchObject({ prNumber: 474, step: null, passedAt: null })
    expect(fixture.round()).toMatchObject({ number: 2, resultId: answer.id, commitSha: resolved, outcome: null, fixRound: true,
      attemptId: update.id, carriedFrom: null, ci: [], reviewAssignmentId: null, verdictFindingsId: null })

    fixture.setPull(resolved, base, { mergeable: 'MERGEABLE', checks: 'green' })
    await fixture.wake()
    const current = fixture.round()
    expect(fixture.row()).toMatchObject({ state: 'gating', step: 'reviewing', stopReason: null, stopDetail: null })
    expect(current).toMatchObject({ outcome: null, ci: [expect.objectContaining({ conclusion: 'success' }), expect.objectContaining({ conclusion: 'success' })], verdictFindingsId: null })
    expect(typeof current.reviewAssignmentId).toBe('string')
    const review = fixture.tasks.store.assignmentsOf(taskId).at(-1)!
    expect(review).toMatchObject({ id: current.reviewAssignmentId, targetId: 'reviewers', resultId: answer.id, handoffKind: 'review' })

    // Keep landing outside this scenario while observing the review decide.
    const held = fixture.composed().holds.place(bench.human, { planId, scope: 'plan', rationale: 'inspect review',
      deadline: new Date(Date.now() + 60 * 60_000).toISOString(), cites: null, commandId: 'inspect-review' })
    expect(held.ok).toBe(true)
    mail.claim(review.messageId!, 'reviewer')
    mail.markPushed(review.messageId!)
    mail.markDelivered(review.messageId!)
    await fixture.results.submitFindings(bench.agent('reviewer'), taskId, {
      resultId: answer.id, kind: 'review', ...structuredReview(fixture.results, taskId, 'pass', 'resolved merge and checked commits'),
    })
    await fixture.runtime().idle()
    expect(fixture.round()).toMatchObject({ id: current.id, outcome: 'pass', verdictFindingsId: expect.any(String) })
    expect(store.round(oldRound.id)?.outcome).toBe('superseded')
    expect(fixture.handoffs()).toHaveLength(2)
    fixture.gh.assertExpectedCalls()
  } finally {
    await fixture.close()
  }
}, 20_000)
