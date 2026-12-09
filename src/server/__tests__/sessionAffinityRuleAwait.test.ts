// The preferred session judged after a rule's await (fix-round-session-
// affinity D3, Table P; the task 2.3 disposition's witnesses): the preference
// step reads X's membership, member causes, and filters when the rule has
// deferred, with that route() call's clock and the dispatcher's real start
// failures of the pass — never the candidate arrays built before the await.
// A restore during the await makes X pickable; X's failed prepare clears it
// once as `startup-failed` and B takes the message in the same pass; and a
// real Apply that cancels the instruction during the await leaves no outcome
// and no delivery. Production composition: sessionAffinityMailHarness.ts,
// with the Apply bench's ApplyService on the same database for the last.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { RouteDecision } from '../../shared/routing'
import type { SystemCaller } from '../team/systemCaller'
import { applyBench, type ApplyBench } from './applyBench'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

const WAIT = 30 * 60_000
const onePass = async (mail: AffinityMail) => { mail.runtime.dispatcher.notify(); await mail.runtime.dispatcher.settled() }
const delivered = (mail: AffinityMail, messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)

/** A rule that suspends until released, then defers; `entered` resolves when it is called. */
function suspendedRule(mail: AffinityMail) {
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const called = new Promise<void>(resolve => { entered = resolve })
  mail.rule = async (): Promise<RouteDecision> => {
    entered()
    await gate
    return { type: 'default' }
  }
  return { release, called }
}

describe('in the affinity harness', () => {
  let repo: AffinityRepo
  let mail: AffinityMail
  beforeAll(async () => { repo = await createAffinityRepo('kawai-affinity-await-') })
  afterAll(() => removeAffinityRepo(repo))
  beforeEach(async () => {
    mail = await createAffinityMail(repo)
    await mail.writeGroup('devs', 'max: 4')
  })
  afterEach(async () => { await mail.close() })

  test('P3: X restored during a deferring rule\'s await is picked at the deadline, judged from its state after the await', async () => {
    mail.member('x', { archivedAt: '2026-12-09T11:00:00.000Z' })
    mail.member('b')
    const taskId = mail.task()
    const due = mail.clock.now
    // The pass reads the deadline: before the await X is archived and no candidate; B is.
    mail.clock.now = due + WAIT
    const rule = suspendedRule(mail)
    const id = mail.enqueue({ taskId, preferredSession: 'x', createdAt: new Date(due).toISOString() })
    mail.runtime.dispatcher.notify()
    await rule.called
    expect(mail.ruleCalls[0]!.candidates.map(candidate => candidate.id)).not.toContain('member:x')
    // X is restored (its record live and idle again) while the rule awaits; then the rule defers.
    delete mail.records.get('x')!.archivedAt
    rule.release()
    await mail.runtime.dispatcher.settled()
    expect(mail.routeCalls.filter(call => call.messageId === id).map(call => [call.attempt, call.at])).toEqual([[0, due + WAIT]])
    expect(delivered(mail, id)).toEqual(['x'])
    expect(mail.preferenceLines(taskId)).toEqual(['preferred session x took dispatch'])
    expect(mail.restores).toEqual([])
  })

  test('P4: X\'s prepare throws before its claim: one startup-failed clear, and idle B takes the message in the same pass', async () => {
    mail.member('x')
    mail.member('b')
    await onePass(mail)
    mail.onPrepare = sessionId => { if (sessionId === 'x') throw new Error('the agent would not start: secret detail') }
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    await onePass(mail)
    expect(mail.routeCalls.filter(call => call.messageId === id).map(call => call.attempt)).toEqual([0, 1])
    expect(mail.events.filter(event => event.startsWith('prepare:'))).toEqual(['prepare:x', 'prepare:b'])
    expect(delivered(mail, id)).toEqual(['b'])
    expect(mail.runtime.mailbox.store.get(id)!.preferredSession ?? null).toBeNull()
    // The fixed reason; the exception's text never enters the line.
    expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: startup-failed'])
  })

  test('P6: with no positive busy or card cause there is no affinity hold: an idle X outside the first idle order is picked before the deadline', async () => {
    mail.member('b')
    const taskId = mail.task()
    const rule = suspendedRule(mail)
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    mail.runtime.dispatcher.notify()
    await rule.called
    // X joins the group live and idle during the await.
    mail.member('x')
    rule.release()
    await mail.runtime.dispatcher.settled()
    expect(mail.decisions.some(entry => entry.messageId === id && entry.decision === 'hold')).toBe(false)
    expect(delivered(mail, id)).toEqual(['x'])
    expect(mail.preferenceLines(taskId)).toEqual(['preferred session x took dispatch'])
  })
})

