// The metrics core's one load per read (team-process-metrics design D4), in
// one read transaction and two phases:
// 1. cohorts by in-window events over [end − 2w, end) — the window plus its
//    baseline: tasks whose first-ever `done` falls in range (a MIN over each
//    task's `done` transitions, so a task first done earlier never re-enters),
//    status transitions, results and findings created, mail sent or delivered,
//    message events, and turn usage ended in range; tasks with an acceptance
//    in range and every task still open (process-workflow-observability
//    D1, 5.3);
// 2. their history by id with no time bound — each cohort task's row, every
//    transition, result, finding, recorded turn, and task mail of it — plus the
//    agent starts of every session that did attributed work.
// Intervals crossing the range's start load by overlap: limit events from
// `end − 2w − 24 h` (routing's read window, so an earlier event can still cool
// into the range) and park episodes opened before the range. A cohort task
// created before the usage horizon (retention, or the team's first recorded
// turn) has its tokens marked partial.
// Each accepted result's mechanism, every loaded task's canonical stage
// rows (holds, pauses, assignments, findings: `stages/stageFacts.ts`), and
// the bottleneck assessment's own population (`stages/populationFacts.ts`,
// apart from the cohort), and the loop metrics' ledger rows (each result's
// successor link and task revision, each submission's ledger columns, and
// every structured submission's items; rework-loop-metrics D5/D6) load in the
// same transaction. Pure reads; the family modules compute everything else.
import { readToolMeasurementStatus } from './toolMeasurementStatus'
export { readToolMeasurementStatus } from './toolMeasurementStatus'
import type { ToolMeasurementStatus } from '../../shared/processMetrics'
import { loadToolMetricInputs, type ToolMetricInputs } from './toolMetricInputs'
import type { Database } from 'bun:sqlite'
import { LIMIT_EVENT_READ_WINDOW_MS, type CooldownEvent } from '../team/routing/limitEvents'
import { mapStart, type AgentStartRow } from './provenanceRecorder'
import { mapTurnUsage, TURN_USAGE_RETENTION_MS, type TurnUsageRow } from '../chat/chatTurnUsageStore'
import { acceptanceMechanism, LANDING_OF_RESULT } from './observations/reconcile'
import { loadPlanFacts, type PlanFacts } from './stages/planFacts'
import { loadStageRows, type StageRows } from './stages/stageFacts'
import { loadPopulation, type PopulationFacts } from './stages/populationFacts'

export interface MetricTask {
  id: string
  title: string
  createdAt: string
  status: string
}

export interface MetricStatusEvent {
  taskId: string
  fromStatus: string | null
  toStatus: string
  at: string
}

export interface MetricResult {
  id: string
  taskId: string
  submitterKind: string
  submitterSession: string
  createdAt: string
  acceptedAt: string | null
  /** Who recorded the acceptance (`human`, `agent`, `system`); null when not accepted. */
  acceptedByKind?: string | null
  /** The result this one replaces (rework-loop-metrics D5/D6); null before links were recorded. */
  supersedesResultId?: string | null
  /** The task revision it was submitted under (D6's `replacedAfter`). */
  taskRevision?: number
}

export interface MetricFinding {
  id: string
  taskId: string
  resultId: string
  verdict: string
  authorKind: string
  authorSession: string
  createdAt: string
  /** Findings-ledger columns (review-findings-ledger D3), read by the loop metrics (rework-loop-metrics D5). */
  structured?: boolean
  counted?: boolean
  ledgerSeq?: number | null
  /** The submission that replaced this one (`replaced_by`), or null. */
  replacedBy?: string | null
}

/** One item of a structured submission, as the loop metrics read it (D5). */
export interface MetricFindingItem {
  submissionId: string
  findingId: string
  itemKind: 'finding' | 'disposition'
  class: string | null
  disposition: string | null
  clauseId: string | null
}

export interface MetricMessage {
  id: string
  threadId: string
  fromKind: string
  fromGroup: string | null
  fromSession: string | null
  priority: string
  taskId: string | null
  createdAt: string
  deliverAt: string | null
  deliveredAt: string | null
  claimedBy: string | null
}

