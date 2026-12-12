// S1/S2 run the composed manager, Claude SDK adapter, capacity tool and
// dispatcher. The SDK transport and server clock are controlled.
import { expect, setSystemTime, spyOn, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatUsageReport } from '../../shared/chat'
import type { TeamCapacityAnswer } from '../../shared/teamCapacity'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import type { ManagerQuota } from '../chat/quota/managerQuota'
import type { QuotaPull, SessionQuotaTarget } from '../chat/quota/QuotaReaderService'
import type { QuotaTarget } from '../chat/quota/quotaTarget'
import { cleanGitEnv } from '../git/gitCommand'
import { SessionRegistry } from '../SessionRegistry'
import { supervisionRuntime } from '../plans/supervision/supervisionRuntime'
import type { ChatSessionRecord } from '../db'
import { parseEnvelope } from '../team/envelope'
import { mailboxHandlers } from '../team/mailboxTools'
import { fakeQueryFactory, resultWithWindow, type FakeHandle, type FakeUsageControl } from './helpers/chatSessionManagerHarness'
import { freshTestDatabase } from './helpers/testDatabase'

const EVENT = Date.parse('2026-12-10T09:00:00.000Z')
const RECEIPT = EVENT + 10 * 60_000
const RESET = EVENT + 3 * 60 * 60_000
const SDK_SESSION = 'cooldown-weekly-fixture'
const LIMIT_PROMPT = 'exercise the weekly limit'
const iso = (ms: number) => new Date(ms).toISOString()
const at = (ms: number) => setSystemTime(new Date(ms))

function frame(fields: Record<string, unknown>): SDKMessage {
  return { session_id: SDK_SESSION, uuid: crypto.randomUUID(), ...fields } as SDKMessage
}

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = performance.now() + 3500
  while (!check()) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await Bun.sleep(5)
  }
}

interface CapacityTool {
  handler: (args: { group: string }, extra: object) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>
}

async function weeklyFixture<T>(run: (fixture: Awaited<ReturnType<typeof queueCoolingMail>>) => Promise<T>): Promise<T> {
  return liveFixture({}, async ({ manager, repo, cli, prompts, deliveries, db, unexpectedPulls }) => {
    const fixture = await queueCoolingMail(manager, repo, cli, prompts, deliveries, db)
    const result = await run(fixture)
    expect(cli).toHaveLength(1)
    expect(unexpectedPulls()).toBe(0)
    return result
  })
}

interface LiveFixtureOptions {
  now?: number
  usage?: FakeUsageControl
  providerUsageFetch?: typeof fetch
}

interface LiveFixture {
  manager: ChatSessionManager
  repo: string
  cli: FakeHandle[]
  prompts: SDKUserMessage[]
  deliveries: string[]
  db: ReturnType<typeof freshTestDatabase>
  unexpectedPulls: () => number
}

