// Base fact (c) of rework-loop-metrics task 1.1, pinned against the
// unchanged mailbox store: every transition method is run from every state
// the store can reach, and the matrix of (event kind, state left, state
// entered) it writes into `team_message_events` is compared with the design's
// D1 table. Also pinned: each event takes the next `seq` and records the
// state it left; the send is `seq` 1 with a null `prev_state` (a
// `dead-lettered` send when over the hop limit); a requeue or release clears
// the assignment's `claimed_at` (`syncFromMail`); a forwarded or dead-lettered
// row keeps its claimant; a claimed message cannot be retried.
import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SessionDatabase } from '../db'
import { AssignmentStore } from '../team/assignmentStore'
import { MailboxStore } from '../team/mailboxStore'
import { TaskStore } from '../team/taskStore'
import { freshTestDatabase } from './helpers/testDatabase'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rework-base-mailbox-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
let dbs = 0
function open(recipientExists?: (id: string) => boolean): { db: SessionDatabase; mail: MailboxStore } {
  const db = freshTestDatabase(path.join(root, `db-${++dbs}`, 'kawai.db'))
  return { db, mail: new MailboxStore(db.db, recipientExists ? { recipientExists } : {}) }
}

const TEAM = 'team'
const send = (mail: MailboxStore, extra: Partial<Parameters<MailboxStore['enqueue']>[0]> = {}) => mail.enqueue({
  teamId: TEAM, toKind: 'group', toId: 'devs', fromSession: 'lead', fromGroup: 'lead', originPath: '/repo', body: 'b', ...extra,
})

// Reaching each state through the store's own methods only.
const REACH: Record<string, (mail: MailboxStore, id: string) => void> = {
  queued: () => {},
  spawning: (mail, id) => { mail.reserveForSpawn(id) },
  'awaiting-request': (mail, id) => { mail.holdForRequest(id) },
  claimed: (mail, id) => { mail.claim(id, 'dev') },
  uncertain: (mail, id) => { mail.claim(id, 'dev'); mail.holdUncertain(id, 'lost') },
  delivered: (mail, id) => { mail.claim(id, 'dev'); mail.markDelivered(id) },
  parked: (mail, id) => { mail.claim(id, 'dev'); mail.markDelivered(id); mail.park(id, '2099-01-01T00:00:00.000Z', 'resume-x') },
  dead: (mail, id) => { mail.deadLetter(id, 'gone') },
  forwarded: (mail, id) => { mail.claim(id, 'dev'); mail.markDelivered(id); mail.markForwarded(id, 'next') },
  cancelled: (mail, id) => { mail.cancel(id, { kind: 'human' }) },
  discarded: (mail, id) => { mail.deadLetter(id, 'gone'); mail.discard(id, { kind: 'human' }) },
}
const STATES = Object.keys(REACH)

const OPS: Record<string, (mail: MailboxStore, id: string) => unknown> = {
  claim: (mail, id) => mail.claim(id, 'dev2'),
  claimSpawned: (mail, id) => mail.claimSpawned(id, 'dev2'),
  reserveForSpawn: (mail, id) => mail.reserveForSpawn(id),
  holdForRequest: (mail, id) => mail.holdForRequest(id),
  markPushed: (mail, id) => mail.markPushed(id),
  deliverOnSend: (mail, id) => mail.deliverOnSend(id),
  markDelivered: (mail, id) => mail.markDelivered(id),
  requeue: (mail, id) => mail.requeue(id),
  deadLetter: (mail, id) => mail.deadLetter(id, 'r'),
  deadLetterDelivered: (mail, id) => mail.deadLetterDelivered(id, 'context-exhausted'),
  deadLetterDirectTo: (mail, id) => mail.deadLetterDirectTo(mail.get(id)!.toId!, 'killed'),
  holdUncertain: (mail, id) => mail.holdUncertain(id, 'r'),
  park: (mail, id) => mail.park(id, '2099-01-01T00:00:00.000Z', 'resume-y'),
  unpark: (mail, id) => mail.unpark(id),
  release: (mail, id) => mail.release(id, 'devs'),
  markForwarded: (mail, id) => mail.markForwarded(id, 'r'),
  cancel: (mail, id) => mail.cancel(id, { kind: 'human' }),
  retry: (mail, id) => mail.retry(id),
  discard: (mail, id) => mail.discard(id, { kind: 'human' }),
}