describe('against the real Apply', () => {
  let wired: ApplyBench
  let mail: AffinityMail
  beforeAll(async () => {
    wired = await applyBench('kawai-affinity-apply-')
    const { world } = wired
    mail = await createAffinityMail({ root: world.root, repo: world.repo, feature: world.feature, other: world.other, team: world.team },
      { db: wired.bench.db, keepGroups: true })
    await mail.writeGroup('middle-devs', 'max: 4')
  })
  afterAll(async () => { await mail.close(); wired.close() })

  /** A queued instruction preferring X, Apply's Restart of `change` during the rule's await, then the rule defers. */
  async function applyDuringAwait(change: string, commandId: string, x: { archivedAt?: string }) {
    const { planId, executionId } = await wired.running()
    const held = await wired.inFlight(executionId, change, 'dev')
    await wired.approveNext(planId, content => ({ ...content, changes: content.changes.map(entry => (entry.change === change ? { ...entry, guidance: 'Start over' } : entry)) }))
    mail.records.clear()
    mail.member('x', { groupId: 'middle-devs', ...x })
    mail.member('b', { groupId: 'middle-devs' })
    await onePass(mail)
    const rule = suspendedRule(mail)
    const kawai: SystemCaller = { kind: 'system', team: wired.world.team, origin: { kind: 'execution', executionId } }
    const outcome = mail.runtime.assignments.dispatchWithin(kawai, {
      taskId: held.taskId, target: { kind: 'group', id: 'middle-devs' }, instruction: `Fix the ${change}`, requestKey: `exec:${executionId}:${change}:attempt:2:0`, handling: 'stop',
      preferredSession: () => 'x',
    })
    const id = outcome.message!.id
    await rule.called
    // The owner's Apply supersedes the standing assignment and cancels its queued mail during the await.
    const applied = await wired.applyAs({ executionId, choices: { [change]: 'restart' }, commandId })
    expect(applied.ok).toBe(true)
    expect(mail.runtime.mailbox.store.get(id)!.state).toBe('cancelled')
    rule.release()
    await mail.runtime.dispatcher.settled()
    await onePass(mail)
    expect(delivered(mail, id)).toEqual([])
    expect(mail.runtime.mailbox.store.get(id)).toMatchObject({ state: 'cancelled', claimedBy: null })
    expect(mail.preferenceLines(held.taskId)).toEqual([])
    expect(wired.bench.assignmentStore.byId(outcome.assignment.id)!.supersededBy).toBe(`apply:${commandId}`)
    return id
  }

  test('P3: Apply cancels the instruction while a deferring rule awaits: the stale pick of idle X is refused, with no affinity outcome and no delivery', async () => {
    await applyDuringAwait('ui', 'restart-during-rule', {})
    expect(mail.events).toContain('prepare:x')
  })

  test('P2: Apply cancels the instruction while a deferring rule awaits: the clear for archived X is refused, so the column stays and no outcome is written', async () => {
    const id = await applyDuringAwait('api', 'restart-during-rule-archived', { archivedAt: '2026-12-09T11:00:00.000Z' })
    expect(mail.runtime.mailbox.store.get(id)!.preferredSession).toBe('x')
  })
})
