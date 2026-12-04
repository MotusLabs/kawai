import { expect, spyOn, test } from 'bun:test'
import type { CiCheck } from '../../shared/planExecution'
import { DiagnosisStore } from '../plans/execution/diagnosisStore'
import { lsRemoteHead, mergeTree } from '../plans/landing/gitRemote'
import { greenChecks, pushCommit, removeMatrixWorld, submitWork } from './executionMatrixHarness'
import { createConflictMatrixWorld, openConflictMatrixCase, type ConflictMatrixCase } from './executionConflictMatrixHarness'
import { accountingRows, ciRows, conflictProperties, handoffRows, lineageRows, mutationRows, proofRows, restartRows } from './helpers/executionConflictOracles'

const ZERO_READS = { lookups: 0, predictions: 0, rechecks: 0 }
const MINUTE = 60_000
const noIndication = () => null
const update = (c: ConflictMatrixCase) => c.attempts().filter(attempt => attempt.kind === 'update')
const submit = (c: ConflictMatrixCase, summary: string) => c.h.results.submit(c.h.bench.agent('dev'), c.taskId, { commit: c.head, summary })

function probeCounts(c: ConflictMatrixCase) {
  const count = (kind: string) => c.calls.filter(([call]) => call === kind).length
  return { lookups: count('mergeability'), predictions: count('proof'), rechecks: count('identity') }
}

async function beforeReviewedTick(c: ConflictMatrixCase): Promise<void> {
  c.script.initial = noIndication
  c.script.checks = greenChecks()
  await c.tick()
  expect(c.round().reviewAssignmentId).not.toBeNull()
  c.script.initial = undefined
  c.calls.length = 0
}

function generator(seed: number) {
  let state = seed
  return (below: number): number => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return (state >>> 8) % below
  }
}

async function runProperty(property: keyof typeof conflictProperties, body: (c: ConflictMatrixCase, next: ReturnType<typeof generator>, limit: number) => Promise<void>) {
  const { seed, cases } = conflictProperties[property]
  const next = generator(seed)
  // Each sequence has a small starting tree so earlier properties' files
  // are not reread as manifest artifacts on every subsequent correction.
  const matrix = await createConflictMatrixWorld()
  try {
    for (let index = 0; index < cases; index++) {
      const limit = 2 + (index < 19 ? (index + seed) % 19 : next(19))
      const c = await openConflictMatrixCase(matrix, `${property.toLowerCase()}-${index}`, limit)
      try { await body(c, next, limit) } catch (error) {
        throw new Error(`${property} seed 0x${seed.toString(16)}, case ${index}, limit ${limit}`, { cause: error })
      } finally { c.close() }
    }
  } finally { removeMatrixWorld(matrix) }
}

test('I1: seed 0x4741 checks 40 PR, Git and local-authority sequences in the executor', async () => {
  await runProperty('I1', async (c, next) => {
    const mode = next(10)
    if (mode === 1) {
      let rechecked = false
      c.script.final = pins => { rechecked = true; return pins }
      c.script.ref = async (cwd, ref) => rechecked && ref === 'refs/heads/master' ? { ok: true, sha: 'f'.repeat(40) } : lsRemoteHead(cwd, ref)
    }
    if (mode === 2) c.script.final = pins => ({ ...pins, headRefOid: 'e'.repeat(40) })
    if (mode === 3) c.script.initial = pins => ({ ...pins, isCrossRepository: true })
    if (mode === 4) c.script.statusesUnavailable = true
    if (mode === 5) c.script.predict = async () => ({ ok: true, tree: 'd'.repeat(40), conflicts: [] })
    if (mode === 6 || mode === 7) c.script.predict = async (...args) => {
      const prediction = await mergeTree(...args)
      c.script.initial = noIndication
      if (mode === 6) await submitWork(c.h, c.executionId, c.change, 'replaced.txt', 'newer result\n')
      else await c.h.tasks.amend(c.h.bench.human, c.taskId, { direction: 'replace before proof commits' })
      return prediction
    }
    if (mode === 8) await beforeReviewedTick(c)
    if (mode === 9) c.script.final = pins => ({ ...pins, baseRefOid: c.head })
    await c.tick()
    const selected = mode === 0 || mode === 9 ? mutationRows[2] : mode === 6 || mode === 7 ? mutationRows[0] : null
    const owesUpdate = selected?.decision === 'superseded and one owed update'
    expect(update(c)).toHaveLength(owesUpdate ? 1 : 0)
    expect(c.handoffs().filter(entry => entry.instruction.includes('Resolve the conflicts and commit the merge.'))).toHaveLength(owesUpdate ? 1 : 0)
    const check = c.h.executions.round(c.original.id)
    expect(check?.preReviewConflict?.kind ?? null).toBe(owesUpdate ? 'update' : null)
    if (owesUpdate) expect(update(c)[0]?.manifest.update).toEqual({ base: c.base, files: [c.file] })
    if (mode === 4 || mode === 8) expect(probeCounts(c)).toEqual(ZERO_READS)
  })
}, 180_000)

