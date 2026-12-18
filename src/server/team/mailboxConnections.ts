// Team mailbox subscriptions and human actions. Every request names the
// team's directory (`teamPath`, team-workspace-pages D1); its resolved team
// scopes the view, each action checks the target row, and an unknown path is
// refused. Snapshots carry the team's routing state (rule load status,
// decisions); the human reloads routing rules and hands parked work off here.
// A command that carries a request id (team-pending-feedback D2, D3) is
// answered on every outcome by one correlated result to its sender, in place
// of the untagged `error`, before the snapshot this handler publishes.
import type { ClientMessage } from '../../shared/types'
import { unknownTeamError, type TeamMessage } from '../../shared/team'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import type { ChatConnection } from '../chat/ChatConnections'
import type { TeamIdentity } from './teamIdentity'
import { cancelRefusalText } from './mailboxManagement'

type MailboxAction = 'cancel' | 'retry' | 'discard'
type MailboxCommand = Extract<ClientMessage,
  { type: 'team-mailbox-cancel' | 'team-mailbox-retry' | 'team-mailbox-discard' | 'team-mailbox-hand-off' }>

/**
 * A command that carried a non-empty `requestId`, with the ids its answer
 * echoes. `hand-off` answers with `team-mailbox-hand-off-result` (D3), the
 * other three with `team-mailbox-result` (D2).
 */
interface KeyedCommand {
  readonly requestId: string
  readonly messageId: string
  readonly action: MailboxAction | 'hand-off'
}

const isMailboxCommand = (message: ClientMessage): message is MailboxCommand => message.type === 'team-mailbox-cancel'
  || message.type === 'team-mailbox-retry' || message.type === 'team-mailbox-discard' || message.type === 'team-mailbox-hand-off'

/**
 * Keyed by message type, never by the field's presence: another type's
 * `requestId` names something else. An id that is not a non-empty string
 * reads as absent, so that sender keeps the untagged answers.
 */