/** Every (kind, prev_state → state) the store writes, from every reachable state, as `kind: from>to` strings. */
function transitionMatrix(recipientExists?: (id: string) => boolean, ops = Object.keys(OPS), direct = false): string[] {
  const out = new Set<string>()
  const { db, mail } = open(recipientExists)
  // Test-only: no fsync per transition, so the ~200 cells run in a second.
  db.db.exec('PRAGMA synchronous = OFF')
  let n = 0
  for (const op of ops) {
    for (const state of STATES) {
      // One message per cell; deadLetterDirectTo selects session mail, so each cell has its own recipient.
      const id = send(mail, direct || op === 'deadLetterDirectTo' ? { toKind: 'session', toId: `dev-${++n}` } : {}).id
      REACH[state]!(mail, id)
      expect(mail.get(id)!.state).toBe(state as never)
      const before = mail.eventsFor(id).length
      OPS[op]!(mail, id)
      for (const event of mail.eventsFor(id).slice(before)) out.add(`${event.kind}: ${event.prevState}>${mail.get(id)!.state}`)
    }
  }
  db.close()
  return [...out].sort()
}

// The D1 table: the state each event proves.
const D1_PROVES: Record<string, string> = {
  sent: 'queued', requeued: 'queued', released: 'queued', retried: 'queued', reserved: 'spawning', 'held-for-request': 'awaiting-request',
  claimed: 'claimed', pushed: 'claimed', 'held-uncertain': 'uncertain', delivered: 'delivered', parked: 'parked', unparked: 'delivered',
  forwarded: 'forwarded', 'dead-lettered': 'dead', cancelled: 'cancelled', discarded: 'discarded',
}

test('1.1(c): the store\'s transitions, by event kind, state left and state entered, match D1\'s table', () => {
  const matrix = transitionMatrix()
  expect(matrix).toEqual([
    'cancelled: awaiting-request>cancelled', 'cancelled: parked>cancelled', 'cancelled: queued>cancelled',
    'claimed: awaiting-request>claimed', 'claimed: queued>claimed', 'claimed: spawning>claimed',
    'dead-lettered: awaiting-request>dead', 'dead-lettered: claimed>dead', 'dead-lettered: delivered>dead', 'dead-lettered: queued>dead',
    'dead-lettered: spawning>dead', 'dead-lettered: uncertain>dead',
    'delivered: claimed>delivered', 'delivered: queued>delivered', 'delivered: uncertain>delivered',
    'discarded: dead>discarded', 'discarded: uncertain>discarded',
    'forwarded: delivered>forwarded', 'forwarded: parked>forwarded',
    'held-for-request: queued>awaiting-request', 'held-uncertain: claimed>uncertain',
    'parked: delivered>parked', 'parked: parked>parked', 'pushed: claimed>claimed',
    'released: delivered>queued', 'released: parked>queued',
    'requeued: awaiting-request>queued', 'requeued: claimed>queued', 'requeued: spawning>queued',
    'reserved: queued>spawning', 'retried: dead>queued', 'retried: uncertain>queued', 'unparked: parked>delivered',
  ])
  // Every written event leaves the state D1 says it proves.
  for (const row of matrix) {
    const [kind, move] = row.split(': ') as [string, string]
    expect(`${kind}>${move.split('>')[1]}`).toBe(`${kind}>${D1_PROVES[kind]}`)
  }
  // The named facts: delivered from uncertain; a delivered message dead-lettered; a dead one retried to queued;
  // a claimed message cannot be retried (no `retried: claimed>…` row).
  expect(matrix).toContain('delivered: uncertain>delivered')
  expect(matrix).toContain('dead-lettered: delivered>dead')
  expect(matrix).toContain('retried: dead>queued')
  expect(matrix.some(row => row.startsWith('retried: claimed'))).toBe(false)
  // `delivered` from queued is `deliverOnSend`, human-addressed mail only (observed beyond Context's "from claimed or uncertain").
})

test('1.1(c): a retry to a killed recipient dead-letters a direct dead or an uncertain message again', () => {
  // Session-addressed dead mail and any uncertain mail name a recipient; group-addressed dead mail is retried to its group.
  expect(transitionMatrix(() => false, ['retry'], true)).toEqual(['dead-lettered: dead>dead', 'dead-lettered: uncertain>dead'])
  expect(transitionMatrix(() => false, ['retry'])).toEqual(['dead-lettered: uncertain>dead', 'retried: dead>queued'])
})

