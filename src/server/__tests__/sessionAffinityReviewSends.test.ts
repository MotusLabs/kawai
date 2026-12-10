// fix-round-session-affinity task 3.2, review handoffs (Table N, N11–N14),
// over the pause-resolve bench's production round pipeline: round 2's review
// names the claimant of round 1's counted review, unless that session
// authored a result of the change; a first review and a review restarted by
// a pause decision, inline or through the owed review-restart step, name
// nobody; the fix the revision stage mints after a review restart on a
// revision-pending round names the result's author. The affinity mail
// harness on the same database routes the named reviewer's handoff.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { applyRoundStage } from '../plans/execution/executionRounds'
import { reviewRestartSeam } from '../plans/revisionControl/pauseRestart'
import { pauseResolveBench, targetOf, type PauseResolveBench } from './pauseResolveBench'
import { createAffinityMail, type AffinityMail } from './sessionAffinityMailHarness'

/** The rule file that picks idle `b` (P8): a real user-level rule, not the harness's override. */
const PICK_B = "export default { route: () => ({ type: 'pick', candidateId: 'member:b' }) }"

let wired: PauseResolveBench
let mail: AffinityMail
let sequence = 0
beforeAll(async () => {
  wired = await pauseResolveBench('affinity-review-sends')
  const { world } = wired
  mail = await createAffinityMail({ root: world.root, repo: world.repo, feature: world.feature, other: world.other, team: world.team },
    { db: wired.bench.db, keepGroups: true })
  await mail.writeGroup('reviewers', 'max: 4')
})
afterAll(async () => { await mail.close(); wired.close() })

const ARCHIVED = '2026-12-09T11:00:00.000Z'
const onePass = async () => { mail.runtime.dispatcher.notify(); await mail.runtime.dispatcher.settled() }
const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)
function ok<T>(outcome: { ok: boolean; result?: T; message?: string }): T {
  if (!outcome.ok || outcome.result === undefined) throw new Error(outcome.ok ? 'the command wrote nothing' : (outcome.message ?? 'refused'))
  return outcome.result
}
function preferenceOf(assignmentId: string): string | null {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  return (wired.bench.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(messageId) as { preferred_session: string | null }).preferred_session
}

/** The round's review handoff through the production review stage; its assignment. */
async function review(executionId: string, roundId: string): Promise<string> {
  expect(wired.executions.transition(executionId, 'api', wired.executions.change(executionId, 'api')!, { state: 'gating', step: 'reviewing' })).not.toBeNull()
  await applyRoundStage(wired.roundDeps(), wired.executions.change(executionId, 'api')!, { kind: 'review', roundId, resultId: null })
  const handoff = wired.executions.round(roundId)!.reviewAssignmentId
  if (handoff === null) throw new Error('the review stage dispatched no handoff')
  return handoff
}

/**
 * Round 1 (`dev`'s result) reviewed by `reviewer`, whose failing findings
 * the verdict counted; then `dev`'s fix answered by round 2, whose review
 * handoff is dispatched. The first review's preference and round 2's handoff.
 */
async function secondReview(reviewer = 'rev1') {
  const { planId, executionId } = await wired.executionWith(['api'])
  const flight = await wired.inFlight(executionId, 'api', 'dev')
  const first = wired.answerNewestRow(executionId, 'api', 1)
  const firstHandoff = await review(executionId, first)
  wired.bench.mail.claim(wired.bench.assignmentStore.byId(firstHandoff)!.messageId!, reviewer)
  const round = wired.executions.round(first)!
  const findings = wired.tasks.store.results.insertFindings({
    teamId: wired.teamId, taskId: flight.taskId, resultId: round.resultId, handoffId: firstHandoff, kind: 'review', verdict: 'fail',
    findings: 'The form loses its state.', author: { kind: 'agent', sessionId: reviewer },
  })
  wired.executions.decideRound(first, 'fail', { verdictFindingsId: findings.id })
  await wired.mintAttempt(executionId, 'api', 'fix', 'dev')
  const second = wired.answerNewestRow(executionId, 'api', 1)
  return { planId, executionId, taskId: flight.taskId, first: preferenceOf(firstHandoff), secondRound: second }
}

