// Re-gating a refuted review (review-findings-ledger 5.3, D8) through the
// executor tick over the matrix harness: a review rejected on its disputes
// passes its result as a new round on the kept CI and review, once — across
// a restart and a crash inside the step — while a superseded finding is no
// refutation and a result newer than the failed round's is still refused.
// The re-gated result is the task's newest, be it the first or a fix round's.
// Disputes go through the real DecisionService, wired as the plan
// composition wires it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { connectFindingCards } from '../plans/decisions/findingCards'
import { DecisionService } from '../plans/decisions/DecisionService'
import { DecisionStore } from '../plans/decisions/decisionStore'
import { decisionReplyGuard } from '../plans/decisions/decisionReplyGuard'
import { attemptStatus } from '../plans/execution/attemptStatus'
import { ExecutionStore } from '../plans/execution/executionStore'
import { regateFacts, regateRefusal, regateRefuted } from '../plans/execution/regateRefuted'
import { TeamMailbox } from '../team/TeamMailbox'
import { blocking, type SubmittedDisposition, type SubmittedFinding } from '../../shared/findingsLedger'
import { createMatrixBench, createMatrixWorld, removeMatrixWorld, startedExecution, submitWork, type MatrixBench, type MatrixWorld } from './executionMatrixHarness'

let matrix: MatrixWorld
let h: MatrixBench
let decide: DecisionService

beforeAll(async () => { matrix = await createMatrixWorld('kawai-regate-') })
afterAll(() => removeMatrixWorld(matrix))
beforeEach(() => {
  h = createMatrixBench(matrix)
  const decisions = new DecisionStore(h.bench.db.db)
  const getSession = (id: string) => h.bench.records.get(id)
  const mailbox = new TeamMailbox(h.mail, { getSession, homeDir: matrix.world.home, tasks: h.bench.tasks, replyGuard: decisionReplyGuard(decisions) })
  decide = new DecisionService({
    db: h.bench.db.db, decisions, plans: h.bench.plans, planService: h.bench.service, tasks: h.tasks, taskStore: h.bench.tasks,
    assignments: h.assignments, mailbox, getSession, homeDir: matrix.world.home, onChange: () => {},
  })
  connectFindingCards({ findings: h.results.findingsLedger, decisions: decide, decisionStore: decisions, taskStore: h.bench.tasks, mailbox: h.mail, identityOf: () => matrix.world.team })
})
afterEach(() => { h.executor.close(); h.bench.db.close() })

const row = (executionId: string, change: string) => h.executions.change(executionId, change)!
const rounds = (executionId: string, change: string) => h.executions.rounds(executionId, change)

/**
 * `body` over an `ExecutionStore` on a proxy of the bench's connection, which
 * records the SQL of every statement the store sends in it. `loadsPayload`
 * names a statement that returns rows of the attempts table with a wildcard
 * outside `COUNT(*)` — bare or qualified — or the manifest column.
 */
function tapped<T>(body: (executions: ExecutionStore, statements: string[]) => T): { value: T; statements: string[] } {
  const statements: string[] = []
  const connection = new Proxy(h.bench.db.db, {
    get: (target, property, receiver) => {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (typeof args[0] === 'string') statements.push(String(args[0]).replace(/\s+/g, ' '))
        return value.apply(target, args)
      }
    },
  })
  return { value: body(new ExecutionStore(connection), statements), statements }
}
const loadsPayload = (sql: string): boolean => /^\s*(?:select|with)\b/i.test(sql) && /\bplan_execution_attempts\b/i.test(sql)
  && (/manifest_json/i.test(sql) || sql.replace(/count\s*\(\s*\*\s*\)/gi, '').includes('*'))
/** The store's one-row read of a change's newest attempt, with its manifest. */
const NEWEST_ROW = 'SELECT id, execution_id, change, number, kind, assignment_id, manifest_json, manifest_hash, created_at FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'