test('I2: seed 0x4742 checks 40 mint commit, rollback and restart sequences', async () => {
  await runProperty('I2', async (c, next) => {
    const boundary = next(4)
    const store = c.h.executions
    c.h.clock.now += 31 * MINUTE
    const insert = store.insertAttempt.bind(store)
    const fault = spyOn(store, 'insertAttempt').mockImplementation(input => {
      if (input.kind === 'update' && boundary === 0) throw new Error('crash before update insert')
      const attempt = insert(input)
      if (input.kind === 'update' && boundary === 1) throw new Error('crash after update insert')
      return attempt
    })
    const revision = c.h.bench.plans.revision.bind(c.h.bench.plans)
    const refuse = spyOn(c.h.bench.plans, 'revision').mockImplementation((id, number) => {
      const current = revision(id, number)
      return boundary === 2 && current !== null && store.db.inTransaction
        ? { ...current, content: { ...current.content, changes: [] } }
        : current
    })
    try {
      if (boundary < 2) await expect(c.tick()).rejects.toThrow('crash')
      else await c.tick()
    } finally { fault.mockRestore(); refuse.mockRestore() }
    const oracle = boundary < 3 ? mutationRows[1] : mutationRows[2]
    expect(c.round().outcome).toBe(oracle.id === 'M2' ? null : 'superseded')
    expect(update(c)).toHaveLength(oracle.id === 'M2' ? 0 : 1)
    expect(c.row().stopReason).toBeNull()
    const wakes = 1 + next(3)
    for (let wake = 0; wake < wakes; wake++) {
      await c.restart()
      await c.tick()
      expect(c.round().outcome).toBe('superseded')
      expect(update(c)).toHaveLength(1)
      expect(c.handoffs()).toHaveLength(1)
      expect(c.row().fixRounds).toBe(0)
      expect(store.slot(c.matrix.world.team.teamId)).toBeNull()
    }
  })
}, 180_000)

