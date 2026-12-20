// keyedSendFixture.ts - The production composition a keyed team message send
// runs through (team-pending-feedback D5, OW3): the real ChatConnections
// routing to MessageConnections, a real TeamMailbox, MailboxStore and
// MessageFeed over a fresh migrated database, two teams on disk, and one
// session recipient that a test can make unknown or known. Three controls:
// - `holdPrepares` wraps the real TeamMailbox's prepareSend/prepareReply on
//   the instance: the real checks run, then the send parks on a gate the test
//   releases, so two sends can both pass the lookup and resume in either
//   order (S6, S10);
// - `announce.reject` makes the announcement (`PreparedMail.after`, which
//   calls the mailbox's onChange) throw after the commit (S9);
// - `prepares` counts the mailbox checks run, and `parent()` seeds a message
//   to reply to;
// - `rows()` reads every team_messages, team_message_events and
//   team_message_commands row, so an oracle never watches only the ledger;
// - `teamScopes` is the manager's own resolver object, so a test can hold
//   team resolution by wrapping its `resolve` (keyed opens, D7b K10).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatSessionRecord } from '../../db'
import type { ChatSessionManager } from '../../chat/ChatSessionManager'
import { ChatConnections } from '../../chat/ChatConnections'
import { TeamMailbox } from '../../team/TeamMailbox'
import { MailboxStore } from '../../team/mailboxStore'
import { MessageFeed } from '../../team/messageFeed'
import { MessageQuery } from '../../team/messageQuery'
import { TaskStore } from '../../team/taskStore'
import { clearTeamCache, resolveTeam, type TeamIdentity } from '../../team/teamIdentity'
import type { ClientMessage, ServerMessage } from '../../../shared/types'
import { freshTestDatabase } from './testDatabase'
import { schemaCopy } from '../schemaDb'

export type SendResult = Extract<ServerMessage, { type: 'team-message-send-result' }>

export interface Client {
  frames: ServerMessage[]
  /** Hand one client frame to the server, as the socket would. */
  handle(message: ClientMessage): Promise<unknown>
  /** The socket closed: later frames sent to it are lost, and the server forgets it. */
  close(): void
  results(): SendResult[]
}

export interface Rows {
  messages: Record<string, unknown>[]
  events: Record<string, unknown>[]
  commands: Record<string, unknown>[]
}

export interface Gate {
  /** Resolves once `count` sends have parked after their checks. */
  parked(count: number): Promise<void>
  /** How many sends have parked at this gate so far. */
  count(): number
  /** Stop holding: later sends pass straight through, and every parked send resumes. */
  free(): void
  /** Resume the parked send with this index (arrival order, from 0). */
  release(index: number): void
}

export type KeyedSendFixture = Awaited<ReturnType<typeof keyedSendFixture>>

/**
 * `memory: true` opens an in-memory copy of the migrated schema instead of a
 * fresh file database: the same tables, for the property's many cases.
 */