/** R1 reviewed with one accepted P1 per file; its round failed; the fix handoff was claimed by the developer. */
async function failedOn(change: string, files: string[]) {
  const executionId = await startedExecution(h, [{ change }])
  await h.tick()
  await submitWork(h, executionId, change, `src/${change}.ts`, 'one\n')
  await h.tick()
  const taskId = row(executionId, change).taskId!
  const identity = h.tasks.store.get(taskId)!.identity!
  const round = rounds(executionId, change).at(-1)!
  const review = h.tasks.store.assignmentsOf(taskId).find(entry => entry.id === round.reviewAssignmentId)!
  h.mail.claim(review.messageId!, 'rev1'); h.mail.markPushed(review.messageId!); h.mail.markDelivered(review.messageId!)
  const items: SubmittedFinding[] = files.map(file => ({ level: 'P1', clause: identity, evidence: `${file}:1 is wrong`, impact: 'wrong' }))
  await h.results.submitFindings(h.bench.agent('rev1'), taskId, { resultId: round.resultId, kind: 'review', items })
  await h.tick()
  const fix = h.tasks.store.assignmentsOf(taskId).filter(entry => entry.handoffKind === 'fix').at(-1)!
  h.mail.claim(fix.messageId!, 'dev'); h.mail.markPushed(fix.messageId!); h.mail.markDelivered(fix.messageId!)
  const planId = h.executions.execution(executionId)!.planId
  return { executionId, taskId, planId, failed: rounds(executionId, change).at(-1)! }
}

async function rejectDispute(planId: string, taskId: string, id: string, key: string) {
  const disputed = await h.results.disputeFindings(h.bench.agent('dev'), taskId, [{ id, counterEvidence: `${id} describes intended behaviour` }])
  await decide.answer(h.bench.human, { planId, cardId: disputed.disputed[0]!.cardId!, choice: `Reject ${id}`, rationale: 'refuted', commandId: key })
}

/** One change's table-RG facts, read now as the tick's re-gate pass reads them; the change's task always exists here. */
const facts = (executionId: string, change: string) => regateFacts({ executions: h.executions, tasks: h.tasks.store }, row(executionId, change))!
/** Table RG's refusal of one change now. */
const refusal = (executionId: string, change: string) => regateRefusal(facts(executionId, change))

/**
 * The developer's fix for a failed round: a new result, the task's newest,
 * whose review resolves every open blocker but the last and keeps that one
 * open, so its round fails on that alone; the fix handoff the round earns is
 * claimed by the developer. The review raises nothing new: over the window's
 * two reviews a raise fires S3 churn, which opens a diagnosis, not a fix.
 */
async function failedFixRound(executionId: string, change: string, content: string) {
  const taskId = row(executionId, change).taskId!
  await submitWork(h, executionId, change, `src/${change}.ts`, content)
  await h.tick()
  const open = blocking(h.results.findingsLedger.ledger(taskId))
  const round = rounds(executionId, change).at(-1)!
  const review = h.tasks.store.assignmentsOf(taskId).find(entry => entry.id === round.reviewAssignmentId)!
  h.mail.claim(review.messageId!, 'rev1'); h.mail.markPushed(review.messageId!); h.mail.markDelivered(review.messageId!)
  const dispositions: SubmittedDisposition[] = open.map((entry, index) => index === open.length - 1
    ? { id: entry.id, disposition: 'still-open', evidence: `${entry.locus}: still wrong` }
    : { id: entry.id, disposition: 'resolved' })
  await h.results.submitFindings(h.bench.agent('rev1'), taskId, { resultId: round.resultId, kind: 'review', dispositions })
  await h.tick()
  const fix = h.tasks.store.assignmentsOf(taskId).filter(entry => entry.handoffKind === 'fix').at(-1)!
  h.mail.claim(fix.messageId!, 'dev'); h.mail.markPushed(fix.messageId!); h.mail.markDelivered(fix.messageId!)
  return rounds(executionId, change).at(-1)!
}

/**
 * R1 failed on F1 and F2; `fixes` fix results followed, each round failing
 * on F2 alone; F2 is rejected on its dispute: the newest result passes as a
 * new round, and no earlier one does.
 */
