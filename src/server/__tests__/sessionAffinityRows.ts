// Row snapshots for the fix-round-session-affinity I5 comparisons: every row
// of every table before and after a command, and the rows the command added,
// (and the rows it changed or removed), with fixture-generated ids replaced by their order of first appearance and
// times by one token, so two runs of the same command from the same state
// compare equal exactly when they wrote the same rows with the same links.
import type { Database } from 'bun:sqlite'

/** Every row of every table, keyed by table, as JSON text. */
export function rowsNow(db: Database): Map<string, string[]> {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name)
  return new Map(tables.map(table => [table, (db.prepare(`SELECT * FROM "${table}"`).all() as unknown[]).map(row => JSON.stringify(row))]))
}

/**
 * The rows `after` holds that `before` did not, per table, and under
 * `<table> (removed)` the rows `before` held that `after` does not (a changed
 * row appears in both), with generated ids replaced by their order of first
 * appearance and times by one token.
 */
export function written(before: Map<string, string[]>, after: Map<string, string[]>): Record<string, unknown[]> {
  const tokens = new Map<string, string>()
  // A time is one token (two runs may share a millisecond in one place and not another); an id keeps its order.
  const token = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<time>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, match => {
      if (!tokens.has(match)) tokens.set(match, `<${tokens.size}>`)
      return tokens.get(match)!
    })
  const out: Record<string, unknown[]> = {}
  for (const [table, rows] of after) {
    const old = new Set(before.get(table) ?? [])
    const fresh = rows.filter(row => !old.has(row)).map(row => JSON.parse(token(row)) as Record<string, unknown>)
    if (fresh.length > 0) out[table] = fresh
  }
  for (const [table, rows] of before) {
    const now = new Set(after.get(table) ?? [])
    const gone = rows.filter(row => !now.has(row)).map(row => JSON.parse(token(row)) as Record<string, unknown>)
    if (gone.length > 0) out[`${table} (removed)`] = gone
  }
  return out
}
