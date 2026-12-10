// Base facts (a)–(f) of fix-round-session-affinity task 1.1, pinned on the
// unchanged routing and delivery runtime through the production mailbox
// composition (sessionAffinityMailHarness.ts): delivery to a member already
// in the task's worktree, archived sessions outside routing, the stale-pick
// retry and its clock, the owner hold's deadline, the shared connection of
// the mailbox and task stores, and the restart reconciliation.
// @reads: src/server/**/*.ts
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { createAffinityMail, createAffinityRepo, removeAffinityRepo, type AffinityMail, type AffinityRepo } from './sessionAffinityMailHarness'

let repo: AffinityRepo
let mail: AffinityMail
beforeAll(async () => { repo = await createAffinityRepo('kawai-affinity-facts-') })
afterAll(() => removeAffinityRepo(repo))
beforeEach(async () => {
  mail = await createAffinityMail(repo)
  await mail.writeGroup('devs', 'max: 4')
})
afterEach(async () => { await mail.close() })

const delivered = (messageId: string) => mail.deliveries.filter(entry => entry.messageId === messageId).map(entry => entry.sessionId)
const onePass = async () => { mail.runtime.dispatcher.notify(); await mail.runtime.dispatcher.settled() }

test('(a) a queued group handoff for a task worktree goes to an eligible idle member already there, without a spawn', async () => {
  mail.member('w')
  const id = mail.enqueue({ taskId: mail.task() })
  await mail.settle()
  expect(delivered(id)).toEqual(['w'])
  expect(mail.spawnCalls).toEqual([])
  expect(mail.runtime.mailbox.store.get(id)).toMatchObject({ state: 'claimed', claimedBy: 'w' })
})

test('(b) an archived session is no routing candidate, and no routing pass changes any archived state', async () => {
  const archivedAt = '2026-12-09T11:00:00.000Z'
  mail.member('gone', { archivedAt })
  const id = mail.enqueue({ taskId: mail.task() })
  await mail.settle()
  // The group spawned a member for the worktree; the archived member took nothing.
  expect(delivered(id)).toEqual(['spawned-1'])
  expect(mail.spawnCalls).toHaveLength(1)
  expect(mail.records.get('gone')!.archivedAt).toBe(archivedAt)
  expect(mail.restores).toEqual([])
  for (const call of mail.decisions) expect(call.decision).not.toBe('member:gone')
})

test('(c) a refused claim on attempts 0 and 1 is routed again after the awaited push, with a fresh clock; attempt 2 is the last', async () => {
  for (const id of ['a', 'b', 'c']) mail.member(id)
  const t0 = mail.clock.now
  // A human turn starts inside each awaited prepare, and the clock moves 1 ms.
  mail.onPrepare = sessionId => { mail.records.get(sessionId)!.status = 'working'; mail.clock.now += 1 }
  const id = mail.enqueue({ taskId: mail.task() })
  await onePass()
  const calls = mail.routeCalls.filter(call => call.messageId === id)
  expect(calls.map(call => call.attempt)).toEqual([0, 1, 2])
  expect(calls.map(call => call.at)).toEqual([t0, t0 + 1, t0 + 2])
  // The router's own decisions carry the clock each call read.
  expect(mail.decisions.filter(entry => entry.messageId === id).map(entry => Date.parse(entry.at))).toEqual([t0, t0 + 1, t0 + 2])
  // Each retry's route() follows the refused push's completed prepare.
  const picks = mail.events.filter(event => event.startsWith('prepare:')).map(event => event.slice('prepare:'.length))
  expect(new Set(picks).size).toBe(3)
  expect(mail.events).toEqual([
    'route:0', `prepare:${picks[0]}`, `prepared:${picks[0]}`,
    'route:1', `prepare:${picks[1]}`, `prepared:${picks[1]}`,
    'route:2', `prepare:${picks[2]}`, `prepared:${picks[2]}`,
  ])
  expect(mail.runtime.mailbox.store.get(id)).toMatchObject({ state: 'queued', claimedBy: null })
  expect(mail.deliveries).toEqual([])
})

