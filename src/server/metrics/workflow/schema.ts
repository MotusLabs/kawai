// Migration 33 (process-workflow-observability D3/D5/D6, 6.3, 7.1): the
// workflow records that outlive observation detail. Every record a human
// decision, a digest, or an experiment writes is append-only — triggers
// refuse UPDATE and DELETE (I2) — so a later reassessment, schedule edit or
// pruning pass can never rewrite one:
// - `process_advice_decisions`: the human's accept/reject/defer of one
//   assessment version, with the action key it approved (H6);
// - `process_interventions`: explicit links from a decision or
//   recommendation to an assignment, agent start, settings record, or
//   experiment (H5);
// - `process_report_references`: a report's frozen references to assessment
//   versions, digests, or earlier proposals (6.3);
// - `process_digests` / `process_digest_misses`: one typed system digest per
//   team and local date (UNIQUE), and the missed-interval records written
//   with a startup catch-up (Table D);
// - `process_experiments` (one row per definition version) and
//   `process_experiment_members` (explicit membership links).
// Mutable state is settings and checkpoints only: `process_workflow_settings`
// (per-team schedule and retention) and `process_workflow_state` (the
// scheduler's heartbeat). Human commands reuse `process_commands` (team,
// command id) for replay keys.
import type { Migration } from '../../dbSafety/migrations'

// \`INSERT OR REPLACE\` deletes a conflicting row without firing delete
// triggers (unless recursive_triggers is on), so each table also refuses an
// insert that would collide with an existing key: the replacement is aborted
// — or, for digests, ignored so \`INSERT OR IGNORE\` stays idempotent.
const immutable = (table: string, keys: string[][], onCollision: 'ABORT' | 'IGNORE' = 'ABORT') => `
CREATE TRIGGER ${table}_immutable BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT, '${table} rows are immutable'); END;
CREATE TRIGGER ${table}_kept BEFORE DELETE ON ${table}
BEGIN SELECT RAISE(ABORT, '${table} rows are immutable'); END;
CREATE TRIGGER ${table}_unreplaced BEFORE INSERT ON ${table}
WHEN ${keys.map(key => `EXISTS (SELECT 1 FROM ${table} WHERE ${key.map(c => `${c} = NEW.${c}`).join(' AND ')})`).join(' OR ')}
BEGIN SELECT RAISE(${onCollision === 'ABORT' ? `ABORT, '${table} rows are immutable'` : 'IGNORE'}); END;`

export const WORKFLOW_SQL = `
CREATE TABLE process_advice_decisions (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  recommendation_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  assessment_version INTEGER NOT NULL,
  action_key TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accepted','rejected','deferred')),
  reason TEXT,
  decided_at TEXT NOT NULL,
  command_id TEXT NOT NULL,
  UNIQUE (team_id, command_id)
);
CREATE INDEX process_advice_decisions_rec ON process_advice_decisions (recommendation_id, decided_at);
${immutable('process_advice_decisions', [['id'], ['team_id', 'command_id']])}
CREATE TABLE process_interventions (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  recommendation_id TEXT NOT NULL,
  decision_id TEXT,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('assignment','start','settings','experiment')),
  target_id TEXT NOT NULL,
  note TEXT,
  linked_at TEXT NOT NULL,
  command_id TEXT NOT NULL,
  UNIQUE (team_id, command_id)
);
CREATE INDEX process_interventions_rec ON process_interventions (recommendation_id, linked_at);
${immutable('process_interventions', [['id'], ['team_id', 'command_id']])}
CREATE TABLE process_report_references (
  report_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  ref_kind TEXT NOT NULL CHECK (ref_kind IN ('assessment','digest','proposal')),
  ref_id TEXT NOT NULL,
  recommendation_id TEXT,
  assessment_version INTEGER,
  PRIMARY KEY (report_id, ordinal)
);
${immutable('process_report_references', [['report_id', 'ordinal']])}
CREATE TABLE process_workflow_settings (
  team_id TEXT PRIMARY KEY,
  time_zone TEXT NOT NULL,
  local_time TEXT NOT NULL,
  cadence TEXT NOT NULL,
  usage_retention_days INTEGER NOT NULL,
  detail_retention_days INTEGER NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE process_workflow_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE process_digests (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('scheduled','catch-up')),
  scheduled_at TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  local_time TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  no_change INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  UNIQUE (team_id, local_date)
);
CREATE INDEX process_digests_team ON process_digests (team_id, scheduled_at);
${immutable('process_digests', [['id'], ['team_id', 'local_date']], 'IGNORE')}
CREATE TABLE process_digest_misses (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  down_from TEXT NOT NULL,
  down_until TEXT NOT NULL,
  skipped_dates_json TEXT NOT NULL,
  catch_up_digest_id TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX process_digest_misses_team ON process_digest_misses (team_id, down_until);
${immutable('process_digest_misses', [['id']])}
CREATE TABLE process_experiments (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  team_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('model','compaction')),
  state TEXT NOT NULL CHECK (state IN ('recorded','stopped','completed')),
  definition_json TEXT NOT NULL,
  recommendation_id TEXT,
  recorded_at TEXT NOT NULL,
  command_id TEXT NOT NULL,
  PRIMARY KEY (id, version),
  UNIQUE (team_id, command_id)
);
CREATE INDEX process_experiments_team ON process_experiments (team_id, recorded_at);
${immutable('process_experiments', [['id', 'version'], ['team_id', 'command_id']])}
CREATE TABLE process_experiment_members (
  experiment_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  arm TEXT NOT NULL CHECK (arm IN ('baseline','treatment')),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('assignment','start')),
  target_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  command_id TEXT NOT NULL,
  PRIMARY KEY (experiment_id, target_kind, target_id)
);
${immutable('process_experiment_members', [['experiment_id', 'target_kind', 'target_id']])}
`

/** The tables this migration creates, for upgrade tests that list new tables. */
export const WORKFLOW_TABLES = [
  'process_advice_decisions', 'process_interventions', 'process_report_references', 'process_workflow_settings', 'process_workflow_state',
  'process_digests', 'process_digest_misses', 'process_experiments', 'process_experiment_members',
] as const

// Placeholder until team-workspace-redesign's migration 32 lands: renumber to the next free version at that merge.
export const WORKFLOW_MIGRATION_VERSION = 32

export const processWorkflowMigration: Migration = {
  version: WORKFLOW_MIGRATION_VERSION,
  name: 'process-workflow',
  up: db => db.exec(WORKFLOW_SQL),
}
