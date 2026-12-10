// fix-round-session-affinity task 3.4 (A3, I7): no execution step and no
// routing pass restores, releases, or holds back a release for a preference.
// A round fails its review while its spawned reviewer is still live in the
// change's worktree and its writer was released before the review. The real
// executor tick (applyBench's stores, the affinity mail harness's routing and
// records on the same database, a release seam that archives the record it
// names) sends the fix naming the writer and releases the reviewer once it is
// ready, as the base does: the run is compared, phase by phase, with the same
// fixture whose fix dispatch has its preference stripped — the release calls,
// every session's archived state, restores, spawns, and where the fix went.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { ExecutionExecutor } from '../plans/execution/executor'
import { provisionAdapter } from '../plans/execution/executionProvision'
import type { AssignmentService } from '../team/AssignmentService'
import { TaskResultService } from '../team/TaskResultService'
import { applyBench, type ApplyBench } from './applyBench'
import { neutralExecutorSeams } from './executorTestSeams'
import { createAffinityMail, type AffinityMail } from './sessionAffinityMailHarness'

let wired: ApplyBench
let mail: AffinityMail
beforeAll(async () => {
  wired = await applyBench('kawai-affinity-releases-')
  const { world } = wired
  mail = await createAffinityMail({ root: world.root, repo: world.repo, feature: world.feature, other: world.other, team: world.team },
    { db: wired.bench.db, keepGroups: true })
  await mail.writeGroup('middle-devs', 'max: 4')
  await mail.writeGroup('reviewers', 'max: 4')
})
afterAll(async () => { await mail.close(); wired.close() })

const RELEASED = '2026-12-09T10:00:00.000Z'
const ARCHIVED_AT_RELEASE = '2026-12-09T12:30:00.000Z'

