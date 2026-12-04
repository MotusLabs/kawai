import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { CiCheck } from '../../shared/planExecution'
import type { PrPins } from '../plans/landing/github'
import { lsRemoteHead } from '../plans/landing/gitRemote'
import { executionViewReads, executionViews } from '../plans/execution/executionView'
import { createConflictMatrixWorld, openConflictMatrixCase, type ConflictMatrixCase, type ConflictScript } from './executionConflictMatrixHarness'
import { greenChecks, removeMatrixWorld, type MatrixWorld } from './executionMatrixHarness'
import { ciRows, proofRows } from './helpers/executionConflictOracles'

let matrix: MatrixWorld
beforeAll(async () => { matrix = await createConflictMatrixWorld() })
afterAll(() => removeMatrixWorld(matrix))

const MINUTE = 60_000
const deadline = 30 * MINUTE
const pending = (): CiCheck[] => [{ ...greenChecks()[0]!, conclusion: 'in_progress', completedAt: null }]
const failed = (): CiCheck[] => [{ ...greenChecks()[1]!, conclusion: 'failure' }]
const rerunnable = (): CiCheck[] => [{ ...greenChecks()[0]!, conclusion: 'failure',
  startedAt: '2026-10-16T23:58:00.000Z', completedAt: '2026-10-16T23:59:00.000Z' }, greenChecks()[1]!]
const unknown = (pins: PrPins): PrPins => ({ ...pins, mergeable: 'UNKNOWN' })
const gitError = { ok: false as const, error: { argv: ['git'], exitCode: 128, stderr: 'unavailable in fixture' } }
const attemptsAt = (fixture: ConflictMatrixCase) => fixture.attempts().map(entry => entry.kind)

function reads(fixture: ConflictMatrixCase) {
  const count = (name: string) => fixture.calls.filter(([kind]) => kind === name).length
  return { lookups: count('mergeability'), predictions: count('proof'), rechecks: count('identity') }
}

async function compareCase(name: string, run: (fixture: ConflictMatrixCase) => Promise<void>): Promise<void> {
  const fixture = await openConflictMatrixCase(matrix, name)
  try { await run(fixture) } finally { fixture.close() }
}

function assertWindow(fixture: ConflictMatrixCase): void {
  expect(fixture.h.executions.round(fixture.original.id)?.ciWindowFrom).toBe(fixture.original.ciWindowFrom)
}

test('P1: confirmed conflict takes precedence over empty, pending, failing and green CI', async () => {
  const [oracle] = proofRows
  const cases = [
    { label: 'under-deadline', elapsed: deadline - 1, checks: [] },
    { label: 'deadline', elapsed: deadline, checks: [] },
    { label: 'pending', elapsed: 3 * 60 * MINUTE, checks: pending() },
    { label: 'failing', elapsed: 0, checks: failed() },
    { label: 'green', elapsed: 0, checks: greenChecks() },
    { label: 'associated-oid-drift', elapsed: 0, checks: [] },
  ]
  for (const { label, elapsed, checks } of cases) {
    await compareCase(`proof-first-${label}`, async c => {
      c.h.clock.now += elapsed
      c.script.checks = checks
      if (label === 'associated-oid-drift') c.script.final = pins => ({ ...pins, baseRefOid: c.head })
      await c.tick()
      expect({ label, decision: c.round().outcome === 'superseded' ? 'conflict first' : c.round().outcome }).toEqual({ label, decision: oracle.decision })
      expect(reads(c)).toEqual({ lookups: oracle.lookups, predictions: oracle.predictions, rechecks: oracle.rechecks })
      expect(c.round()).toMatchObject({ id: c.original.id, ci: checks, reviewAssignmentId: null, verdictFindingsId: null })
      expect(c.row()).toMatchObject({ fixRounds: 0, step: null, stopReason: null })
      expect(c.h.executions.slot(c.matrix.world.team.teamId)).toBeNull()
      expect(attemptsAt(c)).toEqual(['implement', 'update'])
      expect(c.attempts().at(-1)?.manifest.update).toEqual({ base: c.base, files: [c.file] })
      expect(c.handoffs()).toHaveLength(1)
      const view = executionViews(c.h.executions, c.h.executions.execution(c.executionId)!.planId, executionViewReads(c.h.bench.plans, c.h.bench.db.db))
      expect(view[0]?.changes[0]).toMatchObject({ waiting: null, latestRound: { outcome: 'superseded' } })
      assertWindow(c)
    })
  }
}, 30_000)

