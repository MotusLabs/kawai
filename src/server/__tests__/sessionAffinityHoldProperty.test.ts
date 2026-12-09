// PA2 of fix-round-session-affinity (task 2.2, I3): with no rule decision,
// the routing decision for a message naming a preferred session is that
// session picked, a hold ending no later than the message's due time plus
// the group's affinity wait, or the decision the same state makes without
// the preference. Seeded states with a clock run twice through the
// production mailbox composition (sessionAffinityMailHarness.ts), with and
// without the preference; the first decision of each is compared.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { ChatContextExhausted } from '../../shared/chat'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => {
  repo = await createAffinityRepo('kawai-affinity-pa2-')
  mail = await createAffinityMail(repo)
})
afterAll(async () => { await mail.close(); removeAffinityRepo(repo) })

const SEED = 0x46525343
const CASES = 200
const X_STATES = ['idle', 'busy', 'archived', 'exhausted', 'other-worktree', 'other-group', 'no-record', 'busy-cooling', 'idle-cooling'] as const
const EXHAUSTED: ChatContextExhausted = { at: '2026-12-09T11:00:00.000Z', reason: 'context full' }

interface Draw {
  xState: typeof X_STATES[number]
  others: Array<{ id: string; idle: boolean }>
  ownerAffinity: boolean
  waitMinutes: number
  /** The routing clock relative to the deadline, ms. */
  offset: number
  max: number
  rule: 'none' | 'default'
}

const draw = (rng: () => number): Draw => ({
  xState: X_STATES[Math.floor(rng() * X_STATES.length)]!,
  others: Array.from({ length: Math.floor(rng() * 3) }, (_, index) => ({ id: `m${index}`, idle: rng() < 0.5 })),
  ownerAffinity: rng() < 0.5,
  waitMinutes: 1 + Math.floor(rng() * 40),
  offset: [-60_000, -1, 0, 1, 60_000][Math.floor(rng() * 5)]!,
  max: 1 + Math.floor(rng() * 4),
  rule: rng() < 0.5 ? 'none' : 'default',
})

/**
 * One run on the shared composition. The limit store reads the wall clock,
 * so the mailbox clock runs at it, and each run cools its own profile name
 * (`xp-<run>`) so an earlier run's limit event never reaches it.
 */
let runs = 0
/** The property's one base time near the wall clock: both runs of a case read the same instants. */
const BASE = Date.now()
const run = async (entry: Draw, preferred: boolean) => {
  await mail.reset(BASE)
  const profile = `xp-${++runs}`
  const due = mail.clock.now - 5 * 60_000
  // The group's affinity wait: `affinityWait` counts only beside `affinity` (the group file ignores it otherwise), else 30 minutes.
  const deadline = due + (entry.ownerAffinity ? entry.waitMinutes : 30) * 60_000
  await mail.writeGroup('devs', `max: ${entry.max}${entry.ownerAffinity ? `\naffinity: task-owner\naffinityWait: ${entry.waitMinutes}` : ''}`)
  await mail.writeGroup('reviewers', 'max: 2')
  const x = entry.xState
  if (x !== 'no-record') {
    mail.member('x', {
      status: x === 'busy' || x === 'busy-cooling' ? 'working' : 'waiting',
      claudeProfileId: profile,
      ...(x === 'archived' ? { archivedAt: '2026-12-09T11:00:00.000Z' } : {}),
      ...(x === 'exhausted' ? { contextExhausted: EXHAUSTED } : {}),
      ...(x === 'other-worktree' ? { projectPath: repo.other } : {}),
      ...(x === 'other-group' ? { groupId: 'reviewers' } : {}),
    })
  }
  if (x.endsWith('cooling')) mail.cool(profile, BASE + 4 * 60 * 60_000)
  for (const other of entry.others) mail.member(other.id, { status: other.idle ? 'waiting' : 'working' })
  if (entry.rule === 'default') mail.rule = () => ({ type: 'default' })
  const taskId = mail.task({ owner: entry.others[0]?.id ?? null })
  mail.clock.now = deadline + entry.offset
  const id = mail.enqueue({ taskId, affinityTask: taskId, createdAt: new Date(due).toISOString(), ...(preferred ? { preferredSession: 'x' } : {}) })
  mail.runtime.dispatcher.notify()
  await mail.runtime.dispatcher.settled()
  // The first route() call's own decision: a clear notifies the dispatcher, whose next pass routes the message as plain mail.
  const result = mail.routeCalls.find(call => call.messageId === id)?.result ?? null
  const first = mail.decisions.find(decision => decision.messageId === id && Date.parse(decision.at) === mail.clock.now) ?? null
  return {
    deadline,
    result: result && {
      kind: result.kind,
      ...(result.kind === 'member' ? { sessionId: result.sessionId } : {}),
      ...(result.kind === 'spawned' ? { spawned: true } : {}),
      ...(result.kind === 'hold' || result.kind === 'none' ? { retryAt: 'retryAt' in result ? result.retryAt : null, diagnosis: JSON.stringify(result.diagnosis ?? []).replaceAll(profile, '<xp>') } : {}),
    },
    reason: first?.reason ?? null,
  }
}

// PA2: the built-in hold for a preferred session is bounded by its due time plus the wait.
test('PA2: with no rule decision the preferred session is picked, held for within the wait, or routed as without it', async () => {
  const rng = mulberry32(SEED)
  const reached = new Set<string>()
  for (let index = 0; index < propertyCases(CASES); index++) {
    const entry = draw(rng)
    const label = JSON.stringify({ index, ...entry })
    const without = await run(entry, false)
    const withPreference = await run(entry, true)
    const result = withPreference.result
    const picked = result?.kind === 'member' && result.sessionId === 'x' && withPreference.reason === 'preferred session'
    const hold = result?.kind === 'hold' ? JSON.parse(result.diagnosis ?? '[]')[0] as { kind?: string; sessionIds?: string[] } | undefined : undefined
    const held = hold?.kind === 'owner-busy' && hold.sessionIds?.[0] === 'x'
    if (held) {
      expect(result!.retryAt, label).not.toBeNull()
      expect(result!.retryAt!, label).toBeLessThanOrEqual(withPreference.deadline)
    }
    if (!picked && !held) expect(result, label).toEqual(without.result)
    reached.add(picked ? 'picked' : held ? 'held' : 'ordinary')
  }
  expect([...reached].sort()).toEqual(['held', 'ordinary', 'picked'])
}, 600_000)
