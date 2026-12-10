// The preferred session's one outcome (fix-round-session-affinity task 1.3,
// D4, A5, I6, PA5): the transaction that first claims a message, or
// routing's guarded clear, NULLs `preferred_session` and journals once on
// the task in the same commit; refused, repeated, and rolled-back claims
// write nothing. Through the production mailbox composition
// (sessionAffinityMailHarness.ts) with real restarts and the real
// `reconcileMailbox`, plus the claim and clear orders at the store seam.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => { repo = await createAffinityRepo('kawai-affinity-outcome-') })
afterAll(() => removeAffinityRepo(repo))
beforeEach(async () => {
  mail = await createAffinityMail(repo)
  // Two members, both working, fill the group: no routing pass claims or spawns on its own.
  await mail.writeGroup('devs', 'max: 2')
  mail.member('x', { status: 'working' })
  mail.member('b', { status: 'working' })
  mail.spawnMode = 'fail'
})
afterEach(async () => { await mail.close() })

const store = () => mail.runtime.mailbox.store
const stored = (messageId: string) => store().get(messageId)!.preferredSession ?? null
const TOOK = 'preferred session x took dispatch'

describe('one outcome per handoff', () => {
  // @covers: plan-execution › The preference changes no release and has one journaled outcome › A claim repeated after a restart adds no entry
  test('A claim repeated after a restart adds no entry', async () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().claim(id, 'x')).toBe(true)
    expect(mail.preferenceLines(taskId)).toEqual([TOOK])
    // The server restarts before markPushed: reconcileMailbox requeues the claim, and x, idle now, claims it again.
    mail.records.get('x')!.status = 'waiting'
    mail.restart()
    await mail.settle()
    expect(store().eventsFor(id).map(event => event.kind).filter(kind => kind === 'requeued' || kind === 'claimed')).toEqual(['claimed', 'requeued', 'claimed'])
    expect(mail.deliveries).toEqual([{ sessionId: 'x', messageId: id }])
    expect(mail.preferenceLines(taskId)).toEqual([TOOK])
    expect(stored(id)).toBeNull()
  })

  // @covers: plan-execution › The preference changes no release and has one journaled outcome › A rolled-back claim leaves no entry
  test('A rolled-back claim leaves no entry', () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(() => mail.db.db.transaction(() => {
      expect(store().claim(id, 'x')).toBe(true)
      expect(mail.preferenceLines(taskId)).toEqual([TOOK])
      throw new Error('the claim transaction fails before it commits')
    }).immediate()).toThrow('fails before it commits')
    expect(store().get(id)).toMatchObject({ state: 'queued', claimedBy: null, preferredSession: 'x' })
    expect(mail.preferenceLines(taskId)).toEqual([])
  })

  // @covers: plan-execution › The preference changes no release and has one journaled outcome › A requeued handoff keeps its one entry
  test('A requeued handoff keeps its one entry', async () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().claim(id, 'x')).toBe(true)
    expect(store().markPushed(id)).toBe(true)
    // No receipt reaches the transcript; after the restart b, idle, claims the requeued message.
    mail.records.get('b')!.status = 'waiting'
    mail.restart()
    await mail.settle()
    expect(store().eventsFor(id).map(event => event.kind)).toContain('requeued')
    expect(mail.deliveries).toEqual([{ sessionId: 'b', messageId: id }])
    expect(mail.preferenceLines(taskId)).toEqual([TOOK])
  })

  test('a claim by another member writes other-member, a message without a preference writes nothing, and a refused claim writes nothing', () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().claimWhen(id, 'b', () => false)).toBe(false)
    expect(mail.preferenceLines(taskId)).toEqual([])
    expect(store().claim(id, 'b')).toBe(true)
    expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: other-member'])
    const plainTask = mail.task()
    const plain = mail.enqueue({ taskId: plainTask })
    const before = mail.runtime.tasks.store.journal(plainTask).length
    expect(store().claim(plain, 'x')).toBe(true)
    expect(mail.runtime.tasks.store.journal(plainTask)).toHaveLength(before)
  })
})

