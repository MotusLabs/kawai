// PA1 of fix-round-session-affinity (task 3.5; I1, I2): one dispatch per
// step, and the preference adds nothing to staffing. Over the Apply bench's
// stores and the real executor tick, with the affinity mail harness's
// dispatcher, router, and staffing on the same database, every routing
// decision of a message that names a preferred session is forked from its
// immediate pre-decision state (sessionAffinityFork.ts): a decision that
// picks or holds for the preferred session inserts no reservation, spawns
// nobody, and changes no session's archived state; every other decision, and
// the spawn it makes (group, worktree, profile), equals its fork's — the same
// state with the message's preference removed. The fork starts from the
// actual run's own state; no parallel history without preferences is
// compared, and no absolute cap or occupancy bound is asserted.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { applyRoundStage, type RoundDeps } from '../plans/execution/executionRounds'
import { TaskResultService } from '../team/TaskResultService'
import { applyBench, type ApplyBench } from './applyBench'
import { neutralExecutorSeams } from './executorTestSeams'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import type { ForkEntry } from './sessionAffinityFork'
import { createAffinityMail, type AffinityMail } from './sessionAffinityMailHarness'

let wired: ApplyBench
let mail: AffinityMail
beforeAll(async () => {
  wired = await applyBench('kawai-affinity-pa1-')
  const { world } = wired
  mail = await createAffinityMail({ root: world.root, repo: world.repo, feature: world.feature, other: world.other, team: world.team },
    { db: wired.bench.db, keepGroups: true })
  mail.fork = true
  // The dispatcher arms its retry timer against the real clock: a harness clock behind it makes every hold due at once and
  // the pass re-fire without end. Starting at the real time and only moving forward keeps each hold's retry in the future.
  mail.clock.now = Date.now()
  await mail.writeGroup('reviewers', 'max: 4')
})
afterAll(async () => { await mail.close(); wired.close() })

const SEED = 0x46525341
const CASES = 200
const ARCHIVED = '2026-12-09T11:00:00.000Z'
const GROUP = 'middle-devs'
const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)

/** I2 over every forked decision so far: a preferred pick or hold adds nothing; every other decision is its fork's. */
function expectForks(label: string, entries: ForkEntry[] = mail.forkLog): void {
  for (const entry of entries) {
    const at = `${label} ${JSON.stringify(entry)}`
    expect(entry.interleaved, `${at}: the fork and the decision read one state`).toBe(false)
    expect(entry.archivedChanged, `${at}: no routing decision changes an archived state`).toEqual([])
    expect(entry.forkArchivedChanged, `${at}: nor does its fork`).toEqual([])
    if (entry.forPreferred) {
      expect(entry.reservations, `${at}: a preferred pick or hold reserves nothing`).toBe(0)
      expect(['member', 'hold'], at).toContain(entry.actual.kind)
      if (entry.actual.kind === 'member') expect(entry.actual.sessionId, at).toBe(entry.preferred)
    } else {
      expect(entry.actual, `${at}: the decision is the fork's`).toEqual(entry.fork)
    }
  }
  expect(mail.restores, label).toEqual([])
}

/** A task in the feature worktree and a system handoff to the group naming `preferred`. */
function handoff(taskId: string, preferred: string | null): string {
  return mail.enqueue({ taskId, toId: GROUP, ...(preferred ? { preferredSession: preferred } : {}) })
}

async function freshWorld(frontmatter: string): Promise<string> {
  await mail.reset(mail.clock.now + 60_000)
  await mail.writeGroup(GROUP, frontmatter)
  return mail.task({ worktree: wired.world.feature })
}

// @covers: team-routing-rules › An unusable preference returns the message to ordinary routing › A roster above a cap is handled as without a preference
test('PA1: a roster above a cap is handled as without a preference: a profile cap of one and a second human-created chat', async () => {
  const taskId = await freshWorld('profiles: { default: 1 }')
  mail.member('h1', { groupId: GROUP, spawned: false })
  mail.clock.now += 1_000
  mail.member('h2', { groupId: GROUP, spawned: false })
  mail.member('gone', { groupId: GROUP, spawned: true, archivedAt: ARCHIVED })
  // Preferring h1, idle: h1 takes it, with no reservation and nobody restored.
  const first = handoff(taskId, 'h1')
  await mail.settle()
  expect(delivered(first)).toEqual(['h1'])
  // Preferring an archived session: routing falls back as without one — to h2, the other idle member.
  const second = handoff(taskId, 'gone')
  await mail.settle()
  expect(delivered(second)).toEqual(['h2'])
  // Both busy and the profile above its cap of one: the fallback admits no spawn, exactly as its fork.
  const third = handoff(taskId, 'gone')
  await mail.settle()
  expect(delivered(third)).toEqual([])
  expect(mail.spawnCalls).toEqual([])
  expect(mail.forkLog.map(entry => [entry.messageId, entry.forPreferred])).toEqual(expect.arrayContaining([[first, true], [second, false], [third, false]]))
  expect(mail.forkLog.find(entry => entry.messageId === second)!.fork).toEqual({ kind: 'member', sessionId: 'h2' })
  expect(mail.reservations()).toBe(0)
  expectForks('cap')
})

