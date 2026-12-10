// PA3 of fix-round-session-affinity (task 2.1, I3): for any seeded state,
// message, and rule that picks or holds, the rule's context and the routing
// decision are the same with the preferred session set and unset — the
// session idle, busy before and after the affinity deadline, or archived.
// Each case runs twice from the same seed through the production mailbox
// composition (sessionAffinityMailHarness.ts), once with the preference and
// once without; only the message and task ids differ, and are normalized.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
let start: number
beforeAll(async () => {
  repo = await createAffinityRepo('kawai-affinity-pa3-')
  mail = await createAffinityMail(repo)
  start = mail.clock.now
})
afterAll(async () => { await mail.close(); removeAffinityRepo(repo) })

const SEED = 0x46525345
const CASES = 200
const WAIT = 30 * 60_000
const X_STATES = ['idle', 'busy-before', 'busy-after', 'archived'] as const

interface Draw {
  xState: typeof X_STATES[number]
  others: Array<{ id: string; idle: boolean }>
  ownerAffinity: boolean
  rule: { type: 'pick'; index: number } | { type: 'hold'; retryAfterMs?: number }
}

const draw = (rng: () => number): Draw => ({
  xState: X_STATES[Math.floor(rng() * X_STATES.length)]!,
  others: Array.from({ length: 1 + Math.floor(rng() * 3) }, (_, index) => ({ id: `m${index}`, idle: rng() < 0.6 })),
  ownerAffinity: rng() < 0.5,
  rule: rng() < 0.6 ? { type: 'pick', index: Math.floor(rng() * 8) }
    : rng() < 0.5 ? { type: 'hold' } : { type: 'hold', retryAfterMs: Math.floor(rng() * 10) * 60_000 },
})

/**
 * One run of the case on the shared composition: the first route() call's
 * rule context and decision, and the deliveries, ids normalized. `idleForMs`
 * is the dispatcher's measure of how long a member has been seen idle, which
 * depends on the composition's earlier passes, not on the preference.
 */
const run = async (entry: Draw, preferred: boolean) => {
  await mail.reset(start)
  await mail.writeGroup('devs', `max: 6${entry.ownerAffinity ? '\naffinity: task-owner' : ''}`)
  const due = mail.clock.now
  mail.member('x', {
    status: entry.xState === 'idle' || entry.xState === 'archived' ? 'waiting' : 'working',
    ...(entry.xState === 'archived' ? { archivedAt: '2026-12-09T11:00:00.000Z' } : {}),
  })
  for (const other of entry.others) mail.member(other.id, { status: other.idle ? 'waiting' : 'working' })
  mail.rule = ctx => entry.rule.type === 'pick'
    ? { type: 'pick', candidateId: ctx.candidates[entry.rule.index % ctx.candidates.length]!.id }
    : { type: 'hold', reason: 'the rule waits', ...(entry.rule.retryAfterMs !== undefined ? { retryAfterMs: entry.rule.retryAfterMs } : {}) }
  if (entry.xState === 'busy-after') mail.clock.now = due + WAIT + 1
  const taskId = mail.task({ owner: entry.others[0]!.id })
  const id = mail.enqueue({ taskId, affinityTask: taskId, createdAt: new Date(due).toISOString(), ...(preferred ? { preferredSession: 'x' } : {}) })
  mail.runtime.dispatcher.notify()
  await mail.runtime.dispatcher.settled()
  const normalize = (value: unknown) => JSON.stringify(value ?? null).replaceAll(id, '<message>').replaceAll(taskId, '<task>')
    .replace(/"idleForMs":\d+/g, '"idleForMs":"<idle>"')
  return {
    contexts: normalize(mail.ruleCalls[0]),
    decisions: normalize(mail.decisions.find(entry => entry.messageId === id)),
    delivered: mail.deliveries.filter(delivery => delivery.messageId === id).map(delivery => delivery.sessionId),
    archived: mail.records.get('x')!.archivedAt ?? null,
    restores: [...mail.restores],
  }
}

// PA3: a rule's valid pick or hold, and the context it saw, do not depend on the preference.
test('PA3: a rule decides as before, with the same context, whatever the preferred session', async () => {
  const rng = mulberry32(SEED)
  const reached = new Set<string>()
  for (let index = 0; index < propertyCases(CASES); index++) {
    const entry = draw(rng)
    const label = JSON.stringify({ index, ...entry })
    const without = await run(entry, false)
    const withPreference = await run(entry, true)
    expect(withPreference.contexts, label).toBe(without.contexts)
    expect(withPreference.decisions, label).toBe(without.decisions)
    expect(withPreference.delivered, label).toEqual(without.delivered)
    expect(withPreference.archived, label).toBe(without.archived)
    expect(withPreference.restores, label).toEqual([])
    expect(without.contexts, label).not.toBe('null')
    reached.add(`${entry.xState}:${entry.rule.type}`)
  }
  for (const state of X_STATES) for (const type of ['pick', 'hold']) expect(reached.has(`${state}:${type}`), `${state}:${type}`).toBe(true)
}, 600_000)