export interface MetricMessageEvent {
  messageId: string
  kind: string
  at: string
  prevClaimedBy: string | null
}

export interface MetricsInputs {
  toolInputs?:ToolMetricInputs
  toolMeasurement?:ToolMeasurementStatus
  teamId: string
  /** [loadFrom, end): the window and its baseline. */
  loadFrom: number
  end: number
  tasks: Map<string, MetricTask>
  statusEvents: MetricStatusEvent[]
  results: MetricResult[]
  findings: MetricFinding[]
  messages: Map<string, MetricMessage>
  messageEvents: MetricMessageEvent[]
  usage: TurnUsageRow[]
  /**
   * Before this, turns may be missing — usage retention's `end − 90 d`, or the
   * team's first recorded turn when later (recording began then; `end` with
   * none) — so a cohort task created earlier has its tokens marked partial.
   */
  usageHorizon: number
  starts: AgentStartRow[]
  manifests: Map<string, Record<string, string>>
  /** Per profile, `(at, rowid)` order, from `loadFrom − 24 h`. */
  limitEvents: Map<string, CooldownEvent[]>
  /** Each loaded profile's provider (providers-and-workers D8); identity when unresolved. */
  providerIds: Map<string, string>
  /** A session's profile when no start names it (chat_sessions). */
  sessionProfiles: Map<string, string>
  /** Each accepted result's acceptance mechanism (D1): review/creator/system landing, as the foundation records it. */
  acceptanceMechanisms?: Map<string, string>
  /** Canonical stage rows of every loaded task (D2), for the Table P partition. */
  stageRows?: StageRows
  /** Plan stall episodes, applied revisions and capabilities over [loadFrom, end) (10.1). */
  planFacts?: PlanFacts
  /** The bottleneck assessment's own rows as of `end` (rework-loop-metrics D1); no id here enters `tasks`. */
  population?: PopulationFacts
  /** Each structured submission's items, in position order (rework-loop-metrics D5). */
  findingItems?: Map<string, MetricFindingItem[]>
}

const iso = (ms: number) => new Date(ms).toISOString()
const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
const CHUNK = 500

/** Rows for `ids` in chunks; `leading` binds the placeholders before the IN list. */
function byIds<T>(
  db: Database, sql: (placeholders: string) => string, ids: Iterable<string>, map: (row: Record<string, unknown>) => T,
  leading: string[] = [],
): T[] {
  const list = [...new Set(ids)]
  const out: T[] = []
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK)
    const rows = db.prepare(sql(chunk.map(() => '?').join(','))).all(...leading, ...chunk) as Record<string, unknown>[]
    for (const row of rows) out.push(map(row))
  }
  return out
}