describe('claim and clear orders at the store seam', () => {
  test('a clear then a claim: the clear writes the one entry, the claim none', () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().clearPreference(id, 'x', 'wait-over')).toBe(true)
    expect(store().claim(id, 'x')).toBe(true)
    expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: wait-over'])
  })

  test('a claim then a clear: the claim writes the one entry, the late clear none', () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().claim(id, 'b')).toBe(true)
    expect(store().clearPreference(id, 'x', 'archived')).toBe(false)
    expect(store().get(id)).toMatchObject({ state: 'claimed', claimedBy: 'b' })
    expect(mail.preferenceLines(taskId)).toEqual(['preferred session x not used for dispatch: other-member'])
  })

  test('a clear names its expected session and needs the message queued; a second clear writes nothing', () => {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().clearPreference(id, 'b', 'archived')).toBe(false)
    expect(stored(id)).toBe('x')
    expect(store().claim(id, 'b')).toBe(true)
    expect(store().requeue(id)).toBe(true)
    expect(store().clearPreference(id, 'x', 'archived')).toBe(false)
    const second = mail.enqueue({ taskId, preferredSession: 'x' })
    expect(store().clearPreference(second, 'x', 'archived')).toBe(true)
    expect(store().clearPreference(second, 'x', 'archived')).toBe(false)
    expect(mail.preferenceLines(taskId)).toEqual([
      'preferred session x not used for dispatch: other-member',
      'preferred session x not used for dispatch: archived',
    ])
  })
})

const SEED = 0x46525347
const CASES = 200
const OPS = ['claim-x', 'claim-b', 'rolled-back', 'refused', 'requeue', 'restart-unpushed', 'restart-pushed', 'clear', 'clear-wrong'] as const

// PA5: any seeded sequence leaves at most one entry, exactly one once the column is NULL, none while it is set.
test('PA5: one outcome over seeded claims, rolled-back claims, requeues, restarts before and after markPushed, and clears', async () => {
  const rng = mulberry32(SEED)
  const reached = new Set<string>()
  for (let index = 0; index < propertyCases(CASES); index++) {
    const taskId = mail.task()
    const id = mail.enqueue({ taskId, preferredSession: 'x' })
    const ops = Array.from({ length: 1 + Math.floor(rng() * 6) }, () => OPS[Math.floor(rng() * OPS.length)]!)
    const label = JSON.stringify({ index, ops })
    for (const op of ops) {
      const state = store().get(id)!.state
      if (op === 'claim-x' || op === 'claim-b') store().claim(id, op.slice(-1))
      else if (op === 'rolled-back') {
        try { mail.db.db.transaction(() => { store().claim(id, 'x'); throw new Error('rollback') }).immediate() } catch { /* rolled back */ }
      } else if (op === 'refused') store().claimWhen(id, 'x', () => false)
      else if (op === 'requeue') store().requeue(id)
      else if (op === 'clear') store().clearPreference(id, 'x', 'wait-over')
      else if (op === 'clear-wrong') store().clearPreference(id, 'b', 'archived')
      else if (state === 'claimed') {
        if (op === 'restart-pushed') store().markPushed(id)
        mail.restart()
        await mail.runtime.dispatcher.settled()
        expect(store().get(id)!.state, label).toBe('queued')
      }
      reached.add(`${op}:${state}`)
      const lines = mail.preferenceLines(taskId)
      expect(lines.length, label).toBe(stored(id) === null ? 1 : 0)
    }
    // No outcome changed a session's record.
    expect([...mail.records.values()].map(record => [record.sessionId, record.archivedAt ?? null]), label).toEqual([['x', null], ['b', null]])
    expect(mail.restores, label).toEqual([])
  }
  // The generator reaches every operation on a queued message, and the transitions that matter on a claimed one.
  for (const op of OPS) expect(reached.has(`${op}:queued`), op).toBe(true)
  for (const op of ['claim-x', 'requeue', 'restart-unpushed', 'restart-pushed', 'clear']) expect(reached.has(`${op}:claimed`), op).toBe(true)
}, 600_000)
