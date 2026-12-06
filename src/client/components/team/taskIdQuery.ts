// Task id search (team-task-id-search D1): the one place that decides whether
// search text names task ids, which ids it matches, and how a row labels an
// id. The Tasks search, its Enter shortcut, and the row's marked id all read
// these, so they cannot disagree.
//
// An id query is the trimmed, lowercased text when it is `task-` followed by
// hex digits and dashes (at least one hex digit), or the bare form with at
// least 8 hex digits, which gains the `task-` prefix. Shorter bare text such
// as `cafe` is never an id query, so ordinary words stay text searches. A
// query matches every task whose lowercased id begins with it.

const PREFIX = 'task-'
const ID_CHARS = /^[0-9a-f-]+$/
/** Bare hex digits needed before text without the prefix counts as an id. */
const BARE_MIN_HEX = 8
/** `task-` and the first 8 hex digits of the UUID. */
const SHORT_ID_LENGTH = PREFIX.length + 8

const hexCount = (text: string): number => text.replace(/-/g, '').length

/** The normalized id query (`task-…`), or null when the text is not one. */
export function parseTaskIdQuery(text: string): string | null {
  const needle = text.trim().toLowerCase()
  if (needle.startsWith(PREFIX)) {
    const rest = needle.slice(PREFIX.length)
    return ID_CHARS.test(rest) && hexCount(rest) > 0 ? needle : null
  }
  return ID_CHARS.test(needle) && hexCount(needle) >= BARE_MIN_HEX ? PREFIX + needle : null
}

/** Whether a task id begins with a parsed id query. */
export function taskIdMatches(id: string, query: string): boolean {
  return id.toLowerCase().startsWith(query)
}

/** The ids of the tasks a search text id-matches; empty for a non-id text. */
export function idMatchedTaskIds(tasks: readonly { id: string }[], text: string): Set<string> {
  const query = parseTaskIdQuery(text)
  if (query === null) return new Set()
  return new Set(tasks.filter(task => taskIdMatches(task.id, query)).map(task => task.id))
}

/** The short label a row shows: `task-` and 8 hex digits, or a custom id whole. */
export function shortTaskId(id: string): string {
  return id.startsWith(PREFIX) ? id.slice(0, SHORT_ID_LENGTH) : id
}

/** How many leading characters of the short label a matching query covers. */
export function markedIdLength(id: string, text: string): number {
  const query = parseTaskIdQuery(text)
  if (query === null || !taskIdMatches(id, query)) return 0
  return Math.min(shortTaskId(id).length, query.length)
}
