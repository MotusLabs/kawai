// Held-message harness (chat-held-messages): the production composition —
// ChatConnections over the real ChatSessionManager, the Claude runtime
// adapter and the agent-runtime package — over a scripted CLI that records
// every prompt it reads. "Admitted" texts are those prompts, in order: what
// the agent was actually handed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatEvent, ChatHeldMessage } from '../../../shared/chat'
import type { ClientMessage, ServerMessage } from '../../../shared/types'
import { ChatConnections } from '../../chat/ChatConnections'
import { ChatSessionManager } from '../../chat/ChatSessionManager'
import type { ChatImageStore } from '../../chat/images/ChatImageStore'
import type { ChatQueryFactory } from '../../chat/provider/claudeDriverTypes'
import type { SessionDatabase } from '../../db'
import { SessionRegistry } from '../../SessionRegistry'
import type { SessionMailbox } from '../../team/sessionMailbox'
import { freshTestDatabase } from './testDatabase'

export interface ScriptedCli {
  prompts: SDKUserMessage[]
  options: Options
  closed: boolean
  interrupts: number
  /** Called on every interrupt, before it resolves (ordering probes). */
  onInterrupt?: () => void
  push(message: Record<string, unknown>): void
}

/** A CLI double: reads every prompt the package writes; yields what the test pushes. */
export function scriptedCli(clis: ScriptedCli[]): ChatQueryFactory {
  return ({ prompt, options }) => {
    const queue: SDKMessage[] = []
    let wake: (() => void) | null = null
    const cli: ScriptedCli = {
      prompts: [], options: options as Options, closed: false, interrupts: 0,
      push: message => {
        queue.push({ uuid: crypto.randomUUID(), session_id: 'sdk-held', ...message } as unknown as SDKMessage)
        wake?.()
      },
    }
    clis.push(cli)
    void (async () => { for await (const message of prompt) cli.prompts.push(message) })()
    const stream = (async function* () {
      while (!cli.closed) {
        if (queue.length === 0) await new Promise<void>(resolve => (wake = resolve))
        while (queue.length > 0) yield queue.shift()!
      }
    })()
    return Object.assign(stream, {
      interrupt: () => { cli.interrupts += 1; cli.onInterrupt?.(); return Promise.resolve() },
      close: () => { cli.closed = true; wake?.() },
    }) as unknown as Query
  }
}

export async function until(probe: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!probe()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
export const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))

export const INIT = { type: 'system', subtype: 'init', model: 'claude-test', tools: [], slash_commands: [] }
export const resultFor = (uuids: string[]) => ({
  type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1, total_cost_usd: 0, duration_ms: 1,
  duration_api_ms: 1, usage: { input_tokens: 1, output_tokens: 1 }, user_message_uuid: uuids[0], user_message_uuids: uuids,
})

/** The text of one prompt the CLI read. */
export function promptText(message: SDKUserMessage): string {
  const content = message.message.content
  if (typeof content === 'string') return content
  return content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
}

/** One test connection: every frame the server sent it. */
export interface Peer { sent: ServerMessage[]; send(message: ServerMessage): void }
export const peer = (): Peer => {
  const sent: ServerMessage[] = []
  return { sent, send: message => { sent.push(message) } }
}

/** A one-shot gate on the manager's driver preparation (`ensureDriver`). */
export interface DriverGate {
  /** The gated call has started and is waiting. */
  reached(): boolean
  /** Let the gated call continue. */
  open(): void
}

export interface HeldHarness {
  dir: string
  db: SessionDatabase
  manager: ChatSessionManager
  connections: ChatConnections
  clis: ScriptedCli[]
  events: ChatEvent[]
  sessionId: string
  /** Every text the agent was handed, in order. */
  admitted(): string[]
  handle(from: Peer, message: ClientMessage): Promise<void>
  attach(from: Peer): Promise<void>
  /** A human send through the connection (no delivery: today's path). */
  send(from: Peer, text: string, extra?: Partial<Extract<ClientMessage, { type: 'chat-send' }>>): Promise<void>
  /** Open a turn with `text` and wait until the session is working. */
  openTurn(from: Peer, text: string): Promise<void>
  /** End the CLI's current turn, naming every prompt read so far and not yet finished; resolves on its completed or interrupted event. */
  endTurn(): Promise<void>
  /**
   * The CLI's side of an interrupt: the owed result of the interrupted turn
   * (its unfinished prompts below `upTo`, by default the oldest one), then,
   * unless `init` is false, the init that opens the next turn.
   */
  settleInterrupted(options?: { upTo?: number; init?: boolean }): Promise<void>
  status(): string | undefined
  /** Apply a status patch through the manager's own patch path (table R's input). */
  patchStatus(status: 'working' | 'waiting' | 'permission' | 'unknown'): void
  /** Open a real permission card on the running turn; resolves once the status reads permission. */
  requestPermission(): Promise<void>
  /** The session's mailbox, for table R's claimed and urgent-mail inputs. */
  teamMail(): SessionMailbox
  heldOf(from: Peer): ChatHeldMessage[][]
  /**
   * Hold the first `ensureDriver` call made while `when()` is true until
   * `open()`: the release's driver preparation, with its entry still listed.
   */
  gateDriver(when: () => boolean): DriverGate
  close(): Promise<void>
}

