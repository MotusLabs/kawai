// The cooling rows of Table P (fix-round-session-affinity task 2.1, P4 and
// P5): a cooling profile keeps the preference with no hold, before and after
// the affinity deadline, while a permanent cause still clears it; any
// member's claim, live or spawned, spends it with one `other-member` entry.
// Cooling comes from a real final limit event in the composition's limit
// store (sessionAffinityMailHarness.ts), which reads the wall clock, so
// these cases run the mailbox clock at the wall clock.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { ChatContextExhausted } from '../../shared/chat'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => { repo = await createAffinityRepo('kawai-affinity-cool-') })
afterAll(() => removeAffinityRepo(repo))
beforeEach(async () => {
  mail = await createAffinityMail(repo)
  await mail.writeGroup('devs', 'max: 4')
  mail.clock.now = Date.now()
})
afterEach(async () => { await mail.close() })

const WAIT = 30 * 60_000
const HOUR = 60 * 60_000
const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)
const stored = (messageId: string) => mail.runtime.mailbox.store.get(messageId)!.preferredSession ?? null
const blocker = (messageId: string) => mail.runtime.waitingFor(repo.team.teamId)[messageId]?.blocker
/** x works on profile `xp`, which cools for `forMs` from now. */
const coolingX = (forMs: number, extra: Record<string, unknown> = {}) => {
  mail.member('x', { status: 'working', claudeProfileId: 'xp', ...extra })
  mail.cool('xp', Date.now() + forMs)
}

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A cooling profile keeps the preference while nobody claims
test('P5: A cooling profile keeps the preference while nobody claims', async () => {
  // max 1: x alone fills the group, so no spawn is admissible.
  await mail.writeGroup('devs', 'max: 1')
  coolingX(4 * HOUR)
  const taskId = mail.task()
  const due = mail.clock.now
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(mail.runtime.mailbox.store.get(id)).toMatchObject({ state: 'queued', claimedBy: null })
  expect(blocker(id)?.kind).not.toBe('owner-busy')
  expect(stored(id)).toBe('x')
  // Past the deadline the cooling session keeps its preference too.
  mail.clock.now = due + WAIT + 1
  await mail.settle()
  expect(blocker(id)?.kind).not.toBe('owner-busy')
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › The preferred session is picked once its cooldown ended
test('P3: The preferred session is picked once its cooldown ended', async () => {
  await mail.writeGroup('devs', 'max: 1')
  coolingX(300)
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(stored(id)).toBe('x')
  expect(delivered(id)).toEqual([])
  await Bun.sleep(400)
  mail.clock.now = Date.now()
  mail.records.get('x')!.status = 'waiting'
  await mail.settle()
  expect(delivered(id)).toEqual(['x'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x took dispatch'])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › Cooling at the end of the wait is not cleared by the routing decision
test('P5: Cooling at the end of the wait is not cleared by the routing decision', async () => {
  await mail.writeGroup('devs', 'max: 1')
  coolingX(4 * HOUR)
  const due = mail.clock.now
  const taskId = mail.task()
  const otherTask = mail.task()
  const createdAt = new Date(due).toISOString()
  mail.clock.now = due + WAIT
  const id = mail.enqueue({ taskId, preferredSession: 'x', createdAt })
  const plain = mail.enqueue({ taskId: otherTask, createdAt })
  await mail.runtime.dispatcher.settled()
  mail.runtime.dispatcher.notify()
  await mail.runtime.dispatcher.settled()
  // Observed at the decision, before any claim: the same decision as the message without a preference.
  const decisionsOf = (messageId: string) => mail.decisions.filter(entry => entry.messageId === messageId).map(({ messageId: _, ...rest }) => rest)
  expect(decisionsOf(id)).toEqual(decisionsOf(plain))
  expect(blocker(id)).toEqual(blocker(plain))
  expect(blocker(id)?.kind).not.toBe('owner-busy')
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A permanent cause wins over cooling and a running turn
test('P4: A permanent cause wins over cooling and a running turn', async () => {
  coolingX(4 * HOUR, { contextExhausted: { at: new Date(mail.clock.now).toISOString(), reason: 'context full' } satisfies ChatContextExhausted })
  mail.member('b')
  const due = mail.clock.now
  const taskId = mail.task()
  mail.clock.now = due + WAIT
  const id = mail.enqueue({ taskId, preferredSession: 'x', createdAt: new Date(due).toISOString() })
  await mail.settle()
  expect(delivered(id)).toEqual(['b'])
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: context-exhausted'])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › An idle member's claim spends a cooling session's preference
test("P5: An idle member's claim spends a cooling session's preference", async () => {
  coolingX(4 * HOUR)
  mail.member('B')
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(id)).toEqual(['B'])
  expect(mail.decisions.some(entry => entry.messageId === id && entry.decision === 'hold')).toBe(false)
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: other-member'])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A spawned member's claim spends a cooling session's preference
test("P5: A spawned member's claim spends a cooling session's preference", async () => {
  coolingX(4 * HOUR)
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await mail.settle()
  expect(mail.spawnCalls).toHaveLength(1)
  expect(delivered(id)).toEqual(['spawned-1'])
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: other-member'])
})
