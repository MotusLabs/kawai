// Team workspace subscriptions (team-workspace 5.1). Like every human team
// view, the workspace names the team's directory (`teamPath`,
// team-workspace-pages D1) rather than a chat; the resolved team scopes the
// whole read, so an unknown path is refused with no data and a second
// repository's workspace never sees this team's facts — every id in the
// snapshot comes from the addressed team's own stores, and Phase 1 has no
// action that could name a foreign one. Open always answers with its
// projection. Changes coalesce into one read per identity, with a separate
// last-sent key per subscriber and shared work for equivalent projections.
import type { ClientMessage } from '../../shared/types'
import { unknownTeamError } from '../../shared/team'
import type { TeamWorkspaceSnapshot } from '../../shared/teamWorkspace'
import { logger } from '../logger'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import type { ChatConnection } from '../chat/ChatConnections'
import type { TeamIdentity } from './teamIdentity'
import { WorkspaceRead } from './workspaceRead'
import { runTeamSetup, setupPreview } from './teamSetup'
import { acknowledgeRework, setReworkThreshold, type ReworkCommandHost } from './reworkCommands'

type WorkspaceClientMessage = Extract<ClientMessage, { type: `team-workspace-${string}` }>

type WorkspaceVariant = 'attention' | 'open-rows' | 'all-rows'

interface Subscription {
  team: TeamIdentity
  variant: WorkspaceVariant
  lastKey: string | null
}

interface Projection {
  key: string
  message: { type: 'team-workspace-attention'; attention: TeamWorkspaceSnapshot['attention'] }
    | ({ type: 'team-workspace' } & TeamWorkspaceSnapshot)
}

export class WorkspaceConnections {
  private readonly subscriptions = new Map<ChatConnection, Map<string, Subscription>>()
  /** Latest open per connection and teamPath, so a close beats a slow open. */
  private readonly pendingOpen = new Map<ChatConnection, Map<string, object>>()
  /** Teams with a publish waiting for the coalescing microtask. */
  private pendingTeams: Set<string> = new Set()
  private publishScheduled = false
  readonly read: WorkspaceRead

  constructor(
    private readonly manager: ChatSessionManager,
    read: WorkspaceRead = new WorkspaceRead(manager),
  ) {
    this.read = read
  }

  disconnect(connection: ChatConnection) {
    this.subscriptions.delete(connection)
    this.pendingOpen.delete(connection)
  }

  /**
   * A committed change of the team's tasks, mail, waiting reasons, or session
   * facts. The read is deferred to a microtask and deduplicated per team, so
   * several triggers in one tick — one dispatch pass, one turn — project the
   * team once.
   */
  publish(teamId: string): void {
    this.pendingTeams.add(teamId)
    if (this.publishScheduled) return
    this.publishScheduled = true
    queueMicrotask(() => {
      this.publishScheduled = false
      const teams = this.pendingTeams
      this.pendingTeams = new Set()
      for (const teamId of teams) {
        // One team's failed projection must neither wedge the schedule nor
        // escape the microtask — on Bun an uncaught throw here exits the
        // process. Log it; the remaining teams still publish, and the next
        // trigger (or an open) retries.
        try {
          this.publishNow(teamId)
        } catch (error) {
          logger.warn('team_workspace_publish_failed', {
            teamId,
            error: error instanceof Error ? error.message : String(error),
            ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
          })
        }
      }
    })
  }

  /** Resolves once every publish scheduled so far has been projected and sent. */
  settled(): Promise<void> {
    return this.publishScheduled
      ? new Promise(resolve => queueMicrotask(() => resolve()))
      : Promise.resolve()
  }

  private publishNow(teamId: string) {
    const targets: Array<[ChatConnection, string, Subscription]> = []
    for (const [connection, views] of this.subscriptions) {
      for (const [teamPath, subscription] of views) {
        if (subscription.team.teamId === teamId) targets.push([connection, teamPath, subscription])
      }
    }
    if (targets.length === 0) return
    // One read per resolved identity, shared by every subscriber of it. An
    // ordinary team's paths all resolve to one identity (teamIdentity pins
    // the shared groupsRoot); a bare repository's worktrees share a teamId
    // while carrying different groups roots, so they project separately.
    const byIdentity = new Map<string, { team: TeamIdentity; targets: typeof targets }>()
    for (const [connection, teamPath, subscription] of targets) {
      const { team } = subscription
      const identity = `${team.teamId}\0${team.groupsRoot}`
      const group = byIdentity.get(identity) ?? { team, targets: [] }
      group.targets.push([connection, teamPath, subscription])
      byIdentity.set(identity, group)
    }
    for (const { team, targets } of byIdentity.values()) {
      const snapshot = this.read.snapshot(team)
      const projections = new Map<WorkspaceVariant, Projection>()
      for (const [connection, teamPath, subscription] of targets) {
        const { variant } = subscription
        const projection = projections.get(variant) ?? this.project(snapshot, variant)
        projections.set(variant, projection)
        if (subscription.lastKey === projection.key) continue
        subscription.lastKey = projection.key
        connection.send({ ...projection.message, teamPath, teamId })
      }
    }
  }