export async function keyedSendFixture(options: { memory?: boolean } = {}) {
  clearTeamCache()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-keyed-send-'))
  const project = path.join(dir, 'project')
  const elsewhere = path.join(dir, 'elsewhere')
  for (const root of [project, elsewhere]) {
    fs.mkdirSync(path.join(root, '.kawai/groups'), { recursive: true })
    fs.writeFileSync(path.join(root, '.kawai/groups/devs.md'), '---\ndescription: Developers\n---\nBuild features')
    // A group with task affinity makes `enqueue` open its own nested transaction.
    fs.writeFileSync(path.join(root, '.kawai/groups/owners.md'), '---\ndescription: Owners\naffinity: task-owner\n---\nOwn tasks')
  }
  const records = new Map<string, ChatSessionRecord>()
  const recipient: ChatSessionRecord = {
    sessionId: 'dev', projectPath: project, groupId: 'devs', name: 'dev', sdkSessionId: null,
    status: 'waiting', createdAt: '', lastActivityAt: '',
  }
  const session = options.memory ? null : freshTestDatabase(path.join(dir, 'kawai.db'))
  const db = session?.db ?? schemaCopy()
  const store = new MailboxStore(db)
  const tasks = new TaskStore(db)
  const announce = { reject: false, calls: 0 }
  const mailbox = new TeamMailbox(store, {
    getSession: id => records.get(id), homeDir: dir, tasks,
    onChange: () => {
      announce.calls += 1
      if (announce.reject) throw new Error('announcement rejected')
    },
  })
  const feed = new MessageFeed(store, new MessageQuery(db))
  const team: TeamIdentity = await resolveTeam(project)
  const other: TeamIdentity = await resolveTeam(elsewhere)
  const teamScopes = {
    resolve: async (teamPath: string): Promise<TeamIdentity | undefined> =>
      teamPath === project ? team : teamPath === elsewhere ? other : undefined,
  }
  const manager = {
    has: (id: string) => records.has(id),
    whenRestored: () => Promise.resolve(),
    teams: { teamOf: (id: string) => (records.has(id) ? team : undefined) },
    teamScopes,
    mailbox, messages: feed,
    tasks: { store: tasks }, dispatcher: { notify: () => {} },
    directory: { list: () => [] },
  } as unknown as ChatSessionManager
  const connections = new ChatConnections(manager)

  const connect = (): Client => {
    const frames: ServerMessage[] = []
    let open = true
    const connection = { send: (message: ServerMessage) => { if (open) frames.push(message) } }
    return {
      frames,
      handle: message => connections.handle(connection as never, message),
      close: () => { open = false; connections.disconnect(connection as never) },
      results: () => frames.filter((frame): frame is SendResult => frame.type === 'team-message-send-result'),
    }
  }

  // The wrappers are installed once; each holdPrepares() starts a fresh gate.
  let park: (() => Promise<void>) | null = null
  const realSend = mailbox.prepareSend.bind(mailbox)
  const realReply = mailbox.prepareReply.bind(mailbox)
  // `prepares` counts the mailbox's checks run, so a replay can show it ran none.
  const prepares = { send: 0, reply: 0 }
  mailbox.prepareSend = async (...args) => { prepares.send += 1; const prepared = await realSend(...args); await park?.(); return prepared }
  mailbox.prepareReply = async (...args) => { prepares.reply += 1; const prepared = await realReply(...args); await park?.(); return prepared }
  const holdPrepares = (): Gate => {
    const waiting: Array<() => void> = []
    const arrivals: Array<() => void> = []
    park = () => new Promise<void>(resolve => {
      waiting.push(resolve)
      for (const arrived of arrivals.splice(0)) arrived()
    })
    return {
      parked: async count => {
        while (waiting.length < count) await new Promise<void>(resolve => arrivals.push(resolve))
      },
      count: () => waiting.length,
      free: () => {
        park = null
        for (const resume of waiting) resume()
      },
      release: index => {
        const resume = waiting[index]
        if (!resume) throw new Error(`No parked send ${index}`)
        resume()
      },
    }
  }

  const rows = (): Rows => ({
    messages: db.prepare('SELECT * FROM team_messages ORDER BY created_at, id').all() as Record<string, unknown>[],
    events: db.prepare('SELECT * FROM team_message_events ORDER BY message_id, seq').all() as Record<string, unknown>[],
    commands: db.prepare('SELECT * FROM team_message_commands ORDER BY team_id, command_id').all() as Record<string, unknown>[],
  })

  const close = () => {
    feed.close()
    if (session) session.close()
    else db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  return {
    dir, project, elsewhere, db, store, tasks, mailbox, feed, team, other, announce, connections, prepares, teamScopes,
    /** An agent message from session `dev` to the human, which the human may reply to. */
    parent: (body: string) => store.enqueue({
      teamId: team.teamId, toKind: 'human', toId: null, fromKind: 'agent', fromSession: 'dev', fromGroup: 'devs',
      originPath: project, body,
    }),
    /** Make the session recipient `dev` known (true) or unknown (false). */
    setRecipient: (known: boolean) => { if (known) records.set('dev', recipient); else records.delete('dev') },
    connect, holdPrepares, rows, close,
  }
}