test('1.1(c): the send is seq 1 with a null prev_state; each later event takes the next seq and records the state it left', () => {
  const { db, mail } = open()
  const id = send(mail).id
  mail.claim(id, 'dev')
  mail.markPushed(id)
  mail.holdUncertain(id, 'lost')
  mail.retry(id)
  mail.claim(id, 'dev')
  mail.markDelivered(id)
  mail.park(id, '2099-01-01T00:00:00.000Z', 'resume')
  mail.unpark(id)
  mail.release(id, 'devs')
  const rows = db.db.prepare('SELECT seq, kind, prev_state FROM team_message_events WHERE message_id = ? ORDER BY seq').all(id)
  expect(rows).toEqual([
    { seq: 1, kind: 'sent', prev_state: null }, { seq: 2, kind: 'claimed', prev_state: 'queued' },
    { seq: 3, kind: 'pushed', prev_state: 'claimed' }, { seq: 4, kind: 'held-uncertain', prev_state: 'claimed' },
    { seq: 5, kind: 'retried', prev_state: 'uncertain' }, { seq: 6, kind: 'claimed', prev_state: 'queued' },
    { seq: 7, kind: 'delivered', prev_state: 'claimed' }, { seq: 8, kind: 'parked', prev_state: 'delivered' },
    { seq: 9, kind: 'unparked', prev_state: 'parked' }, { seq: 10, kind: 'released', prev_state: 'delivered' },
  ])
  // A refused transition writes no event.
  expect(mail.retry(id)).toBe(false)
  expect(mail.eventsFor(id)).toHaveLength(10)
  // Over the hop limit the send itself is the dead-letter.
  const dead = send(mail, { hopLimit: 0 })
  expect(dead.state).toBe('dead')
  expect(db.db.prepare('SELECT seq, kind, prev_state FROM team_message_events WHERE message_id = ?').all(dead.id))
    .toEqual([{ seq: 1, kind: 'dead-lettered', prev_state: null }])
  db.close()
})

test('1.1(c): a forwarded or dead-lettered row keeps its claimant; a requeue or release clears the message\'s and the assignment\'s claim', () => {
  const { db, mail } = open()
  const forwarded = send(mail).id
  REACH.forwarded!(mail, forwarded)
  expect(mail.get(forwarded)).toMatchObject({ state: 'forwarded', claimedBy: 'dev' })
  const deadClaimed = send(mail).id
  mail.claim(deadClaimed, 'dev')
  mail.deadLetter(deadClaimed, 'gone')
  expect(mail.get(deadClaimed)).toMatchObject({ state: 'dead', claimedBy: 'dev' })
  const deadDelivered = send(mail).id
  REACH.delivered!(mail, deadDelivered)
  mail.deadLetterDelivered(deadDelivered, 'context-exhausted')
  expect(mail.get(deadDelivered)).toMatchObject({ state: 'dead', claimedBy: 'dev' })
  expect(mail.get(deadDelivered)!.deliveredAt).not.toBeNull()

  // The assignment's claim is a mutable copy the mail's transitions rewrite.
  const assignments = new AssignmentStore(db.db, mail)
  const tasks = new TaskStore(db.db, mail, assignments)
  const task = tasks.create({ teamId: TEAM, title: 'T', direction: 'd', creator: { kind: 'human', sessionId: null } })
  const claimOf = (id: string) => db.db.prepare('SELECT claimed_by, claimed_at FROM team_task_assignments WHERE message_id = ?').get(id) as Record<string, unknown>
  const dispatch = (key: string) => {
    const message = send(mail, { taskId: task.id })
    assignments.insert({ teamId: TEAM, taskId: task.id, requestKey: key, targetKind: 'group', targetId: 'devs', role: null, instruction: 'i',
      creator: { kind: 'human', sessionId: null }, messageId: message.id })
    return message.id
  }
  const requeued = dispatch('k1')
  mail.claim(requeued, 'dev')
  expect(claimOf(requeued).claimed_at).not.toBeNull()
  mail.requeue(requeued)
  expect(claimOf(requeued)).toEqual({ claimed_by: null, claimed_at: null })
  const released = dispatch('k2')
  mail.claim(released, 'dev')
  mail.markDelivered(released)
  expect(claimOf(released).claimed_by).toBe('dev')
  mail.release(released, 'devs')
  expect(claimOf(released)).toEqual({ claimed_by: null, claimed_at: null })
  // A new claim overwrites the copy: the first claim's time is gone from the row, kept only in the events.
  mail.claim(released, 'dev3')
  expect(claimOf(released).claimed_by).toBe('dev3')
  expect(mail.eventsFor(released).filter(e => e.kind === 'claimed')).toHaveLength(2)
  assignments.close()
  db.close()
})
