// Table P rows P1–P9 of fix-round-session-affinity (task 2.1), committed as
// one test per row through the production mailbox composition
// (sessionAffinityMailHarness.ts): the real dispatcher, ProfileRouter with
// its rule registry, staffing, and the task store on the same handle. Each
// case asserts the delivery, the stored preference, and the task journal's
// one outcome (D4). The retry, last-attempt, and cooling rows live in
// sessionAffinityPreferenceRetry.test.ts and sessionAffinityPreferenceCooling.test.ts.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { ChatContextExhausted } from '../../shared/chat'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => { repo = await createAffinityRepo('kawai-affinity-p-') })
afterAll(() => removeAffinityRepo(repo))
beforeEach(async () => {
  mail = await createAffinityMail(repo)
  await mail.writeGroup('devs', 'max: 4')
})
afterEach(async () => { await mail.close() })

const WAIT = 30 * 60_000
const EXHAUSTED = { at: '2026-12-09T11:00:00.000Z', reason: 'context full' } satisfies ChatContextExhausted
const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)
const stored = (messageId: string) => mail.runtime.mailbox.store.get(messageId)!.preferredSession ?? null
const onePass = async () => { mail.runtime.dispatcher.notify(); await mail.runtime.dispatcher.settled() }
/** `first` idle since an earlier pass, `second` idle from one second later: ordinary routing picks `first`. */
const twoIdle = async (first: string, second: string) => {
  mail.member(first)
  await onePass()
  mail.clock.now += 1_000
  mail.member(second)
  await onePass()
}

// @covers: team-routing-rules › A group message may carry a preferred session › The preferred session is picked first
test('P3: The preferred session is picked first', async () => {
  await twoIdle('a', 'x')
  const control = mail.enqueue({ taskId: mail.task() })
  await mail.settle()
  // Without a preference the group picks the longer-idle member.
  expect(delivered(control)).toEqual(['a'])
  mail.records.get('a')!.status = 'waiting'
  await onePass()
  mail.clock.now += 1_000
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(id)).toEqual(['x'])
  expect(mail.spawnCalls).toEqual([])
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x took dispatch'])
  expect(mail.decisions.find(entry => entry.messageId === id)).toMatchObject({ source: 'builtin', decision: 'member:x', reason: 'preferred session' })
})

// @covers: team-routing-rules › A group message may carry a preferred session › A busy preferred session holds the message for the wait
test('P6: A busy preferred session holds the message for the wait, measured from the due time', async () => {
  mail.member('a')
  mail.member('x', { status: 'working' })
  const taskId = mail.task()
  // Due ten minutes ago: the hold ends twenty minutes from now, not thirty.
  const due = mail.clock.now - 10 * 60_000
  const id = mail.enqueue({ taskId, preferredSession: 'x', createdAt: new Date(due).toISOString() })
  await mail.settle()
  expect(delivered(id)).toEqual([])
  expect(mail.runtime.waitingFor(repo.team.teamId)[id]!.blocker).toEqual({
    kind: 'owner-busy', sessionIds: ['x'], retryAt: new Date(due + WAIT).toISOString(),
  })
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
  // Before the deadline the hold stands.
  mail.clock.now = due + WAIT - 1
  await mail.settle()
  expect(delivered(id)).toEqual([])
  expect(stored(id)).toBe('x')
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › The wait ends
test('P7: The wait ends', async () => {
  mail.member('a')
  mail.member('x', { status: 'working' })
  const taskId = mail.task()
  const due = mail.clock.now
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(id)).toEqual([])
  mail.clock.now = due + WAIT
  await mail.settle()
  expect(delivered(id)).toEqual(['a'])
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: wait-over'])
})

/** A rule that picks `B` when the task owner is `O`, else `C`. */
const ownerRule = () => {
  mail.rule = ctx => ({ type: 'pick', candidateId: ctx.message.taskOwner === 'O' ? 'member:B' : 'member:C' })
}

// @covers: team-routing-rules › A group message may carry a preferred session › A rule's pick is unchanged by the preference
test("P8: A rule's pick is unchanged by the preference", async () => {
  await mail.writeGroup('devs', 'max: 4\naffinity: task-owner')
  for (const id of ['A', 'B', 'C']) mail.member(id)
  mail.member('O', { status: 'working' })
  ownerRule()
  const taskId = mail.task({ owner: 'O' })
  const id = mail.enqueue({ taskId, affinityTask: taskId, preferredSession: 'A' })
  await mail.settle()
  expect(mail.ruleCalls.map(ctx => ctx.message.taskOwner)).toEqual(['O'])
  expect(JSON.stringify(mail.ruleCalls[0])).not.toContain('prefer')
  expect(delivered(id)).toEqual(['B'])
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session A not used for dispatch: rule'])
})

// @covers: team-routing-rules › A group message may carry a preferred session › A rule's hold is unchanged by the preference
test("P9: A rule's hold is unchanged by the preference", async () => {
  mail.member('x')
  mail.rule = () => ({ type: 'hold', reason: 'the rule waits' })
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(id)).toEqual([])
  expect(mail.decisions.filter(entry => entry.messageId === id).map(entry => entry.source)).toEqual(['rule'])
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
})