test('PA1: a human restore leaves two live members in the worktree; a handoff preferring one of them adds nothing, and each fallback is its fork', async () => {
  const taskId = await freshWorld('max: 2')
  mail.member('r1', { groupId: GROUP, spawned: true })
  mail.member('r2', { groupId: GROUP, spawned: true, archivedAt: ARCHIVED })
  // The human restores r2 into the worktree r1 already occupies.
  mail.records.get('r2')!.archivedAt = null
  const preferredPick = handoff(taskId, 'r2')
  await mail.settle()
  expect(delivered(preferredPick)).toEqual(['r2'])
  // r2 now busy, r1 idle: a handoff preferring an archived session falls back to r1, as its fork does.
  mail.member('gone', { groupId: GROUP, spawned: true, archivedAt: ARCHIVED })
  const fallback = handoff(taskId, 'gone')
  await mail.settle()
  expect(delivered(fallback)).toEqual(['r1'])
  // Both busy in the occupied worktree: the fallback spawns nobody, as its fork.
  const waiting = handoff(taskId, 'gone')
  await mail.settle()
  expect(delivered(waiting)).toEqual([])
  expect(mail.spawnCalls).toEqual([])
  expect(mail.reservations()).toBe(0)
  expect(mail.forkLog.find(entry => entry.messageId === preferredPick)).toMatchObject({ forPreferred: true, reservations: 0 })
  expect(mail.forkLog.find(entry => entry.messageId === fallback)!.fork).toEqual({ kind: 'member', sessionId: 'r1' })
  expectForks('restore')
})

test('PA1: two messages — the first prefers A, whom A takes where ordinary routing picks B; the second names an archived session and falls back to B, as its fork from that state does', async () => {
  const taskId = await freshWorld('max: 4')
  mail.member('B', { groupId: GROUP })
  mail.clock.now += 5_000
  mail.member('A', { groupId: GROUP })
  mail.member('gone', { groupId: GROUP, archivedAt: ARCHIVED })
  await mail.settle()
  const one = handoff(taskId, 'A')
  await mail.settle()
  expect(delivered(one)).toEqual(['A'])
  const first = mail.forkLog.find(entry => entry.messageId === one)!
  // Without the preference, the same state routes to B, the longest idle.
  expect(first).toMatchObject({ forPreferred: true, fork: { kind: 'member', sessionId: 'B' }, reservations: 0 })
  const two = handoff(taskId, 'gone')
  await mail.settle()
  expect(delivered(two)).toEqual(['B'])
  const second = mail.forkLog.find(entry => entry.messageId === two)!
  // The fork starts from the actual state, A busy with message one: B, the only idle member.
  const control = second.fork
  expect(second.forPreferred).toBe(false)
  expect(second.actual).toEqual(control)
  // A parallel history without preferences would have sent message one to B and message two to A: it is no oracle here.
  const parallel = { kind: 'member', sessionId: 'A' }
  expect(control).not.toEqual(parallel)
  expect(mail.spawnCalls).toEqual([])
  expectForks('two-message')
})

const OPS = ['pass', 'clock', 'idle', 'busy', 'human-chat', 'restore', 'release', 'handoff', 'handoff', 'stale', 'restart-unpushed', 'restart-pushed', 'tick'] as const
type Op = typeof OPS[number]
const pick = <T>(rng: () => number, from: readonly T[]): T | undefined => from[Math.floor(rng() * from.length)]