export async function heldHarness(options: { db?: SessionDatabase; dir?: string; imageStore?: ChatImageStore; groupId?: string; authCheck?: () => boolean } = {}): Promise<HeldHarness> {
  const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-held-'))
  // A plain-directory team; `groupId` adds that group so group mail can route to the session.
  if (options.groupId) {
    fs.mkdirSync(path.join(dir, '.kawai/groups'), { recursive: true })
    fs.writeFileSync(path.join(dir, `.kawai/groups/${options.groupId}.md`), '---\ndescription: Developers\n---\nBuild features')
  }
  const db = options.db ?? freshTestDatabase(path.join(dir, 'db.sqlite'))
  const clis: ScriptedCli[] = []
  const events: ChatEvent[] = []
  let connections: ChatConnections | undefined
  const manager = new ChatSessionManager({
    db, registry: new SessionRegistry(), authCheck: options.authCheck ?? (() => true), isDirectory: () => true, profileCatalogHome: dir,
    onEvent: (_id, event) => { events.push(event); connections?.publish(_id, event) },
    // The bootstrap wiring of the held-list broadcast (D6).
    onHeldMessages: (sessionId, held) => connections?.publishHeld(sessionId, held),
    queryFactory: scriptedCli(clis),
    ...(options.imageStore ? { imageStore: options.imageStore } : {}),
    providerUsageFetch: (async () => { throw Error('No network in tests') }) as unknown as typeof fetch,
  })
  await manager.whenRestored()
  connections = new ChatConnections(manager)
  const created = manager.createSession({ projectPath: dir, ...(options.groupId ? { groupId: options.groupId } : {}) })
  if (!created.ok) throw Error(created.error)
  const sessionId = created.session.id
  await until(() => manager.teams.teamOf(sessionId) !== undefined)
  let finished = 0
  const conns = connections
  const h: HeldHarness = {
    dir, db, manager, connections: conns, clis, events, sessionId,
    admitted: () => clis.flatMap(cli => cli.prompts.map(promptText)),
    handle: (from, message) => conns.handle(from, message),
    attach: async from => { await conns.handle(from, { type: 'chat-attach', sessionId }); await until(() => clis.length > 0) },
    send: (from, text, extra = {}) => conns.handle(from, { type: 'chat-send', sessionId, text, ...extra }),
    openTurn: async (from, text) => {
      const before = h.admitted().length
      await h.send(from, text)
      await until(() => h.admitted().length === before + 1)
      clis.at(-1)!.push(INIT)
      await until(() => h.status() === 'working' && events.some(event => event.type === 'turn_started'))
      await settle()
    },
    endTurn: async () => {
      const cli = clis.at(-1)!
      const uuids = cli.prompts.slice(finished).map(prompt => String(prompt.uuid))
      finished = cli.prompts.length
      // An interrupted turn ends as turn_interrupted; any other as turn_completed.
      const ended = () => events.filter(event => event.type === 'turn_completed' || event.type === 'turn_interrupted').length
      const before = ended()
      cli.push(resultFor(uuids))
      await until(() => ended() > before)
      await settle()
    },
    settleInterrupted: async ({ upTo, init = true } = {}) => {
      const cli = clis.at(-1)!
      const end = upTo ?? finished + 1
      if (end > finished) {
        cli.push(resultFor(cli.prompts.slice(finished, end).map(prompt => String(prompt.uuid))))
        finished = end
      }
      if (init) cli.push(INIT)
      await settle()
    },
    status: () => manager.getSnapshot(sessionId)?.status,
    patchStatus: status => (manager as unknown as { applyPatch(id: string, patch: { status: string }): void }).applyPatch(sessionId, { status }),
    requestPermission: async () => {
      void clis.at(-1)!.options.canUseTool!('Bash', { command: 'ls' }, {
        signal: new AbortController().signal, toolUseID: `toolu_${crypto.randomUUID()}`, requestId: `sdk-req-${crypto.randomUUID()}`,
      } as Parameters<NonNullable<Options['canUseTool']>>[2])
      await until(() => h.status() === 'permission')
    },
    teamMail: () => (manager as unknown as { teamMail: SessionMailbox }).teamMail,
    heldOf: from => from.sent.flatMap(message => (message.type === 'chat-held-messages' ? [message.held] : [])),
    gateDriver: when => {
      const seam = manager as unknown as { ensureDriver(id: string): Promise<unknown> }
      const real = seam.ensureDriver.bind(manager)
      let release!: () => void
      const opened = new Promise<void>(resolve => (release = resolve))
      let reached = false
      seam.ensureDriver = async id => {
        if (!reached && when()) {
          reached = true
          await opened
        }
        return real(id)
      }
      return { reached: () => reached, open: () => release() }
    },
    close: async () => {
      manager.shutdown()
      await manager.retiredSettled()
      manager.dispatcher.close()
      manager.observations.stop()
      if (!options.db) db.close()
      if (!options.dir) fs.rmSync(dir, { recursive: true, force: true })
    },
  }
  return h
}