async function regatesNewestResult(change: string, fixes: number) {
  const { executionId, taskId, planId } = await failedOn(change, ['src/a.ts', 'src/b.ts'])
  let failed = rounds(executionId, change).at(-1)!
  for (let fix = 0; fix < fixes; fix++) failed = await failedFixRound(executionId, change, `fix ${fix + 1}\n`)
  // listByTask is newest first: the failed round's result is the task's newest.
  const results = h.tasks.store.results.listByTask(taskId)
  expect(results).toHaveLength(fixes + 1)
  expect(results[0]!.id).toBe(failed.resultId)
  expect(failed).toMatchObject({ outcome: 'fail', blockingIds: ['F2'] })
  // Only a failed fix round counts: the implementation round leaves the count at 0.
  expect(row(executionId, change).fixRounds).toBe(fixes)
  await rejectDispute(planId, taskId, 'F2', `${change}-1`)
  // Every other row of table RG holds here, so nothing refuses the re-gate.
  expect(refusal(executionId, change)).toBeNull()
  await h.tick()
  const all = rounds(executionId, change)
  const regate = all.find(round => round.regateOf === failed.id)!
  expect(regate).toMatchObject({ outcome: 'pass', resultId: failed.resultId, commitSha: failed.commitSha, reviewAssignmentId: failed.reviewAssignmentId, verdictFindingsId: failed.verdictFindingsId, ci: failed.ci })
  expect(all.filter(round => round.regateOf !== null).map(round => round.regateOf)).toEqual([failed.id])
  expect(row(executionId, change).fixRounds).toBe(0)
  expect(row(executionId, change).passedAt).not.toBeNull()
  const attempt = h.executions.attempts(executionId, change).at(-1)!
  expect(attempt.kind).toBe('fix')
  expect(attemptStatus(attempt, h.tasks.store.assignmentsOf(taskId), all)).toBe('answered')
  const fix = h.tasks.store.assignmentsOf(taskId).find(entry => entry.id === attempt.assignmentId)!
  expect(fix.supersededBy).toBe(regate.id)
  const regateMail = h.mail.forTask(taskId).find(message => message.toId === 'dev' && message.tags.includes('review-regate'))!
  expect(regateMail.body).toContain(`result ${failed.resultId} passes as round ${regate.number}`)
  expect(h.tasks.store.journal(taskId).map(entry => entry.text)).toContain(`Re-gated result ${failed.resultId}: every finding round ${failed.number} failed on (F2) was rejected on its dispute; round ${regate.number} passes on its kept CI and review, and fix attempt ${attempt.number} is answered`)
  await h.tick()
  expect(rounds(executionId, change).filter(round => round.regateOf !== null)).toHaveLength(1)
}