function keyedCommand(message: ClientMessage): KeyedCommand | null {
  if (!isMailboxCommand(message) || typeof message.requestId !== 'string' || message.requestId.length === 0) return null
  return {
    requestId: message.requestId,
    messageId: message.messageId,
    action: message.type === 'team-mailbox-cancel' ? 'cancel'
      : message.type === 'team-mailbox-retry' ? 'retry'
      : message.type === 'team-mailbox-discard' ? 'discard' : 'hand-off',
  }
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export class MailboxConnections {
  private pendingOpen = new Map<ChatConnection, Map<string, object>>()
  /** Per connection: each open view's `teamPath` and the team it resolved to. */
  private subscriptions = new Map<ChatConnection, Map<string, string>>()
  constructor(private readonly manager: ChatSessionManager) {}

  disconnect(connection: ChatConnection) { this.subscriptions.delete(connection); this.pendingOpen.delete(connection) }

  publish(teamId: string) {
    for (const [connection, views] of this.subscriptions) {
      for (const [teamPath, subscribedTeam] of views) {
        if (subscribedTeam === teamId) this.snapshot(connection, teamPath, teamId)
      }
    }
  }

  /** Every open mailbox view (rule status is user-level, shared by all teams). */
  publishAll() {
    for (const [connection, views] of this.subscriptions) {
      for (const [teamPath, teamId] of views) this.snapshot(connection, teamPath, teamId)
    }
  }

  private snapshot(connection: ChatConnection, teamPath: string, teamId: string) {
    connection.send({
      type: 'team-mailbox-snapshot', teamPath, teamId, messages: this.manager.mailbox.store.listForTeam(teamId),
      routing: this.manager.routingState(teamId),
      // Worktree occupancy read model (team-waiting-reasons D3/D4): additive,
      // carried on every snapshot, empty for a team with no live sessions.
      worktrees: this.manager.teamRoster(teamId),
      // Per-message waiting reasons (D3): additive; absent until the first
      // dispatch pass after a restart rebuilds them (in-memory only).
      waiting: this.manager.waitingFor(teamId),
    })
  }

  private async reloadRules(connection: ChatConnection, teamPath: string) {
    try {
      const report = await this.manager.reloadRoutingRules()
      connection.send({ type: 'team-mailbox-rules-result', teamPath, ok: true, report })
    } catch (error) {
      connection.send({ type: 'team-mailbox-rules-result', teamPath, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
    this.manager.dispatcher.notify()
  }

  private handOff(connection: ChatConnection, teamPath: string, team: TeamIdentity, messageId: string, target: { kind: 'group' | 'session'; id: string }, requestId: string | undefined) {
    // The request id is echoed exactly when the request carried one (D3).
    const echo = requestId === undefined ? {} : { requestId }
    const fail = (error: string) => connection.send({ type: 'team-mailbox-hand-off-result', teamPath, messageId, ...echo, ok: false, error })
    const valid = target.kind === 'group'
      ? this.manager.teams.catalogForTeam(team).groups.has(target.id)
      : target.kind === 'session' && this.manager.has(target.id) && this.manager.teams.teamOf(target.id)?.teamId === team.teamId
    if (!valid) return fail(`Unknown ${target.kind === 'group' ? 'group' : 'session'} in this team: ${target.id}`)
    try {
      const forwarded = this.manager.handOff(messageId, target)
      connection.send({ type: 'team-mailbox-hand-off-result', teamPath, messageId, ...echo, ok: true, forwardedId: forwarded.id })
    } catch (error) {
      fail(errorText(error))
    }
    this.publish(team.teamId)
  }

  async handle(connection: ChatConnection, message: ClientMessage) {
    if (!message.type.startsWith('team-mailbox-') || !('teamPath' in message)) return
    const teamPath = message.teamPath
    if (message.type === 'team-mailbox-close') {
      this.pendingOpen.get(connection)?.delete(teamPath)
      this.subscriptions.get(connection)?.delete(teamPath)
      return
    }
    const token = {}
    if (message.type === 'team-mailbox-open') {
      const pending = this.pendingOpen.get(connection) ?? new Map()
      pending.set(teamPath, token)
      this.pendingOpen.set(connection, pending)
    }
    const team = await this.manager.teamScopes.resolve(teamPath)
    if (message.type === 'team-mailbox-open') {
      if (this.pendingOpen.get(connection)?.get(teamPath) !== token) return
      this.pendingOpen.get(connection)?.delete(teamPath)
    }
    const command = keyedCommand(message)
    // Every refusal of a keyed command answers its correlated result, to the
    // sender only, where an unkeyed one sends the untagged `error`
    // (team-pending-feedback D2, D3): an unknown team, a foreign or unknown
    // message, a refused action.
    const refuse = (error: string) => {
      if (!command) connection.send({ type: 'error', message: error })
      else if (command.action === 'hand-off') {
        connection.send({ type: 'team-mailbox-hand-off-result', teamPath, messageId: command.messageId, requestId: command.requestId, ok: false, error })
      } else {
        connection.send({ type: 'team-mailbox-result', teamPath, requestId: command.requestId, messageId: command.messageId, action: command.action, ok: false, error })
      }
    }
    if (!team) {
      refuse(unknownTeamError(teamPath))
      return
    }
    if (message.type === 'team-mailbox-open') {
      const views = this.subscriptions.get(connection) ?? new Map()
      views.set(teamPath, team.teamId)
      this.subscriptions.set(connection, views)
      this.snapshot(connection, teamPath, team.teamId)
      return
    }
    if (message.type === 'team-mailbox-reload-rules') return this.reloadRules(connection, teamPath)
    if (!('messageId' in message)) return
    // The lookup can fail as the action can: a keyed command is answered
    // then too, and the throw still reaches the router's log. A sender
    // without the id is answered by nothing, as at the base.
    let row: TeamMessage | null
    try {
      row = this.manager.mailbox.store.get(message.messageId)
    } catch (error) {
      if (command) refuse(errorText(error))
      throw error
    }
    if (!row || row.teamId !== team.teamId) {
      refuse('Message does not belong to this team')
      return
    }
    if (message.type === 'team-mailbox-hand-off') return this.handOff(connection, teamPath, team, row.id, message.target, command?.requestId)
    const action = message.type === 'team-mailbox-cancel' ? 'cancel'
      : message.type === 'team-mailbox-retry' ? 'retry' : message.type === 'team-mailbox-discard' ? 'discard' : null
    if (!action) return
    const store = this.manager.mailbox.store
    const stale = 'Message state changed; this action is no longer available'
    // The refusal's text, or null when the action succeeded.
    let refusal: string | null
    try {
      if (action === 'cancel') {
        const result = store.cancelResult(row.id, { kind: 'human' })
        refusal = result.ok ? null : cancelRefusalText(result) ?? stale
      } else {
        refusal = store[action](row.id, { kind: 'human' }) ? null : action === 'retry' ? retryRefusalText(store.get(row.id)) ?? stale : stale
      }
    } catch (error) {
      // A keyed command is answered even when its action throws, and the
      // throw still reaches the router's log, as for a chat-send.
      if (command) refuse(errorText(error))
      throw error
    }
    // A keyed command's success answers here too. Both answers precede the
    // dispatch and this handler's own snapshot (M9); a publication the store
    // drives meanwhile may reach the socket first.
    if (command) {
      const result = { type: 'team-mailbox-result', teamPath, requestId: command.requestId, messageId: row.id, action } as const
      connection.send(refusal === null ? { ...result, ok: true } : { ...result, ok: false, error: refusal })
    } else if (refusal !== null) {
      connection.send({ type: 'error', message: refusal })
    }
    this.manager.dispatcher.notify()
    this.publish(team.teamId)
  }
}

/** Why a retry was refused, when the row says so (killed or context-exhausted recipient). */
function retryRefusalText(row: TeamMessage | null): string | null {
  if (row?.reason === 'killed-recipient') return 'Cannot retry: the recipient session no longer exists'
  if (row?.state === 'dead' && row.reason === 'context-exhausted' && row.toKind === 'session') {
    return 'Cannot retry: the recipient session\'s context is exhausted; run /compact there or send the work to another session'
  }
  return null
}