/** `ui` implemented by `author` and its round answered: a failed check (a tick sends the fix naming the author) or the review stage's state. */
async function answered(author: string, reviewed: boolean): Promise<{ executionId: string; taskId: string; roundId: string }> {
  const { executionId } = await wired.running(reviewed ? { reviewGroup: 'reviewers' } : {})
  const flight = await wired.inFlightByKawai(executionId, 'ui', author)
  wired.bench.db.db.prepare('UPDATE team_tasks SET worktree = ? WHERE id = ?').run(wired.world.feature, flight.taskId)
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const attempt = wired.executions.attempts(executionId, 'ui').at(-1)!
  const result = wired.tasks.store.results.insert({
    teamId: wired.teamId, taskId: flight.taskId, summary: 'done', commit: 'round-commit', diff: null, worktree: null,
    tests: [], limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: author },
  })
  const roundId = wired.executions.insertRound({ executionId, change: 'ui', attemptId: attempt.id, resultId: result.id, commitSha: 'round-commit', fixRound: false }).round.id
  if (!reviewed) {
    wired.executions.setRoundCi(roundId, [{ name: 'lint', source: 'check-run', conclusion: 'failure', link: null, startedAt: null, completedAt: null }], null)
    wired.executions.decideRound(roundId, 'fail', {})
  }
  return { executionId, taskId: flight.taskId, roundId }
}
/** The production round pipeline's deps over the bench's stores and the harness's records; no adapter these paths reach. */
const roundDeps = (): RoundDeps => ({
  team: wired.world.team, executions: wired.executions, plans: wired.bench.plans, tasks: wired.tasks, assignments: wired.assignments,
  results: new TaskResultService(wired.tasks, { getSession: id => mail.records.get(id), assignments: wired.assignments }),
  repo: 'test-only', adapters: {} as never, records: () => mail.records.values(), now: () => wired.now().toISOString(), ...neutralExecutorSeams,
})
/** The review stage dispatches the round's handoff, as the executor's stage does. */
async function reviewStage(world: { executionId: string; roundId: string }): Promise<void> {
  const row = wired.executions.change(world.executionId, 'ui')!
  if (row.state !== 'gating' || row.step !== 'reviewing') expect(wired.executions.transition(world.executionId, 'ui', row, { state: 'gating', step: 'reviewing' })).not.toBeNull()
  await applyRoundStage(roundDeps(), wired.executions.change(world.executionId, 'ui')!, { kind: 'review', roundId: world.roundId, resultId: null })
}
/** The task's assignments and messages, counted: a replayed step adds neither. */
const writesOf = (taskId: string) => ({
  assignments: wired.tasks.store.assignmentsOf(taskId).length,
  messages: (wired.bench.db.db.prepare('SELECT COUNT(*) AS n FROM team_messages WHERE task_id = ?').get(taskId) as { n: number }).n,
})
async function tick(): Promise<void> {
  const executor = wired.executor()
  await executor.tick(wired.teamId)
  executor.close()
}
/** I1: every request key of the task has exactly one assignment, and every assignment its own message. */
function expectOneDispatchPerKey(taskId: string, label: string): void {
  const rows = wired.tasks.store.assignmentsOf(taskId)
  const keys = rows.map(row => row.requestKey).filter(key => key !== null)
  expect(new Set(keys).size, `${label}: one assignment per request key ${JSON.stringify(keys)}`).toBe(keys.length)
  const messages = rows.map(row => row.messageId).filter(id => id !== null)
  expect(new Set(messages).size, `${label}: one message per assignment`).toBe(messages.length)
  for (const id of messages) expect(wired.bench.db.db.prepare('SELECT COUNT(*) AS n FROM team_messages WHERE id = ?').get(id), label).toEqual({ n: 1 })
}