describe('rejected disputes re-gate the failed round (D8)', () => {
  // @covers: plan-execution › Rejected disputes re-gate a failed round's result › A refuted review passes without a new commit
  test('RG1 R1 failed on F1 alone; F1 rejected on its dispute: a new passing round for R1, fix count reset, attempt answered', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-one', ['src/a.ts'])
    expect(failed).toMatchObject({ outcome: 'fail', blockingIds: ['F1'] })
    await rejectDispute(planId, taskId, 'F1', 'rg-one-1')
    await h.tick()
    const all = rounds(executionId, 'rg-one')
    const regate = all.find(round => round.regateOf === failed.id)!
    expect(regate).toMatchObject({ outcome: 'pass', resultId: failed.resultId, commitSha: failed.commitSha, reviewAssignmentId: failed.reviewAssignmentId, verdictFindingsId: failed.verdictFindingsId, ci: failed.ci })
    expect(row(executionId, 'rg-one').fixRounds).toBe(0)
    expect(row(executionId, 'rg-one').passedAt).not.toBeNull()
    const attempt = h.executions.attempts(executionId, 'rg-one').at(-1)!
    expect(attempt.kind).toBe('fix')
    expect(attemptStatus(attempt, h.tasks.store.assignmentsOf(taskId), all)).toBe('answered')
    const fix = h.tasks.store.assignmentsOf(taskId).find(entry => entry.id === attempt.assignmentId)!
    expect(fix.supersededBy).toBe(regate.id)
    expect(h.mail.forTask(taskId).some(message => message.toId === 'dev' && message.tags.includes('review-regate'))).toBe(true)
    expect(h.tasks.store.journal(taskId).some(entry => entry.text.startsWith(`Re-gated result ${failed.resultId}`))).toBe(true)
    await h.tick()
    expect(rounds(executionId, 'rg-one').filter(round => round.regateOf !== null)).toHaveLength(1)
  })

  // @covers: plan-execution › Rejected disputes re-gate a failed round's result › A refuted review passes without a new commit
  test('RG1 R1 failed on F1 and F2, R2 (the task\'s second result) on F2 alone; F2 rejected on its dispute: a new passing round for R2, fix count reset, attempt answered', () => regatesNewestResult('rg-two', 1))

  // @covers: plan-execution › Rejected disputes re-gate a failed round's result › A refuted review passes without a new commit
  test('RG1 R1 failed on F1 and F2, R2 and R3 on F2 alone; F2 rejected on its dispute: a new passing round for R3 (the task\'s third result), fix count reset, attempt answered', () => regatesNewestResult('rg-three', 2))

  test('RG3 F1 rejected on its dispute but a newer result exists: RG3 alone refuses, so no round is re-gated', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-newer', ['src/a.ts'])
    await rejectDispute(planId, taskId, 'F1', 'rg-newer-1')
    // The developer's fix reached the task before the tick.
    const newer = await submitWork(h, executionId, 'rg-newer', 'src/rg-newer.ts', 'two\n')
    expect(refusal(executionId, 'rg-newer')).toBe('a newer result gates')
    // RG3 alone: were the failed round's result still the newest, nothing would refuse.
    const now = facts(executionId, 'rg-newer')
    expect(regateRefusal({ ...now, newestResultId: now.newest!.resultId })).toBeNull()
    await h.tick()
    const all = rounds(executionId, 'rg-newer')
    expect(all.some(round => round.regateOf !== null)).toBe(false)
    expect(all[0]).toMatchObject({ outcome: 'fail', resultId: failed.resultId })
    expect(all.at(-1)).toMatchObject({ outcome: null, commitSha: newer })
    // The newer result is what gets gated; nothing passed.
    expect(row(executionId, 'rg-newer')).toMatchObject({ state: 'gating', passedAt: null })
  })

  // @covers: plan-execution › Rejected disputes re-gate a failed round's result › A superseded finding is not a refutation
  test('RG8 F1 rejected, F2 superseded by a new contract: no new round, the change waits for a result on the new revision', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-super', ['src/a.ts', 'src/b.ts'])
    await rejectDispute(planId, taskId, 'F1', 'rg-super-1')
    // Revision 2 with a contract: F2's revision citation cannot carry over and is superseded (RM4).
    await h.tasks.amend(h.bench.human, taskId, { contract: ['## Implementation contract', '### Acceptance', '- A1: Exports rows', '### Invariants', '- I1: Never twice',
      '### Scope', '- `src/**`', '### Verification', '- V1: check passes', '### Excluded', '- X1: No metrics'].join('\n') })
    expect(h.results.findingsLedger.ledger(taskId).map(entry => [entry.id, entry.state])).toEqual([['F1', 'rejected'], ['F2', 'superseded']])
    await h.tick()
    expect(rounds(executionId, 'rg-super').some(round => round.regateOf === failed.id)).toBe(false)
    expect(row(executionId, 'rg-super').state).toBe('implementing')
  })

  test('RG2 one blocker rejected while the other is still disputed: no round yet', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-wait', ['src/a.ts', 'src/b.ts'])
    await rejectDispute(planId, taskId, 'F1', 'rg-wait-1')
    await h.results.disputeFindings(h.bench.agent('dev'), taskId, [{ id: 'F2', counterEvidence: 'b.ts:1 is intended' }])
    await h.tick()
    expect(rounds(executionId, 'rg-wait').some(round => round.regateOf === failed.id)).toBe(false)
  })

  // @covers: plan-execution › Rejected disputes re-gate a failed round's result › A restart between the decision and the re-gate
  test('a restart after the rejection and before the re-gate creates exactly one round', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-restart', ['src/a.ts'])
    h.executor.close()
    await rejectDispute(planId, taskId, 'F1', 'rg-restart-1')
    expect(rounds(executionId, 'rg-restart').some(round => round.regateOf === failed.id)).toBe(false)
    const restarted = h.makeExecutor()
    try {
      await h.tick(restarted)
      await h.tick(restarted)
      expect(rounds(executionId, 'rg-restart').filter(round => round.regateOf === failed.id)).toHaveLength(1)
    } finally { restarted.close() }
  })

  test('a crash inside the re-gate after its insert writes nothing; the next tick re-gates once', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-crash', ['src/a.ts'])
    h.executor.close()
    let crashes = 1
    const crashing = h.makeExecutor({ regateAfterInsert: () => { if (crashes-- > 0) throw new Error('simulated crash after the insert') } })
    try {
      await rejectDispute(planId, taskId, 'F1', 'rg-crash-1')
      await h.tick(crashing)
      expect(rounds(executionId, 'rg-crash').filter(round => round.regateOf === failed.id)).toHaveLength(0)
      expect(row(executionId, 'rg-crash').state).toBe('implementing')
      await h.tick(crashing)
      await h.tick(crashing)
      expect(rounds(executionId, 'rg-crash').filter(round => round.regateOf === failed.id)).toHaveLength(1)
    } finally { crashing.close() }
  })

  test('the re-gate reads no attempt but the newest fix row: with every earlier stored manifest undecodable the facts are unchanged, the step re-gates once, and the one payload it selects is that row\'s own', async () => {
    const { executionId, taskId, planId, failed } = await failedOn('rg-poison', ['src/a.ts'])
    await rejectDispute(planId, taskId, 'F1', 'rg-poison-1')
    expect(refusal(executionId, 'rg-poison')).toBeNull()
    const before = facts(executionId, 'rg-poison')
    expect(before!.fixAttempt).toEqual({ status: 'out', answersRound: failed.id })
    // The implement row's manifest — earlier than the fix the re-gate judges — is undecodable from here on.
    const newest = h.executions.latestAttemptForChange(executionId, 'rg-poison')!
    expect(newest.kind).toBe('fix')
    h.bench.db.db.prepare("UPDATE plan_execution_attempts SET manifest_json = '{not json' WHERE execution_id = ? AND change = ? AND id <> ?").run(executionId, 'rg-poison', newest.id)
    const read = tapped((executions, statements) => ({ facts: regateFacts({ executions, tasks: h.tasks.store }, row(executionId, 'rg-poison')), statements }))
    expect(read.value.facts).toEqual(before)
    const step = tapped((executions, statements) => ({
      written: regateRefuted({ team: matrix.world.team, executions, tasks: h.tasks.store, mail: h.mail, now: () => new Date() }, row(executionId, 'rg-poison')), statements,
    }))
    expect(step.value.written).toBe(true)
    // Each read: the newest row's kind from the facts, then that row alone with its manifest for the round it answers.
    expect(read.statements.filter(loadsPayload)).toEqual([NEWEST_ROW])
    expect(step.statements.filter(loadsPayload)).toEqual([NEWEST_ROW])
    const all = rounds(executionId, 'rg-poison')
    expect(all.filter(round => round.regateOf === failed.id)).toHaveLength(1)
    expect(all.at(-1)).toMatchObject({ regateOf: failed.id, outcome: 'pass', resultId: failed.resultId, commitSha: failed.commitSha })
    expect(row(executionId, 'rg-poison')).toMatchObject({ state: 'gating', fixRounds: 0 })
  })
})
