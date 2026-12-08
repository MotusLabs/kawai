// The dispatcher's idle order against held input (chat-held-messages D5):
// `idleSince` excludes `heldInput` rows, so a member's idle time for group
// routing starts when its held list clears, not when its status went idle.
// Delivery itself is refused by the shared eligibility (heldMessagesMail).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { schemaDb } from './schemaDb'
import { MailDispatcher, type MailRecipient } from '../team/dispatcher'
import { MailboxStore } from '../team/mailboxStore'

let db: Database
let store: MailboxStore
let dispatcher: MailDispatcher
let recipients: MailRecipient[]
let delivered: Array<{ recipient: string; id: string }>
const member = (sessionId: string, fields: Partial<MailRecipient> = {}): MailRecipient =>
  ({ sessionId, teamId: 'team', groupId: 'devs', idle: true, pendingRequest: false, available: true, ...fields })
beforeEach(() => {
  db = schemaDb(':memory:'); store = new MailboxStore(db)
  recipients = []
  delivered = []
  dispatcher = new MailDispatcher(store, {
    recipients: () => recipients,
    prepare: async () => {},
    interrupt: async () => {},
    deliver: (id, peer) => { delivered.push({ recipient: id, id: peer.messageId }); recipients.find(row => row.sessionId === id)!.idle = false },
    watchReceipt: () => {},
  })
})
afterEach(() => { dispatcher.close(); db.close() })
const dispatch = async () => { dispatcher.notify(); await dispatcher.settled() }

test('a member idle by status but holding queued messages enters the idle order only once its list clears', async () => {
  recipients.push(member('held', { heldInput: true }))
  await dispatch()
  recipients.push(member('other'))
  await dispatch()
  recipients[0]!.heldInput = false
  const mail = store.enqueue({ teamId: 'team', toKind: 'group', toId: 'devs', fromSession: 'lead', fromGroup: null, originPath: '/repo', body: 'Work' })
  await dispatch()
  // "other" has been idle longer in the idle order: "held" joined it only now.
  expect(delivered).toEqual([{ recipient: 'other', id: mail.id }])
})