// @covers: plan-landing › A pre-review PR conflict is confirmed for the pinned round › A conflict indication cannot be proved
test('P2: absent Git proof and moving PR or origin pins fall through on the original CI clock', async () => {
  const oracle = proofRows[1]
  const finalChanges: Array<[string, Partial<PrPins>]> = [
    ['state', { state: 'CLOSED' }], ['number', { number: 8 }], ['head', { headRefOid: '1'.repeat(40) }], ['target', { baseRefName: 'moved' }],
  ]
  const cases: Array<[string, (c: ConflictMatrixCase) => ConflictScript]> = [
    ['clean', () => ({ predict: async () => ({ ok: true, tree: 'a'.repeat(40), conflicts: [] }) })],
    ['missing-head', c => ({ ref: async (cwd, ref) => ref === `refs/heads/${c.branch}` ? { ok: true, sha: null } : lsRemoteHead(cwd, ref) })],
    ['missing-base', () => ({ ref: async (cwd, ref) => ref === 'refs/heads/master' ? { ok: true, sha: null } : lsRemoteHead(cwd, ref) })],
    ['malformed-base', () => ({ ref: async (cwd, ref) => ref === 'refs/heads/master' ? { ok: true, sha: 'short' } : lsRemoteHead(cwd, ref) })],
    ['missing-objects', () => ({ fetch: async () => gitError })],
    ['merge-tree-error', () => ({ predict: async () => gitError })],
    ...finalChanges.map(([name, delta]): [string, () => ConflictScript] => [`final-${name}`, () => ({ final: pins => ({ ...pins, ...delta }) })]),
    ...['head', 'base'].map((side): [string, (c: ConflictMatrixCase) => ConflictScript] => [`origin-${side}`, c => {
      let rechecked = false
      const moved = side === 'head' ? `refs/heads/${c.branch}` : 'refs/heads/master'
      return {
        final: pins => { rechecked = true; return pins },
        ref: async (cwd, ref) => rechecked && ref === moved ? { ok: true, sha: '3'.repeat(40) } : lsRemoteHead(cwd, ref),
      }
    }]),
  ]
  for (const [label, script] of cases) {
    await compareCase(`proof-inconclusive-${label}`, async c => {
      Object.assign(c.script, script(c))
      c.h.clock.now += deadline
      await c.tick()
      expect({ label, decision: c.row().stopReason === 'ci-missing' ? 'ordinary CI' : c.row().stopReason }).toEqual({ label, decision: oracle.decision })
      expect(reads(c).lookups).toBe(oracle.lookups)
      expect(reads(c).predictions).toBeLessThanOrEqual(oracle.predictions)
      expect(reads(c).rechecks).toBeLessThanOrEqual(oracle.rechecks)
      if (/^(final|origin)-/.test(label)) expect(reads(c)).toEqual({ lookups: 1, predictions: 1, rechecks: 1 })
      if (label === 'clean') expect(reads(c)).toEqual({ lookups: 1, predictions: 1, rechecks: 0 })
      expect(attemptsAt(c)).toEqual(['implement'])
      expect(c.round().outcome).toBeNull()
      assertWindow(c)
    })
  }
}, 45_000)