// PA1 (I1, I2) over seeded ticks, routing passes, releases, spawns, stale picks, human-created chats above a cap,
// human restores into an occupied worktree, and restarts before and after markPushed.
test('PA1: one dispatch per step, and a preference adds nothing to staffing: each decision not for the preferred session is its fork\'s', async () => {
  const rng = mulberry32(SEED)
  const reached = new Set<string>()
  for (let index = 0; index < propertyCases(CASES); index++) {
    const capped = rng() < 0.5
    await mail.reset(mail.clock.now + 3_600_000)
    await mail.writeGroup(GROUP, capped ? `profiles: { default: ${1 + Math.floor(rng() * 2)} }` : `max: ${1 + Math.floor(rng() * 3)}`)
    let humans = 0
    const roster = 1 + Math.floor(rng() * 4)
    for (let n = 0; n < roster; n++) {
      const state = pick(rng, ['idle', 'busy', 'archived'] as const)!
      mail.member(`m${n}`, {
        groupId: GROUP, spawned: rng() < 0.6, projectPath: rng() < 0.8 ? wired.world.feature : wired.world.other,
        status: state === 'busy' ? 'working' : 'waiting', ...(state === 'archived' ? { archivedAt: ARCHIVED } : {}),
      })
      mail.clock.now += 1_000
    }
    const author = pick(rng, [...mail.records.keys(), 'dev'])!
    const reviewed = rng() < 0.4
    const world = await answered(author, reviewed)
    const history: Op[] = []
    const label = () => JSON.stringify({ index, capped, roster, author, reviewed, history })
    // The dispatch step and its replays. A fix: the tick sends it, then ticks again, and after a restart.
    // A review: the stage sends the handoff, the server crashes before the round records it, and the stage runs again.
    if (reviewed) {
      await reviewStage(world)
      const first = wired.executions.round(world.roundId)!.reviewAssignmentId
      expect(first, label()).not.toBeNull()
      const sent = writesOf(world.taskId)
      wired.bench.db.db.prepare('UPDATE plan_execution_rounds SET review_assignment_id = NULL WHERE id = ?').run(world.roundId)
      if (rng() < 0.5) { await mail.runtime.dispatcher.settled(); mail.restart() }
      await reviewStage(world)
      expect(wired.executions.round(world.roundId)!.reviewAssignmentId, `${label()}: the replay finds the committed handoff`).toBe(first)
      expect(writesOf(world.taskId), `${label()}: the replay adds no assignment and no message`).toEqual(sent)
      reached.add('review-replay')
    } else {
      await tick()
      const sent = writesOf(world.taskId)
      expect(sent.assignments, label()).toBe(2)
      await tick()
      if (rng() < 0.5) { await mail.runtime.dispatcher.settled(); mail.restart(); await tick() }
      expect(writesOf(world.taskId), `${label()}: the replays add no assignment and no message`).toEqual(sent)
    }
    expectOneDispatchPerKey(world.taskId, label())
    const length = 3 + Math.floor(rng() * 6)
    for (let n = 0; n < length; n++) {
      const op = pick(rng, OPS)!
      history.push(op)
      // No step changes the state while a routing decision is in flight: each fork reads the state its decision reads.
      await mail.runtime.dispatcher.settled()
      const live = [...mail.records.values()].filter(record => record.archivedAt == null)
      const queued = (wired.bench.db.db.prepare("SELECT id FROM team_messages WHERE task_id = ? AND state = 'queued'").all(world.taskId) as Array<{ id: string }>).map(row => row.id)
      switch (op) {
        case 'pass': await mail.settle(); break
        case 'clock': mail.clock.now += Math.floor(rng() * 40) * 60_000; break
        case 'tick': await tick(); break
        case 'idle': { const member = pick(rng, live.filter(record => record.status === 'working')); if (member) member.status = 'waiting'; break }
        case 'busy': { const member = pick(rng, live.filter(record => record.status === 'waiting')); if (member) member.status = 'working'; break }
        case 'human-chat': mail.member(`h${++humans}`, { groupId: GROUP, spawned: false, projectPath: wired.world.feature }); reached.add('human-chat'); break
        case 'restore': {
          const member = pick(rng, [...mail.records.values()].filter(record => record.archivedAt != null))
          if (member) {
            if (live.some(record => record.projectPath === member.projectPath)) reached.add('restore-occupied')
            member.archivedAt = null
          }
          break
        }
        case 'release': { const member = pick(rng, live.filter(record => record.spawned === true)); if (member) member.archivedAt = ARCHIVED; break }
        case 'handoff': handoff(world.taskId, pick(rng, [...mail.records.keys(), 'unknown', null]) ?? null); break
        case 'stale': {
          let left = 1 + Math.floor(rng() * 3)
          mail.onPrepare = sessionId => { if (left-- > 0) mail.records.get(sessionId)!.status = 'working' }
          await mail.settle()
          mail.onPrepare = null
          reached.add('stale')
          break
        }
        case 'restart-unpushed':
        case 'restart-pushed': {
          const id = pick(rng, queued)
          const member = pick(rng, live.filter(record => record.status === 'waiting'))
          if (id !== undefined && member !== undefined && mail.runtime.mailbox.store.claim(id, member.sessionId)) {
            if (op === 'restart-pushed') mail.runtime.mailbox.store.markPushed(id)
            reached.add(op)
          }
          await mail.runtime.dispatcher.settled()
          mail.restart()
          break
        }
      }
    }
    await mail.settle()
    const settled = writesOf(world.taskId)
    await tick()
    expect(writesOf(world.taskId), `${label()}: a final replay adds nothing`).toEqual(settled)
    expectOneDispatchPerKey(world.taskId, label())
    expectForks(label())
    for (const entry of mail.forkLog) {
      if (entry.forPreferred) reached.add(`preferred-${entry.actual.kind}`)
      else reached.add(`fallback-${entry.actual.kind}`)
    }
  }
  for (const region of ['review-replay', 'preferred-member', 'preferred-hold', 'fallback-member', 'fallback-spawned', 'human-chat', 'restore-occupied', 'stale', 'restart-unpushed', 'restart-pushed']) {
    expect(reached.has(region), region).toBe(true)
  }
}, 1_800_000)