const mapTask = (row: Record<string, unknown>): MetricTask => ({
  id: String(row.id), title: String(row.title), createdAt: String(row.created_at), status: String(row.status),
})
const mapStatus = (row: Record<string, unknown>): MetricStatusEvent => ({
  taskId: String(row.task_id), fromStatus: text(row.from_status), toStatus: String(row.to_status), at: String(row.at),
})
const mapResult = (row: Record<string, unknown>): MetricResult => ({
  id: String(row.id), taskId: String(row.task_id), submitterKind: String(row.submitted_by_kind),
  submitterSession: String(row.submitted_by_session), createdAt: String(row.created_at), acceptedAt: text(row.accepted_at),
  acceptedByKind: text(row.accepted_by_kind), supersedesResultId: text(row.supersedes_result_id), taskRevision: Number(row.task_revision),
})
const mapFinding = (row: Record<string, unknown>): MetricFinding => ({
  id: String(row.id), taskId: String(row.task_id), resultId: String(row.result_id), verdict: String(row.verdict),
  authorKind: String(row.author_kind), authorSession: String(row.author_session), createdAt: String(row.created_at),
  structured: Number(row.structured ?? 0) === 1, counted: Number(row.counted ?? 0) === 1,
  ledgerSeq: row.ledger_seq === null || row.ledger_seq === undefined ? null : Number(row.ledger_seq),
  replacedBy: text(row.replaced_by),
})
const mapItem = (row: Record<string, unknown>): MetricFindingItem => ({
  submissionId: String(row.submission_id), findingId: String(row.finding_id),
  itemKind: row.item_kind === 'disposition' ? 'disposition' : 'finding',
  class: text(row.class), disposition: text(row.disposition), clauseId: text(row.clause_id),
})
const mapMessage = (row: Record<string, unknown>): MetricMessage => ({
  id: String(row.id), threadId: String(row.thread_id), fromKind: String(row.from_kind), fromGroup: text(row.from_group), fromSession: text(row.from_session),
  priority: String(row.priority), taskId: text(row.task_id), createdAt: String(row.created_at), deliverAt: text(row.deliver_at),
  deliveredAt: text(row.delivered_at), claimedBy: text(row.claimed_by),
})
const mapEvent = (row: Record<string, unknown>): MetricMessageEvent => ({
  messageId: String(row.message_id), kind: String(row.kind), at: String(row.created_at), prevClaimedBy: text(row.prev_claimed_by),
})
const mapLimit = (row: Record<string, unknown>): CooldownEvent => ({
  id: String(row.id), profileId: String(row.profile_id), sessionId: String(row.session_id), groupId: text(row.group_id),
  at: String(row.at), kind: String(row.kind), final: Number(row.final) === 1, status: row.status === null ? null : Number(row.status),
  message: text(row.message), resetsAt: text(row.resets_at),
  providerId: text(row.provider_id), window: text(row.limit_window),
  recordingOrder: Number(row.recording_order),
  ...(typeof row.recovered_at_ms === 'number' ? { recoveredAt: row.recovered_at_ms } : {}),
})

/** Park-episode event kinds: `parked` opens one, the rest close it. */
export const PARK_END_KINDS = ['unparked', 'cancelled', 'forwarded', 'released'] as const