/** `assignments` with the preference of every dispatch removed: the base's dispatch. */
function stripped(assignments: AssignmentService): AssignmentService {
  return new Proxy(assignments, {
    get: (target, property) => {
      if (property === 'dispatchWithin') {
        return (caller: Parameters<AssignmentService['dispatchWithin']>[0], input: Parameters<AssignmentService['dispatchWithin']>[1]) => {
          const { preferredSession: _dropped, ...rest } = input
          return target.dispatchWithin(caller, rest)
        }
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** The production executor over the bench's stores and the harness's records, its release seam archiving the record it releases. */
function executorWith(assignments: AssignmentService, releases: Array<{ sessionId: string; detail: string | null }>): ExecutionExecutor {
  const noGitHub = async () => ({ ok: false as const, error: { argv: ['gh'], exitCode: 1, httpStatus: null, message: 'no GitHub in the Apply bench' } })
  return new ExecutionExecutor({
    ...neutralExecutorSeams,
    plansService: wired.bench.service, store: wired.executions, plans: wired.bench.plans, tasks: wired.tasks, assignments,
    mailbox: wired.bench.mail, results: new TaskResultService(wired.tasks, { getSession: id => mail.records.get(id), assignments }),
    records: () => mail.records.values(),
    releases: {
      readiness: id => (mail.records.get(id)?.status === 'waiting' ? { ready: true, reason: null } : { ready: false, reason: 'busy' }),
      release: (id, detail) => {
        releases.push({ sessionId: id, detail: detail ?? null })
        mail.records.get(id)!.archivedAt = ARCHIVED_AT_RELEASE
        return { ok: true }
      },
      pendingSpawns: () => [],
    },
    teamOf: id => (id === wired.teamId ? wired.world.team : undefined),
    adapters: { provision: provisionAdapter(wired.executions) },
    holds: {
      active: (teamId, planId) => wired.holds.active(teamId, planId).map(hold => ({ id: hold.id, scope: hold.scope, changes: hold.changes })),
      openTargets: () => [],
    },
    now: wired.now,
    roundAdapters: {
      lsRemoteHead: async () => ({ ok: true, sha: null }),
      push: async () => ({ ok: false, error: { argv: ['git', 'push'], exitCode: 1, stderr: 'no remote in the Apply bench' } }),
      checkRuns: noGitHub, statuses: noGitHub, prList: noGitHub, prCreate: noGitHub, rerun: noGitHub,
    },
  })
}

/**
 * One run: `ui` implemented by `dev`, whose result failed the review `rev1`
 * holds; `dev` was released before the review and `rev1` is a spawned
 * reviewer still busy in the change's worktree, the only member there. Phase
 * one ticks and routes with `rev1` busy; phase two marks it idle, ticks, and
 * routes.
 */
async function run(preference: boolean) {
  await mail.reset(mail.clock.now)
  const { executionId } = await wired.running({ reviewGroup: 'reviewers' })
  const flight = await wired.inFlightByKawai(executionId, 'ui', 'dev')
  const worktree = wired.executions.change(executionId, 'ui')!.worktree!
  // As a plan task is created, the task carries its change's worktree: its handoffs are routed to members there.
  wired.bench.db.db.prepare('UPDATE team_tasks SET worktree = ? WHERE id = ?').run(worktree, flight.taskId)
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const roundId = wired.answerNewestRow(executionId, 'ui', wired.tasks.store.get(flight.taskId)!.revision)
  const round = wired.executions.round(roundId)!
  const review = await new TaskResultService(wired.tasks, { getSession: id => mail.records.get(id), assignments: wired.assignments }).handoff(
    { kind: 'system', team: wired.world.team, origin: { kind: 'execution', executionId } }, flight.taskId,
    { kind: 'review', resultId: round.resultId, target: { kind: 'group', id: 'reviewers' }, instructions: 'Review it.', requestKey: `exec:${executionId}:ui:round:1:review:0` })
  wired.executions.setRoundReview(roundId, review.assignment.id)
  wired.bench.mail.claim(review.assignment.messageId!, 'rev1')
  const findings = wired.tasks.store.results.insertFindings({
    teamId: wired.teamId, taskId: flight.taskId, resultId: round.resultId, handoffId: null, kind: 'review', verdict: 'fail',
    findings: 'The form loses its state.', author: { kind: 'agent', sessionId: 'rev1' },
  })
  wired.executions.decideRound(roundId, 'fail', { verdictFindingsId: findings.id })
  mail.member('dev', { groupId: 'middle-devs', projectPath: worktree, spawned: true, archivedAt: RELEASED })
  mail.member('rev1', { groupId: 'reviewers', projectPath: worktree, spawned: true, status: 'working' })
  const releases: Array<{ sessionId: string; detail: string | null }> = []
  const assignments = preference ? wired.assignments : stripped(wired.assignments)
  const phase = async () => {
    const executor = executorWith(assignments, releases)
    await executor.tick(wired.teamId)
    executor.close()
    await mail.settle()
    const fix = wired.tasks.store.assignmentsOf(flight.taskId).find(entry => entry.handoffKind === 'fix') ?? null
    const message = fix?.messageId ? mail.runtime.mailbox.store.get(fix.messageId) ?? null : null
    return {
      releases: releases.map(entry => ({ ...entry })),
      archived: Object.fromEntries([...mail.records.values()].map(record => [record.sessionId, record.archivedAt ?? null])),
      restores: [...mail.restores],
      spawns: mail.spawnCalls.length,
      fix: message === null ? null : { state: message.state, claimedBy: message.claimedBy ?? null },
    }
  }
  const busy = await phase()
  mail.records.get('rev1')!.status = 'waiting'
  const idle = await phase()
  return { busy, idle, lines: mail.preferenceLines(flight.taskId) }
}

// @covers: plan-execution › The preference changes no release and has one journaled outcome › A fix waits for the reviewer's release as before
test("A3/I7: a fix waits for the reviewer's release as before: the release calls, archived states, restores, spawns, and the fix's routing equal the base run's", async () => {
  const base = await run(false)
  const preferred = await run(true)
  // The fix named the writer, whose preference was cleared as archived; the base's named nobody.
  expect(preferred.lines).toEqual(['preferred session dev not used for fix: archived'])
  expect(base.lines).toEqual([])
  // Each phase is the base's: while the reviewer is busy it is not released and the fix waits for the worktree;
  // once idle it is released, the group spawns into the freed worktree, and the writer stays archived.
  expect(preferred.busy).toEqual(base.busy)
  expect(preferred.idle).toEqual(base.idle)
  expect(base.busy).toMatchObject({ releases: [], restores: [], spawns: 0, fix: { state: 'queued', claimedBy: null } })
  expect(base.busy.archived).toEqual({ dev: RELEASED, rev1: null })
  expect(base.idle.releases).toEqual([{ sessionId: 'rev1', detail: ' after its review: the change is back with its implementer (plan-execution D11)' }])
  expect(base.idle.archived).toEqual({ dev: RELEASED, rev1: ARCHIVED_AT_RELEASE, 'spawned-1': null })
  expect(base.idle).toMatchObject({ restores: [], spawns: 1, fix: { state: 'claimed', claimedBy: 'spawned-1' } })
})