test("(d) the task owner's hold ends at the message's due time plus the group's affinity wait", async () => {
  await mail.writeGroup('devs', 'max: 4\naffinity: task-owner\naffinityWait: 10')
  mail.member('owner', { status: 'working' })
  mail.member('b')
  const taskId = mail.task({ owner: 'owner' })
  const due = mail.clock.now + 60_000
  const deadline = due + 10 * 60_000
  const id = mail.enqueue({ taskId, affinityTask: taskId, deliverAt: new Date(due).toISOString() })
  mail.clock.now = deadline - 1
  await mail.settle()
  expect(delivered(id)).toEqual([])
  expect(mail.runtime.waitingFor(repo.team.teamId)[id]!.blocker).toEqual({
    kind: 'owner-busy', sessionIds: ['owner'], retryAt: new Date(deadline).toISOString(),
  })
  mail.clock.now = deadline
  await mail.settle()
  expect(delivered(id)).toEqual(['b'])
})

test('(e) the mailbox store and the task store write through one connection: a journal entry rolls back with a mailbox transaction', async () => {
  mail.member('w')
  const store = mail.runtime.mailbox.store
  const tasks = mail.runtime.tasks.store
  const taskId = mail.task()
  const id = mail.enqueue({ taskId })
  const before = tasks.journal(taskId).length
  const write = (fail: boolean) => mail.db.db.transaction(() => {
    expect(store.claim(id, 'w')).toBe(true)
    tasks.appendJournal(taskId, { kind: 'system', sessionId: null }, 'inside the claim')
    if (fail) throw new Error('rolled back')
  }).immediate()
  expect(() => write(true)).toThrow('rolled back')
  expect(store.get(id)).toMatchObject({ state: 'queued', claimedBy: null })
  expect(tasks.journal(taskId)).toHaveLength(before)
  write(false)
  expect(store.get(id)).toMatchObject({ state: 'claimed', claimedBy: 'w' })
  expect(tasks.journal(taskId).map(entry => entry.text)).toContain('inside the claim')
})

test('(f) markDelivered alone records a found receipt; after a restart an unpushed claim and a pushed claim without a receipt are both queued again', async () => {
  // Every production branch on a found receipt calls markDelivered on that line.
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(full) } else if (entry.name.endsWith('.ts')) files.push(full)
    }
  }
  walk(path.join(import.meta.dir, '..'))
  const foundLines = files.flatMap(file => fs.readFileSync(file, 'utf8').split('\n')
    .filter(line => /===\s*'found'/.test(line)).map(line => ({ file: path.relative(path.join(import.meta.dir, '..'), file), line: line.trim() })))
  expect(foundLines.map(entry => entry.file).sort()).toEqual(['team/receipt.ts', 'team/sessionMailbox.ts'])
  for (const entry of foundLines) expect(entry.line).toContain('markDelivered(')

  for (const id of ['a', 'b', 'c']) mail.member(id, { status: 'working' })
  const store = mail.runtime.mailbox.store
  const unpushed = mail.enqueue({ taskId: mail.task() })
  const absent = mail.enqueue({ taskId: mail.task() })
  const found = mail.enqueue({ taskId: mail.task() })
  store.claim(unpushed, 'a')
  store.claim(absent, 'b'); store.markPushed(absent)
  store.claim(found, 'c'); store.markPushed(found)
  // Only `found` reached its transcript: deliver it through c's driver.
  mail.runtime.dispatcher.close()
  const envelope = (await import('../team/envelope')).messageEnvelope(store.get(found)!)
  ;(mail.runtime as unknown as { options: { getDriver: (id: string) => { deliver: (e: unknown) => void } } }).options.getDriver('c').deliver(envelope)
  // No member is idle and no spawn succeeds, so the requeued rows stay queued.
  mail.spawnMode = 'fail'
  mail.restart()
  await mail.runtime.dispatcher.settled()
  const after = mail.runtime.mailbox.store
  expect(after.get(unpushed)).toMatchObject({ claimedBy: null })
  expect(after.get(absent)).toMatchObject({ claimedBy: null })
  expect(after.eventsFor(unpushed).map(event => event.kind)).toContain('requeued')
  expect(after.eventsFor(absent).map(event => event.kind)).toContain('requeued')
  expect(after.get(found)).toMatchObject({ state: 'delivered', claimedBy: 'c' })
  expect(after.eventsFor(found).filter(event => event.kind === 'delivered')).toHaveLength(1)
})
