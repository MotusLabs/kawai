// Session-origin settlement eligibility through the production composition
// (process-quota-history-and-incident-advice I6, B5; review F8, round 14): a
// held spawn or cadence response publishes the provider's live report only
// when its key is the positively selected one at settlement — the newest live
// admission's, or with none live the sole worker's. With no live process and
// no worker, or competing worker keys, it is history for the teams its
// request captured and never the live meter. Real ChatSessionManager,
// injected fetch, fake timers.
import { afterEach, expect, test } from 'bun:test'
import {
  advance, anchorSession, CADENCE_MS, historyRows, jsonResponse, QUOTA_TOKEN, QUOTA_TOKEN_B,
  quotaCapture, quotaComposition, sessionIn, settle, type QuotaComposition,
} from './helpers/quotaComposition'

let composition: QuotaComposition | undefined

afterEach(async () => {
  await composition?.close()
  composition = undefined
})

type Path = 'openrouter-spawn' | 'zai-spawn' | 'zai-cadence'
/** What holds the provider's keys when the held response settles. */
type State = 'live' | 'exited-no-worker' | 'exited-same-key-sole-worker' | 'exited-competing-worker-keys'

/**
 * `failed`: the held spawn reply is refused (OpenRouter HTTP 500, Z.ai HTTP
 * 401), whose live effect is the no-data verdict. A Z.ai 5xx is unreachable
 * and keeps the existing SDK fallback, so it is no settlement case here.
 */
type Answer = 'ok' | 'failed'

const ROWS: Array<{ path: Path; state: State; answer: Answer; live: boolean }> = [
  { path: 'openrouter-spawn', state: 'live', answer: 'ok', live: true },
  { path: 'openrouter-spawn', state: 'exited-no-worker', answer: 'ok', live: false },
  { path: 'openrouter-spawn', state: 'live', answer: 'failed', live: true },
  { path: 'openrouter-spawn', state: 'exited-no-worker', answer: 'failed', live: false },
  { path: 'zai-spawn', state: 'live', answer: 'ok', live: true },
  { path: 'zai-spawn', state: 'exited-no-worker', answer: 'ok', live: false },
  { path: 'zai-spawn', state: 'exited-same-key-sole-worker', answer: 'ok', live: true },
  { path: 'zai-spawn', state: 'exited-competing-worker-keys', answer: 'ok', live: false },
  { path: 'zai-spawn', state: 'live', answer: 'failed', live: true },
  { path: 'zai-spawn', state: 'exited-no-worker', answer: 'failed', live: false },
  { path: 'zai-cadence', state: 'live', answer: 'ok', live: true },
  { path: 'zai-cadence', state: 'exited-no-worker', answer: 'ok', live: false },
  { path: 'zai-cadence', state: 'exited-same-key-sole-worker', answer: 'ok', live: true },
  { path: 'zai-cadence', state: 'exited-competing-worker-keys', answer: 'ok', live: false },
]

const ZAI_URL = 'https://zai.test/api/anthropic'
const teamOf = (h: QuotaComposition, id: string) => h.manager.teams.teamOf(id)!.teamId
const RELEASED = 91
const orBody = { data: { limit: 0.05, limit_remaining: 0.04, limit_reset: null } }
const percentOf = (row: Record<string, unknown>) => JSON.parse(String(row.windows_json))[0]?.percentUsed as number | undefined

for (const row of ROWS) {
  test(`F8 settlement table: ${row.path}, ${row.state}, ${row.answer}`, async () => {
    const openRouter = row.path === 'openrouter-spawn'
    composition = await quotaComposition({ env: openRouter ? { ZQ_OR_TOKEN: QUOTA_TOKEN } : { ZQ_TOKEN: QUOTA_TOKEN }, sdkPull: true })
    const h = composition
    const providerId = openRouter ? 'router' : 'zai'
    const meter = () => h.manager.providerUsageOf(providerId)?.windows[0]?.percentUsed ?? null
    h.writeGroup('workers: [hostonly]')
    let release!: (answer: Response) => void
    const held = new Promise<Response>(resolve => { release = resolve })
    if (row.path !== 'zai-cadence') h.answers.push(held)
    const id = await sessionIn(h, h.project, openRouter ? 'or-m' : 'glm')
    await h.manager.send(id, 'hello')
    await settle()
    expect(h.handles).toHaveLength(1)
    if (row.path === 'zai-cadence') {
      expect(meter()).toBe(5)
      h.answers.push(held)
      await advance(CADENCE_MS)
    }
    // The held request is the session's own key, in flight.
    expect(h.calls.map(call => call.auth?.replace(/^Bearer /, ''))).toEqual(row.path === 'zai-cadence' ? [QUOTA_TOKEN, QUOTA_TOKEN] : [QUOTA_TOKEN])
    if (row.state !== 'live') {
      h.handles[0]!.query.close()
      await settle()
    }
    if (row.state === 'exited-same-key-sole-worker' || row.state === 'exited-competing-worker-keys') {
      // Workers register on team resolution: an anchor resolves the session's team again.
      h.writeGroup('workers: [glm]')
      await anchorSession(h)
      for (let at = 0; at < 10_000 && h.manager.quota.service.workerKeys().length !== 1; at += 1_000) await advance(1_000)
      expect(h.manager.quota.service.workerKeys()).toHaveLength(1)
      if (row.state === 'exited-competing-worker-keys') {
        // Under F7 a provider has one route and credential at a time, so no
        // configuration yields two worker keys at once; the real service
        // takes them through its reconciliation seam, before the next sweep.
        h.manager.quota.service.reconcileWorkers([
          { teamId: teamOf(h, id), target: { providerId: 'zai', baseUrl: ZAI_URL, token: QUOTA_TOKEN } },
          { teamId: 'team-k2', target: { providerId: 'zai', baseUrl: ZAI_URL, token: QUOTA_TOKEN_B } },
        ])
        expect(h.manager.quota.service.workerKeys()).toHaveLength(2)
      }
      await advance(5_000)
    }
    const before = meter()
    expect(before).not.toBe(openRouter ? 20 : RELEASED)
    const usageBefore = h.usage.filter(entry => entry.providerId === providerId).length
    const historyBefore = historyRows(h.db).length
    if (row.answer === 'failed') release(jsonResponse({ error: 'refused' }, openRouter ? 500 : 401))
    else release(jsonResponse(openRouter ? orBody : quotaCapture(RELEASED)))
    await settle()
    // Live effects: any provider usage publication (a meter or the no-data verdict).
    const published = h.usage.filter(entry => entry.providerId === providerId).length > usageBefore
    expect(published).toBe(row.live)
    // limit 0.05, remaining 0.04: the OpenRouter credit meter reads 20% used.
    if (row.answer === 'ok') expect(meter()).toBe(row.live ? (openRouter ? 20 : RELEASED) : before)
    else expect(meter()).toBe(before)
    // History, asserted separately: the settlement is one history row for the
    // request's captured recipient whether or not it published live.
    const added = historyRows(h.db).slice(historyBefore)
    expect(added.map(entry => entry.team_id)).toEqual([teamOf(h, id)])
    if (!openRouter && row.answer === 'ok') expect(added.map(percentOf)).toEqual([RELEASED])
  }, 30_000)
}
