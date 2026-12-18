// The keyed team message send's replay ledger (team-pending-feedback D5):
// one row per (team, command id), written in the same transaction as the
// message it records, so a resend whose first frame committed replays that
// message and a resend whose first frame never committed is evaluated
// afresh. A refusal records nothing. The payload is compared field by field
// in a fixed order, and the first differing field names a drift. Rows are
// never pruned (design.md exclusions). The table comes from migration
// `team-message-commands`.
import type { Database } from 'bun:sqlite'

export const CREATE_TEAM_MESSAGE_COMMANDS_SQL = `
CREATE TABLE team_message_commands (
  team_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (team_id, command_id)
);
`

/** The fields a keyed send is compared on, in D5's order. */
export interface MessageCommandPayload {
  to: { kind: string; id: string } | null
  inReplyTo: string | null
  body: string
  taskId: string | null
  urgent: boolean
  tags: string[]
}

const FIELDS = ['to', 'inReplyTo', 'body', 'taskId', 'urgent', 'tags'] as const

/** A send's payload as the ledger stores it; absent fields read as their defaults. */
export function messageCommandPayload(send: {
  to?: { kind: string; id: string }
  inReplyTo?: string
  body: string
  taskId?: string
  urgent?: boolean
  tags?: string[]
}): MessageCommandPayload {
  return {
    to: send.to ? { kind: send.to.kind, id: send.to.id } : null,
    inReplyTo: send.inReplyTo ?? null,
    body: send.body,
    taskId: send.taskId || null,
    urgent: send.urgent ?? false,
    tags: send.tags ?? [],
  }
}

export type MessageCommandLookup =
  | { kind: 'none' }
  | { kind: 'replay'; messageId: string }
  | { kind: 'drift'; field: string; error: string }

/** Look (team, command id) up: no row, a replay of its message, or the first drifting field. */
export function lookupMessageCommand(db: Database, teamId: string, commandId: string, payload: MessageCommandPayload): MessageCommandLookup {
  const row = db.prepare('SELECT payload, message_id FROM team_message_commands WHERE team_id = ? AND command_id = ?')
    .get(teamId, commandId) as { payload: string; message_id: string } | null
  if (!row) return { kind: 'none' }
  const stored = JSON.parse(row.payload) as Record<string, unknown>
  const field = FIELDS.find(name => JSON.stringify(stored[name] ?? null) !== JSON.stringify(payload[name] ?? null))
  if (field) return { kind: 'drift', field, error: `Command ${commandId} was already used with a different ${field}` }
  return { kind: 'replay', messageId: row.message_id }
}

/** Record a committed send. Runs inside the caller's transaction, after the message row. */
export function insertMessageCommand(
  db: Database, teamId: string, commandId: string, payload: MessageCommandPayload, messageId: string, now = new Date().toISOString(),
): void {
  db.prepare('INSERT INTO team_message_commands (team_id, command_id, payload, message_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(teamId, commandId, JSON.stringify(payload), messageId, now)
}
