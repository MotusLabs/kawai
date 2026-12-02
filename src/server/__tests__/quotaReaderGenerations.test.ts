// Process generations and live publication through the production composition
// (process-quota-history-and-incident-advice I6, B5/B6; review F8): a real
// ChatSessionManager, injected fetch and fake timers. Only a live admitted
// process is the provider's quota target or a session recipient: an ended
// generation is neither, and the sole-worker fallback applies only when no
// live process remains. A spawn pull publishes only if its key is still the
// selected live key when it settles; otherwise it stays history.
import { afterEach, expect, test } from 'bun:test'
import {
  advance, anchorSession, CADENCE_MS, extraProject, historyRows, jsonResponse, QUOTA_TOKEN, QUOTA_TOKEN_B,
  quotaCapture, quotaComposition, sessionIn, settle, type QuotaComposition,
} from './helpers/quotaComposition'

let composition: QuotaComposition | undefined

afterEach(async () => {
  await composition?.close()
  composition = undefined
})

const KEYS = { K1: QUOTA_TOKEN, K2: QUOTA_TOKEN_B } as const
type Key = keyof typeof KEYS
const keyOf = (auth: string | undefined): string => {
  const bare = auth?.replace(/^Bearer /, '')
  return (Object.keys(KEYS) as Key[]).find(key => KEYS[key] === bare) ?? 'unknown'
}
const percentOf = (row: Record<string, unknown>) => JSON.parse(String(row.windows_json))[0]?.percentUsed as number | undefined

interface Row {
  name: string
  /** Sessions in admission order, each in its own team, on the key the environment holds at its spawn. */
  sessions: Array<{ key: Key; ended: boolean }>
  /** A worker on the main project's team, configured on this key after the sessions spawn. */
  worker?: Key
  /** The keys one cadence period reads, the teams its observation reaches, and whether it publishes live. */
  expected: { keys: string[]; recipients: string[]; live: boolean }
}

// I6 over generations: live, ended, superseded, and the sole-worker fallback.
const ROWS: Row[] = [
  { name: 'one live admission', sessions: [{ key: 'K1', ended: false }], expected: { keys: ['K1'], recipients: ['s0'], live: true } },
  { name: 'the only admission ended, no worker', sessions: [{ key: 'K1', ended: true }], expected: { keys: [], recipients: [], live: false } },
  { name: 'an older admission superseded by a live newer key', sessions: [{ key: 'K1', ended: false }, { key: 'K2', ended: false }], expected: { keys: ['K2'], recipients: ['s1'], live: true } },
  { name: 'the newest admission ended, an older one live', sessions: [{ key: 'K1', ended: false }, { key: 'K2', ended: true }], expected: { keys: ['K1'], recipients: ['s0'], live: true } },
  { name: 'every admission ended, the sole worker serves', sessions: [{ key: 'K1', ended: true }], worker: 'K1', expected: { keys: ['K1'], recipients: ['worker'], live: true } },
  { name: 'a live admission on K1 keeps a K2 worker history-only', sessions: [{ key: 'K1', ended: false }], worker: 'K2', expected: { keys: ['K1', 'K2'], recipients: ['s0', 'worker'], live: true } },
]

