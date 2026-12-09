// Only Kawai's execution handoffs store a preferred session
// (fix-round-session-affinity D1, task 1.2, A4): an agent's send_message,
// schedule_message, and task_handoff store none whatever they pass; the
// human's dispatch and handoff paths refuse one; Kawai's system dispatch,
// the positive control, stores it on the group message. Through the
// production SessionMailbox composition and the registered tool handlers.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { mailboxHandlers } from '../team/mailboxTools'
import { taskHandlers } from '../team/taskTools'
import type { SystemCaller } from '../team/systemCaller'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => { repo = await createAffinityRepo('kawai-preferred-senders-') })
afterAll(() => removeAffinityRepo(repo))
beforeEach(async () => {
  mail = await createAffinityMail(repo, { start: false })
  await mail.writeGroup('devs', 'max: 4')
  await mail.writeGroup('reviewers', 'max: 4\nworktreeScoped: false')
  mail.member('dev', { status: 'working' })
  mail.member('w', { status: 'working' })
})
afterEach(async () => { await mail.close() })

const stored = (id: string) => mail.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(id) as { preferred_session: string | null }
const allPreferred = () => mail.db.db.prepare('SELECT count(*) AS n FROM team_messages WHERE preferred_session IS NOT NULL').get() as { n: number }
const extras = { preferred_session: 'w', preferredSession: 'w' }

// @covers: team-routing-rules › A group message may carry a preferred session › Senders cannot set a preference
test("an agent's group mail and task handoff store no preferred session, whatever they pass", async () => {
  const send = await mailboxHandlers(mail.runtime.mailbox, 'dev').send_message({ to_kind: 'group', to_id: 'devs', body: 'Hi', ...extras })
  expect(stored(send.id).preferred_session).toBeNull()
  const scheduled = await mailboxHandlers(mail.runtime.mailbox, 'dev').schedule_message({ to_kind: 'group', to_id: 'devs', body: 'Later', delay_seconds: 60, ...extras })
  expect(stored(scheduled.id).preferred_session).toBeNull()

  const taskId = mail.task({ worktree: null })
  const result = await mail.runtime.results.submit({ kind: 'agent', sessionId: 'dev' }, taskId, { summary: 'Done', commit: 'abc123' })
  const handed = await taskHandlers(mail.runtime.tasks, 'dev', mail.runtime.results).task_handoff!({
    task_id: taskId, kind: 'review', result_id: result.id, target: 'reviewers', instructions: 'Review', ...extras,
  }) as { assignment: { messageId: string } }
  expect(stored(handed.assignment.messageId).preferred_session).toBeNull()
  // In process, an agent caller passing the field is refused before anything is written.
  await expect(mail.runtime.results.handoff({ kind: 'agent', sessionId: 'dev' }, taskId, {
    kind: 'fix', resultId: result.id, target: { kind: 'group', id: 'devs' }, instructions: 'Fix', preferredSession: () => 'w',
  })).rejects.toThrow('preferredSession')
  expect(allPreferred().n).toBe(0)
})

// @covers: team-routing-rules › A group message may carry a preferred session › Senders cannot set a preference
test("the human's dispatch and handoff refuse a preferred session and write nothing", async () => {
  const human = { kind: 'human' as const, team: repo.team }
  const taskId = mail.task({ worktree: null })
  const before = mail.db.db.prepare('SELECT count(*) AS n FROM team_messages').get() as { n: number }
  await expect(mail.runtime.assignments.dispatch(human, {
    taskId, target: { kind: 'group', id: 'devs' }, instruction: 'Build', requestKey: 'human-1', preferredSession: () => 'w',
  })).rejects.toThrow('preferredSession')
  const result = await mail.runtime.results.submit({ kind: 'agent', sessionId: 'dev' }, taskId, { summary: 'Done', commit: 'abc123' })
  await expect(mail.runtime.results.handoff(human, taskId, {
    kind: 'fix', resultId: result.id, target: { kind: 'group', id: 'devs' }, instructions: 'Fix', requestKey: 'human-2', preferredSession: () => 'w',
  })).rejects.toThrow('preferredSession')
  expect(mail.db.db.prepare('SELECT count(*) AS n FROM team_messages').get()).toEqual(before)
  // The same dispatch without one goes through.
  const plain = await mail.runtime.assignments.dispatch(human, { taskId, target: { kind: 'group', id: 'devs' }, instruction: 'Build', requestKey: 'human-3' })
  expect(stored(plain.message!.id).preferred_session).toBeNull()
})

test("Kawai's system dispatch stores the preferred session its thunk derives inside the transaction (control)", () => {
  const kawai: SystemCaller = { kind: 'system', team: repo.team, origin: { kind: 'execution', executionId: 'exec-1' } }
  const taskId = mail.task({ worktree: null })
  let inside = false
  const outcome = mail.runtime.assignments.dispatchWithin(kawai, {
    taskId, target: { kind: 'group', id: 'devs' }, instruction: 'Fix', requestKey: 'exec:exec-1:ui:attempt:2:0',
    preferredSession: () => { inside = mail.db.db.inTransaction; return 'w' },
  })
  expect(inside).toBe(true)
  expect(stored(outcome.message!.id).preferred_session).toBe('w')
  expect(mail.runtime.mailbox.store.get(outcome.message!.id)!.preferredSession).toBe('w')
})

test("a system caller of another origin stores none: the thunk is not even read", () => {
  const override: SystemCaller = { kind: 'system', team: repo.team, origin: { kind: 'override', decisionId: 'decision-1' } }
  const taskId = mail.runtime.tasks.store.create({
    teamId: repo.team.teamId, title: 'fix', direction: 'd', creator: { kind: 'system', sessionId: null }, worktree: null,
  }).id
  let read = false
  const outcome = mail.runtime.assignments.dispatchWithin(override, {
    taskId, target: { kind: 'group', id: 'devs' }, instruction: 'Fix', requestKey: 'override-1',
    preferredSession: () => { read = true; return 'w' },
  })
  expect(read).toBe(false)
  expect(stored(outcome.message!.id).preferred_session).toBeNull()
})