test('I3: seed 0x4743 checks 40 hold, pause, supersession, send and boot sequences', async () => {
  await runProperty('I3', async (c, next) => {
    const mode = next(7)
    let gate = mode >= 1 && mode <= 4
    const wait = { holds: {
      active: () => gate && mode !== 2 ? [{ id: 'hold', scope: 'plan' as const, changes: [] }] : [],
      openTargets: () => gate && mode === 2 ? [{ change: c.change, pauseId: 'pause', decision: null }] : [],
    } }
    await c.restart(wait)
    const write = c.h.executions.setAttemptAssignment.bind(c.h.executions)
    let observed = 0
    const off = c.h.mail.subscribeEnqueued(message => { if (message.taskId === c.taskId && message.toKind === 'group') observed++ })
    const broken = spyOn(c.h.executions, 'setAttemptAssignment').mockImplementation((attemptId, assignmentId) => {
      if (mode === 5) throw new Error('interrupted before stamp')
      write(attemptId, assignmentId)
    })
    const send = c.h.assignments.dispatchWithin.bind(c.h.assignments)
    const refuse = spyOn(c.h.assignments, 'dispatchWithin').mockImplementation((...args) => {
      if (mode === 6) throw new Error('refused handoff')
      return send(...args)
    })
    try {
      if (mode === 5) await expect(c.tick()).rejects.toThrow('interrupted before stamp')
      else await c.tick()
    } finally { refuse.mockRestore(); broken.mockRestore(); off() }
    const owed = update(c)[0]!
    const oracle = mode === 0 ? handoffRows[3] : mode === 5 ? handoffRows[2] : mode === 6 ? handoffRows[4] : handoffRows[1]
    expect(c.handoffs()).toHaveLength(oracle.id === 'H4' ? 1 : 0)
    expect(observed).toBe(oracle.id === 'H4' ? 1 : 0)
    if (oracle.id === 'H5') {
      expect(c.row().stopReason).toBe('instruction-failed')
      expect(owed.assignmentId).toBeNull()
      const retried = await c.h.service.retry(c.h.bench.human, { executionId: c.executionId, change: c.change, commandId: 'retry-refusal' })
      expect(retried.ok).toBe(true)
    }
    if (mode === 3) {
      c.script.initial = noIndication
      await submitWork(c.h, c.executionId, c.change, 'newer.txt', 'replacement\n')
    }
    if (mode === 4) await c.h.tasks.amend(c.h.bench.human, c.taskId, { direction: 'same owed update under new task revision' })
    await c.restart(wait)
    await c.tick()
    gate = false
    await c.tick()
    await c.restart(wait)
    await c.tick()
    expect(c.handoffs()).toHaveLength(mode === 3 ? 0 : 1)
    if (mode === 4) {
      expect(update(c).map(attempt => attempt.manifest.task.revision)).toEqual([1, 2])
      expect(update(c)[0]?.assignmentId).toBeNull()
      expect(update(c)[1]?.manifest.update).toEqual(owed.manifest.update)
    }
    if (mode !== 3) expect(update(c).at(-1)?.assignmentId).toBe(c.handoffs()[0]!.id)
  })
}, 180_000)

test('I4: seed 0x4744 checks 40 ordinary CI boundaries and per-tick proof budgets', async () => {
  await runProperty('I4', async (c, next) => {
    const row = ciRows[next(ciRows.length)]!
    const evidence: Record<typeof row.evidence, CiCheck[]> = {
      empty: [], pending: [{ ...greenChecks()[0]!, conclusion: 'waiting', completedAt: null }],
      'final failure': [{ ...greenChecks()[1]!, conclusion: 'failure' }],
      'rerunnable failure': [{ ...greenChecks()[0]!, conclusion: 'failure', completedAt: '2026-10-16T23:59:00.000Z' }],
      'uncovered floor': [greenChecks()[1]!], pass: greenChecks(),
    }
    const near = next(10) + 1
    const time = { '<30m': 30 * MINUTE - near, '>=30m': 30 * MINUTE + near - 1,
      '<3h': 180 * MINUTE - near, '>=3h': 180 * MINUTE + near - 1, '*': 0 }
    const mode = next(4)
    if (mode === 3) {
      await beforeReviewedTick(c)
      await c.tick()
      expect(probeCounts(c)).toEqual(ZERO_READS)
      expect(c.round().ciWindowFrom).toBe(c.original.ciWindowFrom)
      return
    }
    c.h.clock.now += time[row.elapsed]
    c.script.checks = evidence[row.evidence]
    if (mode === 0) c.script.initial = pins => ({ ...pins, mergeable: 'UNKNOWN' })
    if (mode === 1) c.script.predict = async () => ({ ok: true, tree: 'd'.repeat(40), conflicts: [] })
    if (mode === 2) c.script.actionsUnavailable = true
    await c.tick()
    const decided = c.row().stopReason ?? (c.round().outcome === 'fail' ? 'failed round' : c.h.gh.reruns.length > 0 ? 'one rerun'
      : c.round().reviewAssignmentId !== null ? 'review' : 'wait')
    expect(decided).toBe(mode === 2 ? 'wait' : row.decision)
    expect(c.round().ciWindowFrom).toBe(c.original.ciWindowFrom)
    expect(probeCounts(c)).toEqual(mode === 2 ? ZERO_READS : { ...ZERO_READS, lookups: 1, predictions: mode === 1 ? 1 : 0 })
    expect(update(c)).toEqual([])
    if (decided === 'wait') {
      c.calls.length = 0
      await c.tick()
      expect(probeCounts(c).lookups).toBe(mode === 2 ? 0 : 1)
    }
  })
}, 180_000)