// @covers: plan-landing › A pre-review PR conflict is confirmed for the pinned round › A PR has no confirmed conflict
test('P3 and P4: other indications read no Git, failed CI reads spend no budget, and a new tick can probe again', async () => {
  const cases: Array<[string, ConflictScript, typeof proofRows[2] | typeof proofRows[3]]> = [
    ['mergeable', { initial: pins => ({ ...pins, mergeable: 'MERGEABLE' }) }, proofRows[2]],
    ['unknown', { initial: unknown }, proofRows[2]],
    ['unreadable', { initial: () => null }, proofRows[2]],
    ['closed', { initial: pins => ({ ...pins, state: 'CLOSED' }) }, proofRows[2]],
    ['fork', { initial: pins => ({ ...pins, headRepository: 'other/conflict-matrix', isCrossRepository: true }) }, proofRows[2]],
    ['source-repo', { initial: pins => ({ ...pins, headRepository: 'other/conflict-matrix' }) }, proofRows[2]],
    ['other-number', { initial: pins => ({ ...pins, number: 1 }) }, proofRows[2]],
    ['other-head', { initial: pins => ({ ...pins, headRefOid: '4'.repeat(40) }) }, proofRows[2]],
    ['other-source', { initial: pins => ({ ...pins, headRefName: 'other' }) }, proofRows[2]],
    ['other-target', { initial: pins => ({ ...pins, baseRefName: 'other' }) }, proofRows[2]],
    ['failed-check-runs', { actionsUnavailable: true }, proofRows[3]],
    ['failed-statuses', { statusesUnavailable: true }, proofRows[3]],
  ]
  for (const [label, script, oracle] of cases) {
    await compareCase(`proof-other-${label}`, async c => {
      Object.assign(c.script, script)
      c.h.clock.now += oracle.id === 'P4' ? deadline : deadline - 1
      await c.tick()
      expect(reads(c)).toEqual({ lookups: oracle.lookups, predictions: oracle.predictions, rechecks: oracle.rechecks })
      expect(c.calls.filter(([kind]) => kind === 'checks').length).toBeGreaterThan(1)
      expect(c.row().stopReason).toBeNull()
      expect(attemptsAt(c)).toEqual(['implement'])
      c.script.actionsUnavailable = false
      c.script.statusesUnavailable = false
      c.script.initial = undefined
      c.calls.length = 0
      await c.tick()
      expect(reads(c)).toEqual({ lookups: 1, predictions: 1, rechecks: 1 })
      expect(c.round().outcome).toBe('superseded')
      assertWindow(c)
    })
  }
}, 45_000)

test('P5: carried, unpushed, unnumbered, reviewed and rerunning stages spend no conflict reads', async () => {
  const oracle = proofRows[4]
  const cases: Array<[string, (c: ConflictMatrixCase) => void | Promise<void>]> = [
    ['carried', c => {
      c.h.executions.insertCarriedRound({ executionId: c.executionId, change: c.change, attemptId: c.original.attemptId,
        resultId: c.original.resultId, commitSha: c.head, carriedFrom: c.original.id, ciWindowFrom: c.original.ciWindowFrom! })
    }],
    ['unpushed', c => {
      c.h.bench.db.db.prepare('UPDATE plan_execution_rounds SET pushed_at = NULL WHERE id = ?').run(c.original.id)
      const push = c.h.executions.insertEffect({ executionId: c.executionId, change: c.change, roundId: c.original.id,
        kind: 'push', command: { cwd: c.worktree, branch: c.branch, commit: c.head }, effectKey: `${c.executionId}:waiting-push` })
      c.h.executions.scheduleEffectRetry(push.id, new Date(c.h.clock.now + MINUTE).toISOString(), 'waiting to push')
    }],
    ['no-pr-number', c => { c.h.executions.transition(c.executionId, c.change, c.row(), { prNumber: null }) }],
    ['reviewed', async c => {
      c.script.initial = unknown
      c.script.checks = greenChecks()
      await c.tick()
      expect(typeof c.round().reviewAssignmentId).toBe('string')
      c.script.initial = undefined
    }],
    ['live-rerun', c => {
      const rerun = c.h.executions.insertEffect({ executionId: c.executionId, change: c.change, roundId: c.original.id,
        kind: 'rerun', command: { repo: 'acme/conflict-matrix', runIds: [11] }, effectKey: `${c.executionId}:test-rerun` })
      c.h.executions.scheduleEffectRetry(rerun.id, new Date(c.h.clock.now + MINUTE).toISOString(), 'waiting to rerun')
    }],
  ]
  for (const [label, arrange] of cases) {
    await compareCase(`proof-ineligible-${label}`, async c => {
      await arrange(c)
      const current = c.round()
      c.calls.length = 0
      await c.tick()
      expect({ label, ...reads(c) }).toEqual({ label, lookups: oracle.lookups, predictions: oracle.predictions, rechecks: oracle.rechecks })
      expect(c.round().id).toBe(current.id)
      expect(c.round().outcome).toBeNull()
      expect(attemptsAt(c)).toEqual(['implement'])
    })
  }
}, 30_000)

