// The rework alert's human commands (team-workspace-redesign D5, rows
// RC1–RC7), handled for the workspace connection layer. Both arrive only over
// the human's browser connection — no kawai-team tool reaches them (RC7) —
// and both publish a fresh workspace snapshot to every subscriber.
// - The threshold set is an absolute set of an integer 2–10, like the
//   approval default; anything else is refused and nothing changes (RC1).
// - Let it continue records an acknowledgement under the client's command
//   id. A replayed id returns the response it first got, even after later
//   acks (RC3); a different payload under it is refused naming the field
//   (RC4). A new ack needs the task to be the team's (RC5), its item raised
//   now, and the submitted rounds to equal the projected count (RC6) — a
//   stale submission is refused and the sender's view refreshed.
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { unknownTeamError } from '../../shared/team'
import { validReworkAlertRounds } from '../../shared/flowStrip'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import type { ChatConnection } from '../chat/ChatConnections'
import type { TeamIdentity } from './teamIdentity'
import { ReworkStore } from './reworkStore'
import { taskFlow } from './workspaceFlow'

type ThresholdSet = Extract<ClientMessage, { type: 'team-workspace-rework-threshold-set' }>
type Ack = Extract<ClientMessage, { type: 'team-workspace-rework-ack' }>
type AckResult = Extract<ServerMessage, { type: 'team-workspace-rework-ack-result' }>
/** An answer's body: each variant without its routing fields (distributed over the union). */
type AckBody = AckResult extends infer R ? R extends AckResult ? Omit<R, 'type' | 'teamPath' | 'commandId'> : never : never

export interface ReworkCommandHost {
  manager: Pick<ChatSessionManager, 'teamScopes' | 'tasks'>
  /** Publish the team's snapshot to every subscriber; `refresh` resends it to this connection even when unchanged. */
  publish: (team: TeamIdentity, refresh?: { connection: ChatConnection; teamPath: string }) => void
}

export async function setReworkThreshold(host: ReworkCommandHost, connection: ChatConnection, message: ThresholdSet): Promise<void> {
  const { teamPath } = message
  const rounds: unknown = message.rounds
  const refuse = (error: string) => connection.send({ type: 'team-workspace-rework-threshold-result', teamPath, ok: false, error })
  if (!validReworkAlertRounds(rounds)) {
    refuse(`The rework alert must be a whole number of rounds from 2 to 10, got ${JSON.stringify(rounds)}`)
    return
  }
  const team = await host.manager.teamScopes.resolve(teamPath)
  if (!team) {
    refuse(unknownTeamError(teamPath))
    return
  }
  new ReworkStore(host.manager.tasks.store.db).setThreshold(team.teamId, rounds)
  connection.send({ type: 'team-workspace-rework-threshold-result', teamPath, ok: true, rounds })
  host.publish(team)
}

/** The payload field a replay differs in, compared in a fixed order; null when the same. */
function changedField(row: { taskId: string; rounds: number; note: string | null }, message: Ack): 'taskId' | 'rounds' | 'note' | null {
  if (row.taskId !== message.taskId) return 'taskId'
  if (row.rounds !== message.rounds) return 'rounds'
  if (row.note !== (message.note?.trim() || null)) return 'note'
  return null
}

export async function acknowledgeRework(host: ReworkCommandHost, connection: ChatConnection, message: Ack): Promise<void> {
  const { teamPath, commandId } = message
  const answer = (result: AckBody) =>
    connection.send({ type: 'team-workspace-rework-ack-result', teamPath, commandId, ...result } as AckResult)
  if (typeof commandId !== 'string' || commandId.trim() === '' || typeof message.taskId !== 'string'
    || typeof message.rounds !== 'number' || !Number.isInteger(message.rounds) || (message.note !== undefined && typeof message.note !== 'string')) {
    answer({ ok: false, error: 'A rework acknowledgement needs a command id, a task id, a whole round count, and an optional note' })
    return
  }
  const team = await host.manager.teamScopes.resolve(teamPath)
  if (!team) {
    answer({ ok: false, error: unknownTeamError(teamPath) })
    return
  }
  const store = new ReworkStore(host.manager.tasks.store.db)
  const prior = store.byCommand(team.teamId, commandId)
  if (prior) {
    const field = changedField(prior, message)
    if (field) answer({ ok: false, error: `Command ${commandId} was already used with a different ${field}`, field })
    else answer(prior.response as AckBody)
    return
  }
  const summary = host.manager.tasks.store.list(team.teamId).find(row => row.id === message.taskId)
  if (!summary) {
    answer({ ok: false, error: `Task ${message.taskId} is not a task of this team` })
    return
  }
  const flow = taskFlow(host.manager.tasks.store, team.teamId, [summary])
  const fields = flow.fields.get(summary.id)
  if (!fields?.reworkStuck || fields.reworkRounds !== message.rounds) {
    answer({ ok: false, error: fields?.reworkStuck
      ? `The task has gone around ${fields.reworkRounds} times now, not ${message.rounds}; review it again`
      : 'This task no longer needs a rework decision' })
    host.publish(team, { connection, teamPath })
    return
  }
  const response = { ok: true as const, taskId: summary.id, rounds: message.rounds }
  store.record({ teamId: team.teamId, commandId, taskId: summary.id, rounds: message.rounds, note: message.note?.trim() || null, response })
  answer(response)
  host.publish(team)
}
