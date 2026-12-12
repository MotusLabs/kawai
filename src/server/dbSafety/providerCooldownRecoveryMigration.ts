// Provider cooldown recovery D2. Legacy limits keep their original end;
// only a later qualifying live receipt can fill the new column.
import type { Migration } from './migrations'

export const providerCooldownRecoveryMigration: Migration = {
  version: 36,
  name: 'provider-cooldown-recovery',
  up(db) {
    db.exec(`ALTER TABLE profile_limit_events ADD COLUMN recovered_at_ms INTEGER;
      CREATE INDEX profile_limit_events_recoverable ON profile_limit_events (provider_id, limit_window, at)
      WHERE final = 1 AND recovered_at_ms IS NULL;
      ALTER TABLE team_messages ADD COLUMN cooldown_event_id TEXT;
      CREATE INDEX team_messages_cooldown_wait ON team_messages (cooldown_event_id)
      WHERE cooldown_event_id IS NOT NULL AND state IN ('parked', 'queued', 'awaiting-request');`)
  },
}