function interruptFailure(c: ConflictMatrixCase, boundary: 'decision' | 'accounting', atLimit: boolean) {
  const store = c.h.executions
  if (boundary === 'decision') {
    const setCi = store.setRoundCi.bind(store)
    return spyOn(store, 'setRoundCi').mockImplementation((id, checks, rerunAt) => {
      if (store.round(id)?.preReviewConflict?.kind === 'omitted-base') throw new Error('interrupted decision')
      setCi(id, checks, rerunAt)
    })
  }
  const transition = store.transition.bind(store)
  return spyOn(store, 'transition').mockImplementation((executionId, change, guard, patch) => {
    if ((atLimit ? patch.step === 'diagnosing' : patch.state === 'implementing') && c.round().preReviewConflict?.kind === 'omitted-base') {
      throw new Error('interrupted accounting')
    }
    return transition(executionId, change, guard, patch)
  })
}

test('I5: seed 0x4745 checks 40 lineage and once-only backstop sequences at limits 2 through 20', async () => {
  await runProperty('I5', async (c, next, limit) => {
    await c.tick()
    let namedBase = c.base
    const ancestry = next(4)
    if (ancestry === 0) {
      const newer = pushCommit(c.matrix, 'master', c.file, 'base moved beyond the named base\n')
      c.script.isAncestor = async (_cwd, ancestor) => {
        expect(ancestor).toBe(namedBase)
        return { ok: true, ancestor: true }
      }
      await submit(c, 'integrated named base in ancestry fixture')
      await c.tick()
      expect(update(c).at(-1)?.manifest.update?.base).toBe(newer)
      expect(c.row().fixRounds).toBe(0)
      namedBase = newer
    } else if (ancestry === 1 || ancestry === 2) {
      c.script.isAncestor = async () => ancestry === 1 ? { ok: true, ancestor: true }
        : { ok: false, error: { argv: ['git'], exitCode: 128, stderr: 'ancestor unavailable in fixture' } }
      await submit(c, 'same or unreadable named base in ancestry fixture')
      await c.tick()
      expect(c.round().outcome).toBeNull()
      expect(c.row().fixRounds).toBe(0)
      expect(update(c)).toHaveLength(1)
    }
    c.script.isAncestor = async (_cwd, ancestor, descendant) => {
      expect([ancestor, descendant]).toEqual([namedBase, c.head])
      return { ok: true, ancestor: false }
    }
    const diagnoses = new DiagnosisStore(c.h.bench.db.db)
    const freeUpdates = update(c).length
    let mailed = c.handoffs().length
    let covered = false
    const holds = { holds: { active: () => covered ? [{ id: 'hold', scope: 'plan' as const, changes: [] }] : [], openTargets: () => [] } }
    await c.restart(holds)
    for (let failed = 1; failed <= limit; failed++) {
      covered = next(3) === 0
      c.script.checks = next(2) === 0 ? [] : greenChecks()
      const submitted = await submit(c, `incomplete correction ${failed}`)
      const fault = next(7)
      if (fault < 3) {
        const boundary = fault === 0 ? 'decision' : 'accounting'
        const interruption = interruptFailure(c, boundary, failed === limit)
        try { await expect(c.tick()).rejects.toThrow(`interrupted ${boundary}`) } finally { interruption.mockRestore() }
        expect(c.round().outcome).toBe(boundary === 'decision' ? null : 'fail')
        expect(c.row().fixRounds).toBe(failed - 1)
        expect(diagnoses.ofChange(c.executionId, c.change)).toHaveLength(0)
        expect(c.handoffs()).toHaveLength(mailed)
        if (fault === 2) {
          // A later commit may arrive while the failed round still owns accounting.
          c.script.initial = noIndication
          c.script.checks = []
          await submit(c, `later result before accounting correction ${failed}`)
        }
        await c.restart(holds)
      }
      await c.tick()
      const failure = c.h.executions.rounds(c.executionId, c.change).find(round => round.resultId === submitted.id)
      expect(failure?.preReviewConflict).toMatchObject({ kind: 'omitted-base', namedBase })
      expect(failure?.blockingIds).toBeNull()
      expect(c.row().fixRounds).toBe(failed)
      const oracle = failed === limit ? accountingRows[1] : accountingRows[0]
      expect(diagnoses.ofChange(c.executionId, c.change)).toHaveLength(oracle.id === 'B2' ? 1 : 0)
      const corrections = c.attempts().filter(attempt => attempt.manifest.answers?.roundId === failure?.id && attempt.kind === 'fix')
      expect(corrections).toHaveLength(oracle.id === 'B1' ? 1 : 0)
      const answeredUnderHold = covered && fault === 2 && oracle.id === 'B1'
      if (answeredUnderHold) {
        expect(c.round().attemptId).toBe(corrections[0]!.id)
        expect(corrections[0]!.assignmentId).toBeNull()
      } else if (oracle.id === 'B1') mailed++
      covered = false
      if (next(4) === 0) await c.restart(holds)
      await c.tick()
      expect(c.row().fixRounds).toBe(failed)
      expect(c.handoffs()).toHaveLength(mailed)
      expect(update(c)).toHaveLength(freeUpdates)
      c.script.initial = undefined
    }
    expect(diagnoses.ofChange(c.executionId, c.change)[0]?.signals).toEqual([{ kind: 'backstop', count: limit, limit }])
  })
}, 720_000)