export function loadMetricsInputs(db: Database, teamId: string, loadFrom: number, end: number,
  resolveProvider?: (profileId: string, teamId: string) => string): MetricsInputs {
  return db.transaction(() => {
    const from = iso(loadFrom)
    const to = iso(end)
    const toolInputs=loadToolMetricInputs(db,teamId,from,to,end)
    // Phase 1: cohorts by in-window events.
    const firstDone = db.prepare(`SELECT task_id FROM team_task_status_events WHERE team_id = ? AND to_status = 'done'
      GROUP BY task_id HAVING MIN(at) >= ? AND MIN(at) < ?`).all(teamId, from, to) as Array<{ task_id: string }>
    const taskIds = new Set(firstDone.map(row => row.task_id))
    for (const query of [
      'SELECT DISTINCT task_id FROM team_task_status_events WHERE team_id = ? AND at >= ? AND at < ?',
      'SELECT DISTINCT task_id FROM team_task_results WHERE team_id = ? AND created_at >= ? AND created_at < ?',
      'SELECT DISTINCT task_id FROM team_task_findings WHERE team_id = ? AND created_at >= ? AND created_at < ?',
    ]) for (const row of db.prepare(query).all(teamId, from, to) as Array<{ task_id: string }>) taskIds.add(row.task_id)
    // Acceptance cohorts and unfinished work (process-workflow-observability D1, 5.3): every task with an
    // acceptance in range (its first or a later one), and every task still open, whatever its last event.
    for (const row of db.prepare('SELECT DISTINCT task_id FROM team_task_results WHERE team_id = ? AND accepted_at >= ? AND accepted_at < ?')
      .all(teamId, from, to) as Array<{ task_id: string }>) taskIds.add(row.task_id)
    for (const row of db.prepare(`SELECT id FROM team_tasks WHERE team_id = ? AND created_at < ? AND status NOT IN ('done', 'cancelled')`)
      .all(teamId, to) as Array<{ id: string }>) taskIds.add(row.id)
    const rangeUsage = (db.prepare('SELECT * FROM chat_turn_usage WHERE team_id = ? AND ended_at >= ? AND ended_at < ?')
      .all(teamId, from, to) as Record<string, unknown>[]).map(mapTurnUsage)
    const messages = new Map<string, MetricMessage>()
    for (const row of db.prepare(`SELECT * FROM team_messages WHERE team_id = ?
      AND ((created_at >= ? AND created_at < ?) OR (delivered_at >= ? AND delivered_at < ?))`).all(teamId, from, to, from, to) as Record<string, unknown>[]) {
      messages.set(String(row.id), mapMessage(row))
    }
    const rangeEvents = (db.prepare('SELECT * FROM team_message_events WHERE team_id = ? AND created_at >= ? AND created_at < ?')
      .all(teamId, from, to) as Record<string, unknown>[]).map(mapEvent)

    // Phase 2: their history, by id, with no time bound.
    const tasks = new Map(byIds(db, p => `SELECT * FROM team_tasks WHERE team_id = ? AND id IN (${p})`, taskIds, mapTask, [teamId])
      .map(task => [task.id, task]))
    const statusEvents = byIds(db, p => `SELECT * FROM team_task_status_events WHERE task_id IN (${p}) ORDER BY at, id`, taskIds, mapStatus)
      .sort((a, b) => a.at.localeCompare(b.at))
    const results = byIds(db, p => `SELECT * FROM team_task_results WHERE task_id IN (${p})`, taskIds, mapResult)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    const findings = byIds(db, p => `SELECT * FROM team_task_findings WHERE task_id IN (${p})`, taskIds, mapFinding)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    // The structured submissions' items (rework-loop-metrics D5): append-only, read whole, like their submissions.
    const findingItems = new Map<string, MetricFindingItem[]>()
    for (const item of byIds(db, p => `SELECT submission_id, finding_id, item_kind, class, disposition, clause_id
      FROM team_task_finding_items WHERE task_id IN (${p}) ORDER BY submission_id, position`, taskIds, mapItem)) {
      const list = findingItems.get(item.submissionId)
      if (list) list.push(item)
      else findingItems.set(item.submissionId, [item])
    }
    const doneIds = firstDone.map(row => row.task_id)
    for (const message of byIds(db, p => `SELECT * FROM team_messages WHERE team_id = ? AND task_id IN (${p})`, doneIds, mapMessage, [teamId])) {
      messages.set(message.id, message)
    }
    const usageByKey = new Map(rangeUsage.map(row => [`${row.sessionId}\0${row.turnId}`, row]))
    for (const row of byIds(db, p => `SELECT * FROM chat_turn_usage WHERE task_id IN (${p})`, taskIds, mapTurnUsage)) {
      usageByKey.set(`${row.sessionId}\0${row.turnId}`, row)
    }
    const usage = [...usageByKey.values()].sort((a, b) => a.endedAt.localeCompare(b.endedAt))

    // Park episodes overlapping the range: every parked event before its end, with its messages' closing events.
    const parkedIds = (db.prepare(`SELECT DISTINCT message_id FROM team_message_events WHERE team_id = ? AND kind = 'parked' AND created_at < ?`)
      .all(teamId, to) as Array<{ message_id: string }>).map(row => row.message_id)
    const eventKey = (event: MetricMessageEvent) => `${event.messageId}\0${event.kind}\0${event.at}`
    const events = new Map(rangeEvents.map(event => [eventKey(event), event]))
    for (const event of byIds(db, p => `SELECT * FROM team_message_events WHERE message_id IN (${p})`, parkedIds, mapEvent)) events.set(eventKey(event), event)
    // Every message an in-range or park event names, so drill-down can open its thread.
    const eventMessageIds = [...parkedIds, ...rangeEvents.map(event => event.messageId)].filter(id => !messages.has(id))
    for (const message of byIds(db, p => `SELECT * FROM team_messages WHERE team_id = ? AND id IN (${p})`, eventMessageIds, mapMessage, [teamId])) {
      messages.set(message.id, message)
    }
    const messageEvents = [...events.values()].sort((a, b) => a.at.localeCompare(b.at))

    // Agent starts of every session that did attributed work, and their memory manifests.
    const sessions = new Set<string>()
    for(const row of [...toolInputs.observations,...toolInputs.closures])if(row.sessionId)sessions.add(row.sessionId)
    for (const result of results) sessions.add(result.submitterSession)
    for (const finding of findings) sessions.add(finding.authorSession)
    for (const row of usage) sessions.add(row.sessionId)
    for (const message of messages.values()) if (message.claimedBy) sessions.add(message.claimedBy)
    // Holders an event recorded: a release or requeue clears the message's claim, never the event's.
    for (const event of messageEvents) if (event.prevClaimedBy) sessions.add(event.prevClaimedBy)
    const starts = byIds(db, p => `SELECT * FROM agent_starts WHERE session_id IN (${p})`, sessions, mapStart)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))
    const manifests = new Map(byIds(db, p => `SELECT * FROM memory_manifests WHERE memory_hash IN (${p})`,
      starts.flatMap(start => (start.memoryHash ? [start.memoryHash] : [])),
      row => [String(row.memory_hash), JSON.parse(String(row.files)) as Record<string, string>] as const))
    const sessionProfiles = new Map(byIds(db, p => `SELECT session_id, profile_id FROM chat_sessions WHERE session_id IN (${p})`, sessions,
      row => [String(row.session_id), text(row.profile_id) ?? 'default'] as const))

    // Limit events of every profile this team's sessions hit, from routing's read window before the range.
    const teamSessions = (db.prepare(`SELECT session_id FROM team_session_directory WHERE team_id = ?
      UNION SELECT session_id FROM agent_starts WHERE team_id = ?`).all(teamId, teamId) as Array<{ session_id: string }>).map(row => row.session_id)
    const profiles = new Set(byIds(db, p => `SELECT DISTINCT profile_id FROM profile_limit_events WHERE session_id IN (${p})`, teamSessions,
      row => String(row.profile_id)))
    const limitFrom = iso(loadFrom - LIMIT_EVENT_READ_WINDOW_MS)
    const limitEvents = new Map<string, CooldownEvent[]>()
    for (const profile of profiles) {
      limitEvents.set(profile, (db.prepare('SELECT *, rowid AS recording_order FROM profile_limit_events WHERE profile_id = ? AND at >= ? AND at < ? ORDER BY at, rowid')
        .all(profile, limitFrom, to) as Record<string, unknown>[]).map(mapLimit))
    }

    // Each loaded profile's provider (D8), resolved by the caller's catalog;
    // unresolved ids stand in as their own provider.
    const providerIds = new Map([...profiles].map(profile => [profile, resolveProvider?.(profile, teamId) ?? profile]))

    const acceptanceMechanisms = new Map<string, string>()
    for (const result of results) {
      if (result.acceptedAt === null) continue
      const landing = result.acceptedByKind === 'system'
        ? db.prepare(LANDING_OF_RESULT).get(result.taskId, result.id) as Record<string, unknown> | null : null
      acceptanceMechanisms.set(result.id, acceptanceMechanism(landing, result.acceptedByKind))
    }
    const stageRows = loadStageRows(db, tasks.keys())

    const firstTurn = (db.prepare('SELECT MIN(ended_at) AS at FROM chat_turn_usage WHERE team_id = ?').get(teamId) as { at: string | null }).at
    const usageHorizon = Math.max(end - TURN_USAGE_RETENTION_MS, firstTurn ? Date.parse(firstTurn) : end)

    return {
      toolInputs,toolMeasurement:readToolMeasurementStatus(db),teamId, loadFrom, end, tasks, statusEvents, results, findings, messages, messageEvents, usage,
      usageHorizon, starts, manifests, limitEvents, providerIds, sessionProfiles, acceptanceMechanisms, stageRows, findingItems,
      planFacts: loadPlanFacts(db, teamId, iso(loadFrom), to), population: loadPopulation(db, teamId, loadFrom, end) }
  })()
}