// @covers: plan-landing › Kawai reads CI evidence for the round's commit › CI never starts
// @covers: plan-landing › Kawai reads CI evidence for the round's commit › A floor check never reports
test('C1–C8: ordinary CI keeps the D10 evidence order, original deadlines and owner Retry', async () => {
  const inputs: Record<(typeof ciRows)[number]['id'], { elapsed: number; checks: CiCheck[] }> = {
    C1: { elapsed: deadline - 1, checks: [] }, C2: { elapsed: deadline, checks: [] },
    C3: { elapsed: 0, checks: failed() }, C4: { elapsed: 3 * 60 * MINUTE - 1, checks: pending() },
    C5: { elapsed: 3 * 60 * MINUTE, checks: pending() }, C6: { elapsed: 0, checks: rerunnable() },
    C7: { elapsed: 0, checks: [greenChecks()[1]!] }, C8: { elapsed: 0, checks: greenChecks() },
  }
  for (const oracle of ciRows) {
    await compareCase(`ordinary-ci-${oracle.id.toLowerCase()}`, async c => {
      const { elapsed, checks } = inputs[oracle.id]
      c.h.clock.now += elapsed
      c.script.initial = unknown
      c.script.checks = checks
      if (oracle.id === 'C2') {
        // The first successful CI read lands on the tick's final pass.
        let actionReads = 0
        Object.defineProperty(c.script, 'actionsUnavailable', { get: () => ++actionReads < 10 })
      }
      await c.tick()
      const row = c.row()
      const round = c.round()
      const decision = row.stopReason ?? (round.outcome === 'fail' ? 'failed round'
        : c.h.gh.reruns.length > 0 ? 'one rerun' : round.reviewAssignmentId !== null ? 'review' : 'wait')
      expect({ id: oracle.id, decision }).toEqual({ id: oracle.id, decision: oracle.decision })
      expect(row.fixRounds).toBe(0)
      expect(round.id).toBe(c.original.id)
      expect(reads(c)).toEqual({ lookups: 1, predictions: 0, rechecks: 0 })
      assertWindow(c)
      if (oracle.id === 'C5') expect(row.stopDetail?.checks).toEqual(['ci'])
      if (oracle.id === 'C7') expect(row.stopDetail?.checks).toEqual(['lint', 'typecheck', 'unit-tests'])
      if (oracle.id === 'C6') {
        expect(c.h.gh.reruns).toEqual([11])
        const rerunAt = Date.parse(c.round().rerunAt!)
        c.h.clock.now += 2 * MINUTE
        c.script.checks = [...checks, { ...greenChecks()[0]!, startedAt: new Date(rerunAt + MINUTE).toISOString(),
          completedAt: new Date(rerunAt + 2 * MINUTE).toISOString() }]
        await c.tick()
        expect(c.h.gh.reruns).toEqual([11])
        expect(typeof c.round().reviewAssignmentId).toBe('string')
        const view = executionViews(c.h.executions, c.h.executions.execution(c.executionId)!.planId, executionViewReads(c.h.bench.plans, c.h.bench.db.db))
        expect(view[0]?.changes[0]?.latestRound?.ci?.flaky).toEqual(['ci'])
      }
      if (oracle.id !== 'C2') return
      const retried = await c.h.service.retry(c.h.bench.human, { executionId: c.executionId, change: c.change, commandId: 'retry-ci-missing' })
      expect(retried.ok).toBe(true)
      expect(c.round().ciWindowFrom).not.toBe(c.original.ciWindowFrom)
      c.script.checks = greenChecks()
      await c.tick()
      expect(c.round().id).toBe(c.original.id)
      expect(typeof c.round().reviewAssignmentId).toBe('string')
    })
  }
}, 45_000)