/** Members of the review group: `b` idle longest, then the previous reviewer with `extra`. */
async function reviewers(previous: string, extra: Record<string, unknown> = {}) {
  // Earlier cases' mail is dead-lettered, their members and rule forgotten.
  await mail.reset(mail.clock.now)
  mail.member('b', { groupId: 'reviewers' })
  await onePass()
  mail.clock.now += 1_000
  mail.member(previous, { groupId: 'reviewers', ...extra })
  await onePass()
}

// @covers: plan-execution › A re-review prefers the previous reviewer › The first review has no preference
// @covers: plan-execution › A re-review prefers the previous reviewer › The reviewer of round 1 is named for round 2
test('N12/N14: the first review names nobody; round 2\'s review names the claimant of round 1\'s counted review', async () => {
  const world = await secondReview('rev1')
  expect(world.first).toBeNull()
  expect(preferenceOf(await review(world.executionId, world.secondRound))).toBe('rev1')
})

// @covers: plan-execution › A re-review prefers the previous reviewer › An author is never the preferred reviewer
test('N13: the claimant of the newest counted review later submitted a result of the change: the next review names nobody', async () => {
  const world = await secondReview('rev1')
  wired.tasks.store.results.insert({
    teamId: wired.teamId, taskId: world.taskId, summary: 'a side fix', commit: 'side', diff: null, worktree: null,
    tests: [], limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'rev1' },
  })
  expect(preferenceOf(await review(world.executionId, world.secondRound))).toBeNull()
})

// @covers: plan-execution › A re-review prefers the previous reviewer › A live previous reviewer reviews the next round
test('N14/P3: the live, idle previous reviewer receives round 2\'s review handoff', async () => {
  const world = await secondReview('rev1')
  await reviewers('rev1')
  const handoff = await review(world.executionId, world.secondRound)
  await mail.settle()
  expect(delivered(wired.bench.assignmentStore.byId(handoff)!.messageId!)).toEqual(['rev1'])
  expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session rev1 took review'])
})

// @covers: plan-execution › A re-review prefers the previous reviewer › An archived previous reviewer is not restored
test('N14/P2: an archived previous reviewer stays archived and the review group routes the handoff as it does today', async () => {
  const world = await secondReview('rev1')
  await reviewers('rev1', { archivedAt: ARCHIVED })
  const handoff = await review(world.executionId, world.secondRound)
  expect(preferenceOf(handoff)).toBe('rev1')
  await mail.settle()
  expect(delivered(wired.bench.assignmentStore.byId(handoff)!.messageId!)).toEqual(['b'])
  expect(mail.records.get('rev1')!.archivedAt).toBe(ARCHIVED)
  expect(mail.restores).toEqual([])
  expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session rev1 not used for review: archived'])
})

// @covers: plan-execution › A re-review prefers the previous reviewer › A rule's pick wins over the preferred reviewer
test("N14/P8: the review group's rule picks idle B: the handoff names R, and B receives it", async () => {
  const world = await secondReview('rev1')
  await reviewers('rev1')
  // A real rule file in the case's home, loaded through the registry's Worker reload.
  await mail.configureRule('reviewers', PICK_B)
  try {
    const handoff = await review(world.executionId, world.secondRound)
    expect(preferenceOf(handoff)).toBe('rev1')
    await mail.settle()
    expect(delivered(wired.bench.assignmentStore.byId(handoff)!.messageId!)).toEqual(['b'])
    expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session rev1 not used for review: rule'])
    const messageId = wired.bench.assignmentStore.byId(handoff)!.messageId!
    expect(mail.decisions.filter(entry => entry.messageId === messageId).map(entry => [entry.source, entry.decision])).toEqual([['rule', 'member:b']])
  } finally {
    await mail.configureRule('reviewers', null)
  }
})

