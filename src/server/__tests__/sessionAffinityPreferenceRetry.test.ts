// The stale-pick retry rows of Table P (fix-round-session-affinity task
// 2.1) through the real dispatcher's attempts 0–2 in one pass: the
// preferred pick refused after a human turn starts inside the awaited
// `prepare`, the retry's own clock deciding hold or clear at the affinity
// deadline, and the last attempt, which consults no rule, waiting for a
// later pass. Production mailbox composition: sessionAffinityMailHarness.ts.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => { repo = await createAffinityRepo('kawai-affinity-retry-') })
afterAll(() => removeAffinityRepo(repo))
beforeEach(async () => {
  mail = await createAffinityMail(repo)
  await mail.writeGroup('devs', 'max: 4')
})
afterEach(async () => { await mail.close() })

const WAIT = 30 * 60_000
const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)
const stored = (messageId: string) => mail.runtime.mailbox.store.get(messageId)!.preferredSession ?? null
const onePass = async () => { mail.runtime.dispatcher.notify(); await mail.runtime.dispatcher.settled() }
const callsOf = (messageId: string) => mail.routeCalls.filter(call => call.messageId === messageId)

/** x preferred and idle, a idle; a human turn starts in x inside its prepare; the pass runs at D − 1 ms. */
const stalePick = async (moveClockToDeadline: boolean) => {
  mail.member('a')
  mail.member('x')
  await onePass()
  const taskId = mail.task()
  const due = mail.clock.now
  const deadline = due + WAIT
  mail.onPrepare = sessionId => { if (sessionId === 'x') mail.records.get('x')!.status = 'working' }
  mail.beforeRoute = attempt => { if (attempt === 1 && moveClockToDeadline) mail.clock.now = deadline }
  mail.clock.now = deadline - 1
  const id = mail.enqueue({ taskId, preferredSession: 'x', createdAt: new Date(due).toISOString() })
  await onePass()
  return { id, taskId, deadline }
}

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A stale pick is held when its retry reads a time before the deadline
test('P6: A stale pick is held when its retry reads a time before the deadline', async () => {
  const { id, taskId, deadline } = await stalePick(false)
  const calls = callsOf(id)
  expect(calls.map(call => [call.attempt, call.at])).toEqual([[0, deadline - 1], [1, deadline - 1]])
  // Attempt 0 picked x; its claim was refused after the turn started.
  expect(mail.events.slice(0, 3)).toEqual(['route:0', 'prepare:x', 'prepared:x'])
  expect(mail.decisions.filter(entry => entry.messageId === id).map(entry => entry.decision)).toEqual(['member:x', 'hold'])
  expect(delivered(id)).toEqual([])
  expect(mail.runtime.mailbox.store.get(id)).toMatchObject({ state: 'queued', claimedBy: null })
  expect(mail.runtime.waitingFor(repo.team.teamId)[id]!.blocker).toEqual({
    kind: 'owner-busy', sessionIds: ['x'], retryAt: new Date(deadline).toISOString(),
  })
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A stale pick is routed ordinarily when its retry reads the deadline
test('P7: A stale pick is routed ordinarily when its retry reads the deadline', async () => {
  const { id, taskId, deadline } = await stalePick(true)
  expect(callsOf(id).map(call => [call.attempt, call.at])).toEqual([[0, deadline - 1], [1, deadline]])
  expect(mail.decisions.filter(entry => entry.messageId === id).map(entry => entry.decision)).toEqual(['member:x', 'member:a'])
  expect(delivered(id)).toEqual(['a'])
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: wait-over'])
})

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A refusal on the last attempt waits for a later pass
test('P6: A refusal on the last attempt waits for a later pass', async () => {
  await mail.writeGroup('devs', 'max: 3')
  for (const sessionId of ['a', 'b', 'x']) mail.member(sessionId)
  await onePass()
  // Two valid rule picks, each turning busy before its claim; then the built-in preferred pick does too.
  mail.rule = () => ({ type: 'pick', candidateId: mail.ruleCalls.length === 1 ? 'member:a' : 'member:b' })
  mail.onPrepare = sessionId => { mail.records.get(sessionId)!.status = 'working' }
  const taskId = mail.task()
  const due = mail.clock.now
  const deadline = due + WAIT
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await onePass()
  expect(callsOf(id).map(call => call.attempt)).toEqual([0, 1, 2])
  expect(mail.ruleCalls).toHaveLength(2)
  expect(mail.events.filter(event => event.startsWith('prepare:'))).toEqual(['prepare:a', 'prepare:b', 'prepare:x'])
  expect(mail.decisions.filter(entry => entry.messageId === id).map(entry => [entry.source, entry.decision])).toEqual([
    ['rule', 'member:a'], ['rule', 'member:b'], ['builtin', 'member:x'],
  ])
  expect(delivered(id)).toEqual([])
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
  // A later pass before the deadline holds for x.
  mail.clock.now = deadline - 1
  mail.runtime.router.invalidateHolds()
  await onePass()
  expect(mail.runtime.waitingFor(repo.team.teamId)[id]!.blocker).toMatchObject({ kind: 'owner-busy', sessionIds: ['x'] })
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
  // One at the deadline clears it once; nobody is free, so the message stays queued.
  mail.clock.now = deadline
  await onePass()
  expect(mail.runtime.mailbox.store.get(id)).toMatchObject({ state: 'queued', claimedBy: null })
  expect(stored(id)).toBeNull()
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: wait-over'])
  expect(callsOf(id).every(call => call.attempt <= 2)).toBe(true)
})

test('a rule-picked spawn that fails tags no later claim, and a successful rule-picked spawn journals rule', async () => {
  mail.member('B', { status: 'working' })
  mail.member('x', { status: 'working', claudeProfileId: 'xp' })
  mail.rule = ctx => ({ type: 'pick', candidateId: ctx.candidates.find(candidate => candidate.kind === 'spawn')?.id ?? 'member:B' })
  // The rule picks the spawn slot; the spawn fails and the message stays queued.
  mail.spawnMode = 'fail'
  const taskId = mail.task()
  const id = mail.enqueue({ taskId, preferredSession: 'x' })
  await onePass()
  expect(mail.spawnCalls).toHaveLength(1)
  expect(mail.decisions.find(entry => entry.messageId === id)).toMatchObject({ source: 'rule', decision: 'spawn:default' })
  expect(stored(id)).toBe('x')
  expect(mail.preferenceLines(taskId)).toEqual([])
  // x's profile now cools (the preference is kept) and the rule defers: B's ordinary claim is not the rule's.
  mail.cool('xp', Date.now() + 60 * 60_000)
  mail.rule = () => ({ type: 'default' })
  mail.records.get('B')!.status = 'waiting'
  mail.runtime.router.invalidateHolds()
  await mail.settle()
  expect(delivered(id)).toEqual(['B'])
  expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: other-member'])

  const second = mail.task()
  mail.spawnMode = 'ok'
  mail.records.get('B')!.status = 'working'
  mail.rule = ctx => ({ type: 'pick', candidateId: ctx.candidates.find(candidate => candidate.kind === 'spawn')?.id ?? 'none' })
  mail.clock.now += 60 * 60_000
  const spawned = mail.enqueue({ taskId: second, preferredSession: 'x' })
  await mail.settle()
  expect(delivered(spawned)).toHaveLength(1)
  expect(delivered(spawned)[0]).toStartWith('spawned-')
  expect(mail.preferenceLines(second)).toEqual(['preferred session x not used for dispatch: rule'])
})