for (const row of ROWS) {
  test(`I6 generation table: ${row.name}`, async () => {
    const env: Record<string, string> = { ZQ_TOKEN: KEYS.K1 }
    composition = await quotaComposition({ env, sdkPull: true })
    const h = composition
    h.writeGroup('workers: [hostonly]')
    const anchor = await anchorSession(h)
    const ids: string[] = []
    for (const [index, session] of row.sessions.entries()) {
      env.ZQ_TOKEN = KEYS[session.key]
      const id = await sessionIn(h, extraProject(h, `project-s${index}`, 'workers: [hostonly]'), 'glm')
      await h.manager.send(id, 'hello')
      await settle()
      ids.push(id)
    }
    expect(h.handles).toHaveLength(row.sessions.length)
    for (const [index, session] of row.sessions.entries()) if (session.ended) h.handles[index]!.query.close()
    await settle()
    if (row.worker) {
      env.ZQ_TOKEN = KEYS[row.worker]
      h.writeGroup('workers: [glm]')
      await settle()
    }
    // Let configuration-triggered and spawn pulls settle, then observe one full cadence period.
    await advance(5_000)
    const before = h.calls.length
    h.setFallback(() => jsonResponse(quotaCapture(77)))
    const usageBefore = h.usage.length
    await advance(CADENCE_MS + 5_000)
    const names = new Map<string, string>([[h.manager.teams.teamOf(anchor)!.teamId, 'worker']])
    ids.forEach((id, index) => names.set(h.manager.teams.teamOf(id)!.teamId, `s${index}`))
    const recipients = historyRows(h.db).filter(entry => percentOf(entry) === 77).map(entry => names.get(String(entry.team_id)) ?? 'unknown')
    expect({
      keys: [...new Set(h.calls.slice(before).map(call => keyOf(call.auth)))].sort(),
      recipients: [...new Set(recipients)].sort(),
      live: h.usage.slice(usageBefore).some(entry => entry.report?.windows[0]?.percentUsed === 77),
    }).toEqual(row.expected)
  }, 30_000)
}

test('the cadence returns to the surviving admission when the newest process exits', async () => {
  const env = { ZQ_TOKEN: QUOTA_TOKEN }
  composition = await quotaComposition({ env, sdkPull: true })
  const h = composition
  h.writeGroup('workers: [hostonly]')
  const a = await sessionIn(h, h.project, 'glm')
  await h.manager.send(a, 'hello')
  await settle()
  expect(h.calls.map(call => call.auth)).toEqual([QUOTA_TOKEN])
  env.ZQ_TOKEN = QUOTA_TOKEN_B
  const b = await sessionIn(h, extraProject(h, 'project-b', 'workers: [hostonly]'), 'glm')
  await h.manager.send(b, 'hello')
  await settle()
  expect(h.handles).toHaveLength(2)
  const tick = async (percent: number) => {
    h.answers.push(jsonResponse(quotaCapture(percent)))
    await advance(CADENCE_MS)
    await settle()
    const teamIds = historyRows(h.db).filter(row => percentOf(row) === percent).map(row => row.team_id)
    return {
      key: keyOf(h.calls.at(-1)?.auth),
      recipient: teamIds.length === 1 && teamIds[0] === h.manager.teams.teamOf(a)?.teamId ? 'A'
        : (teamIds.length === 1 && teamIds[0] === h.manager.teams.teamOf(b)?.teamId ? 'B' : 'unknown'),
      livePercent: h.manager.providerUsageOf('zai')?.windows[0]?.percentUsed,
    }
  }
  expect(await tick(61)).toEqual({ key: 'K2', recipient: 'B', livePercent: 61 })
  h.handles[1]!.query.close()
  await settle()
  expect(h.handles).toHaveLength(2)
  expect(await tick(62)).toEqual({ key: 'K1', recipient: 'A', livePercent: 62 })
}, 30_000)

test('a held OpenRouter spawn pull cannot publish a superseded admission', async () => {
  const env = { ZQ_OR_TOKEN: QUOTA_TOKEN }
  composition = await quotaComposition({ env, sdkPull: true })
  const h = composition
  h.writeGroup('workers: [hostonly]')
  let release!: (answer: Response) => void
  h.answers.push(new Promise<Response>(resolve => { release = resolve }))
  const a = await sessionIn(h, h.project, 'or-m')
  await h.manager.send(a, 'hello')
  await settle()
  expect(h.calls[0]?.auth).toBe('Bearer ' + QUOTA_TOKEN)
  env.ZQ_OR_TOKEN = QUOTA_TOKEN_B
  const b = await sessionIn(h, extraProject(h, 'project-or-b', 'workers: [hostonly]'), 'or-m')
  await h.manager.send(b, 'hello')
  await settle()
  expect(h.handles).toHaveLength(2)
  expect(h.manager.providerUsageOf('router')).toBeNull()
  release(jsonResponse({ data: { limit: 0.05, limit_remaining: 0.04, limit_reset: null } }))
  await settle()
  expect(h.manager.providerUsageOf('router')).toBeNull()
}, 30_000)