async function liveFixture<T>(options: LiveFixtureOptions, run: (fixture: LiveFixture) => Promise<T>): Promise<T> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-cooldown-weekly-')))
  const repo = path.join(root, 'repo')
  const config = path.join(root, 'claude')
  const previousConfig = process.env.CLAUDE_CONFIG_DIR
  const db = freshTestDatabase(path.join(root, 'sessions.db'))
  let manager: ChatSessionManager | undefined
  try {
    at(options.now ?? EVENT - 1000)
    const git = spawnSync('git', ['init', '--quiet', repo], { env: cleanGitEnv(), encoding: 'utf8' })
    expect(git.status).toBe(0)
    process.env.CLAUDE_CONFIG_DIR = config
    const projects = path.join(config, 'projects', 'fixture')
    fs.mkdirSync(projects, { recursive: true })
    fs.mkdirSync(path.join(repo, '.kawai/groups'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.kawai/groups/devs.md'), '---\nprofiles: [default]\nmax: 1\n---\nDevelop')
    fs.writeFileSync(path.join(repo, '.kawai/groups/leads.md'), 'Coordinate')

    const cli: FakeHandle[] = []
    const transport = fakeQueryFactory(cli, options.usage)
    const prompts: SDKUserMessage[] = []
    const deliveries: string[] = []
    let pullCount = 0
    const state = new ChatSessionManager({
      db, registry: new SessionRegistry(), profileCatalogHome: root, authCheck: () => true,
      getProviderEnv: () => ({ CLAUDE_CONFIG_DIR: config, ...(options.providerUsageFetch ? { ANTHROPIC_AUTH_TOKEN: 'fixture-auth' } : {}) }),
      onEvent: () => {},
      providerUsageFetch: options.providerUsageFetch ?? (async () => { pullCount += 1; throw new Error('unexpected provider request') }) as unknown as typeof fetch,
      queryFactory: params => {
        expect(params.options.cwd).toBe(repo)
        expect(params.options.env?.CLAUDE_CONFIG_DIR).toBe(config)
        const query = transport(params)
        const child = cli.at(-1)!
        const transcript = path.join(projects, `${SDK_SESSION}.jsonl`)
        fs.writeFileSync(transcript, '')
        child.push(frame({ type: 'system', subtype: 'init' }))
        void (async () => {
          for await (const message of params.prompt) {
            const content = message.message.content
            if (typeof content !== 'string') throw new Error('expected a text prompt')
            prompts.push(message)
            fs.appendFileSync(transcript, JSON.stringify({ ...message, uuid: message.uuid ?? crypto.randomUUID() }) + '\n')
            const envelope = parseEnvelope(content)
            if (envelope) {
              deliveries.push(envelope.messageId)
              child.push({ ...resultWithWindow(), session_id: SDK_SESSION, user_message_uuid: message.uuid } as SDKMessage)
            }
          }
        })()
        return query
      },
    })
    manager = state
    await manager.whenRestored()
    return await run({ manager, repo, cli, prompts, deliveries, db, unexpectedPulls: () => pullCount })
  } finally {
    manager?.shutdown()
    db.close()
    setSystemTime()
    if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousConfig
    fs.rmSync(root, { recursive: true, force: true })
  }
}

async function queueCoolingMail(
  manager: ChatSessionManager, repo: string, cli: FakeHandle[], prompts: SDKUserMessage[], deliveries: string[], db: ReturnType<typeof freshTestDatabase>,
) {
  await manager.whenRestored()
  const lead = await manager.createAvailableSession({ projectPath: repo, groupId: 'leads' })
  const worker = await manager.createAvailableSession({ projectPath: repo, groupId: 'devs', spawned: true })
  if (!lead.ok || !worker.ok) throw new Error('could not create cooldown fixture chats')
  const holder = worker.session.id
  expect((await manager.send(holder, LIMIT_PROMPT)).ok).toBe(true)
  await until(() => prompts.length > 0, 'the worker’s initial prompt')
  expect(prompts[0]?.message.content).toBe(LIMIT_PROMPT)
  const child = cli[0]!
  const meter = { rateLimitType: 'seven_day', utilization: 0, resetsAt: RESET / 1000 }
  const rate = (status: string, reading = {}) => child.push(frame({ type: 'rate_limit_event', rate_limit_info: { status, ...reading } }))
  rate('allowed', meter)
  await until(() => manager.providerUsageOf('claude')?.windows[0]?.percentUsed === 0, 'the pre-limit weekly meter')

  at(EVENT)
  rate('rejected', { rateLimitType: 'seven_day', resetsAt: RESET / 1000 })
  child.push(frame({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: {
    id: 'weekly-final', role: 'assistant', content: [{ type: 'text', text: 'API Error: 429 weekly quota exhausted' }],
  } }))
  child.push({ ...resultWithWindow(), session_id: SDK_SESSION, user_message_uuid: prompts[0]!.uuid,
    subtype: 'error_during_execution', is_error: true } as SDKMessage)
  await until(() => manager.getSnapshot(holder)?.status === 'waiting' && manager.limitEvents.forProfile('default').length === 1, 'the final weekly limit')
  const [event] = manager.limitEvents.forProfile('default')
  expect(event).toMatchObject({ at: iso(EVENT), final: true, providerId: 'claude', window: 'seven_day', resetsAt: iso(RESET) })
  const recoveredAt = () => db.db.query<{ recovered_at_ms: number | null }, [string]>(
    'SELECT recovered_at_ms FROM profile_limit_events WHERE id = ?',
  ).get(event!.id)!.recovered_at_ms

  const mail = mailboxHandlers(manager.mailbox, lead.session.id)
  const direct = await mail.send_message({ to_kind: 'session', to_id: holder, body: 'direct work' })
  const group = await mail.send_message({ to_kind: 'group', to_id: 'devs', worker: 'claude/default', body: 'chosen worker' })
  const separate = await mail.schedule_message({ to_kind: 'session', to_id: holder, body: 'independent reminder', deliver_at: iso(RESET) })
  await manager.dispatcher.settled()
  const reasons = () => manager.waitingFor(direct.teamId)
  const store = manager.mailbox.store
  expect(store.get(direct.id)?.state).toBe('queued')
  expect(store.get(group.id)).toMatchObject({ state: 'queued', workerChoice: 'claude/default' })
  expect(reasons()[direct.id]?.blocker).toMatchObject({ kind: 'profile-cooling', retryAt: iso(RESET) })
  expect(reasons()[group.id]?.blocker).toMatchObject({ kind: 'worker-choice', retryAt: iso(RESET) })

  const server = child.options.mcpServers?.['kawai-team'] as { instance: unknown }
  const { team_capacity: tool } = (server.instance as { _registeredTools: { team_capacity: CapacityTool } })._registeredTools
  const capacity = async (): Promise<TeamCapacityAnswer> => {
    const changes = db.db.query<{ changes: number }, []>('SELECT total_changes() AS changes')
    const before = changes.get()!
    const reply = await tool.handler({ group: 'devs' }, {})
    expect(reply.isError).toBeUndefined()
    expect(changes.get()).toEqual(before)
    return JSON.parse(reply.content[0]!.text) as TeamCapacityAnswer
  }
  const before = await capacity()
  expect(before.computedAt).toBe(iso(EVENT))
  expect(before.providers).toMatchObject([{ id: 'claude', cooldownUntil: iso(RESET) }])
  expect(before.groups[0]?.workers).toMatchObject([{ model: 'default', cooldownUntil: iso(RESET) }])
  expect(recoveredAt()).toBeNull()
  expect(deliveries).toEqual([])

  const notices: Array<{ recoveredAt: number | null; inTransaction: boolean }> = []
  manager.limitEvents.subscribeRecovery(() => notices.push({ recoveredAt: recoveredAt(), inTransaction: db.db.inTransaction }))
  const publish = async (reading: object) => {
    at(RECEIPT)
    rate('allowed', reading)
    await until(() => manager.providerUsageOf('claude')?.receivedAt === iso(RECEIPT), 'display publication at the receipt')
    await manager.dispatcher.settled()
  }
  return { manager, store, holder, capacity, recoveredAt, notices, publish, direct, group, separate, reasons, rate, meter, deliveries, db }
}

// @covers: profile-limit-handling › Profiles cool down after a final limit event › Fresh weekly usage wakes queued work
test('a live weekly receipt recovers capacity and dispatches already queued mail once', async () => {
  await weeklyFixture(async f => {
    await f.publish(f.meter)
    expect(f.recoveredAt()).toBe(RECEIPT)
    expect(f.notices).toEqual([{ recoveredAt: RECEIPT, inTransaction: false }])
    expect(f.store.get(f.direct.id)?.pushedAt).toBe(iso(RECEIPT))
    await until(() => [f.direct, f.group].every(mail => f.store.get(mail.id)?.state === 'delivered'), 'delivery of the original direct and worker-selected group mail')
    for (const mail of [f.direct, f.group]) expect(f.store.get(mail.id)?.claimedBy).toBe(f.holder)
    expect(f.deliveries).toEqual([f.direct.id, f.group.id])

    await f.manager.dispatcher.settled()
    const wake = spyOn(f.manager.dispatcher, 'notify')
    try {
      const after = await f.capacity()
      expect(after.computedAt).toBe(iso(RECEIPT))
      expect(after.providers).toMatchObject([{ id: 'claude', cooldownUntil: null }])
      expect(after.groups[0]?.workers).toMatchObject([{ model: 'default', cooldownUntil: null }])
      expect(wake).not.toHaveBeenCalled()
      expect(f.reasons()[f.direct.id]).toBeUndefined()
      expect(f.reasons()[f.group.id]).toBeUndefined()

      f.rate('allowed', f.meter)
      // The next frame gives a display observation after the same weekly
      // replay. Neither the duplicate nor this status update can wake dispatch.
      f.rate('allowed_warning')
      await until(() => f.manager.providerUsageOf('claude')?.status === 'warning', 'the frame following the duplicate receipt')
      expect(f.notices).toHaveLength(1)
      expect(wake).not.toHaveBeenCalled()
      expect(f.recoveredAt()).toBe(RECEIPT)
      expect(f.store.get(f.separate.id)).toMatchObject({ state: 'queued', deliverAt: iso(RESET), pushedAt: null })
      expect(f.deliveries).toEqual([f.direct.id, f.group.id])
    } finally { wake.mockRestore() }
  })
}, 20_000)

// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › An elapsed reset without a usable window cannot recover cooling
test('status-only receipts cannot recover a new final from carried-forward usage', async () => {
  await weeklyFixture(async f => {
    const wake = spyOn(f.manager.dispatcher, 'notify')
    try {
      await f.publish({ resetsAt: (EVENT + 1000) / 1000 })
      expect(f.manager.providerUsageOf('claude')).toMatchObject({ status: 'allowed', windows: [{ key: 'seven_day', percentUsed: 0 }] })
      expect(f.recoveredAt()).toBeNull()
      expect(f.notices).toEqual([])
      expect(wake).not.toHaveBeenCalled()
      expect(f.deliveries).toEqual([])
      for (const mail of [f.direct, f.group]) expect(f.store.get(mail.id)).toMatchObject({ state: 'queued', pushedAt: null })
      expect(f.reasons()[f.direct.id]?.blocker).toMatchObject({ kind: 'profile-cooling', retryAt: iso(RESET) })
      const after = await f.capacity()
      expect(after.providers).toMatchObject([{ id: 'claude', cooldownUntil: iso(RESET) }])
      expect(after.groups[0]?.workers).toMatchObject([{ model: 'default', cooldownUntil: iso(RESET) }])
    } finally { wake.mockRestore() }
  })
}, 20_000)

test('live push admission requires verified status and its admitted launch owner and provider', async () => {
  await weeklyFixture(async f => {
    const admissions = f.manager as unknown as {
      admittedRouteOwner: Map<string, object>
      admittedQuotaSources: Map<string, { sessionId: string; providerId: string }>
    }
    const owner = admissions.admittedRouteOwner.get(f.holder)!
    const source = admissions.admittedQuotaSources.get(f.holder)!
    const frameWithoutRecovery = async (time: number, status: string) => {
      at(time)
      f.rate(status, f.meter)
      await until(() => f.manager.providerUsageOf('claude')?.receivedAt === iso(time), 'cooldown control display')
      expect(f.recoveredAt()).toBeNull()
      expect(f.notices).toEqual([])
    }
    await frameWithoutRecovery(RECEIPT - 3, 'unrecognized')
    admissions.admittedRouteOwner.set(f.holder, {})
    try { await frameWithoutRecovery(RECEIPT - 2, 'allowed') }
    finally { admissions.admittedRouteOwner.set(f.holder, owner) }
    admissions.admittedQuotaSources.set(f.holder, { sessionId: f.holder, providerId: 'different' })
    try { await frameWithoutRecovery(RECEIPT - 1, 'allowed') }
    finally { admissions.admittedQuotaSources.set(f.holder, source) }
    await f.publish(f.meter)
    expect(f.recoveredAt()).toBe(RECEIPT)
  })
}, 20_000)

// @covers: profile-limit-handling › Profiles cool down after a final limit event › Independent routing constraints still apply after recovery
test('recovery recomputes waiting reasons while independent dispatch constraints stand', async () => {
  await weeklyFixture(async f => {
    const manager = f.manager as unknown as {
      records: Map<string, ChatSessionRecord>
      held: { holdsInput(sessionId: string): boolean }
    }
    const held = spyOn(manager.held, 'holdsInput').mockImplementation(id => id === f.holder)
    try {
      const supervision = supervisionRuntime({
        db: f.db.db, mail: f.store, getRecord: id => manager.records.get(id),
        pendingRequests: () => [], hasLiveWorkers: () => false, hasRunningBackgroundTasks: () => false,
        waitingFor: teamId => f.manager.waitingFor(teamId),
        cooldownUntil: record => f.manager.limitEvents.cooldownFor(record.claudeProfileId ?? 'default', 'claude').until,
      })
      expect(supervision.blocker(f.direct.id)).toBe('profile-cooling')
      await f.publish(f.meter)
      expect(f.recoveredAt()).toBe(RECEIPT)
      expect(supervision.holder(f.holder, null)?.coolingUntil).toBeNull()
      expect(f.reasons()[f.direct.id]?.blocker.kind).toBe('recipient-busy')
      expect(supervision.blocker(f.direct.id)).toBe('recipient-busy')
      const groupReason = f.reasons()[f.group.id]!
      const blockers = [groupReason.blocker, ...groupReason.others].map(cause => cause.kind)
      expect(blockers).toContain('worker-choice')
      expect(blockers).not.toContain('profile-cooling')
      expect(f.store.get(f.group.id)).toMatchObject({ workerChoice: 'claude/default', state: 'queued', claimedBy: null, pushedAt: null })
      expect(f.deliveries).toEqual([])
    } finally { held.mockRestore() }
  })
}, 20_000)

function weeklyLimit(f: LiveFixture, holder: string, providerId: string, profileId: string, time = EVENT) {
  return f.manager.limitEvents.record({
    profileId, providerId, sessionId: holder, groupId: 'devs', at: iso(time),
    kind: 'rate_limit', final: true, status: 429, message: 'weekly', window: 'seven_day', resetsAt: iso(RESET),
  })
}

function saved(f: LiveFixture, id: string) {
  return f.db.db.query<{ recovered_at_ms: number | null }, [string]>(
    'SELECT recovered_at_ms FROM profile_limit_events WHERE id = ?',
  ).get(id)?.recovered_at_ms
}

async function worker(f: LiveFixture, claudeProfileId = 'default') {
  const member = await f.manager.createAvailableSession({ projectPath: f.repo, groupId: 'devs', claudeProfileId, spawned: true })
  if (!member.ok) throw new Error(member.error)
  return member.session.id
}

async function runSdkPull(stale: boolean) {
  const pending = Promise.withResolvers<unknown>()
  const issuedAt = stale ? EVENT - 2000 : EVENT + 1000
  await liveFixture({ now: issuedAt, usage: options => {
    expect(options).toEqual({ skipBehaviors: true })
    expect(Date.now()).toBe(issuedAt)
    return pending.promise
  } }, async f => {
    const holder = await worker(f)
    let event = stale ? undefined : weeklyLimit(f, holder, 'claude', 'default')
    expect((await f.manager.start(holder)).ok).toBe(true)
    await until(() => f.cli[0]?.usageCalls.length === 1, 'the SDK usage request')
    if (!event) {
      at(EVENT)
      event = weeklyLimit(f, holder, 'claude', 'default')
    }
    const receipt = stale ? EVENT + 1000 : EVENT + 2000
    at(receipt)
    pending.resolve({ rate_limits_available: true, rate_limits: {
      seven_day: { utilization: 99.5, resets_at: iso(RESET) },
      five_hour: { utilization: 100, resets_at: iso(RESET) },
    } })
    await until(() => f.manager.providerUsageOf('claude')?.receivedAt === iso(receipt), 'the SDK pull display publication')
    expect(f.manager.providerUsageOf('claude')?.windows.find(w => w.key === 'seven_day')?.percentUsed).toBe(99.5)
    expect(saved(f, event.id), 'SDK evidence carries the actual issue time').toBe(stale ? null : receipt)
    expect(f.manager.limitEvents.cooldownFor('default', 'claude').until).toBe(stale ? iso(RESET) : null)
    expect(f.unexpectedPulls()).toBe(0)
  })
}

interface EndpointFixturePort {
  quota: ManagerQuota
  sessionQuotaTarget(providerId: string): SessionQuotaTarget | null | undefined
  fetchProviderUsage(target: QuotaTarget): Promise<QuotaPull>
}

function endpointUsage(source: ChatUsageReport['source'] = 'provider', receipt = Date.now()): QuotaPull {
  return { ok: true, report: { source, receivedAt: iso(receipt), status: 'allowed', windows: [
    { key: 'seven_day', label: 'Weekly', percentUsed: 99.5, resetsAt: iso(RESET) },
  ] } }
}

async function runEndpointPulls() {
  const calls: string[] = []
  const fetchQuota = (async (url: URL, options: RequestInit) => {
    const target = new URL(url)
    expect(target.hostname.endsWith('.z.ai')).toBe(true)
    expect(target.pathname).toBe('/api/monitor/usage/quota/limit')
    expect(new Headers(options.headers).get('Authorization')).toBe('fixture-auth')
    calls.push(target.pathname)
    return Response.json({ success: true, data: { limits: [{
      type: 'TOKENS_LIMIT', percentage: 99.5, nextResetTime: RESET, unit: 3, number: 168,
    }] } })
  }) as unknown as typeof fetch

  await liveFixture({ now: EVENT + 1000, providerUsageFetch: fetchQuota }, async f => {
    const holder = await worker(f, 'glm')
    const first = weeklyLimit(f, holder, 'zai', 'glm')
    expect((await f.manager.start(holder)).ok).toBe(true)
    await until(() => f.manager.providerUsageOf('zai')?.windows[0]?.key === 'zai:tokens_limit', 'real Z.AI parser display')
    expect(calls).toHaveLength(1)
    expect(saved(f, first.id), 'Z.AI keys cannot stand in for a weekly key').toBeNull()

    const api = f.manager as unknown as EndpointFixturePort
    const target = api.sessionQuotaTarget('zai')!
    expect(target).toMatchObject({ providerId: 'zai', token: 'fixture-auth', admission: { sessionId: holder, providerId: 'zai' } })
    const pending: Array<PromiseWithResolvers<QuotaPull>> = []
    const read = spyOn(api, 'fetchProviderUsage').mockImplementation(input => {
      expect(input).toMatchObject({ providerId: 'zai', baseUrl: target.baseUrl, token: target.token })
      const reply = Promise.withResolvers<QuotaPull>()
      pending.push(reply)
      return reply.promise
    })
    const { service } = api.quota
    const caller = await f.manager.createAvailableSession({ projectPath: f.repo, groupId: 'leads' })
    if (!caller.ok) throw new Error(caller.error)
    const queued = await mailboxHandlers(f.manager.mailbox, caller.session.id).send_message({ to_kind: 'session', to_id: holder, body: 'Wait through a renewed limit' })
    await f.manager.dispatcher.settled()
    const workerOnly = () => service.reconcileWorkers([{ target, teamId: queued.teamId }])
    const unwatchWorkers = () => service.reconcileWorkers([])
    const nextEventAt = EVENT + 5000
    try {
      at(nextEventAt - 2000)
      workerOnly()
      expect(pending).toHaveLength(1)
      at(nextEventAt)
      const next = weeklyLimit(f, holder, 'zai', 'glm', nextEventAt)
      service.refreshSession('zai')
      expect(pending).toHaveLength(1)
      at(nextEventAt + 1000)
      pending[0]!.resolve(endpointUsage())
      await until(() => f.manager.providerUsageOf('zai')?.receivedAt === iso(nextEventAt + 1000), 'shared worker pull publication')
      expect(saved(f, first.id)).toBe(nextEventAt + 1000)
      expect(saved(f, next.id), 'the joining session cannot date a stale read at reply').toBeNull()
      expect(f.manager.mailbox.store.get(queued.id)?.pushedAt).toBeNull()

      unwatchWorkers()
      at(nextEventAt + 2000)
      workerOnly()
      expect(pending).toHaveLength(2)
      at(nextEventAt + 3000)
      pending[1]!.resolve(endpointUsage())
      await until(() => f.manager.providerUsageOf('zai')?.receivedAt === iso(nextEventAt + 3000), 'worker-only display publication')
      expect(saved(f, next.id), 'worker settlement has no live session receipt').toBeNull()
      unwatchWorkers()

      at(nextEventAt + 4000)
      service.refreshSession('zai')
      at(nextEventAt + 5000)
      pending[2]!.resolve(endpointUsage('push'))
      await until(() => f.manager.providerUsageOf('zai')?.receivedAt === iso(nextEventAt + 5000), 'display with unproved source status')
      expect(saved(f, next.id), 'an endpoint pull requires its own successful source').toBeNull()

      at(nextEventAt + 6000)
      service.refreshSession('zai')
      const receipt = nextEventAt + 7000
      at(receipt)
      pending[3]!.resolve(endpointUsage())
      await until(() => f.manager.providerUsageOf('zai')?.receivedAt === iso(receipt), 'proof from live session cadence')
      expect(saved(f, next.id), 'normal cadence forwards its proof to recovery').toBe(receipt)
      await until(() => f.deliveries.includes(queued.id), 'mail delivery from live cadence recovery')
      expect(f.deliveries).toEqual([queued.id])
      expect(f.manager.mailbox.store.get(queued.id)?.pushedAt).toBe(iso(receipt))

      at(receipt + 1)
      const renewed = weeklyLimit(f, holder, 'zai', 'glm', receipt + 1)
      service.refreshSession('zai')
      pending[4]!.resolve(endpointUsage('provider', receipt))
      await until(() => !service.inFlightFor(target), 'retained receipt replay settlement')
      await f.manager.dispatcher.settled()
      expect(saved(f, renewed.id)).toBeNull()
      expect(saved(f, next.id)).toBe(receipt)
    } finally { read.mockRestore() }
  })
}

// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Late replies to pre-limit pulls preserve cooling
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › An unproven pull cannot supply fresh headroom
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › A post-limit pull recovers at server receipt
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Worker-only observations and replay leave cooling in place
test('only proven post-limit live pulls recover cooling at receipt', async () => {
  await runSdkPull(true)
  await runSdkPull(false)
  await runEndpointPulls()
}, 30_000)
