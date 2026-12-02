// Session-origin settlement eligibility through the production composition
// (process-quota-history-and-incident-advice I6, B5; review F8, round 14): a
// held spawn or cadence response publishes the provider's live report only
// when its key is the positively selected one at settlement — the newest live
// admission's, or with none live the sole worker's. With another key newest,
// no live process and no worker, or competing worker keys, it is history for
// the teams its request captured and has no live effect: no meter, no-data
// verdict or credits notice. Real ChatSessionManager, injected fetch, fake
// timers.
import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  advance, anchorSession, CADENCE_MS, extraProject, historyRows, jsonResponse, QUOTA_TOKEN, QUOTA_TOKEN_B,
  quotaCapture, quotaComposition, sessionIn, settle, type QuotaComposition,
} from './helpers/quotaComposition'

let composition: QuotaComposition | undefined

afterEach(async () => {
  await composition?.close()
  composition = undefined
})

type Path = 'openrouter-spawn' | 'zai-spawn' | 'zai-cadence'
/** What holds the provider's keys when the held response settles. */
type State = 'live' | 'another-key-newest' | 'exited-no-worker' | 'exited-same-key-sole-worker' | 'exited-competing-worker-keys'
/**
 * `failed`: the held spawn reply is refused (OpenRouter HTTP 500, Z.ai HTTP
 * 401), whose live effect is the no-data verdict. A Z.ai 5xx is unreachable
 * and keeps the existing SDK fallback, so it is no settlement case here.
 */
type Answer = 'ok' | 'failed'
/** The live effects a settlement may have, each asserted on its own. */
interface Live { meter: boolean; noData: boolean; credit: boolean }

const NONE: Live = { meter: false, noData: false, credit: false }
const METER: Live = { meter: true, noData: false, credit: false }
const NO_DATA: Live = { meter: false, noData: true, credit: false }
const ROWS: Array<{ path: Path; state: State; answer: Answer; live: Live }> = [
  // OpenRouter: an ok /key reply with a refused /credits pull (meter and credits notice).
  { path: 'openrouter-spawn', state: 'live', answer: 'ok', live: { meter: true, noData: false, credit: true } },
  { path: 'openrouter-spawn', state: 'another-key-newest', answer: 'ok', live: NONE },
  { path: 'openrouter-spawn', state: 'exited-no-worker', answer: 'ok', live: NONE },
  { path: 'openrouter-spawn', state: 'live', answer: 'failed', live: NO_DATA },
  { path: 'openrouter-spawn', state: 'exited-no-worker', answer: 'failed', live: NONE },
  { path: 'zai-spawn', state: 'live', answer: 'ok', live: METER },
  { path: 'zai-spawn', state: 'another-key-newest', answer: 'ok', live: NONE },
  { path: 'zai-spawn', state: 'exited-no-worker', answer: 'ok', live: NONE },
  { path: 'zai-spawn', state: 'exited-same-key-sole-worker', answer: 'ok', live: METER },
  { path: 'zai-spawn', state: 'exited-competing-worker-keys', answer: 'ok', live: NONE },
  { path: 'zai-spawn', state: 'live', answer: 'failed', live: NO_DATA },
  { path: 'zai-spawn', state: 'exited-no-worker', answer: 'failed', live: NONE },
  { path: 'zai-cadence', state: 'live', answer: 'ok', live: METER },
  { path: 'zai-cadence', state: 'another-key-newest', answer: 'ok', live: NONE },
  { path: 'zai-cadence', state: 'exited-no-worker', answer: 'ok', live: NONE },
  { path: 'zai-cadence', state: 'exited-same-key-sole-worker', answer: 'ok', live: METER },
  { path: 'zai-cadence', state: 'exited-competing-worker-keys', answer: 'ok', live: NONE },
]

