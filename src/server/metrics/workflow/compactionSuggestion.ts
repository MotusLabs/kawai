// Compaction experiment suggestions (process-workflow-observability 8.3)
// over what the team's chats actually loaded and did: the observed context
// thresholds with their sources (`context` facts) and the post-compaction
// sizes of structured compaction boundaries (`compaction` facts). Without a
// single observed post size no measured optimum can be established (X-4);
// fewer than `MIN_SAMPLE` compactions is a small sample whose numbers are
// shown without any claimed optimum. The suggestion proposes a bounded
// comparison for the human to record; it never changes a threshold or
// compacts a chat (I1). Reads only.
import type { Database } from 'bun:sqlite'
import { MIN_SAMPLE, nearestRank } from '../../../shared/processMetrics'
import type { CompactionSuggestion } from '../../../shared/processRecommendations'

type Row = Record<string, unknown>

export function compactionSuggestion(db: Database, teamId: string): CompactionSuggestion {
  const posts: number[] = []
  let compactions = 0
  for (const row of db.prepare(`SELECT data FROM process_observations WHERE team_id = ? AND kind = 'compaction'`).all(teamId) as Row[]) {
    compactions++
    const post = (JSON.parse(String(row.data)) as Record<string, unknown>).postTokens
    if (typeof post === 'number' && Number.isFinite(post) && post > 0) posts.push(post)
  }
  const thresholds = new Map<string, { tokens: number; source: string; count: number }>()
  for (const row of db.prepare(`SELECT data FROM process_observations WHERE team_id = ? AND kind = 'context'`).all(teamId) as Row[]) {
    const data = JSON.parse(String(row.data)) as Record<string, unknown>
    if (typeof data.thresholdTokens !== 'number') continue
    const source = typeof data.thresholdSource === 'string' ? data.thresholdSource : 'unknown'
    const key = `${data.thresholdTokens}\0${source}`
    const entry = thresholds.get(key) ?? { tokens: data.thresholdTokens, source, count: 0 }
    entry.count++
    thresholds.set(key, entry)
  }
  const list = [...thresholds.values()].sort((a, b) => b.count - a.count || a.tokens - b.tokens)
  const median = nearestRank(posts, 50)
  if (posts.length === 0) {
    return {
      measured: false, compactions, medianPostTokens: null, thresholds: list,
      advice: 'No post-compaction size was observed, so no measured optimum can be established. Record a bounded comparison only once compactions report their post size.',
    }
  }
  const small = posts.length < MIN_SAMPLE
  return {
    measured: true, compactions, medianPostTokens: median, thresholds: list,
    advice: small
      ? `Only ${posts.length} compactions with a post size: the numbers are shown, but no optimum is claimed. A bounded threshold comparison can be recorded.`
      : `Median post-compaction size ${median} tokens over ${posts.length} compactions. Any threshold change is a human-recorded comparison judged on time to acceptance and its guards.`,
  }
}