  /**
   * The human's team default approval save (team-approval-default D4): the
   * path resolves to its team (a worktree path keys the same row), the policy
   * is checked, the row upserts, and every open view of the team follows on
   * the publish. Existing chats are never touched; only later spawns read it.
   */
  private async setApprovalDefault(
    connection: ChatConnection,
    message: Extract<WorkspaceClientMessage, { type: 'team-workspace-approval-default-set' }>,
  ) {
    const { teamPath } = message
    const policy: unknown = message.policy
    const refuse = (error: string) => connection.send({ type: 'team-workspace-approval-default-result', teamPath, ok: false, error })
    if (policy !== 'manual' && policy !== 'auto') {
      refuse(`The default approval policy must be manual or auto, got ${JSON.stringify(policy)}`)
      return
    }
    const team = await this.manager.teamScopes.resolve(teamPath)
    if (!team) {
      refuse(unknownTeamError(teamPath))
      return
    }
    this.manager.setTeamApprovalDefault(team.teamId, policy)
    connection.send({ type: 'team-workspace-approval-default-result', teamPath, ok: true, policy })
    this.publish(team.teamId)
  }

  private project(snapshot: TeamWorkspaceSnapshot, variant: WorkspaceVariant): Projection {
    if (variant === 'attention') {
      const { attention } = snapshot
      return { key: JSON.stringify(attention), message: { type: 'team-workspace-attention', attention } }
    }
    const full = this.read.projectFull(snapshot, variant === 'all-rows')
    // The summary's moving window edge alone does not change the projection.
    const key = JSON.stringify({ ...full, summary: { ...full.summary, since: '' } })
    return { key, message: { type: 'team-workspace', ...full } }
  }

  /**
   * Set up team's preview (starter-team-setup D3): the starter groups, the
   * target directory, the workers this team's catalog lacks, and the
   * user-level group files the write would replace, read under the same home
   * as the catalog. Read-only.
   */
  private async setupPreview(connection: ChatConnection, teamPath: string) {
    const team = await this.manager.teamScopes.resolve(teamPath)
    if (!team) {
      connection.send({ type: 'team-workspace-setup-preview-result', teamPath, ok: false, error: unknownTeamError(teamPath) })
      return
    }
    const preview = setupPreview(team.groupsRoot, this.manager.catalogProfileIds(team.groupsRoot), this.manager.groupCatalogHome())
    connection.send({ type: 'team-workspace-setup-preview-result', teamPath, ok: true, preview })
  }

  /**
   * Set up team's write (D3): into the resolved team's main checkout (a
   * worktree path resolves to the same `groupsRoot`), never overwriting,
   * then every open view of the team follows on the publish. Refusals carry
   * the success envelope.
   */
  private async setupRun(connection: ChatConnection, teamPath: string) {
    const team = await this.manager.teamScopes.resolve(teamPath)
    if (!team) {
      connection.send({ type: 'team-workspace-setup-result', teamPath, ok: false, reason: 'unknown-team', error: unknownTeamError(teamPath), created: [], skipped: [] })
      return
    }
    const result = runTeamSetup(team.groupsRoot)
    logger.info('team_setup_run', { teamId: team.teamId, ok: result.ok, created: result.created, skipped: result.skipped, ...(result.reason ? { reason: result.reason } : {}) })
    connection.send({ type: 'team-workspace-setup-result', teamPath, ...result })
    if (result.created.length > 0) this.publish(team.teamId)
  }

  /** The rework commands' host (team-workspace-redesign D5): a stale ack also refreshes its sender. */
  private get rework(): ReworkCommandHost {
    return {
      manager: this.manager,
      publish: (team, refresh) => {
        const subscription = refresh && this.subscriptions.get(refresh.connection)?.get(refresh.teamPath)
        if (subscription && subscription.variant !== 'attention') subscription.lastKey = null
        this.publish(team.teamId)
      },
    }
  }

  async handle(connection: ChatConnection, message: WorkspaceClientMessage) {
    if (message.type === 'team-workspace-approval-default-set') return this.setApprovalDefault(connection, message)
    if (message.type === 'team-workspace-rework-threshold-set') return setReworkThreshold(this.rework, connection, message)
    if (message.type === 'team-workspace-rework-ack') return acknowledgeRework(this.rework, connection, message)
    if (message.type === 'team-workspace-setup-preview') return this.setupPreview(connection, message.teamPath)
    if (message.type === 'team-workspace-setup-run') return this.setupRun(connection, message.teamPath)
    const { teamPath } = message
    if (message.type === 'team-workspace-close') {
      this.pendingOpen.get(connection)?.delete(teamPath)
      this.subscriptions.get(connection)?.delete(teamPath)
      return
    }
    if (message.type !== 'team-workspace-open') return
    // A replacement open retires the old projection while resolution waits.
    this.subscriptions.get(connection)?.delete(teamPath)
    const token = {}
    const pending = this.pendingOpen.get(connection) ?? new Map<string, object>()
    pending.set(teamPath, token)
    this.pendingOpen.set(connection, pending)
    const team = await this.manager.teamScopes.resolve(teamPath)
    if (this.pendingOpen.get(connection)?.get(teamPath) !== token) return
    this.pendingOpen.get(connection)?.delete(teamPath)
    if (!team) {
      connection.send({ type: 'error', message: unknownTeamError(teamPath) })
      return
    }
    const variant = message.scope === 'attention' ? 'attention' : message.closedRows === true ? 'all-rows' : 'open-rows'
    const projection = this.project(this.read.snapshot(team), variant)
    const views = this.subscriptions.get(connection) ?? new Map<string, Subscription>()
    views.set(teamPath, { team, variant, lastKey: projection.key })
    this.subscriptions.set(connection, views)
    const reply = projection.message.type === 'team-workspace'
      ? { ...projection.message, type: 'team-workspace-snapshot' as const,
          ...(typeof message.requestId === 'string' ? { requestId: message.requestId } : {}) }
      : projection.message
    connection.send({ ...reply, teamPath, teamId: team.teamId })
  }
}