const ZAI_URL = 'https://zai.test/api/anthropic'
const BALANCE = ['zq', 'fake', 'balance', '9a8b7c'].join('-')
const teamOf = (h: QuotaComposition, id: string) => h.manager.teams.teamOf(id)!.teamId
const RELEASED = 91
const orBody = { data: { limit: 0.05, limit_remaining: 0.04, limit_reset: null } }
const percentOf = (row: Record<string, unknown>) => JSON.parse(String(row.windows_json))[0]?.percentUsed as number | undefined
/** The manager's credits-refusal notices (a log line, deduplicated by this set). */
const creditNotices = (h: QuotaComposition) =>
  (h.manager as unknown as { openrouterCreditsRefusals: Set<string> }).openrouterCreditsRefusals.size

/** Give the OpenRouter provider a balance key, so a settled /key reply is followed by a /credits pull. */
function addBalanceKey(h: QuotaComposition): void {
  const file = path.join(h.home, '.kawai', 'providers.json')
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'))
  catalog.router.balanceKeyEnv = 'ZQ_OR_BALANCE'
  fs.writeFileSync(file, JSON.stringify(catalog))
}

for (const row of ROWS) {
  test(`F8 settlement table: ${row.path}, ${row.state}, ${row.answer}`, async () => {
    const openRouter = row.path === 'openrouter-spawn'
    const tokenEnv = openRouter ? 'ZQ_OR_TOKEN' : 'ZQ_TOKEN'
    const env: Record<string, string> = openRouter ? { ZQ_OR_TOKEN: QUOTA_TOKEN, ZQ_OR_BALANCE: BALANCE } : { ZQ_TOKEN: QUOTA_TOKEN }
    composition = await quotaComposition({ env, sdkPull: true })
    const h = composition
    if (openRouter) addBalanceKey(h)
    const providerId = openRouter ? 'router' : 'zai'
    const meter = () => h.manager.providerUsageOf(providerId)?.windows[0]?.percentUsed ?? null
    h.writeGroup('workers: [hostonly]')
    let release!: (answer: Response) => void
    const held = new Promise<Response>(resolve => { release = resolve })
    if (row.path !== 'zai-cadence') h.answers.push(held)
    // An ok OpenRouter /key reply is followed by the /credits pull, refused here.
    if (openRouter && row.answer === 'ok') h.answers.push(jsonResponse({ error: 'forbidden' }, 403))
    const model = openRouter ? 'or-m' : 'glm'
    const id = await sessionIn(h, h.project, model)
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
    if (row.state === 'another-key-newest') {
      // The credential moves and a second team's session is admitted on K2:
      // the first stays live on K1, but K2 is now the newest admission.
      env[tokenEnv] = QUOTA_TOKEN_B
      const other = await sessionIn(h, extraProject(h, 'project-k2', 'workers: [hostonly]'), model)
      await h.manager.send(other, 'hello')
      await settle()
      expect(h.handles).toHaveLength(2)
    }
    if (row.state.startsWith('exited')) {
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
    const usageBefore = h.usage.length
    const historyBefore = new Set(historyRows(h.db).map(entry => entry.id))
    const creditsBefore = creditNotices(h)
    if (row.answer === 'failed') release(jsonResponse({ error: 'refused' }, openRouter ? 500 : 401))
    else release(jsonResponse(openRouter ? orBody : quotaCapture(RELEASED)))
    await settle()
    // Live effects, each on its own: meter publications, the no-data verdict, the credits notice.
    const published = h.usage.slice(usageBefore).filter(entry => entry.providerId === providerId)
    expect({
      meter: published.some(entry => entry.report !== null),
      noData: published.some(entry => entry.report === null),
      credit: creditNotices(h) > creditsBefore,
    }).toEqual(row.live)
    // limit 0.05, remaining 0.04: the OpenRouter key meter reads 20% used.
    expect(meter()).toBe(row.live.meter ? (openRouter ? 20 : RELEASED) : before)
    // History, asserted separately: the settlement is one history row for the
    // request's captured recipient whether or not it published live (a row is
    // dated at its request's start; `unsupported` rows are configuration notices).
    const added = historyRows(h.db).filter(entry => !historyBefore.has(entry.id) && entry.outcome !== 'unsupported')
    expect(added.map(entry => entry.team_id)).toEqual([teamOf(h, id)])
    if (!openRouter && row.answer === 'ok') expect(added.map(percentOf)).toEqual([RELEASED])
  }, 30_000)
}
