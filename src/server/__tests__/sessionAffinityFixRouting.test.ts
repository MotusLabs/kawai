// fix-round-session-affinity tasks 3.2 and 3.6: a fix sent by the real
// executor tick names the failed result's author (Table N, N6), and the real
// mailbox routes it (Table P). Over the Apply bench's stores, with the
// affinity mail harness on the same database as the dispatcher: the fix goes
// out through the production round pipeline, and the harness's dispatcher
// delivers it to a live writer, or, for an archived or context-exhausted
// writer, routes it ordinarily, restoring nobody and journaling why the
// writer was not used; a rule's pick of another member wins.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { CiCheck } from '../../shared/planExecution'
import type { ChatContextExhausted } from '../../shared/chat'
import { applyBench, type ApplyBench } from './applyBench'
import { createAffinityMail, type AffinityMail } from './sessionAffinityMailHarness'

/** The rule file that picks idle `b` (P8): a real user-level rule, not the harness's override. */
const PICK_B = "export default { route: () => ({ type: 'pick', candidateId: 'member:b' }) }"

let wired: ApplyBench
let mail: AffinityMail
beforeAll(async () => {
  wired = await applyBench('kawai-affinity-fix-')
  const { world } = wired
  mail = await createAffinityMail({ root: world.root, repo: world.repo, feature: world.feature, other: world.other, team: world.team },
    { db: wired.bench.db, keepGroups: true })
  await mail.writeGroup('middle-devs', 'max: 4')
})
afterAll(async () => { await mail.close(); wired.close() })

const EXHAUSTED = { at: '2026-12-09T11:00:00.000Z', reason: 'context full' } satisfies ChatContextExhausted
const ARCHIVED = '2026-12-09T11:00:00.000Z'
const onePass = async () => { mail.runtime.dispatcher.notify(); await mail.runtime.dispatcher.settled() }
const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)
const lint: CiCheck = { name: 'lint', source: 'check-run', conclusion: 'failure', link: null, startedAt: null, completedAt: null }

/**
 * `ui`'s implement attempt held by `dev`, its result (submitted by `dev`)
 * recorded as a round that failed — on a check with no review, or on its
 * review — and the change left as the round left it. Members: `b` idle
 * longest, then `dev` with `writer`'s record; ordinary routing picks `b`.
 */
async function failedRound(how: 'ci' | 'review', writer: Record<string, unknown> = {}) {
  // Earlier cases' mail is dead-lettered, their members and rule forgotten.
  await mail.reset(mail.clock.now)
  const { executionId } = await wired.running()
  const flight = await wired.inFlightByKawai(executionId, 'ui', 'dev')
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const roundId = wired.answerNewestRow(executionId, 'ui', 1)
  const round = wired.executions.round(roundId)!
  if (how === 'ci') {
    wired.executions.setRoundCi(roundId, [lint], null)
    wired.executions.decideRound(roundId, 'fail', {})
  } else {
    const findings = wired.tasks.store.results.insertFindings({
      teamId: wired.teamId, taskId: flight.taskId, resultId: round.resultId, handoffId: null, kind: 'review', verdict: 'fail',
      findings: 'The form loses its state.', author: { kind: 'agent', sessionId: 'rev' },
    })
    wired.executions.decideRound(roundId, 'fail', { verdictFindingsId: findings.id })
  }
  mail.member('b', { groupId: 'middle-devs' })
  await onePass()
  mail.clock.now += 1_000
  mail.member('dev', { groupId: 'middle-devs', ...writer })
  await onePass()
  return { executionId, taskId: flight.taskId, roundId }
}

/** The executor's tick sends the round's fix; its instruction mail and stored preference. */
async function tickFix(world: { executionId: string; taskId: string; roundId: string }) {
  expect(wired.planFor().fixes).toContainEqual(expect.objectContaining({ executionId: world.executionId, change: 'ui', roundId: world.roundId }))
  const executor = wired.executor()
  await executor.tick(wired.teamId)
  executor.close()
  const fix = wired.tasks.store.assignmentsOf(world.taskId).find(entry => entry.handoffKind === 'fix')
  if (fix === undefined || fix.messageId === null) throw new Error('the tick sent no fix')
  const message = mail.runtime.mailbox.store.get(fix.messageId)!
  expect(message).toMatchObject({ toKind: 'group', toId: 'middle-devs' })
  return { messageId: fix.messageId, preferred: message.preferredSession ?? null }
}

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › A CI failure returns to its writer
test('N6/P3: a round that failed on a check with no review: the tick\'s fix names its author, and the live, idle author receives it', async () => {
  const world = await failedRound('ci')
  const fix = await tickFix(world)
  expect(fix.preferred).toBe('dev')
  await mail.settle()
  expect(delivered(fix.messageId)).toEqual(['dev'])
  expect(mail.spawnCalls).toEqual([])
  expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session dev took fix'])
})

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › The writer of the failed result gets the fix
test('N6/P3: a round that failed its review: the fix names the writer, who receives it', async () => {
  const world = await failedRound('review')
  const fix = await tickFix(world)
  expect(fix.preferred).toBe('dev')
  await mail.settle()
  expect(delivered(fix.messageId)).toEqual(['dev'])
  expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session dev took fix'])
})

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › An archived writer is named and not restored
test('N6/P2: an archived writer is named, stays archived, and the group routes the fix as it does today', async () => {
  const world = await failedRound('review', { archivedAt: ARCHIVED })
  const fix = await tickFix(world)
  expect(fix.preferred).toBe('dev')
  await mail.settle()
  expect(delivered(fix.messageId)).toEqual(['b'])
  expect(mail.records.get('dev')!.archivedAt).toBe(ARCHIVED)
  expect(mail.restores).toEqual([])
  expect(mail.spawnCalls).toEqual([])
  expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session dev not used for fix: archived'])
})

// @covers: plan-execution › The preference changes no release and has one journaled outcome › A context-exhausted writer is not preferred
test('N6/P4: a context-exhausted writer is named and not preferred: the fix goes to the group\'s ordinary pick', async () => {
  const world = await failedRound('ci', { contextExhausted: EXHAUSTED })
  const fix = await tickFix(world)
  expect(fix.preferred).toBe('dev')
  await mail.settle()
  expect(delivered(fix.messageId)).toEqual(['b'])
  expect(mail.restores).toEqual([])
  expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session dev not used for fix: context-exhausted'])
})

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › A rule's pick wins over the preferred writer
test("N6/P8: the implementing group's rule picks idle B: the fix names W, and B receives it", async () => {
  const world = await failedRound('review')
  // A real rule file in the case's home, loaded through the registry's Worker reload.
  await mail.configureRule('middle-devs', PICK_B)
  try {
    const fix = await tickFix(world)
    expect(fix.preferred).toBe('dev')
    await mail.settle()
    expect(delivered(fix.messageId)).toEqual(['b'])
    expect(mail.preferenceLines(world.taskId)).toEqual(['preferred session dev not used for fix: rule'])
    expect(mail.decisions.filter(entry => entry.messageId === fix.messageId).map(entry => [entry.source, entry.decision])).toEqual([['rule', 'member:b']])
  } finally {
    await mail.configureRule('middle-devs', null)
  }
})