async function restartedReviewCase(when: 'inline' | 'held'): Promise<void> {
  const world = await secondReview('rev1')
  const handoff = await review(world.executionId, world.secondRound)
  // The control: before the restart round 2's handoff names rev1.
  expect(preferenceOf(handoff)).toBe('rev1')
  wired.bench.mail.claim(wired.bench.assignmentStore.byId(handoff)!.messageId!, 'rev2')
  const hold = wired.placeHold(world.planId, ['api'], `hold-${++sequence}`)
  const pause = ok(wired.pause({ planId: world.planId, holdId: hold.id, commandId: `pause-${++sequence}` })).pause
  wired.toPaused(pause.id, 'api')
  expect(targetOf(wired, pause.id, 'api')).toMatchObject({ stage: 'review', assignmentId: handoff })
  if (when === 'inline') {
    expect(wired.holds.release({ teamId: wired.teamId, holdId: hold.id, changes: ['api'], reason: 'go', commandId: `release-${++sequence}` }).written).toBe(true)
  }
  ok(await wired.resolve({ planId: world.planId, pauseId: pause.id, change: 'api', choice: 'restart' }))
  if (when === 'held') {
    expect(wired.executions.change(world.executionId, 'api')!.step).toBe('review-restart')
    expect(wired.holds.release({ teamId: wired.teamId, holdId: hold.id, changes: ['api'], reason: 'go', commandId: `release-${++sequence}` }).written).toBe(true)
    const seam = reviewRestartSeam({
      pauses: wired.pauses, checkpoints: wired.checkpoints, executions: wired.executions,
      plans: wired.bench.plans, tasks: wired.tasks, assignments: wired.assignments,
    })
    await applyRoundStage(wired.roundDeps(seam), wired.executions.change(world.executionId, 'api')!, { kind: 'review-restart', roundId: world.secondRound, resultId: null })
  }
  const restarted = wired.executions.round(world.secondRound)!.reviewAssignmentId!
  expect(restarted).not.toBe(handoff)
  expect(wired.bench.assignmentStore.byId(restarted)!.requestKey).toMatch(/:restart$/)
  expect(preferenceOf(restarted)).toBeNull()
}

// @covers: plan-execution › A re-review prefers the previous reviewer › A restarted review is fresh
test("N11: round 2's review restarted by a pause decision names nobody, sent inline, though a counted review exists", () => restartedReviewCase('inline'))

// @covers: plan-execution › A re-review prefers the previous reviewer › A restarted review is fresh
test("N11: round 2's review restarted by a pause decision names nobody, sent held, though a counted review exists", () => restartedReviewCase('held'))

// @covers: plan-execution › A re-review prefers the previous reviewer › A revision fix after a review restart returns to its writer
test("N6: a review restart while the round waits for a task revision sends no review, and the revision stage's fix names the result's author", async () => {
  const world = await wired.pausedReview({ pending: true })
  const round = wired.executions.rounds(world.executionId, 'api')[0]!
  const reviews = () => wired.tasks.store.assignmentsOf(world.taskId).filter(row => row.handoffKind === 'review').length
  const before = reviews()
  ok(await wired.resolve({ planId: world.planId, pauseId: world.pauseId, change: 'api', choice: 'restart' }))
  expect(reviews()).toBe(before)
  expect(wired.executions.transition(world.executionId, 'api', wired.executions.change(world.executionId, 'api')!, { baselineCommit: 'base' })).not.toBeNull()
  await applyRoundStage(wired.roundDeps(), wired.executions.change(world.executionId, 'api')!, { kind: 'revision', roundId: round.id, resultId: null })
  const fix = wired.executions.attempts(world.executionId, 'api').at(-1)!
  expect(fix.kind).toBe('fix')
  expect(fix.assignmentId).not.toBeNull()
  expect(reviews()).toBe(before)
  expect(preferenceOf(fix.assignmentId!)).toBe(wired.tasks.store.results.get(round.resultId)!.submittedBy.sessionId)
})