type OracleCell = Record<string, string>
function partition(rows: readonly { id: string }[], cells: OracleCell[]): void {
  const used = new Set<string>()
  for (const cell of cells) {
    const matches = rows.filter(row => Object.entries(cell).every(([axis, value]) => {
      const entry = (row as Record<string, unknown>)[axis]
      return entry === '*' || entry === value
    }))
    expect({ cell, matches: matches.map(row => row.id), count: matches.length }).toMatchObject({ count: 1 })
    used.add(matches[0]!.id)
  }
  expect([...used].sort()).toEqual(rows.map(row => row.id).sort())
}

test('oracle completeness: every reachable decision cell has one row and every row is reached', () => {
  partition(proofRows, [
    { eligible: 'no', evidence: 'unread', indication: 'unread', proof: 'unread' },
    { eligible: 'yes', evidence: 'unavailable', indication: 'unread', proof: 'unread' },
    { eligible: 'yes', evidence: 'both', indication: 'other', proof: 'unread' },
    ...['matches', 'inconclusive'].map(proof => ({ eligible: 'yes', evidence: 'both', indication: 'exact conflict', proof })),
  ])
  partition(ciRows, ['empty', 'final failure', 'pending', 'rerunnable failure', 'uncovered floor', 'pass'].flatMap(evidence => {
    const elapsed = evidence === 'empty' ? ['<30m', '>=30m'] : evidence === 'pending' ? ['<3h', '>=3h'] : ['any']
    return elapsed.map(time => ({ evidence, elapsed: time }))
  }))
  partition(lineageRows, [
    { governing: 'absent', ancestry: 'unread' }, { governing: 'indeterminate', ancestry: 'unread' },
    ...['head omits B0', 'head contains B0; base strictly newer', 'unreadable or base not proved newer with B0 contained'].map(ancestry => ({ governing: 'known', ancestry })),
  ])
  partition(mutationRows, ['mint', 'failure'].flatMap(selection => [
    { authority: 'replaced or stopped', selection, transaction: 'unattempted' },
    ...['committed', 'interrupted or refused'].map(transaction => ({ authority: 'current', selection, transaction })),
  ]))
  partition(accountingRows, [
    { standing: 'accounted', count: 'unchanged' },
    ...['below limit', 'at limit'].map(count => ({ standing: 'due', count })),
  ])
  partition(handoffRows, [
    { standing: 'ineligible', gate: 'unread', send: 'unattempted' },
    { standing: 'same work, replaced pins', gate: 'unread', send: 'unattempted' },
    { standing: 'owed', gate: 'covered', send: 'unattempted' },
    ...['interrupted', 'committed', 'refused'].map(send => ({ standing: 'owed', gate: 'open', send })),
  ])
  partition(restartRows, ['mint not committed', 'mint committed; send uncommitted', 'send committed'].map(boundary => ({ boundary })))
})