// @covers: team-routing-rules › A group message may carry a preferred session › A rule's pick wins while the preferred session is busy
test("P8: A rule's pick wins while the preferred session is busy", async () => {
  mail.member('B')
  mail.member('x', { status: 'working' })
  mail.rule = () => ({ type: 'pick', candidateId: 'member:B' })
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(id)).toEqual(['B'])
  expect(mail.runtime.waitingFor(repo.team.teamId)[id]).toBeUndefined()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: rule'])
})

// @covers: team-routing-rules › A group message may carry a preferred session › A rule's hold outlasts the affinity wait
test("P9: A rule's hold outlasts the affinity wait", async () => {
  mail.member('B')
  mail.member('x', { status: 'working' })
  mail.rule = () => ({ type: 'hold', reason: 'the rule waits' })
  const taskId = mail.task()
  const due = mail.clock.now
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  mail.clock.now = due + WAIT + 60_000
  await mail.settle()
  // The cached hold stands past the deadline; a rule reload consults the rule again, which still holds.
  mail.runtime.router.invalidateHolds()
  await mail.settle()
  expect(mail.ruleCalls).toHaveLength(2)
  expect(delivered(id)).toEqual([])
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
  expect(mail.decisions.filter(entry => entry.messageId === id).every(entry => entry.source === 'rule')).toBe(true)
})

// @covers: team-routing-rules › A group message may carry a preferred session › A rule that defers leaves the preference to built-in routing
test('P3: A rule that defers leaves the preference to built-in routing', async () => {
  await twoIdle('a', 'x')
  mail.rule = () => ({ type: 'default' })
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(mail.ruleCalls).toHaveLength(1)
  expect(delivered(id)).toEqual(['x'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x took dispatch'])
})

// @covers: team-routing-rules › A group message may carry a preferred session › A preferred session of another group is ignored
test('P1: A preferred session of another group is ignored', async () => {
  await mail.writeGroup('reviewers', 'max: 4')
  mail.member('r', { groupId: 'reviewers' })
  mail.member('dev')
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, toId: 'reviewers', preferredSession: 'dev' })
  await mail.settle()
  expect(delivered(id)).toEqual(['r'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session dev not used for dispatch: filtered'])
})

test('P1: A preferred session with no record is ignored', async () => {
  mail.member('a')
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'gone' })
  await mail.settle()
  expect(delivered(id)).toEqual(['a'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session gone not used for dispatch: unavailable'])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › An archived preferred session is not restored
test('P2: An archived preferred session is not restored', async () => {
  const archivedAt = '2026-12-09T11:00:00.000Z'
  mail.member('x', { archivedAt })
  mail.member('a', { status: 'working' })
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  // Delivered by the group's ordinary path (a spawn, since a is busy) at once, never held for x.
  expect(delivered(id)).toEqual(['spawned-1'])
  expect(mail.records.get('x')!.archivedAt).toBe(archivedAt)
  expect(mail.restores).toEqual([])
  expect(mail.decisions.some(entry => entry.decision === 'hold')).toBe(false)
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: archived'])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › The ordinary task owner takes over
test('P4: The ordinary task owner takes over', async () => {
  await mail.writeGroup('devs', 'max: 4\naffinity: task-owner')
  // b idled longest: only the owner affinity gives the message to O.
  await twoIdle('b', 'O')
  mail.member('x', { contextExhausted: EXHAUSTED })
  const taskId = mail.task({ owner: 'O' })
  const id = mail.enqueue({ taskId, affinityTask: taskId, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(id)).toEqual(['O'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: context-exhausted'])
})

test('P4: a filtered preferred session is cleared even with no other member, and a spawn takes the message', async () => {
  mail.member('x', { claudeProfileId: 'other-profile' })
  const taskId = mail.task()
  const id = mail.runtime.mailbox.store.enqueue({
    teamId: repo.team.teamId, toKind: 'group', toId: 'devs', fromSession: null, fromKind: 'system', fromGroup: null,
    originPath: repo.repo, body: 'Work', taskId, deliverAt: null, preferredSession: 'x', excludedProfile: 'other-profile',
  }, new Date(mail.clock.now).toISOString()).id
  await mail.settle()
  expect(delivered(id)).toEqual(['spawned-1'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: filtered'])
})
